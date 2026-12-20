/** Allocation-free text drawing for core's screens: strings are split into code points once, up front. */

import type { GridBuffer } from '@openascii/sdk';

const SPACE = 32;

/** `s` as code points, cut to `max` cells. */
export const codes = (s: string, max: number): number[] => [...s].slice(0, max).map((ch) => ch.codePointAt(0)!);

/** Writes pre-split code points; does not allocate. */
export function put(g: GridBuffer, x: number, y: number, cps: readonly number[], fg: number): void {
  for (let i = 0; i < cps.length; i++) g.set(x + i, y, cps[i]!, fg);
}

/** Blanks the inside of a `w`×`h` box at x, y (its frame is drawn separately). */
export function blank(g: GridBuffer, x: number, y: number, w: number, h: number): void {
  for (let cy = y + 1; cy < y + h - 1; cy++) for (let cx = x + 1; cx < x + w - 1; cx++) g.set(cx, cy, SPACE);
}
