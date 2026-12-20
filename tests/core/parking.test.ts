import { describe, expect, it } from 'vitest';
import { decode, encode } from '../../src/engine/save/codec';
import { BAG_SIZE, newHero, type ItemInstance } from '../../src/mods/core/game/hero';
import { ParkedItemDef, StoredItemDef, reconcileHeroItems, reconcileStash } from '../../src/mods/core/game/parking';
import type { Id } from '../../src/sdk/index';
import { fakeRegs } from './itemFixtures';

const BASES = {
  't:blade': { name: 'Blade', slot: 'weapon', icon: '/', weapon: { damage: [4, 8], type: 'core:physical', interval: 0.9, range: 2 } },
  't:greataxe': { name: 'Greataxe', slot: 'weapon', icon: 'P', twoHanded: true, weapon: { damage: [10, 16], type: 'core:physical', interval: 1.4, range: 2 } },
  't:shield': { name: 'Shield', slot: 'offhand', icon: ']' },
  't:cap': { name: 'Cap', slot: 'helm', icon: '^' },
  'm:circlet': { name: 'Circlet', slot: 'helm', icon: 'o' },
};
const AFFIXES = {
  't:stout': { name: 'Stout', kind: 'prefix', slots: ['helm'], mods: [{ stat: 'core:life', op: 'flat', range: [5, 15] }] },
  'm:of_mist': { name: 'of Mist', kind: 'suffix', slots: ['helm'], mods: [{ stat: 'core:mana', op: 'flat', range: [1, 3] }] },
};
/** With and without mod `m`'s content. */
const withMod = () => fakeRegs({ items: BASES, affixes: AFFIXES });
const withoutMod = () =>
  fakeRegs({
    items: Object.fromEntries(Object.entries(BASES).filter(([k]) => !k.startsWith('m:'))),
    affixes: Object.fromEntries(Object.entries(AFFIXES).filter(([k]) => !k.startsWith('m:'))),
  });

const item = (base: string, o: Partial<ItemInstance> = {}): ItemInstance => ({ base: base as Id, ilvl: 5, rarity: 'common', affixes: [], upgrade: 0, ...o });
const mixed = (): ItemInstance => item('t:cap', { rarity: 'magic', affixes: [{ id: 't:stout' as Id, rolls: [7] }, { id: 'm:of_mist' as Id, rolls: [2] }] });

