/**
 * Boot: storage and the account, installed mods (read and their scripts imported), the renderer on the page
 * canvas, input, then the game from core's title (`game.ts`); a zip dropped on the page offers to install it, a `.sprite`
 * file is previewed in the Bestiary. `?nomods` lists installed mods without loading any (no script is imported). Dev paths: `?run` starts a throwaway run directly, `?uidemo` shows the widgets, `?pattern`
 * draws the renderer test pattern. Outside production builds, or with `?debug`, `window.__openascii` exposes
 * read-only state (backend, screen, ticks, grid text) for the end-to-end tests.
 */

import { z } from 'zod';
import { GridBuffer } from '../engine/grid';
import { DEFAULT_BINDINGS, InputMap } from '../engine/input';
import { FixedLoop } from '../engine/loop';
import { loadMods, prepareInstalled, type InstalledMods } from '../engine/mods/loader';
import { importScript, openModStore } from '../engine/mods/store';
import { Registry } from '../engine/registry';
import { SaveError } from '../engine/save/codec';
import { loadAccount, openKV, type KV } from '../engine/save/idb';
import { newAccount, type AccountSave } from '../engine/save/schema';
import { Simulation } from '../engine/sim';
import { coreMod } from '../mods/core/index';
import { createModApi, storedDisplaySettings, createModHost, type Id } from '../sdk/index';
import { pickBackend, type BackendPref } from '../render/backend';
import { GridRenderer, probeBackendCaps } from '../render/gridRenderer';
import { ScreenStack, type Screen } from '../ui/screens';
import { MenuList, bar, box } from '../ui/widgets';
import { setupDropInstall } from './dropInstall';
import { browserFiles } from './files';
import { createGame, type Game } from './game';
import { rendererNoticeRoute } from './rendererNotice';

