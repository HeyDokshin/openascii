/**
 * The account's stash shared by every character (`game/stash.ts`): moving items between a hero's bag and the stash
 * never duplicates or loses one — across characters, with the save written and read back between the two steps and after them,
 * when either side is full, and with entries of mods that are not loaded, which stay set aside.
 */

import { describe, expect, it } from 'vitest';
import { decode, encode } from '../../src/engine/save/codec';
import { AccountSaveDef, createSlot, exportSlot, newAccount } from '../../src/engine/save/schema';
import { HeroSaveDef, newHero, type HeroSave, type ItemInstance } from '../../src/mods/core/game/hero';
import { StoredItemDef, reconcileStash } from '../../src/mods/core/game/parking';
import { STASH_SIZE, fromStash, stashItems, toStash } from '../../src/mods/core/game/stash';
import type { Id } from '../../src/sdk/index';
import { fakeRegs } from './itemFixtures';

const regs = () =>
  fakeRegs({
    items: { 't:cap': { name: 'Cap', slot: 'helm', icon: '^' }, 't:blade': { name: 'Blade', slot: 'weapon', icon: '/', weapon: { damage: [4, 8], type: 'core:physical', interval: 0.9, range: 2 } } },
    affixes: {},
  });
const noMod = () => fakeRegs({ items: { 't:cap': { name: 'Cap', slot: 'helm', icon: '^' } }, affixes: {} });
const item = (base: string, ilvl = 5): ItemInstance => ({ base: base as Id, ilvl, rarity: 'common', affixes: [], upgrade: 0 });

/** Every item the account holds: in each hero (bag and worn), the stash and set aside. */
function census(a: ReturnType<typeof newAccount>, heroes: HeroSave[]): number {
  let n = a.stash.length + a.parkedStash.length;
  for (const h of heroes) n += h.bag.filter((x) => x !== null).length + Object.keys(h.equipped).length;
  return n;
}

describe('the stash', () => {
  it('holds STASH_SIZE (48) items', () => {
    expect(STASH_SIZE).toBe(48);
  });

  it('an item put in by one character and taken by another moves once: the account is saved and read back between the two steps and after the second, and the item is found exactly once', () => {
    const a = newAccount();
    createSlot(a, 0, 'Ada', 'core:warden' as Id);
    createSlot(a, 1, 'Bo', 'core:hexwright' as Id);
    const ada = { ...newHero(), bag: newHero().bag.map((_, i) => (i === 2 ? item('t:blade', 9) : null)) };
    const bo = newHero();
    const before = census(a, [ada, bo]);
    expect(toStash(ada, 2, a)).toEqual({ ok: true });
    expect(ada.bag[2]).toBeNull();
    a.slots[0]!.hero = encode(HeroSaveDef, ada);
    // The save is written here, and the game closed and opened again.
    const read = decode(AccountSaveDef, JSON.parse(JSON.stringify(encode(AccountSaveDef, a))));
    const ada2 = decode(HeroSaveDef, read.slots[0]!.hero);
    expect(census(read, [ada2, bo])).toBe(before);
    expect(stashItems(read)).toEqual([item('t:blade', 9)]);
    expect(fromStash(bo, 0, read)).toEqual({ ok: true, cell: 0 });
    expect(bo.bag[0]).toEqual(item('t:blade', 9));
    expect(read.stash).toEqual([]);
    expect(census(read, [ada2, bo])).toBe(before);
    // A second press on the emptied place does nothing.
    expect(fromStash(bo, 0, read)).toEqual({ ok: false, reason: 'empty' });
    expect(toStash(ada2, 2, read)).toEqual({ ok: false, reason: 'empty' });
    // After the second step both characters are written and the account is read back again: one blade, in Bo's bag.
    read.slots[0]!.hero = encode(HeroSaveDef, ada2);
    read.slots[1]!.hero = encode(HeroSaveDef, bo);
    const last = decode(AccountSaveDef, JSON.parse(JSON.stringify(encode(AccountSaveDef, read))));
    const heroes = [decode(HeroSaveDef, last.slots[0]!.hero), decode(HeroSaveDef, last.slots[1]!.hero)];
    expect(census(last, heroes)).toBe(before);
    expect(last.stash).toEqual([]);
    expect(heroes[0]!.bag.every((x) => x === null)).toBe(true);
    expect(heroes[1]!.bag.filter((x) => x?.base === 't:blade')).toEqual([item('t:blade', 9)]);
  });

  it('a full stash refuses an item, and a full bag refuses one taken out; nothing moves', () => {
    const a = newAccount();
    for (let i = 0; i < STASH_SIZE; i++) a.stash.push(encode(StoredItemDef, item('t:cap', i + 1)));
    const h = newHero();
    h.bag[0] = item('t:blade');
    expect(toStash(h, 0, a)).toEqual({ ok: false, reason: 'stash_full' });
    expect([h.bag[0], a.stash.length]).toEqual([item('t:blade'), STASH_SIZE]);
    h.bag.fill(item('t:blade'));
    expect(fromStash(h, 0, a)).toEqual({ ok: false, reason: 'bag_full' });
    expect(a.stash.length).toBe(STASH_SIZE);
  });

  it("entries of a mod that is not loaded stay set aside (never listed, never taken), and return — up to the stash's size — when it is back", () => {
    const a = newAccount();
    a.stash.push(encode(StoredItemDef, item('t:cap')), encode(StoredItemDef, item('t:blade')));
    reconcileStash(a, noMod());
    expect(stashItems(a)).toEqual([item('t:cap')]);
    expect(a.parkedStash).toHaveLength(1);
    // While it is aside the stash fills up; it waits until there is room.
    for (let i = 1; i < STASH_SIZE; i++) a.stash.push(encode(StoredItemDef, item('t:cap', i + 1)));
    expect(reconcileStash(a, regs())).toMatchObject({ restored: 0 });
    expect([a.stash.length, a.parkedStash.length]).toEqual([STASH_SIZE, 1]);
    a.stash.pop();
    expect(reconcileStash(a, regs())).toMatchObject({ restored: 1 });
    expect([a.stash.length, a.parkedStash.length]).toEqual([STASH_SIZE, 0]);
  });

  it('a hand-edited stash past its size keeps the extra items aside for want of room, untouched', () => {
    const a = newAccount();
    for (let i = 0; i < STASH_SIZE + 2; i++) a.stash.push(encode(StoredItemDef, item('t:cap', i + 1)));
    expect(reconcileStash(a, regs())).toMatchObject({ noRoom: 2, changed: true });
    expect([a.stash.length, a.parkedStash.length]).toEqual([STASH_SIZE, 2]);
  });

  it('an exported character carries its own gear, never the stash', () => {
    const a = newAccount();
    createSlot(a, 0, 'Ada', 'core:warden' as Id);
    a.stash.push(encode(StoredItemDef, item('t:blade')));
    a.parkedStash.push(encode(StoredItemDef, item('gone:thing')));
    const text = exportSlot(a, 0);
    expect(text).not.toContain('t:blade');
    expect(text).not.toContain('gone:thing');
  });
});
