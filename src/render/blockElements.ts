/**
 * Block Elements (U+2580–U+259F) are drawn procedurally instead of from a font, so bars and
 * fills are seamless and identical on every OS. This module is the pure "what to draw" part.
 */

/** A rectangle in fractions of the glyph cell (0..1, origin top-left). */
export interface BlockRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export type ShadePattern = 'light' | 'medium' | 'dark';

const FIRST = 0x2580;
const LAST = 0x259f;

const UL: BlockRect = { x: 0, y: 0, w: 0.5, h: 0.5 };
const UR: BlockRect = { x: 0.5, y: 0, w: 0.5, h: 0.5 };
const LL: BlockRect = { x: 0, y: 0.5, w: 0.5, h: 0.5 };
const LR: BlockRect = { x: 0.5, y: 0.5, w: 0.5, h: 0.5 };

/** U+2596–U+259F, in code-point order. */
const QUADRANTS: readonly (readonly BlockRect[])[] = [
  [LL],
  [LR],
  [UL],
  [UL, LL, LR],
  [UL, LR],
  [UL, UR, LL],
  [UL, UR, LR],
  [UR],
  [UR, LL],
  [UR, LL, LR],
];

const cache = new Map<number, readonly BlockRect[]>();

function build(cp: number): readonly BlockRect[] {
  if (cp === 0x2580) return [{ x: 0, y: 0, w: 1, h: 0.5 }]; // upper half
  if (cp <= 0x2588) {
    const h = (cp - 0x2580) / 8; // lower 1/8 … full block
    return [{ x: 0, y: 1 - h, w: 1, h }];
  }
  if (cp <= 0x258f) {
    const w = (0x2590 - cp) / 8; // left 7/8 … left 1/8
    return [{ x: 0, y: 0, w, h: 1 }];
  }
  if (cp === 0x2590) return [{ x: 0.5, y: 0, w: 0.5, h: 1 }]; // right half
  if (cp === 0x2594) return [{ x: 0, y: 0, w: 1, h: 1 / 8 }]; // upper eighth
  if (cp === 0x2595) return [{ x: 7 / 8, y: 0, w: 1 / 8, h: 1 }]; // right eighth
  return QUADRANTS[cp - 0x2596];
}

/**
 * How to draw a code point procedurally: rectangles in cell fractions, a shade pattern for
 * U+2591–U+2593, or `null` when the code point is not a Block Element (draw it from the font).
 */
export function blockElementRects(codePoint: number): readonly BlockRect[] | ShadePattern | null {
  if (!Number.isInteger(codePoint) || codePoint < FIRST || codePoint > LAST) return null;
  if (codePoint === 0x2591) return 'light';
  if (codePoint === 0x2592) return 'medium';
  if (codePoint === 0x2593) return 'dark';
  let rects = cache.get(codePoint);
  if (rects === undefined) {
    rects = build(codePoint);
    cache.set(codePoint, rects);
  }
  return rects;
}
