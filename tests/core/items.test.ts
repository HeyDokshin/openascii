import { describe, expect, it } from 'vitest';
import { StatBlock, StatDefSchema, type StatDef } from '../../src/engine/stats';
import { Registry } from '../../src/engine/registry';
import { Rng } from '../../src/engine/rng';
import { newHero, BAG_SIZE, type HeroSave, type ItemInstance } from '../../src/mods/core/game/hero';
import {
  AffixDefSchema,
  ItemBaseSchema,
  RARITY_AFFIXES,
  applyEquipment,
  compareItems,
  equip,
  itemModifiers,
  itemState,
  rollItem,
  sanitizeItem,
  unequip,
  wornFor,
  type ItemRegs,
  type RollCtx,
} from '../../src/mods/core/game/items';
import type { Id, Tag } from '../../src/sdk/index';
import { fakeRegs, type Raw } from './itemFixtures';

const BASES: Raw = {
  't:blade': { name: 'Blade', slot: 'weapon', icon: '/', implicit: [], weapon: { damage: [4, 8], type: 'core:physical', interval: 0.9, range: 2 } },
  't:greataxe': { name: 'Greataxe', slot: 'weapon', icon: 'P', twoHanded: true, implicit: [], weapon: { damage: [10, 16], type: 'core:physical', interval: 1.4, range: 2 } },
  't:shield': { name: 'Shield', slot: 'offhand', icon: ']', implicit: [{ stat: 'core:block', op: 'flat', value: 0.1 }] },
  't:cap': { name: 'Cap', slot: 'helm', icon: '^', implicit: [{ stat: 'core:armour', op: 'flat', value: 6 }], minIlvl: 1 },
  't:crown': { name: 'Crown', slot: 'helm', icon: 'w', implicit: [{ stat: 'core:armour', op: 'flat', value: 20 }], minIlvl: 30 },
  't:band': { name: 'Band', slot: 'ring', icon: 'o', implicit: [] },
};

const AFFIXES: Raw = {
  't:keen': { name: 'Keen', kind: 'prefix', slots: ['weapon'], mods: [{ stat: 'core:damage_physical', op: 'flat', range: [2, 5] }] },
  't:heavy': { name: 'Heavy', kind: 'prefix', slots: ['weapon'], itemTags: ['#t:heavy'], mods: [{ stat: 'core:damage_physical', op: 'add_pct', range: [0.1, 0.3] }] },
  't:stout': { name: 'Stout', kind: 'prefix', slots: ['helm', 'offhand', 'ring'], mods: [{ stat: 'core:life', op: 'flat', range: [5, 15] }] },
  't:of_ash': { name: 'of Ash', kind: 'suffix', slots: ['weapon', 'helm', 'offhand', 'ring'], mods: [{ stat: 'core:resist_fire', op: 'flat', range: [0.05, 0.15] }] },
  't:of_haste': { name: 'of Haste', kind: 'suffix', slots: ['weapon', 'ring'], mods: [{ stat: 'core:attack_speed', op: 'add_pct', range: [0.05, 0.1] }] },
  't:of_the_deep': { name: 'of the Deep', kind: 'suffix', slots: ['weapon', 'helm', 'ring', 'offhand'], minIlvl: 40, mods: [{ stat: 'core:mana', op: 'flat', range: [10, 20] }] },
  't:grim': { name: 'Grim', kind: 'prefix', slots: ['weapon', 'helm', 'ring', 'offhand'], mods: [{ stat: 'core:crit_chance', op: 'flat', range: [0.02, 0.05] }] },
  't:of_wards': { name: 'of Wards', kind: 'suffix', slots: ['weapon', 'helm', 'ring', 'offhand'], mods: [{ stat: 'core:armour', op: 'flat', range: [3, 9] }] },
};

const UNIQUES: Raw = {
  't:ashmaw': { name: 'Ashmaw', base: 't:greataxe', minIlvl: 5, mods: [{ stat: 'core:damage_fire', op: 'flat', value: 12 }], onHit: [{ effect: 'core:poison', params: { dps: 2, seconds: 3 } }], flavour: 'It is never cold.' },
};

const TAGS = { 'items #t:heavy': ['t:greataxe'], 'items #t:all': Object.keys(BASES) };

const regsOf = () => fakeRegs({ items: BASES, affixes: AFFIXES, uniques: UNIQUES }, TAGS);

