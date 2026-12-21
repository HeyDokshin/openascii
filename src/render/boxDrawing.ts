/**
 * Light box-drawing characters are drawn procedurally so frames join seamlessly and keep one
 * stroke thickness at any cell size (font glyphs do not span the 1.25× cell height).
 * This module is the pure "what to draw" part; the atlas fills the returned pixel rects.
 */

export interface BoxArms {
  readonly up: boolean;
  readonly down: boolean;
  readonly left: boolean;
  readonly right: boolean;
}

/** A pixel-aligned rectangle inside a glyph cell (origin top-left). */
export interface PixelRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

const arm = (up: boolean, down: boolean, left: boolean, right: boolean): BoxArms => ({ up, down, left, right });

const ARMS = new Map<number, BoxArms>([
  [0x2500, arm(false, false, true, true)], // ─
  [0x2502, arm(true, true, false, false)], // │
  [0x250c, arm(false, true, false, true)], // ┌
  [0x2510, arm(false, true, true, false)], // ┐
  [0x2514, arm(true, false, false, true)], // └
  [0x2518, arm(true, false, true, false)], // ┘
  [0x251c, arm(true, true, false, true)], // ├
  [0x2524, arm(true, true, true, false)], // ┤
  [0x252c, arm(false, true, true, true)], // ┬
  [0x2534, arm(true, false, true, true)], // ┴
  [0x253c, arm(true, true, true, true)], // ┼
]);

/** Which cell edges the character's strokes reach, or `null` when it is not a supported light box character. */
export function boxDrawingArms(codePoint: number): BoxArms | null {
  return ARMS.get(codePoint) ?? null;
}

const cache = new Map<string, readonly PixelRect[]>();

/**
 * Pixel rects for a `w`×`h` cell, or `null` when the code point is not a light box character.
 * Strokes are `max(1, round(w / 8))` px thick and centred, so neighbouring cells always meet.
 */
export function boxDrawingRects(codePoint: number, w: number, h: number): readonly PixelRect[] | null {
  const a = ARMS.get(codePoint);
  if (a === undefined) return null;
  const key = `${codePoint}:${w}x${h}`;
  let rects = cache.get(key);
  if (rects !== undefined) return rects;
  const t = Math.max(1, Math.round(w / 8));
  const vx = Math.floor((w - t) / 2);
  const hy = Math.floor((h - t) / 2);
  const out: PixelRect[] = [];
  if (a.left) out.push({ x: 0, y: hy, w: vx + t, h: t });
  if (a.right) out.push({ x: vx, y: hy, w: w - vx, h: t });
  if (a.up) out.push({ x: vx, y: 0, w: t, h: hy + t });
  if (a.down) out.push({ x: vx, y: hy, w: t, h: h - hy });
  rects = out;
  cache.set(key, rects);
  return rects;
}
