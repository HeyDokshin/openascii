/** Ids of the stats core's game reads, and the per-damage-type stats. Pure: no world access. */

import type { Id } from '@openascii/sdk';

/** The stats every hero and creature has (entries of the `stats` registry, from `data/stats/`). */
export const STATS = {
  life: 'core:life' as Id,
  mana: 'core:mana' as Id,
  /** Mana per second. */
  manaRegen: 'core:mana_regen' as Id,
  /** Attacks per second, as a multiplier of the weapon's own rate. */
  attackSpeed: 'core:attack_speed' as Id,
  /** Reduces physical damage. */
  armour: 'core:armour' as Id,
  /** Chance (0..1) that a hit is critical. */
  critChance: 'core:crit_chance' as Id,
  /** Damage multiplier of a critical hit. */
  critMult: 'core:crit_mult' as Id,
  /** Chance (0..1) to block a hit. */
  block: 'core:block' as Id,
  /** Life regained per hit landed. */
  lifeOnHit: 'core:life_on_hit' as Id,
  /** Walking speed, as a multiplier. */
  moveSpeed: 'core:move_speed' as Id,
  /** Extra gold found, as a fraction (0.2 = +20%). */
  findGold: 'core:find_gold' as Id,
  /** Extra chance of better items, as a fraction. */
  findItems: 'core:find_items' as Id,
  /** Share (0..1) taken off skill cooldowns. */
  cooldownRate: 'core:cooldown_rate' as Id,
} as const;

/** Core's damage types (entries of the `damage_types` registry, from `data/damage_types/`). */
export const DAMAGE_TYPES: readonly Id[] = ['core:physical', 'core:fire', 'core:cold', 'core:poison', 'core:shadow'] as Id[];

/** The damage type armour reduces. */
export const PHYSICAL = 'core:physical' as Id;

/**
 * Highest resistance and block chance that count: the stat data caps them there (`max` of `core:resist_*` and
 * `core:block`), and hit resolution caps them again for stats a mod adds without a cap, so no resistance or block
 * can make immune or heal.
 */
export const DEFENCE_CAPS = Object.freeze({ resist: 0.75, block: 0.75 });

const split = (type: Id): [string, string] => {
  const i = type.indexOf(':');
  return [type.slice(0, i), type.slice(i + 1)];
};

/** The damage stat of damage type `ns:name`: `ns:damage_name`. */
export function damageStat(type: Id): Id {
  const [ns, name] = split(type);
  return `${ns}:damage_${name}` as Id;
}

/** The resistance stat of damage type `ns:name`: `ns:resist_name` (a share of that damage taken off). */
export function resistStat(type: Id): Id {
  const [ns, name] = split(type);
  return `${ns}:resist_${name}` as Id;
}

/** Whether `stat` is a share (0..1, shown as a percentage): chances, resistances, find bonuses, cooldown rate. */
export function isShareStat(stat: Id): boolean {
  return SHARE_STATS.has(stat) || stat.slice(stat.indexOf(':') + 1).startsWith('resist_');
}

const SHARE_STATS: ReadonlySet<Id> = new Set([STATS.critChance, STATS.block, STATS.findGold, STATS.findItems, STATS.cooldownRate]);
