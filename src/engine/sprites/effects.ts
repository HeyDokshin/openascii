/**
 * Draw-time sprite effects: they change how a cell is drawn without changing the model. Effects are
 * plain definitions (a mod can add its own); an instance holds a few active ones in fixed slots.
 *
 * Timing (all in simulation ticks): `addEffect` arms an effect at `elapsed = 0`; each instance step
 * adds one. Drawing passes progress `t = elapsed / ticks` (0 on the tick it was added, exactly 1 on
 * its last tick); the effect is removed by the step after that, so a `ticks`-long effect is drawn for
 * `ticks + 1` consecutive steps, the last at `t = 1`. `ticks = 0` lasts until removed and draws at `t = 0`.
 *
 * What `param` means for each built-in:
 *  - `tint`: the colour (0xRRGGBB) mixed in at `TINT_STRENGTH`; until removed (status colours).
 *  - `flash`: the colour every cell takes, for `FLASH_TICKS` (hit flash).
 *  - `fade`: the colour faded toward, usually the background; reached at `t = 1`.
 *  - `dissolve`: a seed salt; each cell vanishes once `t` passes its hash, so all are gone at `t = 1`.
 *  - `silhouette`: the colour of a flat block drawn in every non-blank cell; until removed.
 *  - `scramble`: a seed salt; random glyphs that settle back to the art as `t` reaches 1.
 *  - `recolor`: `recolorParam(role, colour)`; cells of that role index take the colour; until removed.
 *
 * Allocation-free and deterministic: hashes of the cell index, never a random source.
 */

export interface SpriteEffectDef {
  /**
   * Returns the foreground colour for a non-blank cell, or -1 to hide the cell. `cellIndex` is the
   * cell's row-major index in the right-facing frame (stable when the sprite turns), `t` the progress,
   * `role` the cell's colour role index in the model being drawn (for a base's effects run on an
   * attachment, the attachment's role).
   */
  apply(code: number, fg: number, cellIndex: number, t: number, param: number, role: number): number;
  /** Optional: the code point to draw instead of `code` (run before `apply`, which then sees it). */
  glyph?(code: number, cellIndex: number, t: number, param: number): number;
  /** Duration in ticks; 0 = until removed. */
  ticks: number;
}

export interface ActiveEffect {
  /** null = empty slot. */
  def: SpriteEffectDef | null;
  param: number;
  /** Steps since added. */
  elapsed: number;
}

export const FLASH_TICKS = 6;
export const FADE_TICKS = 30;
export const DISSOLVE_TICKS = 30;
export const SCRAMBLE_TICKS = 12;
/** How much of `param` a tint mixes in. */
export const TINT_STRENGTH = 0.5;
/** Full block. */
export const SILHOUETTE_GLYPH = 0x2588;
/** `recolorParam` keeps the colour in the low 24 bits and the role index above them. */
const RECOLOR_ROLE_SHIFT = 24;
const RGB_MASK = 0xffffff;
/** Glyphs a scrambled cell cycles through. */
const SCRAMBLE_GLYPHS = new Uint32Array(Array.from('#%&*+=?@$/\\|<>~^', (c) => c.codePointAt(0)!));
/** How many times per effect the scrambled glyphs change. */
const SCRAMBLE_STEPS = 6;

/** 32-bit integer hash (lowbias32). */
export function hashCell(index: number, salt: number): number {
  let h = (index ^ Math.imul(salt | 0, 0x9e3779b9)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/** The hash as a number in [0, 1). */
function hash01(index: number, salt: number): number {
  return hashCell(index, salt) / 0x100000000;
}

/** Linear mix of two 0xRRGGBB colours, rounded per channel. */
export function mixColor(a: number, b: number, k: number): number {
  const r = Math.round(((a >>> 16) & 255) + (((b >>> 16) & 255) - ((a >>> 16) & 255)) * k);
  const g = Math.round(((a >>> 8) & 255) + (((b >>> 8) & 255) - ((a >>> 8) & 255)) * k);
  const bl = Math.round((a & 255) + ((b & 255) - (a & 255)) * k);
  return (r << 16) | (g << 8) | bl;
}

/** Progress passed to `apply`/`glyph`. */
export function effectProgress(e: ActiveEffect): number {
  const d = e.def;
  if (d === null || !(d.ticks > 0)) return 0;
  return e.elapsed >= d.ticks ? 1 : e.elapsed / d.ticks;
}

const tint: SpriteEffectDef = {
  ticks: 0,
  apply: (_code, fg, _cell, _t, param) => mixColor(fg, param, TINT_STRENGTH),
};

const flash: SpriteEffectDef = {
  ticks: FLASH_TICKS,
  apply: (_code, _fg, _cell, _t, param) => param,
};

const fade: SpriteEffectDef = {
  ticks: FADE_TICKS,
  apply: (_code, fg, _cell, t, param) => mixColor(fg, param, t),
};

const dissolve: SpriteEffectDef = {
  ticks: DISSOLVE_TICKS,
  apply: (_code, fg, cell, t, param) => (t >= 1 || hash01(cell, param) < t ? -1 : fg),
};

const silhouette: SpriteEffectDef = {
  ticks: 0,
  glyph: () => SILHOUETTE_GLYPH,
  apply: (_code, _fg, _cell, _t, param) => param,
};

const scramble: SpriteEffectDef = {
  ticks: SCRAMBLE_TICKS,
  glyph: (code, cell, t, param) => {
    if (hash01(cell, param) < t) return code;
    const step = Math.floor(t * SCRAMBLE_STEPS);
    return SCRAMBLE_GLYPHS[hashCell(cell * SCRAMBLE_STEPS + step, param ^ 0x5bd1e995) % SCRAMBLE_GLYPHS.length]!;
  },
  apply: (_code, fg) => fg,
};

/** The `recolor` param for giving cells of role index `role` the colour `color` (0xRRGGBB). */
export function recolorParam(role: number, color: number): number {
  return (role & 0x7f) * (1 << RECOLOR_ROLE_SHIFT) + (color & RGB_MASK);
}

const recolor: SpriteEffectDef = {
  ticks: 0,
  apply: (_code, fg, _cell, _t, param, role) => (Math.floor(param / (1 << RECOLOR_ROLE_SHIFT)) === role ? param % (1 << RECOLOR_ROLE_SHIFT) : fg),
};

export const BUILTIN_EFFECTS: Readonly<Record<string, SpriteEffectDef>> = Object.freeze({ tint, flash, fade, dissolve, silhouette, scramble, recolor });
