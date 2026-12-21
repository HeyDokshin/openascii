/**
 * The hub's vendors as pure rules (`game/vendors.ts`): stock, prices and every transaction — what it costs, what it
 * refuses (and that a refusal changes nothing), and what it gives — against core's real items.
 */

import { describe, expect, it } from 'vitest';
import { settleDelve, newFound } from '../../src/mods/core/game/checkpoint';
import { PURSE_MAX, POTION_START, newHero, type HeroSave, type ItemInstance } from '../../src/mods/core/game/hero';
import { UPGRADE_LIMITS, equip, itemModifiers, markedCells, toggleJunk, type ItemRegs } from '../../src/mods/core/game/items';
import { fromStash, toStash } from '../../src/mods/core/game/stash';
import {
  ECONOMY_DEFAULTS,
  TONIC_SLOTS,
  TonicDefSchema,
  VendorDefSchema,
  buyStock,
  buyTonic,
  improvePotion,
  itemValue,
  potionCost,
  reroll,
  rerollCost,
  rollStock,
  salvage,
  salvageMarked,
  salvageYield,
  sell,
  sellMarked,
  sellPrice,
  stockPrice,
  upgrade,
  upgradeCost,
  type ServiceDef,
  type StockCtx,
  type VendorDef,
} from '../../src/mods/core/game/vendors';
import { createRng, type Id } from '../../src/sdk/index';
import { bootCore } from './boot';

const regs = (): ItemRegs => bootCore(1).world.registries;
const SMITH = 'core:smith' as Id;
const IRON = 'core:iron_scrap' as Id;
const EMBER = 'core:ember_shard' as Id;
const DUST = 'core:bone_dust' as Id;

const blade = (over: Partial<ItemInstance> = {}): ItemInstance => ({ base: 'core:barrow_blade' as Id, ilvl: 5, rarity: 'common', affixes: [], upgrade: 0, ...over });
const magicHelm = (): ItemInstance => ({ base: 'core:pot_helm' as Id, ilvl: 4, rarity: 'magic', affixes: [{ id: 'core:ironhide' as Id, rolls: [10] }], upgrade: 0 });
const unique = (): ItemInstance => ({ base: 'core:barrow_blade' as Id, ilvl: 8, rarity: 'unique', unique: 'core:gravecaller' as Id, affixes: [], upgrade: 0 });

const smith = (): VendorDef =>
  VendorDefSchema.parse({
    name: 'Smith',
    sprite: 'core:smith',
    order: 20,
    stock: { table: 'core:gear', size: 6, markup: 4 },
    services: [
      { type: 'sell', share: 0.25 },
      { type: 'upgrade', gold: { base: 20, growth: 1.5 }, material: IRON, materials: { base: 1, growth: 1.4 } },
      { type: 'reroll', material: EMBER, amount: 1, gold: 15 },
      { type: 'salvage', yields: { common: [{ material: IRON, amount: 1 }], magic: [{ material: IRON, amount: 2 }], rare: [{ material: EMBER, amount: 1 }], unique: [{ material: EMBER, amount: 3 }] } },
    ],
  });
const service = <T extends ServiceDef['type']>(def: VendorDef, type: T): Extract<ServiceDef, { type: T }> => def.services.find((s) => s.type === type) as Extract<ServiceDef, { type: T }>;

const stockCtx = (r: ItemRegs, slot = 0): StockCtx => ({ regs: r, rarityWeights: { common: 100, magic: 30, rare: 8, unique: 1.5 }, slot });

/** A hero with `gold` and the given bag cells. */
const hero = (gold: number, ...items: ItemInstance[]): HeroSave => {
  const h = { ...newHero(), gold };
  items.forEach((it, i) => (h.bag[i] = it));
  return h;
};

