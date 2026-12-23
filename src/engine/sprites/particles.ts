/**
 * Pooled single-cell particles (sparks, blood, embers, dust) and floating text (damage numbers),
 * drawn into the character grid. Imports only engine files and `zod`.
 *
 * Storage: fixed-capacity structure-of-arrays (typed arrays), allocated once in the constructor.
 * `step` and `draw` allocate nothing; `emit` allocates nothing either once a definition has been
 * seen (its glyph/colour tables are compiled once and cached per definition object, so do not
 * mutate a definition after using it). `text` stores the string's code points in a preallocated
 * slot, so it allocates nothing too.
 *
 * Units: positions in grid cells, speeds in cells per tick, gravity in cells per tick² (positive
 * pulls down the screen). Angles are degrees counter-clockwise from +x with up positive: 0 is
 * right, 90 is up, 180 is left, 270 is down. Time advances only by `step` (one simulation tick).
 *
 * Ramps: a particle shows `glyphs[floor(age / life * glyphs.length)]` and the same for `colors`, so
 * the first entry is its birth look and the last its dying look.
 *
 * At capacity, `emit` replaces the OLDEST live particle (smallest birth number) for each new one,
 * and `text` replaces the oldest live floating text. Neither throws. Text is truncated to
 * `FLOAT_TEXT_MAX_LEN` code points.
 *
 * Floating text rises one row every `riseTicks` ticks (constructor option) and fades: it keeps its
 * colour for the first half of its life, then dims linearly towards black.
 *
 * Determinism: `emit` draws random numbers from the caller's `Rng` in a fixed order (count, then
 * per particle: angle, speed, life); the system has no other randomness.
 */
import { z } from 'zod';
import type { GridBuffer } from '../grid';
import type { Rng } from '../rng';
import { markTaken, type ClipRect } from './draw';
import { isBadGlyph, isOddSpace } from './model';

/** Defaults of an emitter definition. */
export const DEFAULT_EMITTER = {
  glyphs: '*',
  colors: ['#c0c0c0'],
  count: [1, 1],
  speed: [0.2, 0.5],
  angle: [0, 360],
  gravity: 0,
  life: [8, 16],
  layer: 0,
} as const;

/**
 * Upper bounds of an emitter definition, so mod data cannot make one emit or tick forever: particles
 * per burst, speed (cells per tick), lifetime (ticks), |gravity| (cells per tick²) and the length of the
 * glyph and colour ramps.
 */
export const EMITTER_LIMITS = { maxCount: 64, maxSpeed: 4, maxLife: 600, maxGravity: 1, maxRamp: 16 } as const;

/** Particles are drawn in layers 0..PARTICLE_LAYERS-1, lowest first; floating text is drawn on top. */
export const PARTICLE_LAYERS = 4;
/** Longest floating text, in code points; longer strings are cut. */
export const FLOAT_TEXT_MAX_LEN = 16;
/** How many floating texts can be alive at once. */
export const FLOAT_TEXT_CAPACITY = 32;
/** Default number of ticks floating text takes to rise one row. */
export const DEFAULT_TEXT_RISE_TICKS = 4;

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const TO_RAD = Math.PI / 180;
const FADE_ONE = 256;

/** A glyph a particle may show: what sprite art may hold, and not blank. */
const isParticleGlyph = (cp: number): boolean => cp !== 32 && !isBadGlyph(cp) && !isOddSpace(cp);

function range<T extends z.ZodNumber>(item: T) {
  return z
    .tuple([item, item])
    .refine((r) => r[0]! <= r[1]!, { message: 'range minimum must not exceed maximum' });
}

export const EmitterDefSchema = z.object({
  /** One glyph per ramp step; split by code point. */
  glyphs: z
    .string()
    .min(1)
    .refine((s) => [...s].length <= EMITTER_LIMITS.maxRamp, `at most ${EMITTER_LIMITS.maxRamp} glyphs`)
    .refine((s) => [...s].every((ch) => isParticleGlyph(ch.codePointAt(0)!)), 'glyphs must be visible characters (no spaces, tabs, control or invalid characters)')
    .default(DEFAULT_EMITTER.glyphs),
  colors: z.array(z.string().regex(COLOR_RE)).min(1).max(EMITTER_LIMITS.maxRamp).default([...DEFAULT_EMITTER.colors]),
  count: range(z.number().int().min(0).max(EMITTER_LIMITS.maxCount)).default([...DEFAULT_EMITTER.count]),
  speed: range(z.number().finite().min(0).max(EMITTER_LIMITS.maxSpeed)).default([...DEFAULT_EMITTER.speed]),
  angle: range(z.number().finite()).default([...DEFAULT_EMITTER.angle]),
  gravity: z.number().finite().min(-EMITTER_LIMITS.maxGravity).max(EMITTER_LIMITS.maxGravity).default(DEFAULT_EMITTER.gravity),
  /** Lifetime in ticks. */
  life: range(z.number().int().min(1).max(EMITTER_LIMITS.maxLife)).default([...DEFAULT_EMITTER.life]),
  /** Draw layer, 0..PARTICLE_LAYERS-1 (values outside are clamped). */
  layer: z.number().int().optional(),
});
export type EmitterDef = z.infer<typeof EmitterDefSchema>;

