// The companion's pure rules: its definition (untrusted data), what its ranks give, what they cost in Oath Marks,
// and the sworn node that recruits it. A hero whose companion cannot be read as it was keeps its ranks untouched.
import { describe, expect, it } from 'vitest';
import { decode, encode, type Id } from '../../src/sdk/index';
import {
  COMPANION_LIMITS,
  CompanionDefSchema,
  OATH_MARK,
  buyRank,
  canBuyRank,
  companionStats,
  newCompanion,
  rankCost,
  recruitFromTree,
  type CompanionDef,
} from '../../src/mods/core/game/companion';
import { HeroSaveDef, newHero, readHero, type HeroSave } from '../../src/mods/core/game/hero';
import { allTreeNodes, classTree, rankOf, reconcileTree } from '../../src/mods/core/game/progression';
import { PROGRESSION_DEFAULTS } from '../../src/mods/core/game/xp';
import { createSlot, newAccount } from '../../src/engine/save/schema';
import { loadSlotHero } from '../../src/mods/core/hub/heroSlot';
import { bootCore } from './boot';

const b = bootCore(1);
const regs = b.world.registries;
const shieldbearer = regs.get<CompanionDef>('companions', 'core:shieldbearer' as Id)!;
const archer = regs.get<CompanionDef>('companions', 'core:lantern_archer' as Id)!;

const heroWith = (c: Partial<HeroSave['companion']>, marks = 0): HeroSave => {
  const h = newHero();
  h.companion = { ...newCompanion(), ...c };
  if (marks > 0) h.materials[OATH_MARK] = marks;
  return h;
};
const roundTrip = (h: HeroSave): HeroSave => decode(HeroSaveDef, JSON.parse(JSON.stringify(encode(HeroSaveDef, structuredClone(h)))));

describe("core's companions", () => {
  it('both definitions load with no data errors', () => {
    expect(shieldbearer).toBeDefined();
    expect(archer).toBeDefined();
    expect(shieldbearer.name).toBe('Sworn Shieldbearer');
    expect(archer.name).toBe('Sworn Lantern-Archer');
    expect(shieldbearer.ability.effects.map((e) => e.effect)).toEqual(['core:taunt', 'core:shield']);
    expect(archer.attack.projectile).toBeDefined();
  });

  it('a new companion is empty', () => {
    expect(newCompanion()).toEqual({ id: null, vigour: 0, arms: 0, ability: 0 });
  });
});

describe('companionStats', () => {
  it('level 1 with no ranks is the definition itself', () => {
    const s = companionStats(shieldbearer, 1, newCompanion());
    expect(s.life).toBe(60);
    expect(s.damage).toBe(5);
    expect(s.abilityRank).toBe(0);
    expect(s.abilityEffects).toEqual([]);
  });

  it('grows with the hero level and the vigour and arms ranks', () => {
    const s = companionStats(shieldbearer, 5, { ...newCompanion(), id: 'core:shieldbearer' as Id, vigour: 2, arms: 3 });
    expect(s.life).toBeCloseTo(60 * 1.6 * 1.24, 9);
    expect(s.damage).toBeCloseTo(5 * 1.4 * 1.3, 9);
  });

  it('the ability rank grows its effects by perRank above rank 1, and leaves the definition alone', () => {
    const s = companionStats(shieldbearer, 1, { ...newCompanion(), ability: 3 });
    expect(s.abilityRank).toBe(3);
    expect(s.abilityEffects[0]).toEqual({ effect: 'core:taunt', params: { seconds: 4 } });
    expect(s.abilityEffects[1]!.params).toEqual({ amount: 0.35, seconds: 4 });
    expect(shieldbearer.ability.effects[0]!.params).toEqual({ seconds: 3 });
    expect(companionStats(shieldbearer, 1, { ...newCompanion(), ability: 1 }).abilityEffects).toEqual(shieldbearer.ability.effects);
  });

  it('ranks past the cap and a level below 1 are clamped when read; the save is not rewritten', () => {
    const save = { ...newCompanion(), id: 'core:shieldbearer' as Id, vigour: 99, arms: 4.7, ability: -3 };
    const s = companionStats(shieldbearer, 0, save);
    expect(s.life).toBeCloseTo(60 * (1 + 0.12 * 10), 9);
    expect(s.damage).toBeCloseTo(5 * (1 + 0.1 * 4), 9);
    expect(s.abilityRank).toBe(0);
    expect(save).toEqual({ id: 'core:shieldbearer', vigour: 99, arms: 4.7, ability: -3 });
    expect(Number.isFinite(companionStats(shieldbearer, NaN, newCompanion()).life)).toBe(true);
  });

  it('a def whose max is lowered to 2 uses 2 for a saved rank 4, refuses a purchase as maxed, and keeps the save', () => {
    const lowered: CompanionDef = structuredClone(shieldbearer);
    lowered.ranks.vigour.max = 2;
    const h = heroWith({ id: 'core:shieldbearer' as Id, vigour: 4 }, 100);
    expect(companionStats(lowered, 1, h.companion).life).toBeCloseTo(60 * (1 + 0.12 * 2), 9);
    expect(canBuyRank(h, lowered, 'vigour')).toBe('maxed');
    expect(buyRank(h, lowered, 'vigour')).toBe('maxed');
    expect(h.companion.vigour).toBe(4);
    expect(h.materials[OATH_MARK]).toBe(100);
  });
});

