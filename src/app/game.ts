/**
 * The game as the player boots it: the stored account, the mods, the screen stack from core's title,
 * the fixed-tick simulation (60 Hz steps, each running as many ticks as the game speed mods set with
 * `api.time.setSpeed`; speed 0, the default, runs none: menus and the hub do not tick), saves on request, and a
 * notice line on the bottom grid row (notices are shown in turn). DOM-free apart from the storage it is handed.
 *
 * Input: screens read the frame channel (`pressed`, cleared after each frame), systems the tick channel
 * (`pressedTick`, cleared after each tick). A press made in a frame that runs no tick waits for the next tick; one
 * made while the simulation is stopped never reaches a later tick.
 */

import { SaveError } from '../engine/save/codec';
import { ACCOUNT_KEY, saveAccount, type KV } from '../engine/save/idb';
import { newAccount, reconcileAccount, type AccountSave, type ModVersion } from '../engine/save/schema';
import type { GridBuffer } from '../engine/grid';
import type { InputMap } from '../engine/input';
import { FixedLoop } from '../engine/loop';
import { loadMods, type InstalledMods } from '../engine/mods/loader';
import type { ModStore } from '../engine/mods/store';
import { Simulation } from '../engine/sim';
import { coreMod } from '../mods/core/index';
import { MOD_FAILED_EVENT, SPRITE_PREVIEW_SCREEN, applySavedBindings, box, createModHost, type HostFiles, type HostTouch, type Id, type ModFailedEvent, type ModHost, type SpritePreview } from '../sdk/index';
import { ScreenStack, type Screen } from '../ui/screens';
import { createModManager } from './mods';
import { addAppStrings, appText, type AppText } from './strings';

const TITLE = 'core:title' as Id;
const MAIN_MENU = 'core:main_menu' as Id;
/** Consecutive failing frames after which the screen on top is removed. */
const MAX_SCREEN_FAILURES = 3;
const SAVE_ERROR = 'app:save_error' as Id;
/** Seconds a notice is shown: alone, and while others wait behind it. */
export const NOTICE_TIMES = Object.freeze({ alone: 6, queued: 2.5 });
/** Most notices waiting; beyond it the oldest waiting one is dropped (it stays in the log). */
const NOTICE_QUEUE = 16;
const ELLIPSIS = 0x2026;
const NOTICE_FG = 0xffcc33;
const NOTICE_BG = 0x202020;
const SPACE = 32;
/**
 * Most simulation ticks one rendered frame runs (catch-up steps × speed), so a slow frame at a high speed cannot
 * spiral into ever longer frames; the backlog beyond it is dropped.
 */
export const MAX_TICKS_PER_FRAME = 15;

/** How many of the latest notices `NoticeLine.log` keeps. */
const NOTICE_LOG = 50;

const sameText = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Messages on the grid's bottom row, one at a time: each is shown in turn (`NOTICE_TIMES.alone` seconds, or
 * `NOTICE_TIMES.queued` while others wait), so several sent at once are all read. A notice already shown or waiting is
 * not queued again (one shown again stays longer). Text past the row ends in an ellipsis. Drawing does not allocate.
 */
export class NoticeLine {
  private cps: number[] | null = null;
  private shown = 0;
  private readonly waiting: number[][] = [];
  /** The latest notices sent, oldest first (for automated checks). */
  readonly log: string[] = [];

  show(text: string): void {
    this.log.push(text);
    if (this.log.length > NOTICE_LOG) this.log.shift();
    const cps = [...` ${text}`].map((ch) => ch.codePointAt(0)!);
    if (this.cps === null) {
      this.cps = cps;
      this.shown = 0;
    } else if (sameText(this.cps, cps)) this.shown = 0;
    else if (!this.waiting.some((w) => sameText(w, cps))) {
      this.waiting.push(cps);
      if (this.waiting.length > NOTICE_QUEUE) this.waiting.shift();
    }
  }

  /** The message shown now, or '' (for automated checks). */
  current(): string {
    return this.cps === null ? '' : String.fromCodePoint(...this.cps).trim();
  }

  /** How many notices wait behind the one shown. */
  pending(): number {
    return this.waiting.length;
  }