describe('item value and prices', () => {
  it('values an item by its level and rarity (never its upgrades, so upgrading and selling mints nothing); buying costs more than selling pays', () => {
    const e = ECONOMY_DEFAULTS;
    expect(itemValue(blade(), e)).toBe(Math.round((e.valueBase + e.valuePerIlvl * 5) * e.rarity.common));
    expect(itemValue(blade({ upgrade: 4 }), e)).toBe(itemValue(blade(), e));
    expect(itemValue(unique(), e)).toBeGreaterThan(itemValue(blade({ ilvl: 8, rarity: 'rare' }), e));
    const def = smith();
    expect(stockPrice(blade(), def.stock!, e)).toBeGreaterThan(sellPrice(blade(), service(def, 'sell').share, e));
  });

  it('a vendor whose data would mint gold is refused: negative prices or shares, a markup below 1, a share above 1', () => {
    const bad = [
      { stock: { table: 'core:gear', size: 2, markup: 0.5 } },
      { services: [{ type: 'sell', share: 1.5 }] },
      { services: [{ type: 'sell', share: -0.1 }] },
      { services: [{ type: 'reroll', material: EMBER, amount: 1, gold: -5 }] },
      { services: [{ type: 'upgrade', gold: { base: -1, growth: 1 } }] },
      { stock: { table: 'core:gear', size: 999 } },
    ];
    for (const b of bad) expect(VendorDefSchema.safeParse({ name: 'X', sprite: 'core:smith', order: 1, ...b }).success, JSON.stringify(b)).toBe(false);
    expect(TonicDefSchema.safeParse({ name: 'T', icon: '!', price: -1, mods: [] }).success).toBe(false);
  });

  it('a cost that grows past what a purse holds is PURSE_MAX (never Infinity or NaN), so it is refused for want of gold', () => {
    const def = VendorDefSchema.parse({ name: 'X', sprite: 'core:smith', order: 1, services: [{ type: 'upgrade', gold: { base: 1e6, growth: 10 } }] });
    const up = service(def, 'upgrade');
    const it = blade({ upgrade: UPGRADE_LIMITS.max - 1 });
    expect(upgradeCost(it, up).gold).toBe(PURSE_MAX);
    const h = hero(PURSE_MAX - 1, it);
    expect(upgrade(h, { kind: 'bag', cell: 0 }, up, regs())).toEqual({ ok: false, reason: 'gold' });
  });
});

describe('the stock', () => {
  it('is rolled from the vendor\'s loot table, the same for the same hero and delve count, and anew after a delve', () => {
    const r = regs();
    const def = smith();
    const h = newHero();
    const a = rollStock(SMITH, def.stock!, h, stockCtx(r));
    expect(a).toHaveLength(6);
    expect(a.every((it) => it !== null)).toBe(true);
    expect(rollStock(SMITH, def.stock!, h, stockCtx(r))).toEqual(a);
    settleDelve(h, newFound(), 'left', 0.5);
    expect(rollStock(SMITH, def.stock!, h, stockCtx(r))).not.toEqual(a);
  });

  it('differs between characters with the same delve count (the slot is part of the seed), and is the same for one slot', () => {
    const r = regs();
    const def = smith();
    const h = newHero();
    const a = rollStock(SMITH, def.stock!, h, stockCtx(r, 0));
    expect(rollStock(SMITH, def.stock!, h, stockCtx(r, 1))).not.toEqual(a);
    expect(rollStock(SMITH, def.stock!, h, stockCtx(r, 2))).not.toEqual(rollStock(SMITH, def.stock!, h, stockCtx(r, 1)));
    expect(rollStock(SMITH, def.stock!, structuredClone(h), stockCtx(r, 1))).toEqual(rollStock(SMITH, def.stock!, h, stockCtx(r, 1)));
  });

  it('item levels follow the deepest depth the hero reached', () => {
    const r = regs();
    const def = smith();
    const shallow = rollStock(SMITH, def.stock!, newHero(), stockCtx(r));
    const deep = rollStock(SMITH, def.stock!, { ...newHero(), unlocked: { ['core:crypt' as Id]: 20 } }, stockCtx(r));
    expect(Math.max(...shallow.map((it) => it!.ilvl))).toBeLessThan(Math.min(...deep.map((it) => it!.ilvl)));
  });

  it('what was bought stays bought until the next delve (a reload rolls the same stock and remembers it)', () => {
    const r = regs();
    const def = smith();
    const h = hero(10_000);
    const stock = rollStock(SMITH, def.stock!, h, stockCtx(r));
    expect(buyStock(h, SMITH, 2, stock, stockPrice(stock[2]!, def.stock!, ECONOMY_DEFAULTS))).toEqual({ ok: true, cell: 0 });
    const again = rollStock(SMITH, def.stock!, structuredClone(h), stockCtx(r));
    expect(again[2]).toBeNull();
    expect(again.filter((x) => x !== null)).toHaveLength(5);
  });
});

