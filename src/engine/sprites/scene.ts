/**
 * A sprite scene: owns the instance pool, the particle system, a backdrop, the camera and screen
 * shake, steps everything by one simulation tick and draws it in depth order into the grid. A game
 * only needs "add this model here, play this, step, draw". `step` and `draw` allocate nothing.
 *
 * Decisions:
 *  - Depth: instances are drawn by `layer`, then by the row of the anchor (`round(y)`, without the
 *    tween offset, so a hop does not change who stands in front); equal keys keep the order they
 *    were added in (an insertion number is the last key, so the order is a function of layer, row
 *    and age alone, whatever intermediate depths were ever drawn). The scene keeps one ordered
 *    array; `step` and `draw` both re-sort it, so stepping never depends on whether `draw` ran (insertion sort, nearly
 *    sorted frame to frame) only when membership changed or some instance's layer or row differs
 *    from the keys of the last sort; otherwise it only compares.
 *  - Attachments: every instance the scene hands out is a member, but one that is attached
 *    (`parent !== null`) is stepped and drawn only through its base. Removing a base removes its
 *    attachments that came from this scene; removing an attachment detaches it.
 *  - Removal during `step` (from the event callback): the instance is detached at once and no longer
 *    stepped, but it is released to the pool only when the step ends, so the array being walked does
 *    not shift and the pool cannot hand the same object out again within that step. Instances added
 *    during a step are first stepped on the next one.
 *  - Dying sprites (`removeWith`): the effect plays to its end — its last tick is drawn at full
 *    progress (fully dissolved / fully faded) — and the instance is released by the step after it,
 *    before that step would expire the effect, so it never pops back. An untimed effect (`ticks` 0)
 *    releases the instance on the step after the effect is removed, as does any effect that is pushed
 *    out of a full effect stack. An attachment is stepped only through its base, so `removeWith` on
 *    one whose base is not a member of this scene (nothing would advance the effect) removes it at once.
 *  - Events: frame events go to `step`'s callback synchronously, in that same order, with the
 *    instance that fired them; an attachment's events come with the attachment (its `parent` is the
 *    base). A sprite being removed with `removeWith` still fires its events.
 *  - Camera: `camX` is the world column at screen column 0 (a whole number; `follow` writes whole
 *    numbers). `follow(x)` places world column `x` `CAMERA_LEAD` of the way across the viewport
 *    (`clip`), the hero seeing more of what lies ahead, and keeps the viewport inside
 *    `[worldMin, worldMax)`; a world narrower than the view is pinned to its left edge. The camera has
 *    no vertical offset: the 30 rows are the whole view.
 *  - Screen shake: a horizontal jitter of whole cells, `round((r·2−1) · amplitude · left/ticks)`, one
 *    number drawn from the step's `Rng` per shaking tick, decaying to 0. It is added to `camX` only
 *    when drawing (backdrop, sprites and particles alike), so `camX` and `follow` are unaffected; it
 *    may show up to `amplitude` cells beyond the world bounds. It is horizontal only because cells
 *    are about twice as tall as wide, so a one-row jump reads as a jolt of the whole picture. A new
 *    shake replaces the current one unless the current one is still stronger.
 *  - Culling: an instance whose anchor is more than `CULL_MARGIN` cells outside the viewport is not
 *    drawn at all; closer ones are drawn and clipped per cell.
 *  - Randomness: the shake of tweens and of the screen comes from the `Rng` given to `step` (through
 *    one stored function, no closure per tick), so a seeded `Rng` gives identical frames.
 *  - Pool limits: the pool starts at `instances` and grows up to `maxInstances` (default
 *    `POOL_MAX_CAPACITY`); past that `add` drops the spawn, warning once, and returns a stand-in
 *    instance that is inert: invisible, not a member, never stepped or drawn, ignored by `remove`, and
 *    refused by `attach` as base or child (every dropped spawn gets that same object, reset).
 *  - Front: a backdrop with `drawFront` is called once more after the particles, told which cells an instance or a
 *    particle wrote this frame (one byte per cell of the viewport, made when the viewport grows, filled only for
 *    such a backdrop). Without the hook nothing is tracked and the picture is the same.
 *  - `draw` only writes cells; clearing the grid (or a backdrop that paints every cell) is the
 *    caller's business.
 */
