/** Skills as the hero holds them: which a class teaches, a skill's rank, its effects at that rank, the class's defaults. Pure. */

import type { EffectSpec, Id, RegistryView } from '@openascii/sdk';
import { SKILL_LIMITS, type ClassDef, type SkillDef } from './defs';
import { SKILL_SLOTS, type HeroSave } from './hero';

/** The skills of class `cls`: every `skills` entry whose `class` (an id or a tag of classes) names it, in registry order. */
export function skillsOfClass(registries: RegistryView, cls: Id): Id[] {
  const out: Id[] = [];
  for (const id of registries.ids('skills')) {
    const ref = registries.get<SkillDef>('skills', id)?.class;
    if (ref !== undefined && registries.resolve('classes', ref).includes(cls)) out.push(id);
  }
  return out;
}

/** The hero's rank in skill `id` (its skill-tree rank), from 1 to `SKILL_LIMITS.maxRank`. */
export function skillRank(hero: HeroSave, id: Id): number {
  const r = hero.tree[id];
  return typeof r === 'number' && Number.isFinite(r) ? Math.min(SKILL_LIMITS.maxRank, Math.max(1, Math.floor(r))) : 1;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The skill's effects at `rank`: each numeric param named in `ranks.perRank` grows by that much per rank above 1 (in
 * every effect that has it). Rank 1, or a skill without ranks, is its own effects (the same array). Made when a
 * delve's skills are set up, never per tick.
 */
export function scaleEffects(def: SkillDef, rank: number): readonly EffectSpec[] {
  const per = def.ranks?.perRank;
  if (per === undefined || rank <= 1) return def.effects;
  const steps = rank - 1;
  return def.effects.map((spec) => {
    const params = spec.params;
    if (!isRecord(params)) return spec;
    const scaled: Record<string, unknown> = { ...params };
    for (const [key, add] of Object.entries(per)) {
      const v = scaled[key];
      if (typeof v === 'number') scaled[key] = v + add * steps;
    }
    return { ...spec, params: scaled };
  });
}

/** Fills the hero's skill slots with its class's defaults, once (a hero not played yet, or from before skills); true if it did. */
export function slotClassSkills(hero: HeroSave, cls: ClassDef): boolean {
  if (hero.skillsSlotted) return false;
  for (let i = 0; i < SKILL_SLOTS; i++) hero.skillSlots[i] = cls.skills[i] ?? null;
  hero.skillsSlotted = true;
  return true;
}