describe('buying', () => {
  const setUp = () => {
    const r = regs();
    const def = smith();
    const stock = rollStock(SMITH, def.stock!, newHero(), stockCtx(r));
    const price = stockPrice(stock[0]!, def.stock!, ECONOMY_DEFAULTS);
    return { stock, price };
  };

  it('with exactly enough gold: the gold goes to 0, the item into the first free cell, a copy of the offer', () => {
    const { stock, price } = setUp();
    const h = hero(price);
    expect(buyStock(h, SMITH, 0, stock, price)).toEqual({ ok: true, cell: 0 });
    expect(h.gold).toBe(0);
    expect(h.bag[0]).toEqual(stock[0]);
    expect(h.bag[0]).not.toBe(stock[0]);
    expect(h.shop[SMITH]).toEqual([0]);
  });

  it('one gold short: refused, nothing changes', () => {
    const { stock, price } = setUp();
    const h = hero(price - 1);
    const before = structuredClone(h);
    expect(buyStock(h, SMITH, 0, stock, price)).toEqual({ ok: false, reason: 'gold' });
    expect(h).toEqual(before);
  });

  it('into a full bag: refused with the reason, the gold is not taken', () => {
    const { stock, price } = setUp();
    const h = hero(price * 2);
    h.bag.fill(blade());
    const before = structuredClone(h);
    expect(buyStock(h, SMITH, 0, stock, price)).toEqual({ ok: false, reason: 'bag_full' });
    expect(h).toEqual(before);
  });

  it('a second press on the same offer (a double key press) buys nothing more', () => {
    const { stock, price } = setUp();
    const h = hero(price * 3);
    expect(buyStock(h, SMITH, 0, stock, price).ok).toBe(true);
    const after = rollStock(SMITH, smith().stock!, h, stockCtx(regs()));
    expect(buyStock(h, SMITH, 0, after, price)).toEqual({ ok: false, reason: 'sold_out' });
    expect(h.gold).toBe(price * 2);
    expect(h.bag.filter((x) => x !== null)).toHaveLength(1);
  });
});

describe('selling', () => {
  const share = service(smith(), 'sell').share;

  it('pays its price and takes the item; a second press on the emptied cell does nothing', () => {
    const it = magicHelm();
    const h = hero(10, it);
    const price = sellPrice(it, share, ECONOMY_DEFAULTS);
    expect(price).toBeGreaterThan(0);
    expect(sell(h, { kind: 'bag', cell: 0 }, price)).toEqual({ ok: true });
    expect(h.gold).toBe(10 + price);
    expect(h.bag[0]).toBeNull();
    expect(sell(h, { kind: 'bag', cell: 0 }, price)).toEqual({ ok: false, reason: 'empty' });
    expect(h.gold).toBe(10 + price);
  });

  it('what is worn is not sold (take it off first)', () => {
    const h = hero(0);
    h.equipped.weapon = blade();
    expect(sell(h, { kind: 'worn', slot: 'weapon' }, 5)).toEqual({ ok: false, reason: 'worn' });
    expect(h.equipped.weapon).toEqual(blade());
    expect(h.gold).toBe(0);
  });

  it('a sale the purse cannot hold is refused: the item is never given for less than its price', () => {
    const h = hero(PURSE_MAX - 3, unique());
    expect(sell(h, { kind: 'bag', cell: 0 }, 4)).toEqual({ ok: false, reason: 'purse_full' });
    expect(h.bag[0]).toEqual(unique());
    expect(h.gold).toBe(PURSE_MAX - 3);
    expect(sell(h, { kind: 'bag', cell: 0 }, 3)).toEqual({ ok: true });
    expect(h.gold).toBe(PURSE_MAX);
  });
});