describe('rank costs and buying', () => {
  it('rankCost is ceil(base × growth^rank) of the current rank', () => {
    expect(rankCost(shieldbearer, 'vigour', 0)).toBe(3);
    expect(rankCost(shieldbearer, 'vigour', 1)).toBe(4);
    expect(rankCost(shieldbearer, 'vigour', 9)).toBe(Math.ceil(3 * 1.3 ** 9));
    expect(rankCost(shieldbearer, 'ability', 0)).toBe(5);
    expect(rankCost(shieldbearer, 'ability', 2)).toBe(Math.ceil(5 * 1.5 ** 2));
  });

  it('with exactly the marks it costs, a rank is bought and the spent material is gone after a JSON round trip', () => {
    const h = heroWith({ id: 'core:shieldbearer' as Id }, 3);
    expect(canBuyRank(h, shieldbearer, 'vigour')).toBeNull();
    expect(buyRank(h, shieldbearer, 'vigour')).toBeNull();
    expect(h.companion.vigour).toBe(1);
    const back = roundTrip(h);
    expect(back.materials[OATH_MARK]).toBeUndefined();
    expect(back.companion.vigour).toBe(1);
    expect(Object.keys(back.materials)).not.toContain(OATH_MARK);
  });

  it('one mark short is refused with nothing changed', () => {
    const h = heroWith({ id: 'core:shieldbearer' as Id }, 2);
    const before = structuredClone(h);
    expect(canBuyRank(h, shieldbearer, 'vigour')).toBe('marks');
    expect(buyRank(h, shieldbearer, 'vigour')).toBe('marks');
    expect(h).toEqual(before);
  });

  it('a rank at its max is refused as maxed; a hero with no companion as none', () => {
    const h = heroWith({ id: 'core:shieldbearer' as Id, arms: 10 }, 999);
    expect(buyRank(h, shieldbearer, 'arms')).toBe('maxed');
    expect(h.materials[OATH_MARK]).toBe(999);
    const none = heroWith({}, 999);
    expect(canBuyRank(none, shieldbearer, 'vigour')).toBe('none');
    expect(buyRank(none, shieldbearer, 'vigour')).toBe('none');
    expect(none.materials[OATH_MARK]).toBe(999);
  });

  it('a companion whose definition is not loaded: unknown, and the saved block is kept exactly', () => {
    const h = heroWith({ id: 'other:pal' as Id, vigour: 4 }, 50);
    expect(canBuyRank(h, undefined, 'vigour')).toBe('unknown');
    expect(buyRank(h, undefined, 'arms')).toBe('unknown');
    expect(h.materials[OATH_MARK]).toBe(50);
    const read = readHero(encode(HeroSaveDef, h))!;
    expect(read.companion).toEqual({ id: 'other:pal', vigour: 4, arms: 0, ability: 0 });
  });
});