import type { GridBuffer } from '../grid';
import type { Rng } from '../rng';
import { drawInstance, type ClipRect } from './draw';
import type { SpriteEffectDef } from './effects';
import { addEffect, createInstance, detach, resetInstance, SpritePool, stepInstance, POOL_MAX_CAPACITY, type SpriteInstance } from './instance';
import { fallbackModel, SPRITE_LIMITS, type SpriteModel } from './model';
import { ParticleSystem } from './particles';

export interface Backdrop {
  /** Draws behind every sprite; `camX` already includes the screen shake. */
  draw(g: GridBuffer, camX: number, clip: ClipRect): void;
  /**
   * Draws in front of everything, after the instances and particles, with the same `camX`. `taken` says whether an
   * instance or a particle (a floating number is one) wrote that grid cell this frame; it holds only during the call.
   */
  drawFront?(g: GridBuffer, camX: number, clip: ClipRect, taken: (col: number, row: number) => boolean): void;
}

export interface SpriteSceneOptions {
  /** Initial pool size (instances and attachments alike). */
  instances: number;
  /** Particle capacity. */
  particles: number;
  /** Simulation ticks per second, for animation timing. */
  tickHz: number;
  /** Largest pool size; defaults to `POOL_MAX_CAPACITY`. */
  maxInstances?: number;
  /** Where pool warnings go; defaults to `console.warn`. */
  warn?: (message: string) => void;
}

/** Default viewport: the whole 80×30 grid. */
export const SCENE_VIEW = { cols: 80, rows: 30 } as const;
/** Fraction of the viewport width left of the followed point. */
export const CAMERA_LEAD = 1 / 3;
/** Instances whose anchor is this many cells outside the viewport are skipped; covers the widest model with an attachment. */
export const CULL_MARGIN = 2 * SPRITE_LIMITS.maxW;

const EMPTY_PALETTE = new Uint32Array(0);

function createOverflow(): SpriteInstance {
  const i = createInstance(fallbackModel('overflow'), EMPTY_PALETTE);
  i.inert = true;
  i.visible = false;
  return i;
}

/** Depth row of `y`; NaN counts as row 0 so it cannot look changed on every draw. */
function rowKey(y: number): number {
  const r = Math.round(y);
  return r === r ? r : 0;
}

export class SpriteScene {
  readonly particles: ParticleSystem;
  /** World column at screen column 0; a whole number. */
  camX = 0;
  /** World bounds `follow` keeps the viewport inside. */
  worldMin = -Infinity;
  worldMax = Infinity;
  /** Viewport on the grid; `x1`/`y1` exclusive. */
  clip: ClipRect = { x0: 0, y0: 0, x1: SCENE_VIEW.cols, y1: SCENE_VIEW.rows };
  backdrop: Backdrop | null = null;

  private readonly pool: SpritePool;
  private readonly tickHz: number;
  /** Returned by `add` when the pool is at its maximum. */
  private readonly overflow = createOverflow();

  /** Members in drawing order; the first `count` are in use. */
  private order: (SpriteInstance | null)[] = [];
  private keyLayer = new Float64Array(0);
  private keyRow = new Float64Array(0);
  /** Insertion number: the final tie-break, so the order is a function of (layer, row, age) only. */
  private keySeq = new Float64Array(0);
  private nextSeq = 0;
  private count = 0;
  private membershipChanged = false;
  private sorts = 0;

  /** Removed during the step in progress, released when it ends. */
  private pending: (SpriteInstance | null)[] = [];
  private pendingCount = 0;
  private stepping = false;

