/**
 * Boot: storage and the account, installed mods (read and their scripts imported), the renderer on the page
 * canvas, input, then the game from core's title (`game.ts`); a zip dropped on the page offers to install it, a `.sprite`
 * file is previewed in the Bestiary. `?nomods` lists installed mods without loading any (no script is imported). Dev paths:
 * `?uidemo` shows the widgets, `?pattern` draws the renderer test pattern; with `?debug`, `?delve=<dungeon>&depth=N&seed=S`
 * (and `class=<id>`, default `core:warden`; `level=N`, default 1; `gold=N`, default 0; `companion=<id>`, sworn to none) starts a delve at once for a
 * throwaway character that is never saved, with the installed mods the player has enabled (a deep depth with `level` reaches a boss:
 * `?debug&delve=core:crypt&depth=5&level=8`), in the language `lang=<locale>` when given; `seed=S` alone fixes the game's
 * seed, and `turbo=N` (1..16) runs N times the simulation time each frame (the same ticks, sooner). With `?debug`,
 * `countdowns=0` keeps every choice screen waiting for a key (core's countdown settings, overridden for this page and
 * never stored). Outside production builds, or with `?debug`, `window.__openascii` exposes read-only state (backend, screen,
 * ticks, grid text, event counts, cell centres) for the end-to-end tests.
 */

import './zodConfig';
import { z } from 'zod';
import { GridBuffer } from '../engine/grid';
import { DEFAULT_BINDINGS, InputMap } from '../engine/input';
import { prepareInstalled, type InstalledMods } from '../engine/mods/loader';
import { importScript, openModStore } from '../engine/mods/store';
import { parseId } from '../engine/ids';
import { Registry } from '../engine/registry';
import { SaveError } from '../engine/save/codec';
import { loadAccount, openKV, type KV } from '../engine/save/idb';
import { createSlot, newAccount, type AccountSave } from '../engine/save/schema';
import { DISPLAY_SETTINGS, DisplaySettingsDef, DisplaySettingsSchema, encode, storedDisplaySettings, type Id, type TouchButton } from '../sdk/index';
import { devHero } from '../mods/core/index';
import { pickBackend, type BackendPref } from '../render/backend';
import { isPortrait, stripPlace } from '../render/fit';
import { FONT_FAMILY, GridRenderer, probeBackendCaps, type GridLayout } from '../render/gridRenderer';
import { ScreenStack, type Screen } from '../ui/screens';
import { MenuList, bar, box } from '../ui/widgets';
import { setupDropInstall } from './dropInstall';
import { browserFiles } from './files';
import { NO_COUNTDOWNS, createGame, type Game } from './game';
import { rendererNoticeRoute } from './rendererNotice';
import { letterboxSide, setupTouch } from './touch';
import { createTouchStrip, type TouchStrip } from './touchStrip';

/** Read-only view of the running game for automated checks (`window.__openascii`); not in production builds unless `?debug`. */
export interface DebugHook {
  readonly backend: string | null;
  readonly notice?: string;
  /** Id of the screen on top of the stack ('' when there is none). */
  screen(): string;
  /** Simulation ticks so far. */
  tick(): number;
  /** The notice line's text ('' when none is shown). */
  noticeLine(): string;
  /** Every notice sent lately, oldest first (the notice line shows them in turn). */
  notices(): string[];
  /** The grid's glyphs as text, one line per row, as last drawn. */
  text(): string;
  /** Where the grid is drawn in the canvas (device pixels); absent when nothing is drawn. */
  layout?(): GridLayout;
  /** How many simulation events named `name` were sent since the game was created (every event is counted from then, so one sent at boot, a dev delve's start, is too). */
  eventCount?(name: string): number;
  /** The centre of grid cell (`col`, `row`) on the page (client CSS pixels, as a pointer event gives them); null off the grid or while the canvas has no size. */
  cellCenter?(col: number, row: number): { x: number; y: number } | null;
}

declare global {
  interface Window {
    __openascii?: DebugHook;
  }
}

/** The grid's glyphs as lines of text. */
function gridText(g: GridBuffer): string {
  const rows: string[] = [];
  for (let y = 0; y < g.rows; y++) rows.push(String.fromCodePoint(...g.glyph.subarray(y * g.cols, (y + 1) * g.cols)));
  return rows.join('\n');
}

const params = new URLSearchParams(location.search);

