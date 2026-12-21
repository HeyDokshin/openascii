/**
 * Sprite instances: a model placed in the scene with position, facing, palette, animation state,
 * offset tweens, attachments and draw-time effects, plus a pool so spawning during play reuses
 * objects. Every slot array is allocated once, sized by the named limits; `stepInstance` allocates
 * nothing.
 *
 * Decisions:
 *  - Tweens: three slots (`TWEEN_SLOT`): `motion` (lunge, knockback, drop-in, rise), `bob` (walk
 *    cycle) and `shake`, so a walking sprite can be knocked back and shaken at once. Their offsets
 *    are summed into `dx`/`dy` on every step.
 *  - Facing and tweens: a tween's direction is fixed when it starts (`tween(..., dir)`, default the
 *    facing at that moment) and is not changed by turning later; a knockback keeps pushing away from
 *    the attacker even if the victim turns. The offset is in world cells, so it is not mirrored again
 *    at draw time.
 *  - Attachments: the child's anchor sits on the base's attach point for the current frame (frame
 *    point over model point, taken from the mirrored model when the base faces left). The child's own
 *    `x`, `y` and `facing` are ignored while attached: it is drawn facing the way the base faces, at
 *    the point plus its own tween offset. It animates and runs its own effects; the base's effects
 *    are applied to it after its own. Drawing recurses one level.
 *  - Effects: re-adding an effect already active restarts it with the new `param`; with every slot in
 *    use the oldest is dropped. See `effects.ts` for timing.
 *  - Parent back-pointer: an attached instance knows its base (`parent`). `attach` moves a child that
 *    is already attached elsewhere; releasing an attached instance detaches it from its base first,
 *    so a base never keeps a slot pointing at an instance the pool has handed out again.
 *  - Pool at capacity: it grows by `POOL_GROWTH_FACTOR` (allocating the new instances in one go) up
 *    to its maximum (`POOL_MAX_CAPACITY` unless given), reporting through `warn` the first time it
 *    grows. At the maximum `acquire` returns null (the spawn is dropped) and warns the first time
 *    only. Releasing an instance also releases attachments that are live in the same pool; others
 *    are only detached.
 */
import { newAnimState, stepAnim, type AnimState } from './animator';
import type { ActiveEffect, SpriteEffectDef } from './effects';
import { mirrorModel } from './mirror';
import { fallbackModel, type SpriteModel } from './model';
import { stepTween, type TweenPreset, type TweenSlot } from './tween';

export const SPRITE_INSTANCE_LIMITS = { maxAttachments: 4, maxEffects: 4 };

/** Tween slot indices; the offsets of all slots add up. */
export const TWEEN_SLOT = { motion: 0, bob: 1, shake: 2 } as const;
export const TWEEN_SLOT_COUNT = 3;

/** A full pool grows to this many times its size. */
export const POOL_GROWTH_FACTOR = 2;
/** Default upper bound of a pool's size; past it spawns are dropped. */
export const POOL_MAX_CAPACITY = 1024;

export interface Attachment {
  point: string;
  /** null = empty slot. */
  inst: SpriteInstance | null;
  behind: boolean;
}

export interface SpriteInstance {
  model: SpriteModel;
  /** Left-facing copy of `model` (the model itself when it does not mirror). */
  left: SpriteModel;
  /** Colour per role index; roles past its end draw in the grid's default colour. */
  palette: Uint32Array;
  /** Anchor position in cells, fractional; rounded at draw time. */
  x: number;
  y: number;
  /** Sum of the tween offsets, written by `stepInstance`. */
  dx: number;
  dy: number;
  facing: 1 | -1;
  /** Draw order for scenes, lower first. */
  layer: number;
  visible: boolean;
  anim: AnimState;
  /** `TWEEN_SLOT_COUNT` slots. */
  tweens: TweenSlot[];
  /** The instance this one is attached to, or null. Maintained by `attach`/`detach`. */
  parent: SpriteInstance | null;
  /** `maxAttachments` slots; the first `attachmentCount` are in use. */
  attachments: Attachment[];
  attachmentCount: number;
  /** `maxEffects` slots, applied in order; the first `effectCount` are in use. */
  effects: ActiveEffect[];
  effectCount: number;
  /** True for the scene's overflow stand-in: `attach` refuses it as base or child. */
  inert: boolean;
  /** Step epoch of the last `stepInstance` that advanced this instance as an attachment. */
  stamp: number;
}