  /** Instances removed with an effect, released when it ends. */
  private retireInst: (SpriteInstance | null)[] = [];
  private retireDef: (SpriteEffectDef | null)[] = [];
  private retireCount = 0;

  private stepRng: Rng | null = null;
  /** Tween shake source, created once: draws from the `Rng` of the step in progress. */
  private readonly shakeSource = (): number => (this.stepRng === null ? 0.5 : this.stepRng.next());
  private shakeAmp = 0;
  private shakeTicks = 0;
  private shakeLeft = 0;
  private shakeOffset = 0;

  /** Cells instances and particles wrote this frame, a byte each, row by row of the clip; filled only for a `drawFront`. */
  private mask = new Uint8Array(0);
  /** Handed to `drawFront`, created once: whether the cell is in the clip and marked in `mask`. */
  private readonly isTaken = (col: number, row: number): boolean => {
    const c = this.clip;
    return col >= c.x0 && col < c.x1 && row >= c.y0 && row < c.y1 && this.mask[(row - c.y0) * (c.x1 - c.x0) + col - c.x0] === 1;
  };

  constructor(opts: SpriteSceneOptions) {
    this.tickHz = opts.tickHz;
    this.particles = new ParticleSystem(opts.particles);
    this.pool = new SpritePool(opts.instances, opts.warn, opts.maxInstances ?? POOL_MAX_CAPACITY);
    this.fitCapacity();
  }

  /** Live instances, attachments included. */
  get live(): number {
    return this.pool.live;
  }

  /** Length of the scene's own arrays; follows the pool's size. */
  get capacity(): number {
    return this.order.length;
  }

  get poolCapacity(): number {
    return this.pool.capacity;
  }

  /** How many times the drawing order has been sorted (diagnostics and tests). */
  get sortCount(): number {
    return this.sorts;
  }

  /** The current screen shake offset, in cells. */
  get shakeX(): number {
    return this.shakeOffset;
  }

  /** A fresh instance of `model` in the scene (see the pool limits above). */
  add(model: SpriteModel, palette: Uint32Array): SpriteInstance {
    const i = this.pool.acquire(model, palette);
    if (i === null) {
      resetInstance(this.overflow, model, palette);
      this.overflow.visible = false; // `resetInstance` made it visible
      return this.overflow;
    }
    this.fitCapacity();
    this.keySeq[this.count] = this.nextSeq++;
    this.order[this.count++] = i;
    this.membershipChanged = true;
    return i;
  }

  /** Takes `i` (and its attachments from this scene) out of the scene and back to the pool. */
  remove(i: SpriteInstance): void {
    if (!this.pool.has(i) || this.isPending(i)) return;
    if (i.parent !== null) detach(i.parent, i);
    if (this.stepping) this.pending[this.pendingCount++] = i;
    else this.release(i);
  }

  /** Starts `effect` on `i` and removes `i` once it has played to its end. */
  removeWith(i: SpriteInstance, effect: SpriteEffectDef, param: number): void {
    if (!this.pool.has(i) || this.isPending(i)) return;
    if (i.parent !== null && !this.pool.has(i.parent)) {
      this.remove(i); // nothing would step the effect
      return;
    }
    addEffect(i, effect, param);
    for (let k = 0; k < this.retireCount; k++) {
      if (this.retireInst[k] === i) {
        this.retireDef[k] = effect;
        return;
      }
    }
    this.retireInst[this.retireCount] = i;
    this.retireDef[this.retireCount++] = effect;
  }

  /** Shakes the view by up to `amplitude` cells, fading out over `ticks` ticks. */
  shake(amplitude: number, ticks: number): void {
    if (!(amplitude > 0) || !(ticks >= 1)) return;
    const current = this.shakeLeft > 0 ? (this.shakeAmp * this.shakeLeft) / this.shakeTicks : 0;
    if (current > amplitude) return;
    this.shakeAmp = amplitude;
    this.shakeTicks = Math.floor(ticks);
    this.shakeLeft = this.shakeTicks;
  }

