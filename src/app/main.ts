/** Minimal boot: a grid, a renderer on the page canvas, and a draw loop. */

import { GridBuffer } from '../engine/grid';
import { pickBackend, type BackendPref } from '../render/backend';
import { GridRenderer, probeBackendCaps } from '../render/gridRenderer';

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

  const grid = new GridBuffer();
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

  window.addEventListener('resize', () => renderer.resize());
  const frame = (): void => {
    renderer.draw();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot().catch((err: unknown) => {
  console.error(err);
  showMessage(`OpenASCII failed to start: ${err instanceof Error ? err.message : String(err)}`);
});