interface Compiled {
  glyphs: Uint32Array;
  colors: Uint32Array;
  layer: number;
}

const compiled = new WeakMap<EmitterDef, Compiled>();

function compile(def: EmitterDef): Compiled {
  let c = compiled.get(def);
  if (c === undefined) {
    const glyphs: number[] = [];
    for (const ch of def.glyphs) glyphs.push(ch.codePointAt(0)!);
    const layer = Math.min(PARTICLE_LAYERS - 1, Math.max(0, def.layer ?? DEFAULT_EMITTER.layer));
    c = {
      glyphs: Uint32Array.from(glyphs),
      colors: Uint32Array.from(def.colors, (s) => parseInt(s.slice(1), 16)),
      layer,
    };
    compiled.set(def, c);
  }
  return c;
}

function dim(fg: number, f: number): number {
  const r = (((fg >> 16) & 0xff) * f) >> 8;
  const g = (((fg >> 8) & 0xff) * f) >> 8;
  const b = ((fg & 0xff) * f) >> 8;
  return (r << 16) | (g << 8) | b;
}

export class ParticleSystem {
  readonly capacity: number;
  private readonly riseTicks: number;

  private readonly alive: Uint8Array;
  private readonly px: Float64Array;
  private readonly py: Float64Array;
  private readonly vx: Float64Array;
  private readonly vy: Float64Array;
  private readonly gravity: Float64Array;
  private readonly age: Int32Array;
  private readonly life: Int32Array;
  private readonly born: Float64Array;
  private readonly layer: Uint8Array;
  private readonly tables: (Compiled | null)[];
  private nextBorn = 0;
  private particles = 0;

  private readonly tAlive = new Uint8Array(FLOAT_TEXT_CAPACITY);
  private readonly tX = new Float64Array(FLOAT_TEXT_CAPACITY);
  private readonly tY = new Float64Array(FLOAT_TEXT_CAPACITY);
  private readonly tFg = new Uint32Array(FLOAT_TEXT_CAPACITY);
  private readonly tAge = new Int32Array(FLOAT_TEXT_CAPACITY);
  private readonly tLife = new Int32Array(FLOAT_TEXT_CAPACITY);
  private readonly tLen = new Uint8Array(FLOAT_TEXT_CAPACITY);
  private readonly tBorn = new Float64Array(FLOAT_TEXT_CAPACITY);
  private readonly tCodes = new Uint32Array(FLOAT_TEXT_CAPACITY * FLOAT_TEXT_MAX_LEN);
  private texts = 0;

  constructor(capacity: number, riseTicks = DEFAULT_TEXT_RISE_TICKS) {
    this.capacity = Math.max(1, Math.floor(capacity));
    this.riseTicks = Math.max(1, Math.floor(riseTicks));
    const n = this.capacity;
    this.alive = new Uint8Array(n);
    this.px = new Float64Array(n);
    this.py = new Float64Array(n);
    this.vx = new Float64Array(n);
    this.vy = new Float64Array(n);
    this.gravity = new Float64Array(n);
    this.age = new Int32Array(n);
    this.life = new Int32Array(n);
    this.born = new Float64Array(n);
    this.layer = new Uint8Array(n);
    this.tables = new Array<Compiled | null>(n).fill(null);
  }

  /** Live particles plus live floating texts. */
  get live(): number {
    return this.particles + this.texts;
  }

  clear(): void {
    this.alive.fill(0);
    this.tAlive.fill(0);
    this.tables.fill(null);
    this.particles = 0;
    this.texts = 0;
  }

  /** Spawns `def.count` particles at (x, y). The oldest particles are replaced when the pool is full. */
  emit(def: EmitterDef, x: number, y: number, rng: Rng): void {
    const c = compile(def);
    const n = def.count[0] + rng.int(def.count[1] - def.count[0] + 1);
    for (let k = 0; k < n; k++) {
      const ang = (def.angle[0] + rng.next() * (def.angle[1] - def.angle[0])) * TO_RAD;
      const spd = def.speed[0] + rng.next() * (def.speed[1] - def.speed[0]);
      const life = def.life[0] + rng.int(def.life[1] - def.life[0] + 1);
      const i = this.takeSlot();
      this.alive[i] = 1;
      this.px[i] = x;
      this.py[i] = y;
      this.vx[i] = Math.cos(ang) * spd;
      this.vy[i] = -Math.sin(ang) * spd;
      this.gravity[i] = def.gravity;
      this.age[i] = 0;
      this.life[i] = life;
      this.born[i] = this.nextBorn++;
      this.layer[i] = c.layer;
      this.tables[i] = c;
    }
  }