const ctxOf = (regs: ItemRegs, o: Partial<RollCtx> = {}): RollCtx => ({
  regs,
  bases: regs.resolve('items', '#t:all' as Tag),
  rarityWeights: { common: 10, magic: 10, rare: 10, unique: 1 },
  findItems: 0,
  ...o,
});

const STAT_DEFS: Record<string, StatDef> = {
  'core:life': { base: 1, min: 1 },
  'core:armour': { base: 0, min: 0 },
  'core:block': { base: 0, min: 0, max: 0.75 },
  'core:damage_physical': { base: 0, min: 0 },
  'core:damage_fire': { base: 0, min: 0 },
  'core:resist_fire': { base: 0, min: -1, max: 0.75 },
  'core:attack_speed': { base: 1, min: 0.1 },
  'core:mana': { base: 0, min: 0 },
  'core:crit_chance': { base: 0.05, min: 0, max: 1 },
};
function statBlock(): StatBlock {
  const reg = new Registry<StatDef>('stats', StatDefSchema);
  for (const [id, def] of Object.entries(STAT_DEFS)) reg.add(id as Id, def, 'core');
  return new StatBlock(reg);
}
const snapshot = (s: StatBlock): Record<string, number> => Object.fromEntries(Object.keys(STAT_DEFS).map((k) => [k, s.get(k as Id)]));

const item = (o: Partial<ItemInstance> & { base: string }): ItemInstance => ({ ilvl: 10, rarity: 'common', affixes: [], upgrade: 0, ...o, base: o.base as Id });

