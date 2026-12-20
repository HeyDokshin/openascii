import { describe, expect, it } from 'vitest';
import { Registry } from '../../src/engine/registry';
import { Rng } from '../../src/engine/rng';
import type { Id } from '../../src/sdk/index';
import { CoreConfigSchema } from '../../src/mods/core/run/config';
import { UpgradeDefSchema, type UpgradeDef } from '../../src/mods/core/run/defs';
import { rollOffers } from '../../src/mods/core/run/offers';

type Entry = Partial<UpgradeDef> & { rarity?: UpgradeDef['rarity'] };

function pool(entries: Record<string, Entry>): Registry<UpgradeDef> {
  const reg = new Registry<UpgradeDef>('upgrades', UpgradeDefSchema);
  for (const [id, e] of Object.entries(entries))
    reg.add(id as Id, { name: id, desc: '', rarity: 'common', weight: 1, maxStacks: 1, tags: [], effects: [], ...e }, 't');
  return reg;
}

const none = new Map<Id, number>();
const owned = (o: Record<string, number>): Map<Id, number> => new Map(Object.entries(o) as [Id, number][]);

describe('rollOffers', () => {
  it('never offers a maxed upgrade, one whose requires is unmet, or one excluded either way', () => {
    const p = pool({
      't:maxed': { maxStacks: 2 },
      't:open': { maxStacks: 2 },
      't:needs_id': { requires: ['t:missing' as Id] },
      't:needs_tag': { requires: ['#t:fire' as never] },
      't:needs_met': { requires: ['t:open' as Id] },
      't:excluder': { excludes: ['t:open' as Id] },
      't:excluded_by_owned': {},
      't:hater': { maxStacks: 3, excludes: ['t:excluded_by_owned' as Id] },
    });
    const o = owned({ 't:maxed': 2, 't:open': 1, 't:hater': 1 });
    for (let seed = 0; seed < 30; seed++) {
      const got = rollOffers(p, o, new Rng(seed), 8, 0);
      expect(new Set(got)).toEqual(new Set(['t:open', 't:needs_met', 't:hater']));
    }
  });

  it('a tag in requires is met by any owned upgrade carrying that tag', () => {
    const p = pool({ 't:flame': { tags: ['#t:fire' as never] }, 't:needs_tag': { requires: ['#t:fire' as never] } });
    expect(rollOffers(p, none, new Rng(1), 3, 0)).toEqual(['t:flame']);
    expect(rollOffers(p, owned({ 't:flame': 1 }), new Rng(1), 3, 0)).toEqual(['t:needs_tag']);
  });

  it('returns fewer than count when the pool is short, and [] when nothing is eligible', () => {
    const p = pool({ 't:a': {}, 't:b': {}, 't:c': {} });
    const two = rollOffers(p, owned({ 't:c': 1 }), new Rng(3), 3, 0);
    expect(two).toHaveLength(2);
    expect(new Set(two)).toEqual(new Set(['t:a', 't:b']));
    expect(rollOffers(p, owned({ 't:a': 1, 't:b': 1, 't:c': 1 }), new Rng(3), 3, 0)).toEqual([]);
    expect(rollOffers(pool({}), none, new Rng(3), 3, 0)).toEqual([]);
  });

  it('is deterministic per seed and never repeats an id', () => {
    const entries: Record<string, Entry> = {};
    for (let i = 0; i < 12; i++) entries[`t:u${i}`] = { weight: 1 + (i % 3) };
    const p = pool(entries);
    for (let seed = 0; seed < 20; seed++) {
      const a = rollOffers(p, none, new Rng(seed), 3, 0);
      expect(a).toHaveLength(3);
      expect(new Set(a).size).toBe(3);
      expect(rollOffers(p, none, new Rng(seed), 3, 0)).toEqual(a);
    }
    const seeds = new Set<string>();
    for (let seed = 0; seed < 20; seed++) seeds.add(rollOffers(p, none, new Rng(seed), 3, 0).join());
    expect(seeds.size).toBeGreaterThan(1);
  });

  it('weights by weight × rarity factor (config defaults common 1, rare 0.35, epic 0.1); luck scales rare and epic', () => {
    const cfg = CoreConfigSchema.parse({});
    expect(cfg.rarityFactor).toEqual({ common: 1, rare: 0.35, epic: 0.1 });
    expect(cfg.luckScale).toBe(0.5);
    expect(cfg.offerCount).toBe(3);
    const p = pool({ 't:c': { rarity: 'common' }, 't:r': { rarity: 'rare' }, 't:e': { rarity: 'epic' } });
    const share = (luck: number): Record<string, number> => {
      const n: Record<string, number> = { 't:c': 0, 't:r': 0, 't:e': 0 };
      const rng = new Rng(9);
      for (let i = 0; i < 4000; i++) n[rollOffers(p, none, rng, 1, luck)[0]!]!++;
      return n;
    };
    const plain = share(0);
    // Expected shares 1 : 0.35 : 0.1 of 1.45.
    expect(plain['t:c']! / 4000).toBeCloseTo(1 / 1.45, 1);
    expect(plain['t:r']! / 4000).toBeCloseTo(0.35 / 1.45, 1);
    expect(plain['t:e']! / 4000).toBeCloseTo(0.1 / 1.45, 1);
    const lucky = share(4); // rare/epic × (1 + 4 × 0.5) = × 3
    expect(lucky['t:r']!).toBeGreaterThan(plain['t:r']! * 1.8);
    expect(lucky['t:e']!).toBeGreaterThan(plain['t:e']! * 1.8);
    // Weights come from the caller when given.
    const onlyEpic = rollOffers(p, none, new Rng(1), 1, 0, { rarityFactor: { common: 0, rare: 0, epic: 1 }, luckScale: 0 });
    expect(onlyEpic).toEqual(['t:e']);
  });
});
