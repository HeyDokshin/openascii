/**
 * The companion: a second fighter a hero swears to at a node of its skill tree and ranks up with Oath Marks. Pure:
 * no world access. A `companions` entry holds its numbers (life, one attack, how it grows with the hero's level) and
 * three lines of ranks the hero buys with the rare material `OATH_MARK`: `vigour` (life), `arms` (damage) and
 * `ability` (its own skill, cast by the game). What a hero has sworn and bought is `HeroSave.companion`.
 *
 * Mod data is untrusted, and so is a saved companion: ranks are clamped to the definition when read (`companionStats`)
 * and never rewritten, a companion whose definition is not loaded keeps its ranks and cannot be ranked up
 * (`'unknown'`), and nothing here throws on either.
 */

import { EffectSpecSchema, IdSchema, z, type EffectSpec, type Id } from '@openascii/sdk';
import { COMBAT_LIMITS, EnemyAttackSchema, SKILL_EFFECT_PARAMS, SKILL_LIMITS, StatValuesSchema, isCoreSkillEffect } from './defs';
import type { CompanionSave, HeroSave } from './hero';
import { rankOf, type ClassTree } from './progression';
import { hasNumericParam } from './skillParams';
import { scaleSpecs } from './skills';

export { newCompanion, type CompanionSave } from './hero';

/** The rare material companion ranks cost. */
export const OATH_MARK = 'core:oath_mark' as Id;

/** The lines of ranks a hero buys. */
export const COMPANION_LINES = ['vigour', 'arms', 'ability'] as const;
export type CompanionLine = (typeof COMPANION_LINES)[number];

/** Bounds of companion data (mod data is untrusted). Growths and per-rank gains are shares (1 = +100%). */
export const COMPANION_LIMITS = Object.freeze({ maxRank: 20, maxGrowth: 1, maxPerRank: 1, maxCostBase: 1000, maxCostGrowth: 3 });
const C = COMPANION_LIMITS;

/** Marks a rank costs: `ceil(base × growth^rank)`, `rank` being the rank the hero holds. */
const CostCurveSchema = z.object({ base: z.number().min(1).max(C.maxCostBase), growth: z.number().min(1).max(C.maxCostGrowth) });

const maxRank = z.number().int().min(1).max(C.maxRank);
const perRank = z.number().min(0).max(C.maxPerRank);
const growth = z.number().min(0).max(C.maxGrowth);

/** A `companions` entry. */
export const CompanionDefSchema = z
  .object({
    name: z.string().min(1),
    desc: z.string().default(''),
    /** Its model. */
    sprite: IdSchema,
    /** A palette name of the model or a `palettes` entry; the model's first when absent. */
    palette: z.string().min(1).optional(),
    /** Life at hero level 1, no ranks. */
    life: z.number().min(1).max(COMBAT_LIMITS.maxLife),
    armour: z.number().min(0).max(COMBAT_LIMITS.maxArmour).optional(),
    /** Damage type id → resistance (a share). */
    resist: StatValuesSchema.optional(),
    /** Its attack; `attack.damage` is its damage at hero level 1, no ranks. */
    attack: EnemyAttackSchema,
    /** The particles a blow raises from it (an `emitters` entry). */
    hitEmitter: IdSchema.default('core:blood' as Id),
    /** Share of life and of damage added per hero level above 1. */
    growth: z.object({ life: growth, damage: growth }),
    ranks: z.object({
      /** Each rank adds `perRank` (a share) to its life. */
      vigour: z.object({ max: maxRank, perRank, cost: CostCurveSchema }),
      /** Each rank adds `perRank` (a share) to its damage. */
      arms: z.object({ max: maxRank, perRank, cost: CostCurveSchema }),
      /** Rank 1 teaches the ability; each further rank grows its effects by `ability.perRank`. */
      ability: z.object({ max: maxRank, cost: CostCurveSchema }),
    }),
    ability: z.object({
      name: z.string().min(1),
      desc: z.string().default(''),
      /** Seconds from one cast to the next. */
      cooldown: z.number().min(0.1).max(SKILL_LIMITS.maxCooldown),
      /** Columns to the nearest foe within which the game casts it. */
      reach: z.number().min(0).max(COMBAT_LIMITS.maxRange),
      effects: z.array(EffectSpecSchema).min(1).max(SKILL_LIMITS.maxEffects),
      /** Added to the named numeric params of the effects per rank above 1. */
      perRank: z.record(z.string(), z.number().finite().min(-SKILL_LIMITS.maxBuff).max(SKILL_LIMITS.maxBuff)),
    }),
  })
  .superRefine((def, ctx) => {
    for (const key of Object.keys(def.ability.perRank))
      if (!hasNumericParam(def.ability.effects, key)) ctx.addIssue({ code: 'custom', path: ['ability', 'perRank', key], message: 'names no numeric param of any effect (nor of one they cast)' });
    def.ability.effects.forEach((spec, i) => {
      if (!isCoreSkillEffect(spec.effect)) return;
      const r = SKILL_EFFECT_PARAMS[spec.effect].safeParse(spec.params ?? {});
      if (!r.success)
        for (const issue of r.error.issues) ctx.addIssue({ code: 'custom', path: ['ability', 'effects', i, 'params', ...issue.path.map(String)], message: issue.message });
    });
  });
