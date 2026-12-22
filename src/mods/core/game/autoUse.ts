/**
 * When a skill or the potion uses itself. Pure: a skill is classified once from its effects, and each decision
 * reads a small view of the delve (distance to the nearest enemy in the hero's line, life share, whether the skill's
 * own effect still holds). Whether the skill is ready (cooldown, mana, stun, busy) is the delve's to ask.
 */

import type { EffectSpec } from '@openascii/sdk';
import { SKILL_SLOTS } from './hero';

export type AutoKind = 'attack' | 'heal' | 'support';

export interface AutoProfile {
  kind: AutoKind;
  /** Columns an enemy may be away for an attack to be worth casting (attack only, else 0). */
  reach: number;
  /** Ticks a support skill's effect lasts (support only, else 0). */
  holdTicks: number;
}

export interface AutoUseConfig {
  /** A heal skill casts below this share of max life. */
  healBelow: number;
  /** The potion is drunk below this share of max life. */
  potionBelow: number;
  /** A support skill casts when an enemy is within this many columns. */
  supportReach: number;
  /** A projectile attack casts when an enemy is within this many columns. */
  projectileReach: number;
}

export const AUTO_USE_DEFAULTS: Readonly<AutoUseConfig> = Object.freeze({ healBelow: 0.5, potionBelow: 0.35, supportReach: 12, projectileReach: 30 });

const ATTACK_EFFECTS = new Set(['core:damage_area', 'core:damage_target', 'core:projectile']);

const param = (e: EffectSpec, k: string): number => num((e.params as Record<string, unknown> | undefined)?.[k]);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** What kind of skill these effects make, by one rule for every slot. */
export function autoProfile(effects: readonly EffectSpec[], cfg: AutoUseConfig, tickHz: number): AutoProfile {
  let attack = false;
  let reach = 0;
  let allHeal = effects.length > 0;
  let seconds = 0;
  for (const e of effects) {
    if (ATTACK_EFFECTS.has(e.effect)) {
      attack = true;
      if (e.effect === 'core:projectile') reach = Math.max(reach, cfg.projectileReach);
      else reach = Math.max(reach, param(e, 'range'));
    }
    if (e.effect !== 'core:heal') allHeal = false;
    seconds = Math.max(seconds, param(e, 'seconds'));
  }
  if (attack) return { kind: 'attack', reach, holdTicks: 0 };
  if (allHeal) return { kind: 'heal', reach: 0, holdTicks: 0 };
  return { kind: 'support', reach: 0, holdTicks: Math.round(seconds * tickHz) };
}

export interface AutoView {
  /** Columns to the nearest enemy in the hero's line; Infinity when there is none. */
  nearestGap: number;
  lifeShare: number;
  /** A support skill's effect is still on. */
  holding: boolean;
}

export function wantsCast(p: AutoProfile, v: AutoView, cfg: AutoUseConfig): boolean {
  switch (p.kind) {
    case 'attack':
      return v.nearestGap <= p.reach;
    case 'heal':
      return v.lifeShare < cfg.healBelow;
    case 'support':
      return !v.holding && v.nearestGap <= cfg.supportReach;
  }
}

export function wantsPotion(lifeShare: number, charges: number, cfg: AutoUseConfig): boolean {
  return charges > 0 && lifeShare < cfg.potionBelow;
}

/** Which skill slots and whether the potion use themselves; saved with the hero. */
export interface AutoFlags {
  skills: boolean[];
  potion: boolean;
}

const flags = (on: boolean): AutoFlags => ({ skills: Array.from({ length: SKILL_SLOTS }, () => on), potion: on });
export const allAuto = (): AutoFlags => flags(true);
export const noAuto = (): AutoFlags => flags(false);

/** Any flag on → all off, else all on. Returns the new state. */
export function cycleAll(f: AutoFlags): boolean {
  const next = !(f.potion || f.skills.some(Boolean));
  for (let i = 0; i < f.skills.length; i++) f.skills[i] = next;
  f.potion = next;
  return next;
}