describe('upgrading', () => {
  const up = service(smith(), 'upgrade');

  it('costs gold and materials growing with the level; raises the level by one; scales the base\'s own numbers and the weapon\'s damage', () => {
    const r = regs();
    const it = blade();
    const cost0 = upgradeCost(it, up);
    expect(cost0).toEqual({ gold: 20, material: IRON, materials: 1 });
    expect(upgradeCost(blade({ upgrade: 2 }), up)).toEqual({ gold: 45, material: IRON, materials: 2 });
    const h = hero(100, it);
    h.materials[IRON] = 3;
    const before = itemModifiers(it, r)![0]!.value;
    expect(upgrade(h, { kind: 'bag', cell: 0 }, up, r)).toEqual({ ok: true });
    expect([h.gold, h.materials[IRON], h.bag[0]!.upgrade]).toEqual([80, 2, 1]);
    expect(itemModifiers(h.bag[0]!, r)![0]!.value).toBeCloseTo(before * (1 + UPGRADE_LIMITS.step));
  });

  it('works on what is worn too', () => {
    const h = hero(100);
    h.materials[IRON] = 1;
    h.equipped.helm = magicHelm();
    expect(upgrade(h, { kind: 'worn', slot: 'helm' }, up, regs())).toEqual({ ok: true });
    expect(h.equipped.helm!.upgrade).toBe(1);
  });

  it('refuses without the gold, without the materials, at the highest level, and for an empty cell — changing nothing', () => {
    const r = regs();
    const poor = hero(19, blade());
    poor.materials[IRON] = 5;
    const noIron = hero(100, blade());
    const maxed = hero(1e6, blade({ upgrade: UPGRADE_LIMITS.max }));
    maxed.materials[IRON] = 1e3;
    for (const [h, reason] of [[poor, 'gold'], [noIron, 'materials'], [maxed, 'maxed']] as const) {
      const before = structuredClone(h);
      expect(upgrade(h, { kind: 'bag', cell: 0 }, up, r)).toEqual({ ok: false, reason });
      expect(h).toEqual(before);
    }
    expect(upgrade(hero(100), { kind: 'bag', cell: 3 }, up, r)).toEqual({ ok: false, reason: 'empty' });
  });
});

describe('rerolling an affix', () => {
  const rr = service(smith(), 'reroll');

  it('costs its material and gold; the chosen affix becomes another of its kind fitting the item, with fresh rolls; the others stay', () => {
    const r = regs();
    const it: ItemInstance = { base: 'core:pot_helm' as Id, ilvl: 10, rarity: 'magic', affixes: [{ id: 'core:ironhide' as Id, rolls: [10] }, { id: 'core:of_embers' as Id, rolls: [0.1] }], upgrade: 0 };
    const h = hero(50, it);
    h.materials[EMBER] = 1;
    expect(rerollCost(rr)).toEqual({ gold: 15, material: EMBER, materials: 1 });
    expect(reroll(h, { kind: 'bag', cell: 0 }, 0, rr, r, createRng(7))).toEqual({ ok: true });
    expect([h.gold, h.materials[EMBER]]).toEqual([35, undefined]);
    const got = h.bag[0]!;
    expect(got.affixes[1]).toEqual({ id: 'core:of_embers', rolls: [0.1] });
    expect(got.affixes[0]!.id).not.toBe('core:ironhide');
    expect(got.affixes[0]!.id).not.toBe('core:of_embers');
  });

  it('refuses an item without affixes (a common or a unique), a place it does not have, and want of materials', () => {
    const r = regs();
    const h = hero(500, blade(), unique(), magicHelm());
    h.materials[EMBER] = 5;
    expect(reroll(h, { kind: 'bag', cell: 0 }, 0, rr, r, createRng(1))).toEqual({ ok: false, reason: 'no_affix' });
    expect(reroll(h, { kind: 'bag', cell: 1 }, 0, rr, r, createRng(1))).toEqual({ ok: false, reason: 'no_affix' });
    expect(reroll(h, { kind: 'bag', cell: 2 }, 3, rr, r, createRng(1))).toEqual({ ok: false, reason: 'no_affix' });
    const poor = hero(500, magicHelm());
    expect(reroll(poor, { kind: 'bag', cell: 0 }, 0, rr, r, createRng(1))).toEqual({ ok: false, reason: 'materials' });
    expect(poor.bag[0]).toEqual(magicHelm());
  });
});