  draw(g: GridBuffer, dt: number): void {
    if (this.cps === null) return;
    this.shown += dt;
    if (this.shown > (this.waiting.length > 0 ? NOTICE_TIMES.queued : NOTICE_TIMES.alone)) {
      this.cps = this.waiting.shift() ?? null;
      this.shown = 0;
      if (this.cps === null) return;
    }
    const cps = this.cps;
    const y = g.rows - 1;
    const last = g.cols - 1;
    for (let x = 0; x < g.cols; x++) g.set(x, y, x === last && cps.length > g.cols ? ELLIPSIS : (cps[x] ?? SPACE), NOTICE_FG, NOTICE_BG);
  }
}

/** Requests a save; `idle()` resolves once no write is in flight or queued. */
export type SaveRequest = (() => void) & { idle(): Promise<void> };

/**
 * Writes the account on request, as written with the `loaded` mods (read at each write): at most one write
 * in flight; requests meanwhile coalesce into one more.
 */
export function saveQueue(kv: KV | null, account: AccountSave, loaded: readonly ModVersion[], onError: (err: unknown) => void): SaveRequest {
  let writing = false;
  let again = false;
  let waiters: (() => void)[] = [];
  const request = (): void => {
    if (kv === null) return;
    if (writing) {
      again = true;
      return;
    }
    writing = true;
    saveAccount(kv, account, loaded)
      .catch(onError)
      .finally(() => {
        writing = false;
        if (again) {
          again = false;
          request();
        } else {
          const done = waiters;
          waiters = [];
          for (const w of done) w();
        }
      });
  };
  return Object.assign(request, {
    idle: (): Promise<void> => (writing ? new Promise<void>((resolve) => waiters.push(resolve)) : Promise.resolve()),
  });
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Core's settings under which no choice screen goes on by itself (`?debug&countdowns=0`). */
export const NO_COUNTDOWNS = Object.freeze({ core: Object.freeze({ fork: Object.freeze({ seconds: 0 }), death: Object.freeze({ retrySeconds: 0 }) }) });

export interface GameOptions {
  /** Values mods' config getters read over the stored ones; nothing of them is stored (`ModHost.configOverrides`). */
  configOverrides?: ModHost['configOverrides'];
  input: InputMap;
  /** null: storage is unavailable, nothing is saved. */
  kv: KV | null;
  /** The stored account, or the SaveError it could not be read with (the stored value is left as is). */
  account: AccountSave | SaveError;
  seed: number;
  /** Installed mods' store; absent or null: mods cannot be installed or removed. */
  store?: ModStore | null;
  /** Installed mods, read and imported (`prepareInstalled`); loaded after the built-in ones. */
  installed?: InstalledMods;
  /** Reloads the page (the Mods screen's Apply). Default: nothing. */
  reload?: () => void;
  /** The player's files (slot export/import); absent: not available. */
  files?: HostFiles;
  /** Touch and the touch strip (`api.ui.touchStrip`, `api.ui.touch`); absent: no touch. */
  touch?: HostTouch;
  /**
   * `?nomods`: installed mods are listed (so they can be removed or disabled) but none is loaded; give
   * `installed` prepared without an account, so no script was imported. The account is not changed.
   */
  noMods?: boolean;
  /**
   * Debug only (`?debug&turbo=N`): each frame runs the simulation's time N times over (N × the 1/60 s steps, and N ×
   * `MAX_TICKS_PER_FRAME` at most), so automated checks get through a delve faster. The ticks and their order are
   * the same; only how many a rendered frame runs changes. Default 1.
   */
  turbo?: number;
}

export interface Game {
  readonly sim: Simulation;
  readonly grid: GridBuffer;
  readonly host: ModHost;
  frame(dt: number): void;
  notice(text: string): void;
  /** The app's text in the player's language. */
  text: AppText;
  /** A zip dropped on the game: opens core's install dialog, or a notice saying why it cannot be installed. */
  offerInstall(bytes: Uint8Array, file: string): void;
  /** A `.sprite` file dropped on the game: shown in the Bestiary (`SPRITE_PREVIEW_SCREEN`), never installed or kept. */
  previewSprite(text: string, file: string): void;
  /**
   * The window is taller than wide (`true`) or not: sends `host:orientation` `{ portrait }` when that changes (the
   * game starts as not portrait).
   */
  setPortrait(portrait: boolean): void;
  /** For automated checks: the top screen and the notice shown. */
  screen(): string;
  noticeText(): string;
  /** Every notice shown lately, oldest first (`NoticeLine.log`). */
  noticeLog(): readonly string[];
}

/** The screen shown when the stored save cannot be read: one option, which backs it up and starts fresh. */
function saveErrorScreen(text: AppText, reason: string, startFresh: () => Promise<void>): Screen {
  const lines = [text('save_error.title'), '', text('save_error.reason', { reason }).slice(0, 70), '', text('save_error.unchanged')];
  const option = text('save_error.option', { key: `${ACCOUNT_KEY}.corrupt.<timestamp>` });
  const busyText = text('save_error.busy');
  const hint = text('save_error.hint');
  let busy = false;
  return {
    id: SAVE_ERROR,
    update(ctx) {
      ctx.input.consumeText();
      if (busy || !ctx.input.pressed('confirm')) return;
      busy = true;
      startFresh().finally(() => {
        busy = false;
      });
    },
    draw(_ctx, g) {
      box(g, 2, 6, g.cols - 4, 14, undefined, 0xd06060);
      for (let i = 0; i < lines.length; i++) g.text(5, 8 + i, lines[i]!, 0xe0e0e0);
      g.text(5, 15, option, 0xf2c94c);
      g.text(5, 17, busy ? busyText : hint, 0x808080);
    },
  };
}

export function createGame(opts: GameOptions): Game {
  const { input, kv } = opts;
  const corrupt = opts.account instanceof SaveError ? opts.account : null;
  const account = corrupt === null ? (opts.account as AccountSave) : newAccount();
  const sim = new Simulation({ seed: opts.seed });
  const host = createModHost(account, input);
  if (opts.configOverrides !== undefined) host.configOverrides = opts.configOverrides;
  addAppStrings(host.i18n);
  const text = appText(host.i18n);
  if (opts.files !== undefined) host.files = opts.files;
  if (opts.touch !== undefined) host.touch = opts.touch;
  applySavedBindings(host);
  const stack = new ScreenStack(host.screens, { input, services: {} });
  host.stack = stack;
  const notices = new NoticeLine();
  const notice = (line: string): void => notices.show(line);
  const requestSave = saveQueue(kv, account, host.mods, (err) => {
    console.error('[app] saving failed:', err);
    notice(text('save_failed', { why: message(err) }));
  });
  if (kv === null) notice(text('no_storage'));
  const installed = opts.installed ?? { mods: [], withScript: new Set<string>() };
  // Which mods the player had disabled cannot be read, so every installed mod starts disabled (fail closed).
  if (corrupt !== null) account.mods.disabled = [...new Set(installed.mods.map((m) => m.manifest.id))].sort();
  const mods = createModManager({
    sim,
    host,
    account,
    store: opts.store ?? null,
    builtIn: [coreMod],
    installed,
    requestSave,
    saved: requestSave.idle,
    notice,
    reload: opts.reload ?? (() => {}),
  });
  host.manager = mods;
  // A system of a third-party mod that throws is removed and unloads its mod; a built-in one is kept (core ends its
  // delve as closed when one of its delve systems throws).
  sim.onSystemError = (s, err) => mods.systemFailed(s.owner, s.id, err);
  sim.entities.onListenerError = (owner, err) => mods.destroyListenerFailed(owner, err);
  // An event listener that throws: its third-party mod is unloaded (once); a built-in one is shown once.
  sim.events.onError = (owner, err, type) => mods.listenerFailed(owner, err, type);
  sim.events.on(
    MOD_FAILED_EVENT,
    (p) => {
      const { mod, reason } = (p ?? {}) as Partial<ModFailedEvent>;
      if (typeof mod === 'string' && typeof reason === 'string') mods.modFailed(mod, reason);
    },
    'app',
  );

  sim.events.on('host:save_requested', requestSave, 'app');
  sim.events.on(
    'host:notice',
    (p) => {
      const text = (p as { text?: unknown } | undefined)?.text;
      if (typeof text === 'string') notice(text);
    },
    'app',
  );

  const start = (): void => {
    const result = loadMods(sim, host, opts.noMods === true ? [coreMod] : [coreMod, ...installed.mods], account);
    mods.booted(result);
    for (const f of result.failed) console.error(`[app] mod "${f.id}" failed: ${f.reason}`);
    for (const d of result.dataErrors) console.error(`[app] mod "${d.mod}" ${d.file}: ${d.message}`);
    const fitted = reconcileAccount(account, host.mods, sim.registries);
    for (const w of fitted.warnings) console.warn(`[app] save: ${w}`);
    // Each its own notice: the notice line shows them in turn.
    if (fitted.missingMods.length > 0) notice(text('not_loaded', { mods: fitted.missingMods.join(', ') }));
    else if (fitted.warnings.length > 0) notice(fitted.warnings[0]!);
    if (result.failed.length > 0) notice(text('mods_failed', { n: result.failed.length }));
    if (corrupt !== null && account.mods.disabled.length > 0) notice(text('mods_disabled'));
    if (opts.noMods === true && installed.mods.length > 0) notice(text('mods_off'));
    if (stack.top() === undefined) stack.push(TITLE);
    else stack.replace(TITLE);
  };

  if (corrupt === null) start();
  else {
    console.error('[app] the stored account could not be read:', corrupt);
    host.screens.add(
      SAVE_ERROR,
      saveErrorScreen(text, corrupt.message, async () => {
        if (kv !== null) {
          try {
            await kv.set(`${ACCOUNT_KEY}.corrupt.${Date.now()}`, await kv.get(ACCOUNT_KEY));
            await saveAccount(kv, account, host.mods);
          } catch (err) {
            console.error('[app] backing up the unreadable save failed:', err);
            notice(text('backup_failed', { why: message(err) }));
            return;
          }
        }
        start();
      }),
      'app',
    );
    stack.push(SAVE_ERROR);
  }

  const turbo = opts.turbo ?? 1;
  const maxTicks = MAX_TICKS_PER_FRAME * turbo;
  /** Ticks run in the frame in progress (bounded by `MAX_TICKS_PER_FRAME`, times the turbo). */
  let frameTicks = 0;
  const loop = new FixedLoop(() => {
    // The speed is read before every tick: a system that stops the simulation stops the rest of the frame.
    for (let k = 0; k < host.speed && frameTicks < maxTicks; k++) {
      sim.tick();
      input.endTick();
      frameTicks++;
    }
  });

  /** The screen that failed on the last frame(s) and how many frames in a row. */
  let failedTop: string | undefined;
  let failures = 0;
  const failed = (top: string | undefined, err: unknown): void => {
    if (top !== failedTop || failures === 0) console.error(`[app] screen "${top}" failed:`, err);
    failures = top === failedTop ? failures + 1 : 1;
    failedTop = top;
    notice(text('screen_error', { screen: top ?? text('the_game'), why: message(err) }));
    if (failures < MAX_SCREEN_FAILURES || stack.top() !== top) return;
    failures = 0;
    try {
      if (stack.depth() > 1) stack.pop();
      else stack.replace(MAIN_MENU);
    } catch (e) {
      console.error(`[app] removing the failing screen "${top}" failed:`, e);
    }
  };

  let portraitNow = false;

  return {
    sim,
    grid: sim.grid,
    host,
    frame(dt) {
      const top = stack.top();
      let error: { err: unknown } | null = null;
      frameTicks = 0;
      try {
        stack.update(dt);
        for (let k = 0; k < turbo; k++) loop.advance(dt);
      } catch (err) {
        error = { err };
      } finally {
        // While stopped, presses must not reach a later tick (also when a screen threw).
        if (host.speed === 0) input.endTick();
      }
      input.endFrame();
      try {
        stack.draw(sim.grid);
      } catch (err) {
        error ??= { err };
      }
      if (error !== null) failed(top, error.err);
      else failures = 0;
      notices.draw(sim.grid, dt);
    },
    notice,
    text,
    offerInstall: (bytes, file) => mods.offer(bytes, file),
    previewSprite(spriteText, file) {
      const params: SpritePreview = { preview: { file, text: spriteText } };
      try {
        // A second drop replaces the preview open on top instead of stacking another.
        if (stack.top() === SPRITE_PREVIEW_SCREEN) stack.replace(SPRITE_PREVIEW_SCREEN, params);
        else stack.push(SPRITE_PREVIEW_SCREEN, params);
      } catch (err) {
        notice(text('screen_error', { screen: SPRITE_PREVIEW_SCREEN, why: message(err) }));
      }
    },
    setPortrait(portrait) {
      if (portrait === portraitNow) return;
      portraitNow = portrait;
      sim.events.emit('host:orientation', { portrait });
    },
    screen: () => stack.top() ?? '',
    noticeText: () => notices.current(),
    noticeLog: () => notices.log,
  };
}
