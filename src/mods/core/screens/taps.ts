/**
 * Taps on core's screens: a tap (`InputMap.tap`, a grid cell) on a list's row, a button or a box is read here and
 * consumed; a tap elsewhere is left alone, so the input turns it into one `confirm` on the next frame. A tap on a row
 * moves the screen's cursor there and acts, as the arrows and confirm would; where acting spends something (a shop, the
 * bag, the stash, the Mentor) the first tap only moves the cursor and a tap on the row under the cursor acts.
 */

import type { InputMap } from '@openascii/sdk';

/**
 * The row of a list tapped this frame: rows from (`x`, `y`), `w` cells wide, one every `step` rows (a tap on the gap
 * under a row counts as that row). Returns the row's index (the tap consumed) or -1 (the tap left alone).
 */
export function tappedRow(input: InputMap, x: number, y: number, w: number, rows: number, step = 1): number {
  const tap = input.peekTap();
  if (tap === null || tap.col < x || tap.col >= x + w || tap.row < y || tap.row >= y + rows * step) return -1;
  const i = Math.floor((tap.row - y) / step);
  input.consumeTap();
  return i;
}

/**
 * The span tapped this frame on row `y` (or the `h` rows from it): span `i` covers columns `starts[i]` to
 * `starts[i] + widths[i] - 1`. Returns the span's index (the tap consumed) or -1 (the tap left alone).
 */
export function tappedSpan(input: InputMap, y: number, h: number, starts: readonly number[], widths: readonly number[]): number {
  const tap = input.peekTap();
  if (tap === null || tap.row < y || tap.row >= y + h) return -1;
  for (let i = 0; i < starts.length; i++) {
    const x = starts[i]!;
    if (tap.col >= x && tap.col < x + widths[i]!) {
      input.consumeTap();
      return i;
    }
  }
  return -1;
}

/**
 * The cell of a grid tapped this frame: `count` cells `cellW` wide, `cols` to a row, from (`x`, `y`), a row every
 * `rowStep` rows (a tap on the gap under a row counts as that row). Returns the cell's index (the tap consumed) or -1
 * (the tap left alone).
 */
export function tappedCell(input: InputMap, x: number, y: number, cellW: number, cols: number, count: number, rowStep = 1): number {
  const tap = input.peekTap();
  if (tap === null || tap.col < x || tap.col >= x + cols * cellW || tap.row < y) return -1;
  const i = Math.floor((tap.row - y) / rowStep) * cols + Math.floor((tap.col - x) / cellW);
  if (i >= count) return -1;
  input.consumeTap();
  return i;
}

/**
 * For screens where a stray tap must not act: this frame's tap is swallowed (it never becomes a `confirm`, which would act on
 * whatever the cursor is on); returns whether it fell on row `hintY` (the frame's hint row), which a screen takes as its
 * confirm, an explicit place to tap.
 */
export function swallowTap(input: InputMap, hintY: number): boolean {
  const tap = input.consumeTap();
  return tap !== null && tap.row === hintY;
}

/** Whether this frame's tap fell in the box at (`x`, `y`) of `w × h` cells; it is consumed when it did. */
export function tappedIn(input: InputMap, x: number, y: number, w: number, h: number): boolean {
  const tap = input.peekTap();
  if (tap === null || tap.col < x || tap.col >= x + w || tap.row < y || tap.row >= y + h) return false;
  input.consumeTap();
  return true;
}
