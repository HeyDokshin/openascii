/**
 * Elite enemies: `enemy_modifiers` entries and how one or more of them make an elite of a base enemy. Pure: no world
 * access.
 *
 * An elite is a base enemy plus 1..`ELITE_LIMITS.maxModifiers` modifiers. Each modifier multiplies its life, damage
 * and speed, adds a ward (a share of its life absorbed before life) and leech (a share of the damage its blows deal
 * returns to it as life), changes its stats (`mods`, e.g. armour, attack speed), puts effects on whom its blows
 * damage (`onHit`) and on its death (`onDeath`, run from it as it falls), and gives it an aura, a palette, an epithet
 * (`nameAffix`) and extra loot. Mod data is untrusted: every number is bounded when the data loads, and the composed
 * numbers are capped again (`eliteNumbers`), so stacked modifiers never produce Infinity or NaN.
 */

import { EffectSpecSchema, IdSchema, RefSchema, z, type Id, type Rng } from '@openascii/sdk';

export const ELITE_LIMITS = Object.freeze({
  /** Modifiers of one enemy. */
  maxModifiers: 3,
  /** Stat changes of one modifier. */
  maxStatMods: 8,
  /** Effects of one modifier, on hit and on death each. */
  maxEffects: 4,
  /** Life and damage multipliers: of one modifier, and of all of an enemy's together. */
  minMul: 0.1,
  maxMul: 10,
  /** Speed multipliers, the same way. */
  minSpeedMul: 0.25,
  maxSpeedMul: 3,
  /** The largest ward, as a share of max life. */
  maxWard: 2,
  /** A stat change's largest flat or percentage value, and its largest multiplier. */
  maxStatValue: 1e4,
  maxStatMul: 10,
  /** Characters of an epithet. */
  maxAffix: 24,
  maxWeight: 1e6,
});
const L = ELITE_LIMITS;

/** A stat change `{ stat, op, value }` from data (blessings, curses, modifiers); bounded. */
export const StatModSpecSchema = z
  .object({ stat: IdSchema, op: z.enum(['flat', 'add_pct', 'mul']), value: z.number().min(-L.maxStatValue).max(L.maxStatValue) })
  .refine((m) => m.op !== 'mul' || (m.value > 0 && m.value <= L.maxStatMul), `a "mul" change's value must be above 0 and at most ${L.maxStatMul}`);
export type StatModSpec = z.infer<typeof StatModSpecSchema>;

const mul = (lo: number, hi: number) => z.number().min(lo).max(hi).default(1);

export const EnemyModifierDefSchema = z.object({
  /** What it does, in a word or two ("Swift"). */
  name: z.string().min(1),
  /** The epithet an elite with it is called by: a noun, shown as `Name «Epithet»`. */
  nameAffix: z.string().min(1).max(L.maxAffix),
  /** Changes to the elite's stats. */
  mods: z.array(StatModSpecSchema).max(L.maxStatMods).default([]),
  /** Multipliers of its life, the damage of its blows and its walking speed. */
  life: mul(L.minMul, L.maxMul),
  damage: mul(L.minMul, L.maxMul),
  speed: mul(L.minSpeedMul, L.maxSpeedMul),
  /** Damage absorbed before life, as a share of its max life (renewed on no timer: it lasts the fight). */
  ward: z.number().min(0).max(L.maxWard).default(0),
  /** Share of the damage its blows deal that it regains as life. */
  leech: z.number().min(0).max(1).default(0),
  /** Effects on whom its blows damage, besides its attack's own. */
  onHit: z.array(EffectSpecSchema).max(L.maxEffects).optional(),
  /** Effects run from it as it dies (target: the dying elite, e.g. `core:damage_area` strikes the hero near it). */
  onDeath: z.array(EffectSpecSchema).max(L.maxEffects).optional(),
  /** The model pinned at its feet, behind it, and the palette of both (a `palettes` entry). */
  aura: IdSchema,
  palette: IdSchema.optional(),
  /** A loot table (or tag) rolled when it dies, besides its own and every elite's. */
  loot: RefSchema.optional(),
  /** Relative chance of being picked; 0 never. */
  weight: z.number().min(0).max(L.maxWeight).default(1),
});
export type EnemyModifierDef = z.infer<typeof EnemyModifierDefSchema>;

/** The composed numbers of an elite's modifiers. */
export interface EliteNumbers {
  life: number;
  damage: number;
  speed: number;
  ward: number;
  leech: number;
}

export const newEliteNumbers = (): EliteNumbers => ({ life: 1, damage: 1, speed: 1, ward: 0, leech: 0 });

const clamp = (v: number, lo: number, hi: number, dflt: number): number => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);

/** Composes `mods` into `out` (no allocation): multipliers multiply, ward and leech add; each capped by `ELITE_LIMITS`. */
export function eliteNumbers(mods: readonly EnemyModifierDef[], out: EliteNumbers): EliteNumbers {
  let life = 1;
  let damage = 1;
  let speed = 1;
  let ward = 0;
  let leech = 0;
  for (let i = 0; i < mods.length; i++) {
    const m = mods[i]!;
    life = clamp(life * m.life, L.minMul, L.maxMul, life);
    damage = clamp(damage * m.damage, L.minMul, L.maxMul, damage);
    speed = clamp(speed * m.speed, L.minSpeedMul, L.maxSpeedMul, speed);
    ward = clamp(ward + m.ward, 0, L.maxWard, ward);
    leech = clamp(leech + m.leech, 0, 1, leech);
  }
  out.life = life;
  out.damage = damage;
  out.speed = speed;
  out.ward = ward;
  out.leech = leech;
  return out;
}

/**
 * Picks up to `count` distinct ids of `ids` by `weight` (0 or less: never) into `out[0..n)`, and returns n: at most
 * `count`, `ELITE_LIMITS.maxModifiers` and the ids that may be picked. The same Rng state gives the same picks.
 */
export function pickModifiers(ids: readonly Id[], weight: (id: Id) => number, count: number, rng: Rng, out: Id[]): number {
  const want = Number.isFinite(count) ? Math.min(L.maxModifiers, Math.max(0, Math.floor(count))) : 0;
  let n = 0;
  const left = ids.filter((id) => weight(id) > 0);
  while (n < want && left.length > 0) {
    const id = rng.pickWeighted(left, weight);
    if (id === undefined) break;
    left.splice(left.indexOf(id), 1);
    out[n++] = id;
  }
  return n;
}
