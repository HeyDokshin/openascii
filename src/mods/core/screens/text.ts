/** Allocation-free text drawing for core's screens: strings are split into code points once, up front. */

import type { GridBuffer } from '@openascii/sdk';

const SPACE = 32;

/** `s` as code points, cut to `max` cells. */
export const codes = (s: string, max: number): number[] => [...s].slice(0, max).map((ch) => ch.codePointAt(0)!);

/** The visible mark of cut text. */
const ELLIPSIS = '…';

/** `s` in at most `max` cells; a longer `s` is cut with a visible "…" in its last cell. */
export function cut(s: string, max: number): string {
  const all = [...s];
  if (all.length <= max) return s;
  if (max <= 0) return '';
  return `${all.slice(0, max - 1).join('')}${ELLIPSIS}`;
}

/** `s` as code points in at most `max` cells; a longer `s` is cut with a visible "…" in its last cell. */
export const ellipsize = (s: string, max: number): number[] => [...cut(s, max)].map((ch) => ch.codePointAt(0)!);

/** Writes pre-split code points; does not allocate. */
export function put(g: GridBuffer, x: number, y: number, cps: readonly number[], fg: number): void {
  for (let i = 0; i < cps.length; i++) g.set(x + i, y, cps[i]!, fg);
}

/** Blanks the inside of a `w`×`h` box at x, y (its frame is drawn separately). */
export function blank(g: GridBuffer, x: number, y: number, w: number, h: number): void {
  for (let cy = y + 1; cy < y + h - 1; cy++) for (let cx = x + 1; cx < x + w - 1; cx++) g.set(cx, cy, SPACE);
}

/** Splits `s` into lines of at most `width` cells, breaking at spaces (a longer word is cut, ending in "…"). */
export function wrap(s: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of s.split(/\s+/)) {
    if (word === '') continue;
    const w = cut(word, width);
    if (line === '') line = w;
    else if ([...line].length + 1 + [...w].length <= width) line += ` ${w}`;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line !== '') lines.push(line);
  return lines;
}

/** `wrap`, in at most `rows` lines: when more would follow, the last kept line ends in "…". */
export function wrapRows(s: string, width: number, rows: number): string[] {
  const lines = wrap(s, width);
  if (lines.length <= rows) return lines;
  lines.length = rows;
  if (rows > 0) lines[rows - 1] = cut(`${lines[rows - 1]}${ELLIPSIS}`, width);
  return lines;
}

/** Writes pre-split code points centred in `w` cells starting at x. */
export function putCentered(g: GridBuffer, x: number, w: number, y: number, cps: readonly number[], fg: number): void {
  put(g, x + Math.max(0, Math.floor((w - cps.length) / 2)), y, cps, fg);
}

/** Sets the background of `w` cells from x on row y, keeping their glyphs and colours. */
export function highlight(g: GridBuffer, x: number, y: number, w: number, bg: number): void {
  for (let cx = x; cx < x + w; cx++) {
    if (cx < 0 || cx >= g.cols || y < 0 || y >= g.rows) continue;
    const i = y * g.cols + cx;
    g.set(cx, y, g.glyph[i]!, g.fg[i]!, bg);
  }
}

/** Blanks `w` cells from x on row y (a label's margin over a busy scene); does not allocate. */
export function clearCells(g: GridBuffer, x: number, y: number, w: number): void {
  for (let cx = x; cx < x + w; cx++) g.set(cx, y, SPACE);
}
