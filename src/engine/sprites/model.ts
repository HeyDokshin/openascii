/** Immutable sprite models: the parsed form of a `.sprite` file. No dependencies. */

export const SPRITE_LIMITS = {
  defaultW: 6,
  defaultH: 4,
  maxW: 16,
  maxH: 8,
  /** Per action. */
  maxFrames: 64,
  maxActions: 32,
  maxBytes: 256 * 1024,
};

/** Role indices are stored in a Uint8Array; far fewer are ever useful. */
export const MAX_ROLES = 32;

export const STANDARD_ACTIONS = ['idle', 'walk', 'attack', 'cast', 'hurt', 'die'] as const;

/** Actions that loop unless the file says `once`; any other action plays once unless it says `loop`. */
export const LOOPING_ACTIONS: ReadonlySet<string> = new Set(['idle', 'walk']);

/** Characters swapped when a model is mirrored; each pair is applied in both directions. */
export const DEFAULT_MIRROR_PAIRS: readonly (readonly [string, string])[] = [
  ['/', '\\'],
  ['(', ')'],
  ['<', '>'],
  ['[', ']'],
  ['{', '}'],
  ['d', 'b'],
  ['q', 'p'],
];

export interface Cell {
  col: number;
  row: number;
}

export interface SpriteFrame {
  /** Row-major w*h code points; 0 = blank (nothing drawn). */
  codes: Uint32Array;
  /** Row-major w*h role indices. */
  roles: Uint8Array;
  events: readonly string[];
  attach: ReadonlyMap<string, Cell>;
}

export interface SpriteAction {
  name: string;
  fps: number;
  loop: boolean;
  frames: readonly SpriteFrame[];
}

export interface SpritePalette {
  name: string;
  /** 0xRRGGBB, indexed by role index. */
  colors: Uint32Array;
}

export interface SpriteRole {
  letter: string;
  name: string;
}

export interface SpriteModel {
  name: string;
  w: number;
  h: number;
  anchor: Cell;
  roles: readonly SpriteRole[];
  palettes: readonly SpritePalette[];
  actions: ReadonlyMap<string, SpriteAction>;
  /** Fixed attachment points; frames may override per name. */
  attach: ReadonlyMap<string, Cell>;
  mirror: boolean;
  /** Code point swaps applied when mirrored (symmetric). */
  pairs: ReadonlyMap<number, number>;
  /** Per-model action priorities (the `priority` header line); they override the animator's defaults. */
  priority: ReadonlyMap<string, number>;
}

export interface SpriteProblem {
  file: string;
  /** 1-based; 0 when the problem is not tied to a line. */
  line: number;
  message: string;
}

/**
 * Code points a picture cell may not hold (control characters, lone surrogates, BOM, non-characters):
 * the parser blanks them in art, and particle glyphs refuse them.
 */
export function isBadGlyph(cp: number): boolean {
  return cp < 32 || (cp >= 0x7f && cp <= 0x9f) || (cp >= 0xd800 && cp <= 0xdfff) || cp === 0xfeff || cp === 0xfffe || cp === 0xffff;
}

/** Whitespace that is not a plain space or tab (NBSP, ideographic space, ...). */
export function isOddSpace(cp: number): boolean {
  return cp === 0xa0 || cp === 0x1680 || (cp >= 0x2000 && cp <= 0x200a) || cp === 0x2028 || cp === 0x2029 || cp === 0x202f || cp === 0x205f || cp === 0x3000;
}

const FALLBACK_COLOR = 0xb05050;

/** Models made by the parser or `fallbackModel`: only these are accepted where a model is stored. */
const sealed = new WeakSet<object>();

/** Marks `m` as a model built by this module or the parser; returns it. */
export function sealModel(m: SpriteModel): SpriteModel {
  sealed.add(m);
  return m;
}

/** Whether `v` is a model the parser (or `fallbackModel`) built, not a look-alike or a modified copy. */
export function isSpriteModel(v: unknown): v is SpriteModel {
  return typeof v === 'object' && v !== null && sealed.has(v);
}

/** A visible 6×4 block of '?' used when a model is missing or failed to parse. */
export function fallbackModel(name: string): SpriteModel {
  const w = SPRITE_LIMITS.defaultW;
  const h = SPRITE_LIMITS.defaultH;
  const codes = new Uint32Array(w * h).fill(63);
  const frame: SpriteFrame = Object.freeze({
    codes,
    roles: new Uint8Array(w * h),
    events: Object.freeze([] as string[]),
    attach: new Map<string, Cell>(),
  });
  const idle: SpriteAction = Object.freeze({ name: 'idle', fps: 1, loop: true, frames: Object.freeze([frame]) });
  return sealModel(Object.freeze({
    name,
    w,
    h,
    anchor: Object.freeze({ col: w >> 1, row: h - 1 }),
    roles: Object.freeze([Object.freeze({ letter: '?', name: 'fallback' })]),
    palettes: Object.freeze([Object.freeze({ name: 'default', colors: new Uint32Array([FALLBACK_COLOR]) })]),
    actions: new Map([['idle', idle]]),
    attach: new Map<string, Cell>(),
    mirror: false,
    pairs: new Map<number, number>(),
    priority: new Map<string, number>(),
  }));
}
