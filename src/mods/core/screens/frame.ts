/** The shared look of core's full-screen menus: a frame over the grid (its last row is left to the app's notice line). */

import { box, type GridBuffer } from '@openascii/sdk';
import { put } from './text';

export const FRAME_FG = 0x707070;
export const TITLE_FG = 0xf2c94c;
export const TEXT_FG = 0xe0e0e0;
export const LABEL_FG = 0x9a9a9a;
export const DIM_FG = 0x5a5a5a;
export const HINT_FG = 0x808080;
export const ACCENT_FG = 0xf2c94c;
export const GOOD_FG = 0x6fdc7a;
export const BAD_FG = 0xd06060;
export const CURSOR_BG = 0x2a2a3a;
export const MARKER = '>'.codePointAt(0)!;

/** The frame's hint row on a grid of `rows` rows (its last inner row; the grid's last row is the notice line). */
export const hintRow = (rows: number): number => rows - 3;

/** Outer frame with `title` inset in its top edge and `hint` on its last inner row. */
export function drawFrame(g: GridBuffer, title: readonly number[], hint: readonly number[]): void {
  const h = g.rows - 1;
  box(g, 0, 0, g.cols, h, undefined, FRAME_FG);
  put(g, 2, 0, title, TITLE_FG);
  put(g, 2, hintRow(g.rows), hint, HINT_FG);
}
