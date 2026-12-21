import { describe, expect, it } from 'vitest';
import { FIT, cellAt, fitGrid, isPortrait } from '../../src/render/fit';

/** The 80×30 grid at cells of 10×20 device px. */
const COLS = 80;
const ROWS = 30;
const CELL_W = 10;
const CELL_H = 20;
const GRID_W = COLS * CELL_W;
const GRID_H = ROWS * CELL_H;

describe('fitGrid', () => {
  it('takes the integer scale when the window allows exactly it', () => {
    expect(fitGrid(1600, 1200, GRID_W, GRID_H)).toEqual({ scale: 2, offX: 0, offY: 0 });
  });

  it('keeps a fractional scale when the integer one would leave less than the set share of the fit', () => {
    expect(1 / 1.9).toBeLessThan(FIT.minIntegerShare);
    expect(fitGrid(1520, 1140, GRID_W, GRID_H).scale).toBeCloseTo(1.9, 10);
  });

  it('rounds down to an integer scale when it keeps the share', () => {
    expect(2 / 2.125).toBeGreaterThanOrEqual(FIT.minIntegerShare);
    const fit = fitGrid(1700, 1275, GRID_W, GRID_H);
    expect(fit.scale).toBe(2);
    // The integer scale leaves a border: the grid is centred in it.
    expect(fit).toEqual({ scale: 2, offX: 50, offY: 37 });
  });

  it('shrinks below 1 in a window smaller than the grid', () => {
    expect(fitGrid(640, 480, GRID_W, GRID_H).scale).toBeCloseTo(0.8, 10);
  });

  it('centres the grid, floor-rounded, with the letterbox on the long side', () => {
    expect(fitGrid(1000, 600, GRID_W, GRID_H)).toEqual({ scale: 1, offX: 100, offY: 0 });
    expect(fitGrid(800, 701, GRID_W, GRID_H)).toEqual({ scale: 1, offX: 0, offY: 50 });
  });

  it('a device-pixel-ratio-3 window of 800×600 CSS px fits at 3', () => {
    expect(fitGrid(2400, 1800, GRID_W, GRID_H).scale).toBe(3);
  });

  it('a custom share is honoured', () => {
    expect(fitGrid(1520, 1140, GRID_W, GRID_H, 0.5).scale).toBe(1);
  });

  it('degenerate windows give a finite scale above 0', () => {
    for (const [w, h] of [
      [1, 1],
      [0, 0],
      [NaN, 300],
      [300, NaN],
      [-5, 200],
      [Infinity, Infinity],
    ] as const) {
      const fit = fitGrid(w, h, GRID_W, GRID_H);
      expect(Number.isFinite(fit.scale), `${w}×${h}`).toBe(true);
      expect(fit.scale, `${w}×${h}`).toBeGreaterThan(0);
      expect(Number.isFinite(fit.offX) && Number.isFinite(fit.offY), `${w}×${h}`).toBe(true);
    }
  });
});

describe('cellAt', () => {
  const fit = fitGrid(1000, 600, GRID_W, GRID_H); // offX 100, scale 1

  it('maps the grid\'s first and last pixels to its first and last cells', () => {
    expect(cellAt(fit, CELL_W, CELL_H, COLS, ROWS, 100, 0)).toEqual({ col: 0, row: 0 });
    expect(cellAt(fit, CELL_W, CELL_H, COLS, ROWS, 100 + GRID_W - 1, GRID_H - 1)).toEqual({ col: 79, row: 29 });
    expect(cellAt(fit, CELL_W, CELL_H, COLS, ROWS, 100 + 15, 45)).toEqual({ col: 1, row: 2 });
  });

  it('a letterbox pixel or one outside the view is no cell', () => {
    expect(cellAt(fit, CELL_W, CELL_H, COLS, ROWS, 50, 300)).toBeNull();
    expect(cellAt(fit, CELL_W, CELL_H, COLS, ROWS, 100 + GRID_W, 300)).toBeNull();
    expect(cellAt(fit, CELL_W, CELL_H, COLS, ROWS, -1, -1)).toBeNull();
    expect(cellAt(fit, CELL_W, CELL_H, COLS, ROWS, 150, GRID_H)).toBeNull();
    expect(cellAt(fit, CELL_W, CELL_H, COLS, ROWS, NaN, 10)).toBeNull();
  });

  it('follows a fractional scale', () => {
    const f = fitGrid(1520, 1140, GRID_W, GRID_H);
    expect(cellAt(f, CELL_W, CELL_H, COLS, ROWS, f.offX + 1519, f.offY + 1139)).toEqual({ col: 79, row: 29 });
    expect(cellAt(f, CELL_W, CELL_H, COLS, ROWS, f.offX + 20, f.offY + 40)).toEqual({ col: 1, row: 1 });
  });
});

describe('isPortrait', () => {
  it('is a window taller than wide', () => {
    expect(isPortrait(390, 844)).toBe(true);
    expect(isPortrait(844, 390)).toBe(false);
    expect(isPortrait(500, 500)).toBe(false);
  });
});