/** `?backend=` wins; otherwise the stored Display setting (a corrupt or missing one means auto). */
function backendPref(account: AccountSave | null): BackendPref {
  const v = params.get('backend');
  if (v === 'webgpu' || v === 'webgl2') return v;
  return account === null ? 'auto' : storedDisplaySettings(account).backend;
}

/** The storage and the stored account; a store that cannot be opened (or read) means nothing is saved. */
/** `?delve`: the class of the throwaway character, its name, the delve's depth when none is given, and its levels. */
const DEV_DELVE = Object.freeze({ classId: 'core:warden', name: 'Tester', depth: 1, maxLevel: 99 });
/** `?debug&turbo=N`: the most simulation time a frame may run over (see `GameOptions.turbo`). */
const MAX_TURBO = 16;

/**
 * `?debug&delve=…`: an account that is never stored, with one character of `?class=` (default a Warden), active, and
 * the mod choices (order, disabled) of the stored account when it can be read.
 */
function devDelveAccount(stored: AccountSave | SaveError): AccountSave {
  const account = newAccount();
  if (!(stored instanceof SaveError)) account.mods = structuredClone(stored.mods);
  createSlot(account, 0, DEV_DELVE.name, (params.get('class') ?? DEV_DELVE.classId) as Id);
  const level = Math.min(DEV_DELVE.maxLevel, Math.max(1, intParam('level', 1)));
  const gold = intParam('gold', 0);
  // `?companion=<id>`: the hero is sworn to it (an id that is not `namespace:name` is ignored).
  const companion = parseId(params.get('companion') ?? '') ? (params.get('companion') as Id) : null;
  // Always stored: a hero not played yet would be a new one, without the speeds and auto-use a dev hero owns.
  account.slots[0]!.hero = devHero(level, gold, companion);
  // A `?lang=` that is not a locale is ignored (the default language), never a failed boot.
  const settings = DisplaySettingsSchema.safeParse({ language: params.get('lang') ?? undefined });
  if (params.has('lang') && settings.success) account.settings[DISPLAY_SETTINGS] = encode(DisplaySettingsDef, settings.data);
  return account;
}

async function openStorage(): Promise<{ kv: KV | null; account: AccountSave | SaveError }> {
  let kv: KV;
  try {
    kv = await openKV();
  } catch (err) {
    console.error('[app] storage is unavailable:', err);
    return { kv: null, account: newAccount() };
  }
  try {
    return { kv, account: await loadAccount(kv) };
  } catch (err) {
    if (err instanceof SaveError) return { kv, account: err };
    console.error('[app] the account could not be loaded:', err);
    return { kv: null, account: newAccount() };
  }
}

/** Manual-check pattern: all printable ASCII plus a few non-ASCII glyphs, in several colours. */
function drawTestPattern(grid: GridBuffer): void {
  for (let c = 0; c < grid.cols; c++) {
    grid.set(c, 0, '-', 0x606060);
    grid.set(c, grid.rows - 1, '-', 0x606060);
  }
  for (let r = 0; r < grid.rows; r++) {
    grid.set(0, r, '|', 0x606060);
    grid.set(grid.cols - 1, r, '|', 0x606060);
  }
  grid.text(2, 1, 'OpenASCII renderer test pattern', 0xffffff);
  let x = 2;
  let y = 3;
  for (let cp = 32; cp <= 126; cp++) {
    grid.set(x, y, cp, 0xc0c0c0);
    if (++x > 65) {
      x = 2;
      y++;
    }
  }
  grid.text(2, 6, '█░▒▓♣✦', 0xffcc33);
  grid.text(10, 6, '█░▒▓♣✦', 0x33ccff, 0x202040);
  grid.text(18, 6, '┌──┐ ← ↑ → ↓ ★', 0xc0c0c0);
  grid.text(18, 7, '│  │ ▀▄▌▐▖▗▘▙▚▛▜▝▞▟', 0xc0c0c0);
  grid.text(18, 8, '└──┘ ▁▂▃▄▅▆▇ ▏▎▍▌▋▊▉', 0xc0c0c0);
  grid.text(2, 12, '████████████', 0x40ff40);
  for (let r = 13; r < 18; r++) grid.text(2, r, '█', 0xff4040);
  const colours = [0xff4040, 0x40ff40, 0x4040ff, 0xffff40, 0xff40ff, 0x40ffff, 0xffffff, 0x808080];
  for (let i = 0; i < colours.length; i++) {
    grid.text(2 + i * 9, 20, `colour ${i}`, colours[i]);
    grid.text(2 + i * 9, 21, ` bg ${i}   `, 0x000000, colours[i]);
  }
}