const mirrors = new WeakMap<SpriteModel, SpriteModel>();

/** The left-facing copy of `m`, computed once per model. */
export function leftModel(m: SpriteModel): SpriteModel {
  let l = mirrors.get(m);
  if (l === undefined) {
    l = mirrorModel(m);
    mirrors.set(m, l);
  }
  return l;
}

export function createInstance(model: SpriteModel, palette: Uint32Array): SpriteInstance {
  const tweens: TweenSlot[] = [];
  for (let k = 0; k < TWEEN_SLOT_COUNT; k++) tweens.push({ preset: null, t: 0, dir: 1 });
  const attachments: Attachment[] = [];
  for (let k = 0; k < SPRITE_INSTANCE_LIMITS.maxAttachments; k++) attachments.push({ point: '', inst: null, behind: false });
  const effects: ActiveEffect[] = [];
  for (let k = 0; k < SPRITE_INSTANCE_LIMITS.maxEffects; k++) effects.push({ def: null, param: 0, elapsed: 0 });
  return {
    model,
    left: leftModel(model),
    palette,
    x: 0,
    y: 0,
    dx: 0,
    dy: 0,
    facing: 1,
    layer: 0,
    visible: true,
    anim: newAnimState(),
    tweens,
    parent: null,
    attachments,
    attachmentCount: 0,
    effects,
    effectCount: 0,
    inert: false,
    stamp: 0,
  };
}

/** Returns `i` to the state `createInstance(model, palette)` gives, reusing its objects. */
export function resetInstance(i: SpriteInstance, model: SpriteModel, palette: Uint32Array): void {
  i.model = model;
  i.left = leftModel(model);
  i.palette = palette;
  i.x = 0;
  i.y = 0;
  i.dx = 0;
  i.dy = 0;
  i.facing = 1;
  i.layer = 0;
  i.visible = true;
  const a = i.anim;
  a.action = 'idle';
  a.frame = 0;
  a.ticksInFrame = -1;
  a.speed = 1;
  a.queued = null;
  a.fallback = 'idle';
  a.done = false;
  for (const t of i.tweens) {
    t.preset = null;
    t.t = 0;
    t.dir = 1;
  }
  if (i.parent !== null) detach(i.parent, i);
  clearAttachments(i);
  for (const e of i.effects) {
    e.def = null;
    e.param = 0;
    e.elapsed = 0;
  }
  i.effectCount = 0;
}

/** Empties every slot, clearing the parent of the children that were pinned to `i`. */
function clearAttachments(i: SpriteInstance): void {
  for (const at of i.attachments) {
    if (at.inst !== null && at.inst.parent === i) at.inst.parent = null;
    at.inst = null;
    at.point = '';
    at.behind = false;
  }
  i.attachmentCount = 0;
}

/**
 * Swaps the model (a mod unloaded it, or a creature changes shape); the animation state is kept and
 * a missing action falls back to `idle` on the next step. `palette` replaces the palette when given.
 */
export function setModel(i: SpriteInstance, model: SpriteModel, palette?: Uint32Array): void {
  i.model = model;
  i.left = leftModel(model);
  if (palette !== undefined) i.palette = palette;
}

/**
 * Pins `child` to `base`'s point `point`, first detaching it from any other base. False when the
 * slots are full, `child` is `base` or either is inert (then nothing changes).
 */
