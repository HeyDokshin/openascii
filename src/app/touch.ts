/**
 * Touch on the game's canvas, mapped to the same actions as keys (`InputMap`): a tap inside the grid is a tap on that
 * cell (`input.tap`, which a screen reads or which becomes one `confirm`); a tap in a letterbox presses the arrow toward
 * that side; a swipe presses its direction; a long press presses `back` (and is never also a tap). Only `touch` and `pen`
 * pointers count: a mouse is left to the keys. The first touch makes touch active (`onTouch`).
 */

import { classifyGesture, type Gesture } from '../engine/gesture';
import type { InputMap } from '../engine/input';
import type { GridFit } from '../render/fit';

/** The side of a letterbox a point is in, as the arrow toward it. */
export type Side = 'up' | 'down' | 'left' | 'right';

/** What a finished gesture does: a tap on a grid cell, a press of an action, or nothing. */
export type TouchOutcome = { tap: { col: number; row: number } } | { press: string } | null;

/** The gesture's outcome, for a press that started on `cell` (null: in a letterbox, on `side`). */
export function touchOutcome(g: Gesture, cell: { col: number; row: number } | null, side: Side): TouchOutcome {
  switch (g) {
    case 'tap':
      return cell === null ? { press: side } : { tap: cell };
    case 'long':
      return { press: 'back' };
    case 'up':
    case 'down':
    case 'left':
    case 'right':
      return { press: g };
    default:
      return null;
  }
}

/** Which letterbox side device pixel (`px`, `py`) is in, for a grid of `cols × rows` cells of `cellW × cellH` at `fit`: above or below the grid first. */
export function letterboxSide(fit: GridFit, cols: number, rows: number, cellW: number, cellH: number, px: number, py: number): Side {
  if (py < fit.offY) return 'up';
  if (py >= fit.offY + rows * cellH * fit.scale) return 'down';
  return px < fit.offX + (cols * cellW * fit.scale) / 2 ? 'left' : 'right';
}

export interface TouchSurface {
  /** The canvas the game draws on (looked up at each touch: the renderer may replace it). */
  canvas(): Element | null;
  /** The grid cell under a page point (client CSS px), or null off the grid. */
  cellAt(clientX: number, clientY: number): { col: number; row: number } | null;
  /** The letterbox side of a page point off the grid. */
  sideAt(clientX: number, clientY: number): Side;
  /** The player touched the canvas. */
  onTouch(): void;
}

/** Listens for touch on the canvas (on `doc`, so a replaced canvas keeps working) and feeds `input`. */
export function setupTouch(doc: Document, input: InputMap, surface: TouchSurface): void {
  const down = new Map<number, { x: number; y: number; t: number }>();
  const counts = (e: PointerEvent): boolean => (e.pointerType === 'touch' || e.pointerType === 'pen') && e.target === surface.canvas();
  doc.addEventListener('pointerdown', (e) => {
    if (!counts(e)) return;
    e.preventDefault();
    down.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp });
    surface.onTouch();
  });
  doc.addEventListener('pointerup', (e) => {
    const start = down.get(e.pointerId);
    if (start === undefined) return;
    down.delete(e.pointerId);
    const g = classifyGesture(e.clientX - start.x, e.clientY - start.y, e.timeStamp - start.t);
    const cell = g === 'tap' ? surface.cellAt(start.x, start.y) : null;
    const out = touchOutcome(g, cell, g === 'tap' && cell === null ? surface.sideAt(start.x, start.y) : 'up');
    if (out === null) return;
    if ('tap' in out) input.tap(out.tap.col, out.tap.row);
    else input.press(out.press);
  });
  doc.addEventListener('pointercancel', (e) => down.delete(e.pointerId));
}
