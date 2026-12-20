/** Level-up offers: which upgrades may be offered, and a weighted roll among them. Pure. */

import type { Id, Rng, Tag } from '@openascii/sdk';
import { CoreConfigSchema, type CoreConfig } from './config';
import type { UpgradeDef } from './defs';

/** Where offers come from: the `upgrades` registry, or anything shaped like it. */
export interface UpgradePool {
  ids(): readonly Id[];
  get(id: Id): UpgradeDef | undefined;
}

export type OfferWeights = Pick<CoreConfig, 'rarityFactor' | 'luckScale'>;

const DEFAULT_WEIGHTS: OfferWeights = CoreConfigSchema.parse({});

/** Whether `ref` is owned: an id with at least one stack, or a tag carried by any owned upgrade. */
export function ownsRef(pool: UpgradePool, owned: ReadonlyMap<Id, number>, ref: Id | Tag): boolean {
  if (!ref.startsWith('#')) return (owned.get(ref as Id) ?? 0) > 0;
  for (const [id, n] of owned) if (n > 0 && pool.get(id)?.tags.includes(ref as Tag)) return true;
  return false;
}

/** Whether `ref` names `id` itself or one of `def`'s tags. */
const names = (ref: Id | Tag, id: Id, def: UpgradeDef): boolean => ref === id || def.tags.includes(ref as Tag);

function eligible(pool: UpgradePool, owned: ReadonlyMap<Id, number>, id: Id, def: UpgradeDef): boolean {
  if ((owned.get(id) ?? 0) >= def.maxStacks) return false;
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
 * excluded (either way). Each pick is weighted by `weight × rarityFactor[rarity]`, rare and epic
 * factors × (1 + luck × luckScale). Fewer than `count` when the pool is short; `[]` when none qualify.
 */
export function rollOffers(
  pool: UpgradePool,
  owned: ReadonlyMap<Id, number>,
  rng: Rng,
  count: number,
  luck: number,
  weights: OfferWeights = DEFAULT_WEIGHTS,
): Id[] {
  const luckFactor = Math.max(0, 1 + luck * weights.luckScale);
  const ids: Id[] = [];
  const w: number[] = [];
  for (const id of pool.ids()) {
    const def = pool.get(id);
    if (def === undefined || !eligible(pool, owned, id, def)) continue;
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