/** `?uidemo`: a titled box, a three-item menu (one disabled) and a bar, to eyeball the widgets. */
function createDemoScreen(): Screen {
  const menu = new MenuList([
    { label: 'Start', id: 'start' },
    { label: 'Characters (soon)', id: 'chars', disabled: true },
    { label: 'Settings', id: 'settings' },
  ]);
  return {
    id: 'demo:ui',
    update(ctx) {
      if (ctx.input.pressed('down')) menu.move(1);
      if (ctx.input.pressed('up')) menu.move(-1);
    },
    draw(_ctx, g) {
      box(g, 4, 2, 40, 12, 'UI demo');
      menu.draw(g, 7, 4, 34);
      g.text(7, 9, 'Health', 0xc0c0c0);
      bar(g, 14, 9, 26, 0.6, 0xff4040);
      g.text(7, 11, `selected: ${menu.selected()}`, 0x808080);
    },
  };
}

const intParam = (name: string, fallback: number): number => {
  const v = Number.parseInt(params.get(name) ?? '', 10);
  return Number.isFinite(v) ? v : fallback;
};

/** Keys go to the input map by code, and typed characters to its text channel (Enter as '\n', Backspace as '\b'). */
function setupInput(input: InputMap): void {
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!/^F\d+$/.test(e.code)) e.preventDefault();
    input.keyDown(e.code);
    if (e.key === 'Enter') {
      if (!e.repeat) input.textInput('\n');
    } else if (e.key === 'Backspace') input.textInput('\b');
    else if ([...e.key].length === 1) input.textInput(e.key);
  });
  window.addEventListener('keyup', (e) => input.keyUp(e.code));
  window.addEventListener('blur', () => input.releaseAll());
}

function showMessage(text: string): void {
  const p = document.createElement('p');
  p.textContent = text;
  p.style.cssText = 'color:#ccc;font:16px monospace;padding:1em;margin:0';
  document.body.replaceChildren(p);
}

function showNotice(text: string): void {
  const div = document.createElement('div');
  div.textContent = text;
  div.style.cssText =
    'position:fixed;left:0;right:0;bottom:0;color:#ffcc33;background:#000c;font:14px monospace;padding:4px 8px';
  document.body.append(div);
  setTimeout(() => div.remove(), 6000);
}

/** The room the touch strip takes from the canvas's bottom edge when no letterbox has any: a share of the window's height, at least `minPx` CSS px. */
const STRIP_RESERVE = Object.freeze({ share: 0.14, minPx: 48 });

/**
 * The touch strip's buttons on every screen that sets none of its own: back first, confirm last (under the thumb in
 * a column), the arrows between them.
 */
function menuButtons(back: string, ok: string): TouchButton[] {
  return [
    { action: 'back', label: back },
    { action: 'up', label: '▲' },
    { action: 'left', label: '◀' },
    { action: 'right', label: '▶' },
    { action: 'down', label: '▼' },
    { action: 'confirm', label: ok },
  ];
}

/** The notice over the canvas while the window is portrait (`#portrait-notice`, styled in `index.html`); hidden at first. */
function createPortraitNotice(): HTMLDivElement {
  const div = document.createElement('div');
  div.id = 'portrait-notice';
  div.setAttribute('role', 'status');
  document.body.append(div);
  return div;
}

/**
 * Calls `onChange` whenever the device pixel ratio changes (a window moved to another screen, browser zoom): a
 * `(resolution: <dpr>dppx)` query stops matching then, and is re-armed with the new ratio.
 */
function watchPixelRatio(onChange: () => void): void {
  const arm = (): void => {
    const query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    query.addEventListener(
      'change',
      () => {
        onChange();
        arm();
      },
      { once: true },
    );
  };
  arm();
}