  /**
   * Floating text starting at (x, y) (its first cell), living `ticks` ticks (at least 1), drawn in
   * `fg` and fading out. Copies the code points into a preallocated slot.
   */
  text(s: string, x: number, y: number, fg: number, ticks: number): void {
    const i = this.takeTextSlot();
    let len = 0;
    const base = i * FLOAT_TEXT_MAX_LEN;
    for (const ch of s) {
      if (len >= FLOAT_TEXT_MAX_LEN) break;
      this.tCodes[base + len++] = ch.codePointAt(0)!;
    }
    this.tAlive[i] = 1;
    this.tX[i] = x;
    this.tY[i] = y;
    this.tFg[i] = fg;
    this.tAge[i] = 0;
    this.tLife[i] = Math.max(1, Math.floor(ticks));
    this.tLen[i] = len;
    this.tBorn[i] = this.nextBorn++;
    this.texts++;
  }

  /** Advances every particle and text by one tick; expired ones are freed. */
  step(): void {
    for (let i = 0, n = this.capacity; i < n; i++) {
      if (this.alive[i] === 0) continue;
      const age = this.age[i]! + 1;
      if (age >= this.life[i]!) {
        this.alive[i] = 0;
        this.tables[i] = null;
        this.particles--;
        continue;
      }
      this.age[i] = age;
      this.vy[i] = this.vy[i]! + this.gravity[i]!;
      this.px[i] = this.px[i]! + this.vx[i]!;
      this.py[i] = this.py[i]! + this.vy[i]!;
    }
    for (let i = 0; i < FLOAT_TEXT_CAPACITY; i++) {
      if (this.tAlive[i] === 0) continue;
      const age = this.tAge[i]! + 1;
      if (age >= this.tLife[i]!) {
        this.tAlive[i] = 0;
        this.texts--;
      } else {
        this.tAge[i] = age;
      }
    }
  }

  /** Draws into `g`: glyph and foreground only. `camX` is subtracted from x; cells outside `clip` are skipped. */
  draw(g: GridBuffer, camX: number, clip: ClipRect, taken: Uint8Array | null = null): void {
    if (this.particles > 0) {
      for (let layer = 0; layer < PARTICLE_LAYERS; layer++) {
        for (let i = 0, n = this.capacity; i < n; i++) {
          if (this.alive[i] === 0 || this.layer[i] !== layer) continue;
          const cx = Math.round(this.px[i]! - camX);
          const cy = Math.round(this.py[i]!);
          if (cx < clip.x0 || cx >= clip.x1 || cy < clip.y0 || cy >= clip.y1) continue;
          const t = this.tables[i]!;
          const p = this.age[i]! / this.life[i]!;
          const gi = Math.min(t.glyphs.length - 1, Math.floor(p * t.glyphs.length));
          const ci = Math.min(t.colors.length - 1, Math.floor(p * t.colors.length));
          g.over(cx, cy, t.glyphs[gi]!, t.colors[ci]!);
          if (taken !== null) markTaken(taken, clip, cx, cy);
        }
      }
    }
    for (let i = 0; i < FLOAT_TEXT_CAPACITY; i++) {
      if (this.tAlive[i] === 0) continue;
      const age = this.tAge[i]!;
      const life = this.tLife[i]!;
      const cy = Math.round(this.tY[i]! - Math.floor(age / this.riseTicks));
      if (cy < clip.y0 || cy >= clip.y1) continue;
      const half = life >> 1;
      const fg = age < half ? this.tFg[i]! : dim(this.tFg[i]!, Math.floor((FADE_ONE * (life - age)) / (life - half)));
      const left = Math.round(this.tX[i]! - camX);
      const base = i * FLOAT_TEXT_MAX_LEN;
      for (let k = 0, len = this.tLen[i]!; k < len; k++) {
        const cx = left + k;
        if (cx < clip.x0 || cx >= clip.x1) continue;
        g.over(cx, cy, this.tCodes[base + k]!, fg);
        if (taken !== null) markTaken(taken, clip, cx, cy);
      }
    }
  }

  /** A free particle slot, or the oldest live one when none is free. */
  private takeSlot(): number {
    let oldest = 0;
    let oldestBorn = Infinity;
    for (let i = 0, n = this.capacity; i < n; i++) {
      if (this.alive[i] === 0) {
        this.particles++;
        return i;
      }
      if (this.born[i]! < oldestBorn) {
        oldestBorn = this.born[i]!;
        oldest = i;
      }
    }
    return oldest;
  }

  private takeTextSlot(): number {
    let oldest = 0;
    let oldestBorn = Infinity;
    for (let i = 0; i < FLOAT_TEXT_CAPACITY; i++) {
      if (this.tAlive[i] === 0) return i;
      if (this.tBorn[i]! < oldestBorn) {
        oldestBorn = this.tBorn[i]!;
        oldest = i;
      }
    }
    this.texts--;
    return oldest;
  }
}
