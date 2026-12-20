import { afterEach, describe, expect, it, vi } from 'vitest';
import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { HeroSaveDef, newHero, type HeroSave, type ItemInstance } from '../../src/mods/core/game/hero';
import { ParkedItemDef, StoredItemDef } from '../../src/mods/core/game/parking';
import { createModApi, type Id, type LoadedMod } from '../../src/sdk/index';
import { bootCore } from './boot';

afterEach(() => vi.restoreAllMocks());

/** A mod with one weapon base, `smith:hammer`, and one affix for it. */
const SMITH: LoadedMod = {
  manifest: { id: 'smith', name: 'Smith', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
  data: {
    'data/items/smith.json': [
      { id: 'hammer', tags: ['#core:items'], name: 'Smith Hammer', slot: 'weapon', icon: 'T', weapon: { damage: [3, 6], type: 'core:physical', interval: 1, range: 2 } },
    ],
    'data/affixes/smith.json': [{ id: 'tempered', name: 'Tempered', kind: 'prefix', slots: ['weapon', 'helm'], minIlvl: 1, weight: 1, mods: [{ stat: 'core:armour', op: 'flat', range: [1, 9] }] }],
  },
  builtIn: false,
};

const hammer = (): ItemInstance => ({ base: 'smith:hammer' as Id, ilvl: 4, rarity: 'magic', affixes: [{ id: 'core:headsman' as Id, rolls: [0.17] }], upgrade: 0 });
/** A core helm with one affix of smith's: one unknown affix parks the whole item. */
const temperedHelm = (): ItemInstance => ({
  base: 'core:pot_helm' as Id,
  ilvl: 4,
  rarity: 'magic',
  affixes: [
    { id: 'smith:tempered' as Id, rolls: [7] },
    { id: 'core:of_the_owl' as Id, rolls: [11] },
  ],
  upgrade: 0,
});

function account(hero: HeroSave): AccountSave {
  const a = newAccount();
  createSlot(a, 0, 'Ada', 'core:warden' as Id);
  a.slots[0]!.hero = encode(HeroSaveDef, hero);
  a.activeSlot = 0;
  return a;
}

/** Boots with `mods` and opens Ada's hub (which loads her hero); notices and the account. */
function hub(acc: AccountSave, mods: LoadedMod[]) {
  const b = bootCore(1, mods, 'core:title' as Id, {}, {}, acc);
  const notices: string[] = [];
  b.sim.events.on('host:notice', (p) => notices.push((p as { text: string }).text), 'tests');
  b.stack.push('core:hub' as Id);
  b.frame();
  expect(b.stack.top()).toBe('core:hub');
  return { ...b, notices, hero: () => decode(HeroSaveDef, acc.slots[0]!.hero) };
}

describe('items of a mod that is not loaded', () => {
  it('equip → unload the mod → load → save → reload the mod: set aside whole, then back exactly where they were', () => {
    const hero = newHero();
    hero.equipped.weapon = hammer();
    hero.equipped.helm = temperedHelm();
    hero.bag[3] = hammer();
    const first = hub(account(hero), [SMITH]);
    expect(first.hero().equipped.weapon).toEqual(hammer());
    expect(first.account.slots[0]!.parked).toEqual([]);

    // Without smith: all three are set aside whole, rolls and all, and the player is told.
    const stored = structuredClone(first.account);
    const without = hub(stored, []);
    const h = without.hero();
    expect(h.equipped.weapon).toBeUndefined();
    expect(h.equipped.helm).toBeUndefined();
    expect(h.bag.every((x) => x === null)).toBe(true);
    const parked = stored.slots[0]!.parked.map((p) => decode(ParkedItemDef, p));
    expect(parked).toEqual([
      { kind: 'core:item', from: 'weapon', item: hammer() },
      { kind: 'core:item', from: 'helm', item: temperedHelm() },
      { kind: 'core:item', from: 'bag', item: hammer() },
    ]);
    expect(without.notices.some((t) => /set aside: 3/.test(t))).toBe(true);
    // Loaded again without it: nothing more happens.
    const again = hub(structuredClone(stored), []);
    expect(again.account.slots[0]!.parked).toHaveLength(3);
    expect(again.notices.filter((t) => /set aside/.test(t))).toEqual([]);

    // Exported and imported (into slot 1), what is set aside goes along.
    const api = createModApi(without.sim, without.host, 'tests');
    api.account.importSlot(1, api.account.exportSlot(0));
    expect(stored.slots[1]!.parked).toEqual(stored.slots[0]!.parked);

    // Smith is back: each returns to where it was, exactly as it was, and the player is told.
    const back = hub(structuredClone(stored), [SMITH]);
    const restored = back.hero();
    expect(restored.equipped.weapon).toEqual(hammer());
    expect(restored.equipped.helm).toEqual(temperedHelm());
    expect(restored.bag.filter((x) => x !== null)).toEqual([hammer()]);
    expect(back.account.slots[0]!.parked).toEqual([]);
    expect(back.notices.some((t) => /back from aside: 3/.test(t))).toBe(true);
  });

  it('an item that cannot be as stored is set aside with its own notice: not one that promises its mod brings it back', () => {
    const hero = newHero();
    // A common with an affix (hand-edited): every id is loaded, but no item can be so.
    hero.bag[0] = { base: 'core:pot_helm' as Id, ilvl: 1, rarity: 'common', affixes: [{ id: 'core:of_the_owl' as Id, rolls: [11] }], upgrade: 0 };
    hero.bag[1] = hammer();
    for (const [lang, settings] of [['en', {}], ['ru', { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } } }]] as const) {
      const b = bootCore(1, [], 'core:title' as Id, settings, {}, account(hero));
      const notices: string[] = [];
      b.sim.events.on('host:notice', (p) => notices.push((p as { text: string }).text), 'tests');
      b.stack.push('core:hub' as Id);
      b.frame();
      const joined = notices.join('\n');
      if (lang === 'en') {
        expect(joined).toMatch(/set aside: 1\. Their mod is not loaded/);
        expect(joined).toMatch(/Unreadable items set aside: 1\. They are kept, but cannot be used\./);
      } else {
        expect(joined).toMatch(/Отложено предметов: 1\. Их мод не загружен/);
        expect(joined).toMatch(/Отложено нечитаемых предметов: 1\./);
      }
      expect(notices).toHaveLength(2);
    }
  });

  it('an item set aside from a slot now taken goes to the bag', () => {
    const hero = newHero();
    hero.equipped.weapon = hammer();
    const acc = account(hero);
    hub(acc, []);
    // Meanwhile another weapon is worn.
    const h = decode(HeroSaveDef, acc.slots[0]!.hero);
    h.equipped.weapon = { base: 'core:barrow_blade' as Id, ilvl: 1, rarity: 'common', affixes: [], upgrade: 0 };
    acc.slots[0]!.hero = encode(HeroSaveDef, h);
    const back = hub(acc, [SMITH]);
    expect(back.hero().equipped.weapon!.base).toBe('core:barrow_blade');
    expect(back.hero().bag.filter((x) => x !== null)).toEqual([hammer()]);
  });

  it("the account's stash: entries of a missing mod move to parkedStash untouched and come back with it", () => {
    const acc = account(newHero());
    acc.stash.push(encode(StoredItemDef, hammer()), encode(StoredItemDef, temperedHelm()), { v: 1, data: { base: 'core:pot_helm', ilvl: 1, rarity: 'common', affixes: [], upgrade: 0 } });
    hub(acc, []);
    expect(acc.stash).toHaveLength(1);
    expect(acc.parkedStash.map((p) => decode(StoredItemDef, p))).toEqual([hammer(), temperedHelm()]);
    hub(acc, [SMITH]);
    expect(acc.parkedStash).toEqual([]);
    expect(acc.stash.map((p) => decode(StoredItemDef, p))).toEqual([
      { base: 'core:pot_helm', ilvl: 1, rarity: 'common', affixes: [], upgrade: 0 },
      hammer(),
      temperedHelm(),
    ]);
  });
});