describe('rollItem', () => {
  it('is deterministic for a seed, and differs between seeds', () => {
    const regs = regsOf();
    const roll = (seed: number) => Array.from({ length: 20 }, (_, i) => rollItem(ctxOf(regs), 10 + i, new Rng(seed)));
    expect(roll(5)).toEqual(roll(5));
    expect(roll(5)).not.toEqual(roll(6));
  });

  it('gives each rarity its affix count, never the same affix twice, and only affixes that fit the slot, the item tags and the item level', () => {
    const regs = regsOf();
    const rng = new Rng(11);
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const ilvl = 1 + (i % 60);
      const it = rollItem(ctxOf(regs), ilvl, rng)!;
      expect(it).not.toBeNull();
      seen.add(it.rarity);
      const base = ItemBaseSchema.parse(BASES[it.base]);
      expect(base.minIlvl).toBeLessThanOrEqual(ilvl);
      const ids = it.affixes.map((a) => a.id);
      expect(new Set(ids).size).toBe(ids.length);
      if (it.rarity === 'common' || it.rarity === 'unique') expect(ids).toEqual([]);
      else {
        const { min, max, perKind } = RARITY_AFFIXES[it.rarity];
        expect(ids.length).toBeGreaterThanOrEqual(min);
        expect(ids.length).toBeLessThanOrEqual(max);
        for (const kind of ['prefix', 'suffix'] as const) expect(ids.filter((id) => AFFIXES[id]!.kind === kind).length).toBeLessThanOrEqual(perKind);
      }
      for (const a of it.affixes) {
        const def = AffixDefSchema.parse(AFFIXES[a.id]);
        expect(def.slots).toContain(base.slot);
        expect(def.minIlvl).toBeLessThanOrEqual(ilvl);
        if (def.itemTags !== undefined) expect(def.itemTags.some((t) => regs.resolve('items', t).includes(it.base))).toBe(true);
        expect(a.rolls).toHaveLength(def.mods.length);
        def.mods.forEach((m, k) => {
          expect(a.rolls[k]).toBeGreaterThanOrEqual(m.range[0]);
          expect(a.rolls[k]).toBeLessThanOrEqual(m.range[1]);
        });
      }
      if (it.rarity === 'unique') {
        expect(it.unique).toBe('t:ashmaw');
        expect(it.base).toBe('t:greataxe');
      } else expect(it.unique).toBeUndefined();
      expect(itemState(it, regs)).toBe('ok');
    }
    expect([...seen].sort()).toEqual(['common', 'magic', 'rare', 'unique']);
  });

  it('rolls whole numbers for whole-number ranges', () => {
    const regs = regsOf();
    const rng = new Rng(3);
    for (let i = 0; i < 300; i++) {
      const it = rollItem(ctxOf(regs, { rarityWeights: { common: 0, magic: 1, rare: 1, unique: 0 } }), 50, rng)!;
      for (const a of it.affixes) if (a.id === 't:keen' || a.id === 't:stout' || a.id === 't:of_wards') expect(Number.isInteger(a.rolls[0])).toBe(true);
    }
  });

  it('find_items moves the odds away from common, and a minimum rarity is honoured', () => {
    const regs = regsOf();
    const commons = (find: number) => {
      const rng = new Rng(9);
      let n = 0;
      for (let i = 0; i < 1000; i++) if (rollItem(ctxOf(regs, { findItems: find }), 20, rng)!.rarity === 'common') n++;
      return n;
    };
    expect(commons(2)).toBeLessThan(commons(0));
    const rng = new Rng(4);
    for (let i = 0; i < 200; i++) expect(rollItem(ctxOf(regs, { minRarity: 'rare' }), 20, rng)!.rarity).toMatch(/rare|unique/);
  });

  it('a unique that no base of the roll can carry, or below its item level, falls back to a rare', () => {
    const regs = regsOf();
    const rng = new Rng(2);
    const onlyUnique = { common: 0, magic: 0, rare: 0, unique: 1 };
    expect(rollItem(ctxOf(regs, { rarityWeights: onlyUnique }), 2, rng)!.rarity).toBe('rare');
    expect(rollItem(ctxOf(regs, { rarityWeights: onlyUnique, bases: ['t:blade' as Id] }), 50, rng)!.rarity).toBe('rare');
  });

  it('a rare that finds too few affixes becomes a magic item that keeps the magic rule: at most one of each kind', () => {
    const regs = fakeRegs({ items: { 't:blade': BASES['t:blade']! }, affixes: { 't:keen': AFFIXES['t:keen']!, 't:grim': AFFIXES['t:grim']! } }, { 'items #t:all': ['t:blade'] });
    for (let seed = 0; seed < 40; seed++) {
      const it = rollItem(ctxOf(regs, { rarityWeights: { common: 0, magic: 0, rare: 1, unique: 0 } }), 10, new Rng(seed))!;
      expect(it.rarity).toBe('magic');
      expect(it.affixes).toHaveLength(1);
      expect(itemState(it, regs)).toBe('ok');
    }
  });

  it('gives null when no base fits, and a common when no affix fits', () => {
    const regs = fakeRegs({ items: { 't:cap': BASES['t:cap']! } }, { 'items #t:all': ['t:cap'] });
    expect(rollItem(ctxOf(regs, { bases: [] }), 10, new Rng(1))).toBeNull();
    const it = rollItem(ctxOf(regs, { rarityWeights: { common: 0, magic: 0, rare: 1, unique: 0 } }), 10, new Rng(1))!;
    expect(it.rarity).toBe('common');
  });
});

