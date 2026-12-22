/**
 * What a fight holds besides its entities, all in fixed pools allocated once per simulation: the enemies of the room
 * still waiting to enter, projectiles and hazards in flight, the dead playing their fall, the line of enemies sorted
 * by distance, and the scratch objects hit resolution writes into. Nothing here is saved: a delve is never saved
 * mid-fight (a save loads per the checkpoint rule).
 */

import type { EffectSpec, Id, SpriteInstance, SpriteScene } from '@openascii/sdk';
import { newHitResult, type DamagePart, type HitInput } from '../game/damage';
import { COMBAT_LIMITS } from '../game/defs';
import { ELITE_LIMITS } from '../game/elites';

/** Pool sizes. A spawn past a full pool is dropped (projectile, hazard) or not queued (waiting enemies). */
export const ARENA_LIMITS = Object.freeze({ projectiles: 32, hazards: 8, waiting: 96, corpses: 24, damageTypes: 16 });

/** The damage of one blow, taken when it is loosed (a projectile's shooter may be gone by the time it lands). */
export interface HitSnapshot extends HitInput {
  parts: DamagePart[];
  /** Effects applied to whoever the blow damages; null for none. */
  cast: readonly EffectSpec[] | null;
}

export interface Projectile {
  active: boolean;
  /** World column of its point. */
  x: number;
  /** +1 flies right (the hero's), -1 left (the monsters'). */
  dir: 1 | -1;
  /** Columns per tick. */
  speed: number;
  /** Columns it may still fly before it falls. */
  left: number;
  /** The side that loosed it: it hits the first unit of the other. */
  team: 0 | 1;
  src: number;
  hit: HitSnapshot;
  sprite: SpriteInstance | null;
}

export interface Hazard {
  active: boolean;
  /** World column of its middle, and its width in columns. */
  x: number;
  width: number;
  /** Ticks until it strikes. */
  warn: number;
  team: 0 | 1;
  src: number;
  hit: HitSnapshot;
  /** Its mark on the ground, one model per `markWidth` columns across its width: `marks[0..markCount)`. */
  marks: (SpriteInstance | null)[];
  markCount: number;
}

/** An enemy of the room that has not entered yet. */
export interface Waiting {
  def: Id;
  /** Where the room puts it (world column). */
  x: number;
  /** Its elite modifiers, `mods[0..modCount)` (`ELITE_LIMITS.maxModifiers` slots); none for a plain enemy. */
  readonly mods: Id[];
  modCount: number;
  /** One a splitter left (`spawnChild`): its life (0: an ordinary enemy), its damage and the boss it falls with. */
  childLife: number;
  childDamage: number;
  childSummoner: number;
}

/** A dead creature's sprite playing its fall; it dissolves once the fall ends (or after `ticks`). */
export interface Corpse {
  sprite: SpriteInstance | null;
  ticks: number;
}

/** Part objects kept for each snapshot (`parts` is a view over them, so filling it allocates nothing). */
const partPools = new WeakMap<HitSnapshot, DamagePart[]>();

/** A new empty snapshot with its own part pool (made once, then reused). */
export function newSnapshot(): HitSnapshot {
  const s: HitSnapshot = { parts: [], critChance: 0, critMult: 1, cast: null };
  partPools.set(
    s,
    Array.from({ length: ARENA_LIMITS.damageTypes }, () => ({ type: '' as Id, amount: 0 })),
  );
  return s;
}

/** Empties `s` (no allocation). */
export function clearSnapshot(s: HitSnapshot): void {
  s.parts.length = 0;
  s.critChance = 0;
  s.critMult = 1;
  s.cast = null;
}

/** Adds a part to `s`; false when `s` holds `ARENA_LIMITS.damageTypes` parts already. */
export function addPart(s: HitSnapshot, type: Id, amount: number): boolean {
  const pool = partPools.get(s)!;
  const n = s.parts.length;
  if (n >= pool.length) return false;
  const p = pool[n]!;
  p.type = type;
  p.amount = amount;
  s.parts.push(p);
  return true;
}