  /** Moves the camera so world column `x` sits `CAMERA_LEAD` across the viewport, inside the world bounds. */
  follow(x: number): void {
    const c = this.clip;
    const want = Math.round(x) - c.x0 - Math.floor((c.x1 - c.x0) * CAMERA_LEAD);
    this.camX = Math.max(this.worldMin - c.x0, Math.min(want, this.worldMax - c.x1));
  }

  /** One simulation tick: screen shake, removals that are due, every instance, particles. */
  step(rng: Rng, onEvent: (i: SpriteInstance, name: string) => void): void {
    this.stepRng = rng;
    if (this.shakeLeft > 0) {
      this.shakeOffset = Math.round((rng.next() * 2 - 1) * ((this.shakeAmp * this.shakeLeft) / this.shakeTicks)) + 0;
      this.shakeLeft--;
    } else {
      this.shakeOffset = 0;
    }
    this.sortIfNeeded(); // step order depends on the simulation only, never on whether `draw` ran
    this.stepping = true;
    try {
      for (let k = 0; k < this.retireCount; k++) {
        const i = this.retireInst[k]!;
        if (effectEnded(i, this.retireDef[k]!)) this.remove(i);
      }
      const n = this.count;
      for (let k = 0; k < n; k++) {
        const i = this.order[k]!;
        if (i.parent !== null || this.isPending(i)) continue;
        stepInstance(i, this.tickHz, onEvent, this.shakeSource);
      }
    } finally {
      this.stepping = false;
      this.stepRng = null;
      for (let k = 0; k < this.pendingCount; k++) {
        this.release(this.pending[k]!);
        this.pending[k] = null;
      }
      this.pendingCount = 0;
    }
    this.particles.step();
  }

  /** Draws the backdrop, then the instances in depth order, then the particles, then the backdrop's front (if it has one). */
  draw(g: GridBuffer): void {
    const cam = this.camX + this.shakeOffset;
    const clip = this.clip;
    const backdrop = this.backdrop;
    const taken = backdrop?.drawFront === undefined ? null : this.clearedMask();
    if (backdrop !== null) backdrop.draw(g, cam, clip);
    this.sortIfNeeded();
    const lo = clip.x0 - CULL_MARGIN;
    const hi = clip.x1 + CULL_MARGIN;
    for (let k = 0; k < this.count; k++) {
      const i = this.order[k]!;
      if (i.parent !== null) continue;
      const sx = Math.round(i.x + i.dx) - cam;
      if (sx < lo || sx >= hi) continue;
      drawInstance(g, i, cam, clip, taken);
    }
    this.particles.draw(g, cam, clip, taken);
    if (taken !== null) backdrop!.drawFront!(g, cam, clip, this.isTaken);
  }

  /** Removes every instance and particle and stops the shake; camera, clip and backdrop stay. */
  clear(): void {
    if (this.stepping) {
      for (let k = 0; k < this.count; k++) this.remove(this.order[k]!);
    } else {
      while (this.count > 0) this.release(this.order[this.count - 1]!);
    }
    this.particles.clear();
    this.shakeLeft = 0;
    this.shakeOffset = 0;
  }

  /** The mask for this frame's cells, cleared; made anew only when the viewport has outgrown it. */
  private clearedMask(): Uint8Array {
    const c = this.clip;
    const cells = Math.max(0, c.x1 - c.x0) * Math.max(0, c.y1 - c.y0);
    if (this.mask.length < cells) this.mask = new Uint8Array(cells);
    else this.mask.fill(0);
    return this.mask;
  }

  private isPending(i: SpriteInstance): boolean {
    for (let k = 0; k < this.pendingCount; k++) if (this.pending[k] === i) return true;
    return false;
  }