describe('itemModifiers and applyEquipment', () => {
  it("are the base's implicit, the weapon's damage and the affixes' rolls, with the item's source", () => {
    const regs = regsOf();
    const it = item({ base: 't:blade', rarity: 'magic', affixes: [{ id: 't:keen' as Id, rolls: [3] }, { id: 't:of_haste' as Id, rolls: [0.07] }] });
    expect(itemModifiers(it, regs, 'equip:weapon')).toEqual([
      { stat: 'core:damage_physical', op: 'flat', value: 6, source: 'equip:weapon' },
      { stat: 'core:damage_physical', op: 'flat', value: 3, source: 'equip:weapon' },
      { stat: 'core:attack_speed', op: 'add_pct', value: 0.07, source: 'equip:weapon' },
    ]);
    const u = item({ base: 't:greataxe', rarity: 'unique', unique: 't:ashmaw' as Id });
    expect(itemModifiers(u, regs)).toEqual([
      { stat: 'core:damage_physical', op: 'flat', value: 13, source: '' },
      { stat: 'core:damage_fire', op: 'flat', value: 12, source: '' },
    ]);
  });

  it('are null when the base, an affix or the unique is not loaded', () => {
    const regs = regsOf();
    expect(itemModifiers(item({ base: 'gone:thing' }), regs)).toBeNull();
    expect(itemModifiers(item({ base: 't:blade', rarity: 'magic', affixes: [{ id: 't:keen' as Id, rolls: [3] }, { id: 'gone:affix' as Id, rolls: [1] }] }), regs)).toBeNull();
    expect(itemModifiers(item({ base: 't:greataxe', rarity: 'unique', unique: 'gone:unique' as Id }), regs)).toBeNull();
  });

  it('pull rolls back into the affix range and read a missing roll as its minimum', () => {
    const regs = regsOf();
    const it = item({ base: 't:cap', rarity: 'magic', affixes: [{ id: 't:stout' as Id, rolls: [9999] }, { id: 't:of_ash' as Id, rolls: [] }] });
    expect(itemModifiers(it, regs)!.slice(1).map((m) => m.value)).toEqual([15, 0.05]);
  });

  it('equip then unequip leaves the stats exactly as they were', () => {
    const regs = regsOf();
    const hero = newHero();
    hero.bag[0] = item({ base: 't:cap', rarity: 'magic', affixes: [{ id: 't:stout' as Id, rolls: [12] }] });
    hero.bag[1] = item({ base: 't:blade', rarity: 'rare', affixes: [{ id: 't:keen' as Id, rolls: [4] }, { id: 't:grim' as Id, rolls: [0.03] }, { id: 't:of_ash' as Id, rolls: [0.1] }] });
    const stats = statBlock();
    stats.setBase('core:life' as Id, 100);
    applyEquipment(stats, hero, regs);
    const before = snapshot(stats);
    expect(equip(hero, 0, regs)).toEqual({ ok: true, slot: 'helm' });
    expect(equip(hero, 1, regs)).toEqual({ ok: true, slot: 'weapon' });
    applyEquipment(stats, hero, regs);
    expect(stats.get('core:life' as Id)).toBe(112);
    expect(stats.get('core:armour' as Id)).toBe(6);
    expect(stats.get('core:damage_physical' as Id)).toBe(10);
    expect(stats.get('core:resist_fire' as Id)).toBeCloseTo(0.1);
    applyEquipment(stats, hero, regs); // applying again changes nothing
    expect(stats.get('core:life' as Id)).toBe(112);
    expect(unequip(hero, 'helm').ok).toBe(true);
    expect(unequip(hero, 'weapon').ok).toBe(true);
    applyEquipment(stats, hero, regs);
    expect(snapshot(stats)).toEqual(before);
  });

  it('an equipped item whose mod went away adds nothing and breaks nothing', () => {
    const regs = regsOf();
    const hero = newHero();
    hero.equipped.helm = item({ base: 't:cap' });
    const stats = statBlock();
    applyEquipment(stats, hero, regs);
    expect(stats.get('core:armour' as Id)).toBe(6);
    regs.remove('items', 't:cap');
    applyEquipment(stats, hero, regs);
    expect(stats.get('core:armour' as Id)).toBe(0);
  });
});

