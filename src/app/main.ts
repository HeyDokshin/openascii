/** Minimal boot: a grid, a renderer on the page canvas, and a draw loop. */

import { z } from 'zod';
import { GridBuffer } from '../engine/grid';
import { DEFAULT_BINDINGS, InputMap } from '../engine/input';
import { FixedLoop } from '../engine/loop';
import { loadMods } from '../engine/mods/loader';
import { Registry } from '../engine/registry';
import { newAccount } from '../engine/save/schema';
import { Simulation } from '../engine/sim';
import { coreMod } from '../mods/core/index';
import { isRunPaused } from '../mods/core/run/context';
import { createModApi, createModHost, type Id } from '../sdk/index';
import { pickBackend, type BackendPref } from '../render/backend';
import { GridRenderer, probeBackendCaps } from '../render/gridRenderer';
import { ScreenStack, type Screen } from '../ui/screens';
import { MenuList, bar, box } from '../ui/widgets';

declare global {
  interface Window {
    __openascii?: { readonly backend: string | null; readonly notice?: string };
  }
}

const params = new URLSearchParams(location.search);

function backendPref(): BackendPref {
  const v = params.get('backend');
  return v === 'webgpu' || v === 'webgl2' ? v : 'auto';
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

/**
 * `?run`: core loaded through the mod loader, a run started for the wanderer on core's `core:run`
 * screen. Each frame: the screen stack updates, the simulation ticks at a fixed rate unless the run is
 * paused (e.g. the level-up screen is open), then the stack draws. `?debug&xp=<n>` grants starting xp.
 */
function startDevRun(input: InputMap): { grid: GridBuffer; frame(dt: number): void } {
  const seed = intParam('seed', 1);
  const account = newAccount();
  const sim = new Simulation({ seed });
  const host = createModHost(account, input);
  const stack = new ScreenStack(host.screens, { input, services: {} });
  host.stack = stack;
  const result = loadMods(sim, host, [coreMod], account);
  for (const f of result.failed) console.error(`mod "${f.id}" failed: ${f.reason}`);
  for (const d of result.dataErrors) console.error(`mod "${d.mod}" ${d.file}: ${d.message}`);
  const world = createModApi(sim, host, 'app').world;
  stack.push('core:run' as Id);
  sim.events.emit('core:start_run', { classId: 'core:wanderer', seed, slot: 0 });
  const xp = intParam('xp', 0);
  if (params.has('debug') && xp > 0) {
    const runE = world.entities.query('run')[0];
    if (runE !== undefined) world.entities.component<{ xp: number }>('run').get(runE)!.xp += xp;
  }
  const loop = new FixedLoop(() => {
    if (!isRunPaused(world)) sim.tick();
    input.endFrame();
  });
  return {
    grid: sim.grid,
    frame(dt) {
      stack.update(dt);
      loop.advance(dt);
      input.endFrame();
      stack.draw(sim.grid);
    },
  };
}

function setupInput(input: InputMap): void {
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (Object.values(DEFAULT_BINDINGS).some((codes) => codes.includes(e.code))) e.preventDefault();
    input.keyDown(e.code);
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
  const debug = import.meta.env.DEV || params.has('debug');
  const canvas = document.getElementById('game');
  if (!(canvas instanceof HTMLCanvasElement)) throw new Error('#game canvas is missing');

  const pref = backendPref();
  const choice = pickBackend(pref, await probeBackendCaps());
  if (choice.backend === null) {
    if (debug) window.__openascii = { backend: null, notice: choice.notice };
    showMessage(`OpenASCII cannot start: ${choice.notice ?? 'no graphics backend.'}`);
    return;
  }

  const input = new InputMap(DEFAULT_BINDINGS);
  setupInput(input);
  const run = params.has('run') ? startDevRun(input) : null;
  const grid = run ? run.grid : new GridBuffer();
  if (params.has('pattern')) drawTestPattern(grid);
  const renderer = await GridRenderer.create(canvas, grid, pref);
  if (renderer.notice) showNotice(renderer.notice);

  if (debug) {
    window.__openascii = {
      get backend() {
        return renderer.backend;
      },
      get notice() {
        return renderer.notice;
      },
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
  const frame = (now: number): void => {
    const dt = last === null ? 0 : (now - last) / 1000;
    last = now;
    if (run) run.frame(dt);
    else {
      stack.update(1 / 60);
      input.endFrame();
      stack.draw(grid);
    }
    renderer.draw();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot().catch((err: unknown) => {
  console.error(err);
  showMessage(`OpenASCII failed to start: ${err instanceof Error ? err.message : String(err)}`);
});