/** Copies `from` into `to` (no allocation). */
export function copySnapshot(to: HitSnapshot, from: HitSnapshot): void {
  clearSnapshot(to);
  for (let i = 0; i < from.parts.length; i++) addPart(to, from.parts[i]!.type, from.parts[i]!.amount);
  to.critChance = from.critChance;
  to.critMult = from.critMult;
  to.cast = from.cast;
}

/** Most mark models one hazard lays: one per column of the widest hazard data may give. */
export const HAZARD_MARKS = COMBAT_LIMITS.maxHazardWidth;

/** Takes `h`'s marks off the ground at once (`scene.remove`). */
export function clearMarks(h: Hazard, scene: SpriteScene): void {
  for (let i = 0; i < h.markCount; i++) {
    const m = h.marks[i];
    if (m !== null && m !== undefined) scene.remove(m);
    h.marks[i] = null;
  }
  h.markCount = 0;
}

export class Arena {
  readonly projectiles: Projectile[] = [];
  readonly hazards: Hazard[] = [];
  readonly waiting: Waiting[] = [];
  /** Waiting enemies of the room: `waiting[next..count)` have not entered yet. */
  waitingCount = 0;
  waitingNext = 0;
  readonly corpses: Corpse[] = [];
  /** Live enemies nearest the hero first, rebuilt each tick; those lying in wait (`hidden`) are not in it. */
  readonly order: number[] = [];
  /** Ticks of the room's fight in which nothing happened, and whether that went on so long that enemies are now drawn in (`STALL`). */
  stallTicks = 0;
  stalled = false;
  /** The hero's column at the end of the last tick of the fight. */
  heroX = 0;
  /** Scratch: the blow being dealt, and the result of resolving it. */
  readonly blow: HitSnapshot = newSnapshot();
  readonly result = newHitResult();

  constructor() {
    for (let i = 0; i < ARENA_LIMITS.projectiles; i++)
      this.projectiles.push({ active: false, x: 0, dir: 1, speed: 0, left: 0, team: 0, src: 0, hit: newSnapshot(), sprite: null });
    for (let i = 0; i < ARENA_LIMITS.hazards; i++)
      this.hazards.push({ active: false, x: 0, width: 0, warn: 0, team: 0, src: 0, hit: newSnapshot(), marks: Array<SpriteInstance | null>(HAZARD_MARKS).fill(null), markCount: 0 });
    for (let i = 0; i < ARENA_LIMITS.waiting; i++) this.waiting.push({ def: '' as Id, x: 0, mods: Array<Id>(ELITE_LIMITS.maxModifiers).fill('' as Id), modCount: 0, childLife: 0, childDamage: 0, childSummoner: 0 });
    for (let i = 0; i < ARENA_LIMITS.corpses; i++) this.corpses.push({ sprite: null, ticks: 0 });
  }

  /** Enemies of the room still waiting to enter. */
  get waitingLeft(): number {
    return this.waitingCount - this.waitingNext;
  }

  /** Drops the projectiles and hazards in flight; their sprites leave `scene`. */
  dropInFlight(scene: SpriteScene): void {
    for (const p of this.projectiles) {
      if (p.sprite !== null) scene.remove(p.sprite);
      p.sprite = null;
      p.active = false;
    }
    for (const h of this.hazards) {
      clearMarks(h, scene);
      h.active = false;
    }
  }

  /** Drops everything in flight, waiting or falling; their sprites leave `scene`. */
  clear(scene: SpriteScene): void {
    this.dropInFlight(scene);
    for (const k of this.corpses) {
      if (k.sprite !== null) scene.remove(k.sprite);
      k.sprite = null;
    }
    this.waitingCount = 0;
    this.waitingNext = 0;
    this.order.length = 0;
    this.stallTicks = 0;
    this.stalled = false;
  }
}
