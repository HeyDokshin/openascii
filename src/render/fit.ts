/**
 * Fitting the character grid into the canvas: the largest scale at which the whole grid fits, centred, with
 * letterboxing on the long side. An integer scale (crisp glyphs) is preferred while it keeps at least
 * `FIT.minIntegerShare` of the size the exact fit gives; below that the exact (fractional) fit is used. All values are in
 * device pixels. Pure: no DOM, no three.
 */

export const FIT = Object.freeze({ minIntegerShare: 0.85 });

/** The grid is drawn at `gridW * scale × gridH * scale` device px from (`offX`, `offY`). */
export interface GridFit {
  scale: number;
  offX: number;
  offY: number;
}

/** A size at least 1 (NaN, infinite, zero or negative sizes count as 1), so a fit is always finite and above 0. */
const atLeastOne = (v: number): number => (Number.isFinite(v) && v >= 1 ? v : 1);

export function fitGrid(viewW: number, viewH: number, gridW: number, gridH: number, minIntegerShare: number = FIT.minIntegerShare): GridFit {
  const w = atLeastOne(viewW);
  const h = atLeastOne(viewH);
  const gw = atLeastOne(gridW);
  const gh = atLeastOne(gridH);
  const fit = Math.min(w / gw, h / gh);
  const whole = Math.floor(fit);
  const scale = whole >= 1 && whole / fit >= minIntegerShare ? whole : fit;
  return { scale, offX: Math.floor((w - gw * scale) / 2), offY: Math.floor((h - gh * scale) / 2) };
}

/** The cell under device pixel (`px`, `py`) for a grid of `cols × rows` cells of `cellW × cellH` drawn at `fit`; null off the grid. */
export function cellAt(fit: GridFit, cellW: number, cellH: number, cols: number, rows: number, px: number, py: number): { col: number; row: number } | null {
  const col = Math.floor((px - fit.offX) / (cellW * fit.scale));
  const row = Math.floor((py - fit.offY) / (cellH * fit.scale));
  if (!(col >= 0 && col < cols && row >= 0 && row < rows)) return null;
  return { col, row };
}

/** A window taller than wide: the grid would be unreadably small, so the app asks to turn the device. */
export const isPortrait = (w: number, h: number): boolean => h > w;