/** Read-only view of the running game for automated checks (`window.__openascii`); not in production builds unless `?debug`. */
export interface DebugHook {
  readonly backend: string | null;
  readonly notice?: string;
  /** Id of the screen on top of the stack ('' when there is none). */
  screen(): string;
  /** The run's stage ('' outside a run). */
  stage(): string;
  /** Simulation ticks so far. */
  tick(): number;
  /** The notice line's text ('' when none is shown). */
  noticeLine(): string;
  /** The grid's glyphs as text, one line per row, as last drawn. */
  text(): string;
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
    { label: 'Start run', id: 'start' },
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

/** `?debug&god`: the hero's damage and max hp are multiplied by this. */
const GOD_FACTOR = 1000;
/** `?debug&god`: dash ticks left, i.e. invulnerable for the whole run (until a dash restarts the timer). */
const GOD_DASH_TICKS = 1e9;

/**
 * `?run`: core loaded through the mod loader, a run started for the wanderer on core's `core:run`
 * screen. Each frame: the screen stack updates, the simulation ticks at a fixed rate unless the run is
 * paused (read from core's public `run` component: e.g. the level-up or pause screen is open), then the
 * stack draws. Debug only (`?debug`): `xp=<n>` grants starting xp, `biomeLength=<n>` shortens every
 * biome to n cells, `god` makes each run's hero invulnerable and very strong.
 */
function startDevRun(input: InputMap): { grid: GridBuffer; frame(dt: number): void; screen(): string; stage(): string; tick(): number } {
  const seed = intParam('seed', 1);
  const debug = params.has('debug');
  const account = newAccount();
  const sim = new Simulation({ seed });
  const host = createModHost(account, input);
  const stack = new ScreenStack(host.screens, { input, services: {} });
  host.stack = stack;
  const result = loadMods(sim, host, [coreMod], account);
  for (const f of result.failed) console.error(`mod "${f.id}" failed: ${f.reason}`);
  for (const d of result.dataErrors) console.error(`mod "${d.mod}" ${d.file}: ${d.message}`);
  const world = createModApi(sim, host, 'app').world;
  // The dev account is a throwaway (no slot is active, so core never asks); a stored account is saved by the menu boot.
  sim.events.on('host:save_requested', () => console.info('[app] save requested: the ?run dev account is not persisted'), 'app');
  const biomeLength = intParam('biomeLength', 0);
  if (debug && biomeLength > 0)
    for (const id of world.registries.ids('biomes')) {
      const biome = world.registries.get<{ length: number }>('biomes', id);
      if (biome !== undefined) biome.length = biomeLength;
    }
  if (debug && params.has('god')) {
    const heroes = world.entities.component<{ dashLeft: number }>('hero');
    const health = world.entities.component<{ hp: number }>('health');
    sim.events.on(
      'core:run_started',
      (payload) => {
        const hero = (payload as { hero: number }).hero;
        const stats = world.stats(hero);
        for (const stat of ['core:damage', 'core:max_hp'] as Id[]) stats.add({ stat, op: 'mul', value: GOD_FACTOR, source: 'debug:god' });
        health.get(hero)!.hp = stats.get('core:max_hp' as Id);
        heroes.get(hero)!.dashLeft = GOD_DASH_TICKS;
      },
      'app',
    );
  }
  stack.push('core:run' as Id);
  sim.events.emit('core:start_run', { classId: 'core:wanderer', seed, slot: 0 });
  const runQuery = world.entities.defineQuery('run');
  const runs = world.entities.component<{ xp: number; paused: number; stage: string }>('run');
  const xp = intParam('xp', 0);
  if (debug && xp > 0) {
    const runE = runQuery.ids[0];
    if (runE !== undefined) runs.get(runE)!.xp += xp;
  }
  const paused = (): boolean => {
    const runE = runQuery.ids[0];
    return runE !== undefined && runs.get(runE)!.paused > 0;
  };
  const loop = new FixedLoop(() => {
    if (!paused()) sim.tick();
    input.endTick();
  });
  return {
    grid: sim.grid,
    screen: () => stack.top() ?? '',
    tick: () => sim.tickCount,
    stage: () => {
      const runE = runQuery.ids[0];
      return runE === undefined ? '' : runs.get(runE)!.stage;
    },
    frame(dt) {
      stack.update(dt);
      loop.advance(dt);
      if (paused()) input.endTick();
      input.endFrame();
      stack.draw(sim.grid);
    },
  };
}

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

async function boot(): Promise<void> {
  const debug = import.meta.env.MODE !== 'production' || params.has('debug');
  const canvas = document.getElementById('game');
  if (!(canvas instanceof HTMLCanvasElement)) throw new Error('#game canvas is missing');

  const standalone = params.has('pattern') || params.has('uidemo');
  const devRun = params.has('run');
  const storage = standalone || devRun ? null : await openStorage();
  const pref = backendPref(storage === null || storage.account instanceof SaveError ? null : storage.account);
  const choice = pickBackend(pref, await probeBackendCaps());
  if (choice.backend === null) {
    if (debug)
      window.__openascii = {
        backend: null,
        ...(choice.notice !== undefined ? { notice: choice.notice } : {}),
        screen: () => '',
        stage: () => '',
        tick: () => 0,
        noticeLine: () => '',
        text: () => '',
      };
    showMessage(`OpenASCII cannot start: ${choice.notice ?? 'no graphics backend.'}`);
    return;
  }

  const input = new InputMap(DEFAULT_BINDINGS);
  setupInput(input);
  const run = devRun ? startDevRun(input) : null;
  const store = storage?.kv ? openModStore(storage.kv) : null;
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
          store,
          ...(installed !== undefined ? { installed } : {}),
          reload: () => location.reload(),
          files: browserFiles(document),
          noMods,
        });
  if (game !== null)
    setupDropInstall(
      window,
      { onZip: (bytes, file) => game.offerInstall(bytes, file), onSprite: (text, file) => game.previewSprite(text, file), onRefused: (text) => game.notice(text) },
      game.text,
    );
  const grid = run ? run.grid : game ? game.grid : new GridBuffer();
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
      screen: () => run?.screen() ?? game?.screen() ?? '',
      stage: () => run?.stage() ?? game?.stage() ?? '',
      tick: () => run?.tick() ?? game?.sim.tickCount ?? 0,
      noticeLine: () => game?.noticeText() ?? '',
      text: () => gridText(grid),
    };
  }

  const screens = new Registry<Screen>('screen', z.custom<Screen>());
  const stack = new ScreenStack(screens, { input, services: {} });
  if (params.has('uidemo')) {
    screens.add('demo:ui', createDemoScreen(), 'app');
    stack.push('demo:ui');
  }

  window.addEventListener('resize', () => renderer.resize());
  let last: number | null = null;
  let lastNotice = renderer.notice;
  /** The last frame error logged, so a failure repeated every frame is logged once. */
  let lastError = '';
  const frame = (now: number): void => {
    // Scheduled first, so one failing frame never stops the loop.
    requestAnimationFrame(frame);
    const dt = last === null ? 0 : (now - last) / 1000;
    last = now;
    try {
      if (run) run.frame(dt);
      else if (game) game.frame(dt);
      else {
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