async function boot(): Promise<void> {
  const debug = import.meta.env.MODE !== 'production' || params.has('debug');
  const canvas = document.getElementById('game');
  if (!(canvas instanceof HTMLCanvasElement)) throw new Error('#game canvas is missing');

  const standalone = params.has('pattern') || params.has('uidemo');
  const devDelve = debug ? params.get('delve') : null;
  const stored = standalone ? null : await openStorage();
  // `?delve`: a throwaway account, never stored, but with the installed mods the stored account has enabled (so a
  // modder can go straight into their mod's dungeon); the mods' store is read, never written from there.
  const storage = stored === null || devDelve === null ? stored : { kv: null, account: devDelveAccount(stored.account) };
  const pref = backendPref(storage === null || storage.account instanceof SaveError ? null : storage.account);
  const choice = pickBackend(pref, await probeBackendCaps());
  if (choice.backend === null) {
    if (debug)
      window.__openascii = {
        backend: null,
        ...(choice.notice !== undefined ? { notice: choice.notice } : {}),
        screen: () => '',
        tick: () => 0,
        noticeLine: () => '',
        notices: () => [],
        text: () => '',
      };
    showMessage(`OpenASCII cannot start: ${choice.notice ?? 'no graphics backend.'}`);
    return;
  }

  const input = new InputMap(DEFAULT_BINDINGS);
  setupInput(input);
  // The delve's on-screen buttons; placed, and touch wired to the canvas, once the renderer is up.
  const strip: TouchStrip | null = storage === null ? null : createTouchStrip(document, input, FONT_FAMILY);
  const store = stored?.kv ? openModStore(stored.kv) : null;
  // An unreadable account imports no script: which mods the player disabled is unknown (fail closed). `?nomods`
  // takes the same path on purpose, so a mod whose script hangs or breaks the page can still be removed.
  const noMods = params.has('nomods');
  const installed: InstalledMods | undefined =
    store === null || storage === null
      ? undefined
      : await prepareInstalled(store, storage.account instanceof SaveError || noMods ? null : storage.account, importScript);
  const game: Game | null =
    storage === null
      ? null
      : createGame({
          input,
          kv: storage.kv,
          account: storage.account,
          seed: debug ? intParam('seed', Date.now() >>> 0) : Date.now() >>> 0,
          store: devDelve === null ? store : null,
          ...(installed !== undefined ? { installed } : {}),
          reload: () => location.reload(),
          files: browserFiles(document),
          noMods,
          ...(debug && params.get('countdowns') === '0' ? { configOverrides: NO_COUNTDOWNS } : {}),
          turbo: debug ? Math.min(MAX_TURBO, Math.max(1, intParam('turbo', 1))) : 1,
          ...(strip !== null ? { touch: strip } : {}),
        });
  // `?debug`: every simulation event is counted from here on (`eventCount`), a dev delve's start included.
  const eventCounts = new Map<string, number>();
  if (debug && game !== null) game.sim.events.onEmit = (type) => eventCounts.set(type, (eventCounts.get(type) ?? 0) + 1);
  if (game !== null && devDelve !== null) {
    game.host.stack?.push('core:hub' as Id);
    const seed = intParam('seed', NaN);
    game.sim.events.emit('core:start_delve', {
      dungeon: devDelve,
      depth: intParam('depth', DEV_DELVE.depth),
      ...(Number.isFinite(seed) ? { seed: seed >>> 0 } : {}),
    });
  }
  if (game !== null)
    setupDropInstall(
      window,
      { onZip: (bytes, file) => game.offerInstall(bytes, file), onSprite: (text, file) => game.previewSprite(text, file), onRefused: (text) => game.notice(text) },
      game.text,
    );
  const grid = game ? game.grid : new GridBuffer();
  if (params.has('pattern')) drawTestPattern(grid);
  const renderer = await GridRenderer.create(canvas, grid, pref);
  if (renderer.notice) {
    if (game) game.notice(renderer.notice);
    else showNotice(renderer.notice);
  }

  if (debug) {
    window.__openascii = {
      get backend() {
        return renderer.backend;
      },
      get notice() {
        return renderer.notice;
      },
      screen: () => game?.screen() ?? '',
      tick: () => game?.sim.tickCount ?? 0,
      noticeLine: () => game?.noticeText() ?? '',
      notices: () => [...(game?.noticeLog() ?? [])],
      text: () => gridText(grid),
      layout: () => renderer.layout(),
      eventCount: (name) => eventCounts.get(name) ?? 0,
      cellCenter(col, row) {
        if (!Number.isInteger(col) || !Number.isInteger(row) || col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) return null;
        const l = renderer.layout();
        const rect = (document.getElementById('game') ?? canvas).getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || l.viewW <= 0 || l.viewH <= 0) return null;
        const px = l.fit.offX + (col + 0.5) * l.cellW * l.fit.scale;
        const py = l.fit.offY + (row + 0.5) * l.cellH * l.fit.scale;
        return { x: rect.left + (px * rect.width) / l.viewW, y: rect.top + (py * rect.height) / l.viewH };
      },
    };
  }

  const screens = new Registry<Screen>('screen', z.custom<Screen>());
  const stack = new ScreenStack(screens, { input, services: {} });
  if (params.has('uidemo')) {
    screens.add('demo:ui', createDemoScreen(), 'app');
    stack.push('demo:ui');
  }

  // The grid is re-fitted whenever the window, the visible viewport (mobile toolbars, pinch) or the pixel ratio
  // changes; a portrait window shows the notice over the canvas (the game keeps running; core pauses a delve).
  const portraitNotice = game === null ? null : createPortraitNotice();
  const refit = (): void => {
    const el = (document.getElementById('game') as HTMLElement | null) ?? canvas;
    el.style.height = '';
    renderer.resize();
    if (game === null || portraitNotice === null) return;
    if (strip !== null) {
      let l = renderer.layout();
      let place = stripPlace(l.fit, l.viewW, l.viewH, grid.cols, grid.rows, l.cellW, l.cellH);
      // No letterbox has room for the strip (a window of the grid's shape): once the player plays by touch, the
      // canvas gives up its bottom edge to it, so the buttons are there on every screen.
      if (place.where === 'grid' && strip.active() && !isPortrait(window.innerWidth, window.innerHeight)) {
        const reserve = Math.max(STRIP_RESERVE.minPx, Math.round(window.innerHeight * STRIP_RESERVE.share));
        el.style.height = `${Math.max(1, window.innerHeight - reserve)}px`;
        renderer.resize();
        l = renderer.layout();
        const cssH = Math.max(1, el.getBoundingClientRect().height);
        place = { where: 'bottom', x: 0, y: l.viewH, w: l.viewW, h: (reserve * l.viewH) / cssH };
      }
      const rect = el.getBoundingClientRect();
      strip.place(place, {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        viewW: l.viewW,
        viewH: l.viewH,
      });
    }
    const portrait = isPortrait(window.innerWidth, window.innerHeight);
    if (portrait) portraitNotice.textContent = game.text('portrait');
    portraitNotice.classList.toggle('shown', portrait);
    game.setPortrait(portrait);
  };
  if (game !== null && strip !== null)
    setupTouch(document, input, {
      canvas: () => document.getElementById('game'),
      cellAt: (x, y) => renderer.cellAt(x, y),
      sideAt(x, y) {
        const l = renderer.layout();
        const rect = (document.getElementById('game') ?? canvas).getBoundingClientRect();
        const px = ((x - rect.left) * l.viewW) / Math.max(1, rect.width);
        const py = ((y - rect.top) * l.viewH) / Math.max(1, rect.height);
        return letterboxSide(l.fit, grid.cols, grid.rows, l.cellW, l.cellH, px, py);
      },
      onTouch() {
        const first = !strip.active();
        strip.touched();
        // The strip may need room made for it.
        if (first) refit();
      },
    });
  window.addEventListener('resize', refit);
  window.visualViewport?.addEventListener('resize', refit);
  watchPixelRatio(refit);
  refit();
  let last: number | null = null;
  let menuBack = '';
  let menuOk = '';
  let lastNotice = renderer.notice;
  /** The last frame error logged, so a failure repeated every frame is logged once. */
  let lastError = '';
  const frame = (now: number): void => {
    // Scheduled first, so one failing frame never stops the loop.
    requestAnimationFrame(frame);
    const dt = last === null ? 0 : (now - last) / 1000;
    last = now;
    try {
      if (game) {
        game.frame(dt);
        if (strip !== null) {
          // The menu's buttons follow the language.
          const back = game.text('touch.back');
          const ok = game.text('touch.ok');
          if (back !== menuBack || ok !== menuOk) {
            menuBack = back;
            menuOk = ok;
            strip.setMenu(menuButtons(back, ok));
          }
          strip.sync(game.host.stack?.top());
        }
      } else {
        stack.update(dt);
        input.endFrame();
        stack.draw(grid);
      }
      const route = rendererNoticeRoute(renderer, lastNotice, game?.text ?? null);
      lastNotice = renderer.notice;
      if (route?.to === 'page') showMessage(route.text);
      else if (route !== null && game) game.notice(route.text);
      renderer.draw();
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      if (text !== lastError) console.error('[app] frame failed:', err);
      lastError = text;
      if (game !== null) game.notice(game.text('error', { why: text }));
    }
  };
  requestAnimationFrame(frame);
}

boot().catch((err: unknown) => {
  console.error(err);
  showMessage(`OpenASCII failed to start: ${err instanceof Error ? err.message : String(err)}`);
});