export type CompanionDef = z.infer<typeof CompanionDefSchema>;

/** What a companion is in a delve: its life and damage after level and ranks, and its ability's rank and effects. */
export interface CompanionStats {
  life: number;
  damage: number;
  abilityRank: number;
  abilityEffects: readonly EffectSpec[];
}

/** A saved rank as a whole number within `0..max` (0 when it is not a finite number). */
const clampRank = (v: number, max: number): number => (Number.isFinite(v) ? Math.min(max, Math.max(0, Math.floor(v))) : 0);

/**
 * The companion's numbers for a hero of `heroLevel`: its life and damage grown by the level and by the `vigour` and
 * `arms` ranks, and its ability's effects grown by `ability.perRank` per rank above 1 (none below rank 1). Ranks are
 * clamped to the definition's maxima and the level to 1 or more when read; `save` is not changed.
 */
export function companionStats(def: CompanionDef, heroLevel: number, save: CompanionSave): CompanionStats {
  const above = Math.max(1, Number.isFinite(heroLevel) ? heroLevel : 1) - 1;
  const vigour = clampRank(save.vigour, def.ranks.vigour.max);
  const arms = clampRank(save.arms, def.ranks.arms.max);
  const abilityRank = clampRank(save.ability, def.ranks.ability.max);
  return {
    life: def.life * (1 + def.growth.life * above) * (1 + def.ranks.vigour.perRank * vigour),
    damage: def.attack.damage * (1 + def.growth.damage * above) * (1 + def.ranks.arms.perRank * arms),
    abilityRank,
    abilityEffects: abilityRank >= 1 ? scaleSpecs(def.ability.effects, def.ability.perRank, abilityRank - 1) : [],
  };
}

/** Oath Marks the next rank of `line` costs when the hero holds `rank` in it. */
export function rankCost(def: CompanionDef, line: CompanionLine, rank: number): number {
  const c = def.ranks[line].cost;
  return Math.ceil(c.base * c.growth ** rank);
}

/** Why a rank cannot be bought: no companion sworn, its definition is not loaded, the line is at its highest rank, too few marks. */
export type CompanionRefusal = 'none' | 'unknown' | 'maxed' | 'marks';

/** Whether the next rank of `line` can be bought now (`def` is the hero's companion's definition, undefined when not loaded); null when it can. */
export function canBuyRank(h: HeroSave, def: CompanionDef | undefined, line: CompanionLine): CompanionRefusal | null {
  if (h.companion.id === null) return 'none';
  if (def === undefined) return 'unknown';
  const rank = h.companion[line];
  if (!(rank < def.ranks[line].max)) return 'maxed';
  const marks = h.materials[OATH_MARK] ?? 0;
  return marks < rankCost(def, line, Math.max(0, Math.floor(rank))) ? 'marks' : null;
}

/** Buys the next rank of `line`, spending its marks, when it can; the refusal otherwise (nothing changes). */
export function buyRank(h: HeroSave, def: CompanionDef | undefined, line: CompanionLine): CompanionRefusal | null {
  const why = canBuyRank(h, def, line);
  if (why !== null) return why;
  const left = (h.materials[OATH_MARK] ?? 0) - rankCost(def!, line, Math.max(0, Math.floor(h.companion[line])));
  if (left > 0) h.materials[OATH_MARK] = left;
  else delete h.materials[OATH_MARK];
  h.companion[line] = Math.max(0, Math.floor(h.companion[line])) + 1;
  return null;
}

/**
 * Swears the hero to the companion a taken node grants (the first such node of the tree, in tree order), when it has
 * none yet; true if it did. The sworn companion is permanent: this never clears or changes `id`, whatever the tree holds.
 */
export function recruitFromTree(h: HeroSave, tree: ClassTree): boolean {
  if (h.companion.id !== null) return false;
  for (const n of tree.nodes) {
    const id = n.grants.companion;
    if (id === undefined || rankOf(h, n.id) === 0) continue;
    h.companion.id = id;
    return true;
  }
  return false;
}