  /** Releases `i` and, first, its attachments that belong to the scene. */
  private release(i: SpriteInstance): void {
    if (!this.pool.has(i)) return;
    // Backwards: releasing a child detaches it, shifting only the slots already visited.
    for (let k = i.attachmentCount - 1; k >= 0; k--) {
      const child = i.attachments[k]!.inst;
      if (child !== null && this.pool.has(child)) this.release(child);
    }
    this.unlist(i);
    this.pool.release(i);
  }

  /** Drops `i` from the drawing order (keeping the rest sorted) and from the retiring list. */
  private unlist(i: SpriteInstance): void {
    const order = this.order;
    for (let k = 0; k < this.count; k++) {
      if (order[k] !== i) continue;
      for (let j = k; j < this.count - 1; j++) {
        order[j] = order[j + 1]!;
        this.keyLayer[j] = this.keyLayer[j + 1]!;
        this.keyRow[j] = this.keyRow[j + 1]!;
        this.keySeq[j] = this.keySeq[j + 1]!;
      }
      order[--this.count] = null;
      break;
    }
    for (let k = 0; k < this.retireCount; k++) {
      if (this.retireInst[k] !== i) continue;
      const last = --this.retireCount;
      this.retireInst[k] = this.retireInst[last]!;
      this.retireDef[k] = this.retireDef[last]!;
      this.retireInst[last] = null;
      this.retireDef[last] = null;
      break;
    }
  }

  private sortIfNeeded(): void {
    const order = this.order;
    const n = this.count;
    const kl = this.keyLayer;
    const kr = this.keyRow;
    const ks = this.keySeq;
    let dirty = this.membershipChanged;
    for (let k = 0; k < n && !dirty; k++) {
      const i = order[k]!;
      dirty = i.layer !== kl[k] || rowKey(i.y) !== kr[k];
    }
    if (!dirty) return;
    for (let k = 0; k < n; k++) {
      const i = order[k]!;
      kl[k] = i.layer;
      kr[k] = rowKey(i.y);
    }
    // Insertion sort: close to linear on a nearly sorted array; the insertion number breaks ties.
    for (let k = 1; k < n; k++) {
      const i = order[k]!;
      const l = kl[k]!;
      const r = kr[k]!;
      const q = ks[k]!;
      let j = k - 1;
      while (j >= 0 && (kl[j]! > l || (kl[j] === l && (kr[j]! > r || (kr[j] === r && ks[j]! > q))))) {
        order[j + 1] = order[j]!;
        kl[j + 1] = kl[j]!;
        kr[j + 1] = kr[j]!;
        ks[j + 1] = ks[j]!;
        j--;
      }
      order[j + 1] = i;
      kl[j + 1] = l;
      kr[j + 1] = r;
      ks[j + 1] = q;
    }
    this.membershipChanged = false;
    this.sorts++;
  }

  /** Grows the scene's arrays to the pool's size (only when the pool has grown). */
  private fitCapacity(): void {
    const cap = this.pool.capacity;
    if (this.order.length >= cap) return;
    const grow = <T>(a: T[]): T[] => {
      const out = new Array<T>(cap).fill(null as T);
      for (let k = 0; k < a.length; k++) out[k] = a[k]!;
      return out;
    };
    this.order = grow(this.order);
    this.pending = grow(this.pending);
    this.retireInst = grow(this.retireInst);
    this.retireDef = grow(this.retireDef);
    const kl = new Float64Array(cap);
    kl.set(this.keyLayer);
    this.keyLayer = kl;
    const kr = new Float64Array(cap);
    kr.set(this.keyRow);
    this.keyRow = kr;
    const ks = new Float64Array(cap);
    ks.set(this.keySeq);
    this.keySeq = ks;
  }
}

/** Whether `def` on `i` has played to its end (or is gone). */
function effectEnded(i: SpriteInstance, def: SpriteEffectDef): boolean {
  for (let k = 0; k < i.effectCount; k++) {
    const e = i.effects[k]!;
    if (e.def === def) return def.ticks > 0 && e.elapsed >= def.ticks;
  }
  return true;
}