export function attach(base: SpriteInstance, point: string, child: SpriteInstance, behind = false): boolean {
  if (child === base || child.inert || base.inert || base.attachmentCount >= base.attachments.length) return false;
  if (child.parent !== null) detach(child.parent, child);
  child.parent = base;
  const slot = base.attachments[base.attachmentCount++]!;
  slot.point = point;
  slot.inst = child;
  slot.behind = behind;
  return true;
}

/** Unpins `child`, keeping the order of the rest. False when it was not attached. */
export function detach(base: SpriteInstance, child: SpriteInstance): boolean {
  const list = base.attachments;
  const n = base.attachmentCount;
  for (let k = 0; k < n; k++) {
    if (list[k]!.inst !== child) continue;
    const removed = list[k]!;
    for (let j = k; j < n - 1; j++) list[j] = list[j + 1]!;
    if (child.parent === base) child.parent = null;
    removed.inst = null;
    removed.point = '';
    removed.behind = false;
    list[n - 1] = removed;
    base.attachmentCount = n - 1;
    return true;
  }
  return false;
}

/** Starts `def` with `param` (see `effects.ts` for what each built-in does with it). */
export function addEffect(i: SpriteInstance, def: SpriteEffectDef, param: number): void {
  const list = i.effects;
  for (let k = 0; k < i.effectCount; k++) {
    const e = list[k]!;
    if (e.def === def) {
      e.param = param;
      e.elapsed = 0;
      return;
    }
  }
  if (i.effectCount >= list.length) removeAt(i, 0);
  const e = list[i.effectCount++]!;
  e.def = def;
  e.param = param;
  e.elapsed = 0;
}

/** Removes `def` if active. */
export function removeEffect(i: SpriteInstance, def: SpriteEffectDef): boolean {
  for (let k = 0; k < i.effectCount; k++) {
    if (i.effects[k]!.def === def) {
      removeAt(i, k);
      return true;
    }
  }
  return false;
}

/** Removes the effect at `k`, keeping the order of the rest (the slot object moves to the end). */
function removeAt(i: SpriteInstance, k: number): void {
  const list = i.effects;
  const n = i.effectCount;
  const removed = list[k]!;
  for (let j = k; j < n - 1; j++) list[j] = list[j + 1]!;
  removed.def = null;
  removed.param = 0;
  removed.elapsed = 0;
  list[n - 1] = removed;
  i.effectCount = n - 1;
}

/** Starts `preset` in tween slot `slot`; `dir` defaults to the current facing and is then fixed. */
export function tween(i: SpriteInstance, slot: number, preset: TweenPreset, dir: 1 | -1 = i.facing): void {
  const s = i.tweens[slot];
  if (s === undefined) return;
  s.preset = preset;
  s.t = 0;
  s.dir = dir;
}

// Event forwarding without a closure per call: the instance and callback of the step in progress
// (saved and restored, so a callback may step another instance).
let eventInst: SpriteInstance | null = null;
let eventCb: ((i: SpriteInstance, name: string) => void) | null = null;
function forwardEvent(name: string): void {
  if (eventInst !== null && eventCb !== null) eventCb(eventInst, name);
}

const offset = { dx: 0, dy: 0 };
let stepEpoch = 0;

function stepOne(i: SpriteInstance, tickHz: number, onEvent: (i: SpriteInstance, name: string) => void, shake: () => number): void {
  const prevInst = eventInst;
  const prevCb = eventCb;
  eventInst = i;
  eventCb = onEvent;
  try {
    stepAnim(i.anim, i.model, tickHz, forwardEvent);
  } finally {
    eventInst = prevInst;
    eventCb = prevCb;
  }
  let dx = 0;
  let dy = 0;
  for (let k = 0; k < i.tweens.length; k++) {
    stepTween(i.tweens[k]!, offset, shake);
    dx += offset.dx;
    dy += offset.dy;
  }
  i.dx = dx;
  i.dy = dy;
  for (let k = 0; k < i.effectCount; ) {
    const e = i.effects[k]!;
    const ticks = e.def!.ticks;
    if (ticks > 0 && ++e.elapsed > ticks) removeAt(i, k);
    else k++;
  }
}

