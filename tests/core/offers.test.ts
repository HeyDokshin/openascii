import { describe, expect, it } from 'vitest';
import { Registry } from '../../src/engine/registry';
import { Rng } from '../../src/engine/rng';
import type { Id } from '../../src/sdk/index';
import { CoreConfigSchema } from '../../src/mods/core/run/config';
import { UpgradeDefSchema, type UpgradeDef, type WeaponDef } from '../../src/mods/core/run/defs';
import { coreOfferArsenal, rollOffers, type OfferArsenal } from '../../src/mods/core/run/offers';
import { coreOf } from '../../src/mods/core/run/context';
import { bootCore } from './boot';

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

describe('rollOffers and weapons (requiresWeapon)', () => {
  const p = pool({
    't:hone_dart': { requiresWeapon: 't:dart' as Id },
    't:hone_any': { requiresWeapon: '#t:weapons' as never },
    't:plain': {},
  });
  const LEVELS: Record<string, number> = { 't:dart': 3, 't:wisp': 2 };
  const arsenal = (slots: [string, number][]): OfferArsenal => ({
    slots: slots.map(([id, level]) => ({ id: id as Id, level })),
    resolve: (ref) => (ref === '#t:weapons' ? (['t:dart', 't:wisp'] as Id[]) : LEVELS[ref] !== undefined ? [ref as Id] : []),
    maxLevel: (id) => (LEVELS[id] ?? -1) + 1,
  });
  const offered = (a?: OfferArsenal): Set<Id> => {
    const seen = new Set<Id>();
    for (let seed = 0; seed < 20; seed++) for (const id of rollOffers(p, none, new Rng(seed), 3, 0, undefined, a)) seen.add(id);
    return seen;
  };

  it('offers a weapon upgrade only while the hero owns a matching weapon below its max level', () => {
    expect(offered(arsenal([['t:dart', 1]]))).toEqual(new Set(['t:hone_dart', 't:hone_any', 't:plain']));
    expect(offered(arsenal([['t:wisp', 1]]))).toEqual(new Set(['t:hone_any', 't:plain']));
    expect(offered(arsenal([['t:dart', 4]]))).toEqual(new Set(['t:plain']));
    expect(offered(arsenal([['t:dart', 4], ['t:wisp', 2]]))).toEqual(new Set(['t:hone_any', 't:plain']));
    expect(offered(arsenal([]))).toEqual(new Set(['t:plain']));
    expect(offered()).toEqual(new Set(['t:plain']));
  });
});

describe("core's level-up offers", () => {
  it.each(['core:wanderer', 'core:lamplighter'])('%s is never offered an upgrade that only levels a weapon it cannot level', (classId) => {
    const b = bootCore(1);
    b.sim.events.emit('core:start_run', { classId, seed: 1, slot: 0 });
    const c = coreOf(b.world);
    const hero = c.heroes.ids[0]!;
    const slots = c.arsenal.get(hero)!.slots;
    const onlyLevels = (def: UpgradeDef): boolean => def.effects.length > 0 && def.effects.every((e) => e.effect === 'core:weapon_level');
    const canLevel = (def: UpgradeDef): boolean => {
      const params = def.effects[0]!.params as { id?: Id; tag?: never };
      const ids = b.world.registries.resolve('weapons', params.id ?? params.tag!);
      return slots.some((s) => ids.includes(s.id) && s.level <= b.world.registries.get<WeaponDef>('weapons', s.id)!.levels.length);
    };
    const check = (): number => {
      let weaponOffers = 0;
      for (let seed = 0; seed < 200; seed++) {
        for (const id of rollOffers(c.upgradePool, none, new Rng(seed), 3, 0, undefined, coreOfferArsenal(b.world, slots))) {
          const def = c.upgradePool.get(id)!;
          if (!onlyLevels(def)) continue;
          weaponOffers++;
          expect(canLevel(def), `${classId} offered ${id}`).toBe(true);
        }
      }
      return weaponOffers;
    };
    expect(check()).toBeGreaterThan(0);
    // At max level, nothing levels the starting weapon any more.
    for (const s of slots) s.level = b.world.registries.get<WeaponDef>('weapons', s.id)!.levels.length + 1;
    expect(check()).toBe(0);
  });
});