describe('reconcileHeroItems: items of a mod that is not loaded are set aside whole and come back as they were', () => {
  it('parks an equipped item and a bag item (one unknown affix among known ones parks the whole item), keeping every roll', () => {
    const hero = newHero();
    hero.equipped.helm = item('m:circlet', { ilvl: 9 });
    hero.bag[3] = mixed();
    hero.bag[4] = item('t:cap');
    const parked: unknown[] = [];
    const r = reconcileHeroItems(hero, parked, withoutMod());
    expect(r).toEqual({ parked: 2, invalid: 0, noRoom: 0, restored: 0, changed: true });
    expect(hero.equipped.helm).toBeUndefined();
    expect(hero.bag[3]).toBeNull();
    expect(hero.bag[4]).toEqual(item('t:cap'));
    expect(parked.map((p) => decode(ParkedItemDef, p))).toEqual([
      { kind: 'core:item', from: 'helm', item: item('m:circlet', { ilvl: 9 }) },
      { kind: 'core:item', from: 'bag', item: mixed() },
    ]);
    // Nothing more to do on a second pass.
    expect(reconcileHeroItems(hero, parked, withoutMod())).toEqual({ parked: 0, invalid: 0, noRoom: 0, restored: 0, changed: false });
  });

  it('returns them when the mod is back: to the slot they were worn in when it is free, else the bag, else they stay aside', () => {
    const hero = newHero();
    hero.equipped.helm = item('m:circlet', { ilvl: 9 });
    hero.bag[3] = mixed();
    const parked: unknown[] = [];
    reconcileHeroItems(hero, parked, withoutMod());
    const saved = JSON.parse(JSON.stringify({ hero, parked }));
    expect(reconcileHeroItems(saved.hero, saved.parked, withMod())).toEqual({ parked: 0, invalid: 0, noRoom: 0, restored: 2, changed: true });
    expect(saved.hero.equipped.helm).toEqual(item('m:circlet', { ilvl: 9 }));
    expect(saved.hero.bag[0]).toEqual(mixed());
    expect(saved.parked).toEqual([]);

    // The helm slot was filled meanwhile: the circlet goes to the bag. A full bag keeps the rest aside.
    const again: unknown[] = [];
    const h2 = newHero();
    h2.equipped.helm = item('m:circlet');
    reconcileHeroItems(h2, again, withoutMod());
    h2.equipped.helm = item('t:cap');
    for (let i = 0; i < BAG_SIZE; i++) h2.bag[i] = item('t:cap');
    expect(reconcileHeroItems(h2, again, withMod())).toEqual({ parked: 0, invalid: 0, noRoom: 0, restored: 0, changed: false });
    expect(again).toHaveLength(1);
    h2.bag[7] = null;
    expect(reconcileHeroItems(h2, again, withMod()).restored).toBe(1);
    expect(h2.bag[7]).toEqual(item('m:circlet'));
  });

  it('a parked off-hand does not go back beside a two-handed weapon (nor a two-handed weapon beside an off-hand)', () => {
    const hero = newHero();
    const parked = [encode(ParkedItemDef, { kind: 'core:item', from: 'offhand', item: item('t:shield') })];
    hero.equipped.weapon = item('t:greataxe');
    reconcileHeroItems(hero, parked, withMod());
    expect(hero.equipped.offhand).toBeUndefined();
    expect(hero.bag[0]).toEqual(item('t:shield'));
  });

  it('leaves entries it does not know in the parked list untouched', () => {
    const other = { v: 1, data: { kind: 'other:thing', n: 3 } };
    const parked: unknown[] = [other, 'junk'];
    expect(reconcileHeroItems(newHero(), parked, withMod()).changed).toBe(false);
    expect(parked).toEqual([other, 'junk']);
  });

  it('saved items are untrusted: rolls and levels are pulled into range, impossible items are set aside, an over-long bag loses nothing', () => {
    const hero = newHero();
    hero.bag[0] = item('t:cap', { ilvl: 500, rarity: 'magic', affixes: [{ id: 't:stout' as Id, rolls: [900] }] });
    hero.bag[1] = item('t:cap', { rarity: 'common', affixes: [{ id: 't:stout' as Id, rolls: [6] }] });
    hero.equipped.offhand = item('t:shield');
    hero.equipped.helm = item('t:cap');
    hero.equipped.weapon = item('t:greataxe');
    hero.bag.push(item('t:cap', { ilvl: 1 }), item('t:cap', { ilvl: 2 }));
    hero.bag[5] = null;
    const parked: unknown[] = [];
    const r = reconcileHeroItems(hero, parked, withMod());
    expect(hero.bag[0]).toEqual(item('t:cap', { ilvl: 100, rarity: 'magic', affixes: [{ id: 't:stout' as Id, rolls: [15] }] }));
    // A common with an affix cannot be: set aside, whole.
    expect(hero.bag[1]).toBeNull();
    expect(hero.bag).toHaveLength(BAG_SIZE);
    // The off-hand beside a two-handed weapon went into the bag; the two extra cells' items filled free cells.
    const inBag = hero.bag.filter((x) => x !== null);
    expect(inBag).toContainEqual(item('t:shield'));
    expect(inBag).toContainEqual(item('t:cap', { ilvl: 1 }));
    expect(inBag).toContainEqual(item('t:cap', { ilvl: 2 }));
    expect(hero.equipped.offhand).toBeUndefined();
    expect(parked.map((p) => decode(ParkedItemDef, p).item)).toEqual([item('t:cap', { rarity: 'common', affixes: [{ id: 't:stout' as Id, rolls: [6] }] })]);
    // Not a missing mod: it cannot be read as stored (told apart), and the extra cells' items all found room.
    expect(r).toMatchObject({ parked: 0, invalid: 1, noRoom: 0 });
  });

  it('a bag too long for the free cells sets the rest aside (from the bag) and returns it when there is room', () => {
    const hero = newHero();
    for (let i = 0; i < BAG_SIZE; i++) hero.bag[i] = item('t:cap');
    hero.bag.push(item('t:cap', { ilvl: 77 }));
    const parked: unknown[] = [];
    expect(reconcileHeroItems(hero, parked, withMod())).toMatchObject({ parked: 0, invalid: 0, noRoom: 1 });
    expect(hero.bag).toHaveLength(BAG_SIZE);
    hero.bag[2] = null;
    reconcileHeroItems(hero, parked, withMod());
    expect(hero.bag[2]).toEqual(item('t:cap', { ilvl: 77 }));
  });
});

describe('reconcileStash: the account stash works the same way', () => {
  it('moves entries of missing content (and unreadable ones) to parkedStash, untouched, and back when readable', () => {
    const account = { stash: [encode(StoredItemDef, item('t:cap')), encode(StoredItemDef, mixed()), { v: 99, data: {} }], parkedStash: [] as unknown[] };
    // The entry of a missing mod comes back with it; the one that is not an item at all cannot be read as stored.
    expect(reconcileStash(account, withoutMod())).toEqual({ parked: 1, invalid: 1, noRoom: 0, restored: 0, changed: true });
    expect(account.stash).toEqual([encode(StoredItemDef, item('t:cap'))]);
    expect(account.parkedStash).toEqual([encode(StoredItemDef, mixed()), { v: 99, data: {} }]);
    expect(reconcileStash(account, withMod())).toEqual({ parked: 0, invalid: 0, noRoom: 0, restored: 1, changed: true });
    expect(account.stash.map((e) => decode(StoredItemDef, e))).toEqual([item('t:cap'), mixed()]);
    expect(account.parkedStash).toEqual([{ v: 99, data: {} }]);
  });
});
