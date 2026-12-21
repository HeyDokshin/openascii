/**
 * Hit resolution and depth scaling: pure. Knows stats only as the numbers it is given.
 *
 * A hit is one or more damage parts (a type and an amount). In order:
 *  1. Two numbers are drawn from the Rng, always both, whatever happens: the block roll, then the crit roll.
 *  2. Block (the defender's `block`, capped at `DEFENCE_CAPS.block`): a blocked hit does nothing at all.
 *  3. Each part is reduced by the defender's resistance to its type (capped at `DEFENCE_CAPS.resist`, floored at
 *     `HIT_LIMITS.resistFloor`), and a physical part by armour too: `armourScale / (armourScale + armour)` of it
 *     passes, so armour equal to `armourScale` halves it, and no armour makes anything immune.
 *  4. A crit (the attacker's `critChance`) multiplies the sum by `critMult` (at least 1).
 *  5. The result is rounded, at least 1 and at most `HIT_LIMITS.maxDamage`.
 * Bad numbers (NaN, negative armour, an endless amount) read as nothing or are capped; nothing here can heal.
 */

import type { Id, Rng } from '@openascii/sdk';
import { DEFENCE_CAPS, PHYSICAL } from './stats';

export interface DamagePart {
  type: Id;
  amount: number;
}

export interface HitInput {
  parts: readonly DamagePart[];
  /** Chance (0..1) that the hit is critical. */
  critChance: number;
  critMult: number;
}

export interface DefenceInput {
  armour: number;
  /** Chance (0..1) to block the hit. */
  block: number;
  /** The armour that halves physical damage (core's `armourScale` setting). */
  armourScale: number;
  /** The defender's resistance (a share) to damage of `type`. */
  resist(type: Id): number;
}

export interface HitResult {
  /** Damage done (0 when blocked). */
  amount: number;
  crit: boolean;
  blocked: boolean;
  /** The type of the part that did the most damage (shown as the number's colour). */
  type: Id;
}

/** Bounds every hit keeps whatever the stats say. */
export const HIT_LIMITS = Object.freeze({
  /** Lowest resistance: −1 doubles the damage of that type. */
  resistFloor: -1,
  /** Most damage one hit can do. */
  maxDamage: 1e9,
});

/** Largest factor depth may multiply a monster's numbers by. */
export const DEPTH_SCALE_MAX = 1000;

export const newHitResult = (): HitResult => ({ amount: 0, crit: false, blocked: false, type: PHYSICAL });

/** `v` within `lo..hi`; NaN reads as `fallback`. */
const clamp = (v: number, lo: number, hi: number, fallback = 0): number => (v === v ? Math.min(hi, Math.max(lo, v)) : fallback);

/** Resolves one hit into `out` (a new result when not given); allocates nothing with `out`. */
export function resolveHit(att: HitInput, def: DefenceInput, rng: Rng, out: HitResult = newHitResult()): HitResult {
  const blockRoll = rng.next();
  const critRoll = rng.next();
  out.type = PHYSICAL;
  out.crit = false;
  if (blockRoll < clamp(def.block, 0, DEFENCE_CAPS.block)) {
    out.amount = 0;
    out.blocked = true;
    return out;
  }
  out.blocked = false;
  const scale = def.armourScale > 0 ? def.armourScale : 1;
  const armour = clamp(def.armour, 0, Number.MAX_VALUE);
  let total = 0;
  let best = -1;
  const parts = att.parts;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    let v = clamp(p.amount, 0, HIT_LIMITS.maxDamage);
    v *= 1 - clamp(def.resist(p.type), HIT_LIMITS.resistFloor, DEFENCE_CAPS.resist);
    if (p.type === PHYSICAL) v *= scale / (scale + armour);
    total += v;
    if (v > best) {
      best = v;
      out.type = p.type;
    }
  }
  if (critRoll < clamp(att.critChance, 0, 1)) {
    out.crit = true;
    total *= clamp(att.critMult, 1, HIT_LIMITS.maxDamage, 1);
  }
  out.amount = Math.min(HIT_LIMITS.maxDamage, Math.max(1, Math.round(total)));
  return out;
}

/** What depth `depth` multiplies a monster's number by when it grows `coef` per depth below the first: finite, 1..DEPTH_SCALE_MAX. */
export function depthScale(coef: number, depth: number): number {
  const c = clamp(coef, 0, DEPTH_SCALE_MAX);
  const below = clamp(Math.floor(depth) - 1, 0, DEPTH_SCALE_MAX);
  return clamp(1 + c * below, 1, DEPTH_SCALE_MAX, 1);
}