describe('salvaging', () => {
  const sv = service(smith(), 'salvage');

  it('turns an item into the materials of its rarity; the cell is emptied; a second press does nothing', () => {
    const h = hero(0, magicHelm());
    expect(salvageYield(magicHelm(), sv)).toEqual([{ material: IRON, amount: 2 }]);
    expect(salvage(h, { kind: 'bag', cell: 0 }, sv)).toEqual({ ok: true });
    expect(h.materials[IRON]).toBe(2);
    expect(h.bag[0]).toBeNull();
    expect(salvage(h, { kind: 'bag', cell: 0 }, sv)).toEqual({ ok: false, reason: 'empty' });
    expect(h.materials[IRON]).toBe(2);
  });

  it('does not take what is worn', () => {
    const h = hero(0, unique());
    h.equipped.helm = magicHelm();
    expect(salvage(h, { kind: 'worn', slot: 'helm' }, sv)).toEqual({ ok: false, reason: 'worn' });
    expect(h.equipped.helm).toEqual(magicHelm());
  });

  it('is refused, item kept, when the purse cannot hold all of what it gives (the item never goes for less than its yield); an exact fit is fine', () => {
    const h = hero(0, unique());
    h.materials[EMBER] = PURSE_MAX - 2;
    expect(salvage(h, { kind: 'bag', cell: 0 }, sv)).toEqual({ ok: false, reason: 'purse_full' });
    expect(h.bag[0]).toEqual(unique());
    expect(h.materials[EMBER]).toBe(PURSE_MAX - 2);
    h.materials[EMBER] = PURSE_MAX - 3;
    expect(salvage(h, { kind: 'bag', cell: 0 }, sv)).toEqual({ ok: true });
    expect(h.materials[EMBER]).toBe(PURSE_MAX);
    // Two yields of the same material add up before the check.
    const twice = { ...sv, yields: { common: [{ material: IRON, amount: 2 }, { material: IRON, amount: 2 }] } };
    const g = hero(0, blade());
    g.materials[IRON] = PURSE_MAX - 3;
    expect(salvage(g, { kind: 'bag', cell: 0 }, twice)).toEqual({ ok: false, reason: 'purse_full' });
    expect(g.bag[0]).toEqual(blade());
  });
});

describe('the potion and tonics (the Alchemist)', () => {
  const alchemist = (): VendorDef =>
    VendorDefSchema.parse({
      name: 'Alchemist',
      sprite: 'core:alchemist',
      order: 30,
      services: [
        { type: 'potion', field: 'heal', step: 0.05, max: 0.6, gold: { base: 40, growth: 1.6 } },
        { type: 'potion', field: 'charges', step: 1, max: 5, gold: { base: 120, growth: 2 } },
        { type: 'tonics', tonics: '#core:tonics' },
      ],
    });
  const heal = () => alchemist().services[0] as Extract<ServiceDef, { type: 'potion' }>;
  const charges = () => alchemist().services[1] as Extract<ServiceDef, { type: 'potion' }>;

  it('a rank of the potion costs gold growing with the ranks taken, and raises heal or charges by a step up to the maximum', () => {
    const h = hero(1000);
    expect(potionCost(h, heal())).toBe(40);
    expect(improvePotion(h, heal())).toEqual({ ok: true });
    expect(h.potion.heal).toBeCloseTo(POTION_START.heal + 0.05);
    expect(h.gold).toBe(960);
    expect(potionCost(h, heal())).toBe(64);
    expect(improvePotion(h, charges())).toEqual({ ok: true });
    expect(h.potion.charges).toBe(POTION_START.charges + 1);
    expect(h.gold).toBe(840);
  });

  it('refuses at the maximum and without the gold, changing nothing', () => {
    const top = hero(1e6);
    top.potion.charges = 5;
    expect(improvePotion(top, charges())).toEqual({ ok: false, reason: 'maxed' });
    const poor = hero(39);
    expect(improvePotion(poor, heal())).toEqual({ ok: false, reason: 'gold' });
    expect(poor).toEqual(hero(39));
  });

  it('a tonic costs its price and waits for the next delve; the same one twice, or more than TONIC_SLOTS, is refused', () => {
    const def = TonicDefSchema.parse({ name: 'Ember Draught', icon: '!', price: 30, mods: [{ stat: 'core:life', op: 'flat', value: 20 }] });
    const h = hero(100);
    expect(buyTonic(h, 'core:ember_draught' as Id, def)).toEqual({ ok: true });
    expect([h.gold, h.tonics]).toEqual([70, ['core:ember_draught']]);
    expect(buyTonic(h, 'core:ember_draught' as Id, def)).toEqual({ ok: false, reason: 'tonic_held' });
    h.tonics = Array.from({ length: TONIC_SLOTS }, (_, i) => `core:t${i}` as Id);
    expect(buyTonic(h, 'core:other' as Id, def)).toEqual({ ok: false, reason: 'tonics_full' });
    expect(buyTonic(hero(29), 'core:ember_draught' as Id, def)).toEqual({ ok: false, reason: 'gold' });
  });
});

