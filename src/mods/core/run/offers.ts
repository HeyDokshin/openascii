/** Level-up offers: which upgrades may be offered, and a weighted roll among them. Pure. */

import type { Id, Rng, Tag, World } from '@openascii/sdk';
import { CoreConfigSchema, type CoreConfig } from './config';
import type { UpgradeDef, WeaponDef } from './defs';

/** Where offers come from: the `upgrades` registry, or anything shaped like it. */
export interface UpgradePool {
  ids(): readonly Id[];
  get(id: Id): UpgradeDef | undefined;
}

export type OfferWeights = Pick<CoreConfig, 'rarityFactor' | 'luckScale'>;

const DEFAULT_WEIGHTS: OfferWeights = CoreConfigSchema.parse({});

/** The hero's weapons, as offers see them (for upgrades with `requiresWeapon`). */
export interface OfferArsenal {
  /** Owned weapons and their levels (1 = just granted). */
  readonly slots: readonly { readonly id: Id; readonly level: number }[];
  /** The weapon ids an id or tag stands for. */
  resolve(ref: Id | Tag): readonly Id[];
  /** The level weapon `id` reaches once every entry of its `levels` is applied. */
  maxLevel(id: Id): number;
}

/** A hero with no weapons. */
const NO_ARSENAL: OfferArsenal = { slots: [], resolve: () => [], maxLevel: () => 0 };

/** `slots` against the `weapons` registry of `w`. */
export function coreOfferArsenal(w: World, slots: OfferArsenal['slots']): OfferArsenal {
  return {
    slots,
    resolve: (ref) => w.registries.resolve('weapons', ref),
    maxLevel: (id) => (w.registries.get<WeaponDef>('weapons', id)?.levels.length ?? -1) + 1,
  };
}

/** Whether some owned weapon that `ref` stands for is below its max level. */
function canLevel(arsenal: OfferArsenal, ref: Id | Tag): boolean {
  const ids = arsenal.resolve(ref);
  return arsenal.slots.some((s) => ids.includes(s.id) && s.level < arsenal.maxLevel(s.id));
}

/** Whether `ref` is owned: an id with at least one stack, or a tag carried by any owned upgrade. */
export function ownsRef(pool: UpgradePool, owned: ReadonlyMap<Id, number>, ref: Id | Tag): boolean {
  if (!ref.startsWith('#')) return (owned.get(ref as Id) ?? 0) > 0;
  for (const [id, n] of owned) if (n > 0 && pool.get(id)?.tags.includes(ref as Tag)) return true;
  return false;
}

/** Whether `ref` names `id` itself or one of `def`'s tags. */
const names = (ref: Id | Tag, id: Id, def: UpgradeDef): boolean => ref === id || def.tags.includes(ref as Tag);

function eligible(pool: UpgradePool, owned: ReadonlyMap<Id, number>, arsenal: OfferArsenal, id: Id, def: UpgradeDef): boolean {
  if ((owned.get(id) ?? 0) >= def.maxStacks) return false;
  if (def.requiresWeapon !== undefined && !canLevel(arsenal, def.requiresWeapon)) return false;
  if (def.requires?.some((r) => !ownsRef(pool, owned, r))) return false;
  if (def.excludes?.some((r) => ownsRef(pool, owned, r))) return false;
  for (const [oid, n] of owned) {
    if (n <= 0 || oid === id) continue;
    if (pool.get(oid)?.excludes?.some((r) => names(r, id, def))) return false;
  }
  return true;
}

/**
 * Up to `count` distinct upgrades the hero may take: not maxed, every `requires` owned, nothing
 * excluded (either way), and with `requiresWeapon` only while `arsenal` has a matching weapon below its max level. Each pick is weighted by `weight × rarityFactor[rarity]`, rare and epic
 * factors × (1 + luck × luckScale). Fewer than `count` when the pool is short; `[]` when none qualify.
 */
export function rollOffers(
  pool: UpgradePool,
  owned: ReadonlyMap<Id, number>,
  rng: Rng,
  count: number,
  luck: number,
  weights: OfferWeights = DEFAULT_WEIGHTS,
  arsenal: OfferArsenal = NO_ARSENAL,
): Id[] {
  const luckFactor = Math.max(0, 1 + luck * weights.luckScale);
  const ids: Id[] = [];
  const w: number[] = [];
  for (const id of pool.ids()) {
    const def = pool.get(id);
    if (def === undefined || !eligible(pool, owned, arsenal, id, def)) continue;
    const factor = weights.rarityFactor[def.rarity] * (def.rarity === 'common' ? 1 : luckFactor);
    const weight = def.weight * factor;
    if (weight > 0) {
      ids.push(id);
      w.push(weight);
    }
  }
  const out: Id[] = [];
  while (out.length < count && ids.length > 0) {
    let total = 0;
    for (let i = 0; i < w.length; i++) total += w[i]!;
    let r = rng.next() * total;
    let i = 0;
    while (i < w.length - 1 && r >= w[i]!) r -= w[i++]!;
    out.push(ids[i]!);
    ids.splice(i, 1);
    w.splice(i, 1);
  }
  return out;
}