describe('equip, unequip and the bag', () => {
  const regs = regsOf();
  const withBag = (...items: (ItemInstance | null)[]): HeroSave => {
    const h = newHero();
    items.forEach((it, i) => (h.bag[i] = it));
    return h;
  };

  it('swaps the equipped item into the cell the new one came from', () => {
    const h = withBag(item({ base: 't:cap', ilvl: 1 }), item({ base: 't:cap', ilvl: 2 }));
    equip(h, 0, regs);
    expect(h.equipped.helm!.ilvl).toBe(1);
    expect(equip(h, 1, regs)).toEqual({ ok: true, slot: 'helm' });
    expect(h.equipped.helm!.ilvl).toBe(2);
    expect(h.bag[1]!.ilvl).toBe(1);
  });

  it('fills the free ring slot first, then swaps the first', () => {
    const h = withBag(item({ base: 't:band', ilvl: 1 }), item({ base: 't:band', ilvl: 2 }), item({ base: 't:band', ilvl: 3 }));
    expect(equip(h, 0, regs)).toEqual({ ok: true, slot: 'ring1' });
    expect(equip(h, 1, regs)).toEqual({ ok: true, slot: 'ring2' });
    expect(equip(h, 2, regs)).toEqual({ ok: true, slot: 'ring1' });
    expect(h.bag[2]!.ilvl).toBe(1);
  });

  it('a two-handed weapon takes the off-hand off too, and an off-hand takes a two-handed weapon off', () => {
    const h = withBag(item({ base: 't:blade' }), item({ base: 't:shield' }), item({ base: 't:greataxe' }));
    equip(h, 0, regs);
    equip(h, 1, regs);
    expect(equip(h, 2, regs)).toEqual({ ok: true, slot: 'weapon' });
    expect(h.equipped.weapon!.base).toBe('t:greataxe');
    expect(h.equipped.offhand).toBeUndefined();
    expect(h.bag.filter((x) => x !== null).map((x) => x!.base).sort()).toEqual(['t:blade', 't:shield']);
    const shield = h.bag.findIndex((x) => x?.base === 't:shield');
    expect(equip(h, shield, regs)).toEqual({ ok: true, slot: 'offhand' });
    expect(h.equipped.weapon).toBeUndefined();
    expect(h.bag.some((x) => x?.base === 't:greataxe')).toBe(true);
  });

  it('refuses a two-handed weapon when the bag has no cell for what it takes off, and changes nothing', () => {
    const h = withBag(...Array.from({ length: BAG_SIZE }, () => item({ base: 't:cap' })));
    h.bag[5] = item({ base: 't:greataxe' });
    h.equipped.weapon = item({ base: 't:blade' });
    h.equipped.offhand = item({ base: 't:shield' });
    const before = structuredClone(h);
    expect(equip(h, 5, regs)).toEqual({ ok: false, reason: 'bag_full' });
    expect(h).toEqual(before);
  });

  it('unequip needs a free cell; equip refuses an empty cell and an item whose mod is not loaded', () => {
    const h = withBag(...Array.from({ length: BAG_SIZE }, () => item({ base: 't:cap' })));
    h.equipped.weapon = item({ base: 't:blade' });
    expect(unequip(h, 'weapon')).toEqual({ ok: false, reason: 'bag_full' });
    expect(h.equipped.weapon).toBeDefined();
    const g = withBag(null, item({ base: 'gone:thing' }));
    expect(equip(g, 0, regs)).toEqual({ ok: false, reason: 'empty' });
    expect(equip(g, 1, regs)).toEqual({ ok: false, reason: 'missing' });
  });
});

describe('itemState and sanitizeItem (saved items are untrusted)', () => {
  const regs = regsOf();

  it('ok, missing (an id not loaded, even one affix among known ones) or invalid (counts, duplicates, rarity)', () => {
    expect(itemState(item({ base: 't:cap' }), regs)).toBe('ok');
    expect(itemState(item({ base: 'gone:cap' }), regs)).toBe('missing');
    expect(itemState(item({ base: 't:cap', rarity: 'magic', affixes: [{ id: 't:stout' as Id, rolls: [5] }, { id: 'gone:a' as Id, rolls: [1] }] }), regs)).toBe('missing');
    const five = ['t:stout', 't:of_ash', 't:grim', 't:of_wards', 't:of_the_deep'].map((id) => ({ id: id as Id, rolls: [1] }));
    expect(itemState(item({ base: 't:cap', rarity: 'rare', affixes: five }), regs)).toBe('invalid');
    expect(itemState(item({ base: 't:cap', rarity: 'magic', affixes: five.slice(0, 3) }), regs)).toBe('invalid');
    expect(itemState(item({ base: 't:cap', rarity: 'common', affixes: five.slice(0, 1) }), regs)).toBe('invalid');
    expect(itemState(item({ base: 't:cap', rarity: 'magic', affixes: [five[0]!, five[0]!] }), regs)).toBe('invalid');
    // More of one kind than the rarity allows: two prefixes on a magic item, three on a rare.
    const [stout, ash, grim, wards] = five;
    const keen = { id: 't:keen' as Id, rolls: [3] };
    expect(itemState(item({ base: 't:cap', rarity: 'magic', affixes: [stout!, ash!] }), regs)).toBe('ok');
    expect(itemState(item({ base: 't:cap', rarity: 'magic', affixes: [stout!, grim!] }), regs)).toBe('invalid');
    expect(itemState(item({ base: 't:cap', rarity: 'rare', affixes: [stout!, grim!, ash!, wards!] }), regs)).toBe('ok');
    expect(itemState(item({ base: 't:blade', rarity: 'rare', affixes: [stout!, grim!, keen] }), regs)).toBe('invalid');
    expect(itemState(item({ base: 't:cap', rarity: 'unique' }), regs)).toBe('invalid');
    expect(itemState(item({ base: 't:cap', rarity: 'rare', unique: 't:ashmaw' as Id, affixes: five.slice(0, 3) }), regs)).toBe('invalid');
  });

  it('pulls rolls and the item level into range, pads missing rolls with the minimum and drops extra ones', () => {
    const it = item({ base: 't:cap', ilvl: 1e9, rarity: 'magic', affixes: [{ id: 't:stout' as Id, rolls: [-40, 3, 4] }, { id: 't:of_ash' as Id, rolls: [] }] });
    expect(sanitizeItem(it, regs)).toBe(true);
    expect(it.ilvl).toBe(100);
    expect(it.affixes).toEqual([
      { id: 't:stout', rolls: [5] },
      { id: 't:of_ash', rolls: [0.05] },
    ]);
    expect(sanitizeItem(it, regs)).toBe(false);
  });
});