it('materials are spent per material id (DUST is not IRON)', () => {
  const up = service(smith(), 'upgrade');
  const h = hero(100, blade());
  h.materials[DUST] = 9;
  expect(upgrade(h, { kind: 'bag', cell: 0 }, up, regs())).toEqual({ ok: false, reason: 'materials' });
});

describe('items marked as junk', () => {
  it('a bag item is marked and unmarked; an empty cell is not; the marked cells are listed in bag order', () => {
    const h = hero(0, blade(), magicHelm(), blade());
    expect(toggleJunk(h, 2)).toBe(true);
    expect(toggleJunk(h, 0)).toBe(true);
    expect(toggleJunk(h, 5)).toBeNull();
    expect(markedCells(h)).toEqual([0, 2]);
    expect(toggleJunk(h, 0)).toBe(false);
    expect(h.bag[0]).not.toHaveProperty('junk');
    expect(markedCells(h)).toEqual([2]);
  });

  it('wearing a marked item, or putting it in the stash, drops the mark (only bag items are marked)', () => {
    const r = regs();
    const h = hero(0, blade(), magicHelm());
    toggleJunk(h, 0);
    toggleJunk(h, 1);
    expect(equip(h, 0, r).ok).toBe(true);
    expect(h.equipped.weapon).not.toHaveProperty('junk');
    const a = { stash: [] as unknown[], parkedStash: [] as unknown[] };
    expect(toStash(h, 1, a).ok).toBe(true);
    expect(JSON.stringify(a.stash)).not.toContain('junk');
    expect(fromStash(h, 0, a)).toEqual({ ok: true, cell: 0 });
    expect(h.bag[0]).toEqual(magicHelm());
  });

  it('selling the marked items pays the sum of their prices and empties their cells; unmarked ones stay', () => {
    const def = smith();
    const share = service(def, 'sell').share;
    const h = hero(10, blade(), magicHelm(), unique());
    toggleJunk(h, 0);
    toggleJunk(h, 2);
    const total = sellPrice(blade(), share, ECONOMY_DEFAULTS) + sellPrice(unique(), share, ECONOMY_DEFAULTS);
    expect(sellMarked(h, (it) => sellPrice(it, share, ECONOMY_DEFAULTS))).toEqual({ ok: true, count: 2, gold: total });
    expect(h.gold).toBe(10 + total);
    expect(h.bag.slice(0, 3)).toEqual([null, magicHelm(), null]);
  });

  it('selling marked items the purse cannot hold all of is refused whole, changing nothing; with none marked it is refused', () => {
    const def = smith();
    const share = service(def, 'sell').share;
    const price = (it: ItemInstance): number => sellPrice(it, share, ECONOMY_DEFAULTS);
    const h = hero(PURSE_MAX - price(blade()), blade(), blade());
    expect(sellMarked(h, price)).toEqual({ ok: false, reason: 'none_marked' });
    toggleJunk(h, 0);
    toggleJunk(h, 1);
    const before = structuredClone(h);
    expect(sellMarked(h, price)).toEqual({ ok: false, reason: 'purse_full' });
    expect(h).toEqual(before);
  });

  it('salvaging the marked items gives every yield; refused whole when the purse cannot hold all of a material', () => {
    const def = smith();
    const svc = service(def, 'salvage');
    const h = hero(0, blade(), magicHelm(), blade());
    toggleJunk(h, 0);
    toggleJunk(h, 1);
    expect(salvageMarked(h, svc)).toEqual({ ok: true, count: 2, materials: { [IRON]: 3 } });
    expect(h.materials[IRON]).toBe(3);
    expect(h.bag.slice(0, 3)).toEqual([null, null, blade()]);
    const full = hero(0, blade(), blade());
    full.materials[IRON] = PURSE_MAX - 1;
    toggleJunk(full, 0);
    toggleJunk(full, 1);
    const before = structuredClone(full);
    expect(salvageMarked(full, svc)).toEqual({ ok: false, reason: 'purse_full' });
    expect(full).toEqual(before);
  });
});