describe('the sworn node', () => {
  const treeOf = (cls: string) => classTree(regs, cls as Id);

  it('taking it recruits the class companion once, and never clears it', () => {
    const tree = treeOf('core:warden');
    const h = newHero();
    expect(recruitFromTree(h, tree)).toBe(false);
    h.tree['core:warden_sworn' as Id] = 1;
    expect(recruitFromTree(h, tree)).toBe(true);
    expect(h.companion.id).toBe('core:lantern_archer');
    expect(recruitFromTree(h, tree)).toBe(false);
    delete h.tree['core:warden_sworn' as Id];
    expect(recruitFromTree(h, tree)).toBe(false);
    expect(h.companion.id).toBe('core:lantern_archer');
  });

  it('the hexwright is sworn to the shieldbearer', () => {
    const tree = treeOf('core:hexwright');
    const h = newHero();
    h.tree['core:hexwright_sworn' as Id] = 1;
    expect(recruitFromTree(h, tree)).toBe(true);
    expect(h.companion.id).toBe('core:shieldbearer');
  });

  it('the nodes sit behind a level and a requirement, and a refunded tree keeps the companion', () => {
    const tree = treeOf('core:warden');
    const node = tree.byId.get('core:warden_sworn' as Id)!;
    expect(node.minLevel).toBe(4);
    expect(node.max).toBe(1);
    expect(node.requires).toEqual(['core:warden_whetstone']);
    const h = newHero();
    h.level = 6;
    h.tree['core:warden_whetstone' as Id] = 1;
    h.tree['core:warden_sworn' as Id] = 1;
    expect(recruitFromTree(h, tree)).toBe(true);
    h.level = 1;
    const mods = new Set(['core']);
    reconcileTree(h, tree, allTreeNodes(regs), mods, PROGRESSION_DEFAULTS, () => true);
    expect(rankOf(h, 'core:warden_sworn' as Id)).toBe(0);
    expect(h.companion.id).toBe('core:lantern_archer');
  });
});

describe('companion data (untrusted)', () => {
  const raw = (): Record<string, unknown> => structuredClone(shieldbearer) as unknown as Record<string, unknown>;

  it('limits are the documented ones', () => {
    expect(COMPANION_LIMITS).toEqual({ maxRank: 20, maxGrowth: 1, maxPerRank: 1, maxCostBase: 1000, maxCostGrowth: 3 });
    expect(CompanionDefSchema.safeParse(raw()).success).toBe(true);
  });

  it('a perRank naming no numeric param of the ability is refused', () => {
    const d = raw() as { ability: { perRank: Record<string, number> } };
    d.ability.perRank = { nothing: 1 };
    expect(CompanionDefSchema.safeParse(d).success).toBe(false);
  });

  it('an ability effect out of its params bounds is refused', () => {
    const d = raw() as { ability: { effects: { effect: string; params: Record<string, number> }[] } };
    d.ability.effects[1]!.params.amount = 99;
    expect(CompanionDefSchema.safeParse(d).success).toBe(false);
  });

  it('ranks, costs and growth out of their limits are refused', () => {
    for (const edit of [
      (d: any) => (d.ranks.vigour.max = COMPANION_LIMITS.maxRank + 1),
      (d: any) => (d.ranks.vigour.perRank = 2),
      (d: any) => (d.ranks.arms.cost.base = 0),
      (d: any) => (d.ranks.arms.cost.growth = 4),
      (d: any) => (d.growth.life = 2),
      (d: any) => (d.ability.effects = []),
    ]) {
      const d = raw();
      edit(d);
      expect(CompanionDefSchema.safeParse(d).success).toBe(false);
    }
  });
});

describe('a hero loaded with the sworn node taken', () => {
  it('is recruited and stored once; a second load changes nothing', () => {
    const account = newAccount();
    createSlot(account, 0, 'Ada', 'core:warden' as Id);
    const h = newHero();
    h.level = 6;
    h.tree['core:warden_whetstone' as Id] = 1;
    h.tree['core:warden_sworn' as Id] = 1;
    account.slots[0]!.hero = encode(HeroSaveDef, h);
    const boot = bootCore(1, [], 'core:title' as Id, {}, {}, account);
    const slot = account.slots[0]!;
    expect(loadSlotHero(boot.core, slot)!.companion.id).toBe('core:lantern_archer');
    expect(decode(HeroSaveDef, slot.hero).companion.id).toBe('core:lantern_archer');
    const stored = JSON.stringify(slot.hero);
    expect(loadSlotHero(boot.core, slot)!.companion).toEqual({ id: 'core:lantern_archer', vigour: 0, arms: 0, ability: 0 });
    expect(JSON.stringify(slot.hero)).toBe(stored);
  });
});