describe('compareItems', () => {
  it('lists what equipping the candidate changes, stat by stat', () => {
    const regs = regsOf();
    const cand = item({ base: 't:cap', rarity: 'magic', affixes: [{ id: 't:stout' as Id, rolls: [10] }] });
    const worn = item({ base: 't:cap', rarity: 'magic', affixes: [{ id: 't:of_wards' as Id, rolls: [4] }] });
    expect(compareItems(cand, [worn], regs)).toEqual([
      { stat: 'core:armour', op: 'flat', delta: -4 },
      { stat: 'core:life', op: 'flat', delta: 10 },
    ]);
    expect(compareItems(cand, [], regs)).toEqual([
      { stat: 'core:armour', op: 'flat', delta: 6 },
      { stat: 'core:life', op: 'flat', delta: 10 },
    ]);
  });
});

describe('wornFor: what wearing an item would take off (what the comparison is against)', () => {
  const regs = regsOf();
  const blank = (): HeroSave => newHero();

  it('a ring goes into a free ring slot and takes nothing off; with both worn it replaces the first', () => {
    const h = blank();
    const r1 = item({ base: 't:band', ilvl: 1 });
    h.equipped.ring1 = r1;
    const cand = item({ base: 't:band', ilvl: 3 });
    expect(wornFor(h, cand, regs)).toEqual([]);
    const r2 = item({ base: 't:band', ilvl: 2 });
    h.equipped.ring2 = r2;
    expect(wornFor(h, cand, regs)).toEqual([r1]);
  });

  it('a two-handed weapon is compared against the weapon and the off-hand it takes off; an off-hand against a worn two-hander', () => {
    const h = blank();
    const blade = item({ base: 't:blade' });
    const shield = item({ base: 't:shield' });
    h.equipped.weapon = blade;
    h.equipped.offhand = shield;
    const axe = item({ base: 't:greataxe' });
    expect(wornFor(h, axe, regs)).toEqual([blade, shield]);
    // The comparison subtracts both: the shield's block goes too.
    expect(compareItems(axe, wornFor(h, axe, regs), regs)).toContainEqual({ stat: 'core:block', op: 'flat', delta: -0.1 });
    delete h.equipped.offhand;
    h.equipped.weapon = axe;
    expect(wornFor(h, shield, regs)).toEqual([axe]);
    expect(wornFor(h, item({ base: 'gone:thing' }), regs)).toEqual([]);
  });

  it('matches what equip takes off, for every base against every worn set', () => {
    const bases = Object.keys(BASES);
    for (const w of [undefined, 't:blade', 't:greataxe'] as (Id | undefined)[])
      for (const o of [undefined, 't:shield'] as (Id | undefined)[])
        for (const r of [0, 1, 2])
          for (const b of bases) {
            const h = blank();
            if (w !== undefined) h.equipped.weapon = item({ base: w });
            if (o !== undefined && w !== 't:greataxe') h.equipped.offhand = item({ base: o });
            if (r >= 1) h.equipped.ring1 = item({ base: 't:band', ilvl: 1 });
            if (r >= 2) h.equipped.ring2 = item({ base: 't:band', ilvl: 2 });
            h.equipped.helm = item({ base: 't:cap' });
            const cand = item({ base: b as Id, ilvl: 50 });
            h.bag[0] = cand;
            const expected = wornFor(h, cand, regs);
            const before = Object.values(h.equipped);
            equip(h, 0, regs);
            const after = new Set(Object.values(h.equipped));
            expect(before.filter((x) => !after.has(x))).toEqual(expected);
          }
  });
});