/**
 * Advances one simulation tick: animation (frame events go to `onEvent` with the instance that
 * fired them), tweens, effects, then each attachment the same way, in slot order; an attachment
 * detached by a callback is not stepped if it has not been yet, and no other one is skipped.
 * Allocation-free.
 */
export function stepInstance(i: SpriteInstance, tickHz: number, onEvent: (i: SpriteInstance, name: string) => void, shake: () => number): void {
  stepOne(i, tickHz, onEvent, shake);
  // A callback may attach or detach (shifting the slots): each attachment is stepped once, found by
  // its stamp rather than by a position that may have moved.
  const epoch = ++stepEpoch;
  for (let k = 0; k < i.attachmentCount; ) {
    const child = i.attachments[k]!.inst;
    if (child === null || child.stamp === epoch) {
      k++;
      continue;
    }
    child.stamp = epoch;
    stepOne(child, tickHz, onEvent, shake);
    k = 0;
  }
}

const EMPTY_PALETTE = new Uint32Array(0);
/** Model held by free pool instances until `acquire` sets the real one. */
const POOL_PLACEHOLDER = fallbackModel('pool');

/** Reusable instances; `acquire` returns one reset to a fresh state. */
export class SpritePool {
  private readonly free: SpriteInstance[] = [];
  private readonly inUse = new Set<SpriteInstance>();
  private readonly warn: (message: string) => void;
  private warnedGrow = false;
  private warnedDrop = false;
  private size = 0;
  /** Largest size the pool grows to. */
  readonly maxCapacity: number;

  /** `maxCapacity` defaults to `POOL_MAX_CAPACITY` and is never below `capacity`. */
  constructor(capacity: number, warn: (message: string) => void = (m) => console.warn(m), maxCapacity = POOL_MAX_CAPACITY) {
    this.warn = warn;
    const initial = Math.max(1, Math.floor(capacity) || 1);
    this.maxCapacity = Math.max(initial, Math.floor(maxCapacity) || 0);
    this.grow(initial);
  }

  /** Instances owned by the pool, live or free. */
  get capacity(): number {
    return this.size;
  }

  get live(): number {
    return this.inUse.size;
  }

  /** Whether `i` is live in this pool. */
  has(i: SpriteInstance): boolean {
    return this.inUse.has(i);
  }

  /** An instance reset to a fresh state, or null when the pool is at its maximum and all are live. */
  acquire(model: SpriteModel, palette: Uint32Array): SpriteInstance | null {
    if (this.free.length === 0) {
      if (this.size >= this.maxCapacity) {
        if (!this.warnedDrop) {
          this.warnedDrop = true;
          this.warn(`[sprites] pool at its maximum of ${this.maxCapacity} instances; dropping spawns`);
        }
        return null;
      }
      const next = Math.min(this.maxCapacity, this.size * POOL_GROWTH_FACTOR);
      if (!this.warnedGrow) {
        this.warnedGrow = true;
        this.warn(`[sprites] pool of ${this.size} instances exhausted; growing to ${next}`);
      }
      this.grow(next - this.size);
    }
    const i = this.free.pop()!;
    resetInstance(i, model, palette);
    this.inUse.add(i);
    return i;
  }

  /**
   * Returns `i` (and its attachments from this pool) to the pool, detaching `i` from its base if it
   * is attached. Releasing twice is ignored.
   */
  release(i: SpriteInstance): void {
    if (!this.inUse.delete(i)) return;
    if (i.parent !== null) detach(i.parent, i);
    for (let k = 0; k < i.attachmentCount; k++) {
      const child = i.attachments[k]!.inst;
      if (child !== null && this.inUse.delete(child)) {
        clearAttachments(child);
        this.free.push(child);
      }
    }
    clearAttachments(i);
    this.free.push(i);
  }

  private grow(n: number): void {
    for (let k = 0; k < n; k++) this.free.push(createInstance(POOL_PLACEHOLDER, EMPTY_PALETTE));
    this.size += n;
  }
}
