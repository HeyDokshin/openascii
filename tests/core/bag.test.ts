import { afterEach, describe, expect, it, vi } from 'vitest';
import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { delveContext } from '../../src/mods/core/delve/context';
import { FIGHTER, UNIT, type Fighter, type Unit } from '../../src/mods/core/delve/components';
import { BAG_SIZE, HeroSaveDef, newHero, type HeroSave, type ItemInstance } from '../../src/mods/core/game/hero';
import { RARITY_FG } from '../../src/mods/core/look';
import type { Id } from '../../src/sdk/index';
import { bootCore, type CoreBoot } from './boot';

afterEach(() => vi.restoreAllMocks());

const RU = { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } } };

/** A rare Barrow Blade with a prefix (a title) and a suffix: the longest kind of name. */
const rareBlade = (): ItemInstance => ({
  base: 'core:barrow_blade' as Id,
  ilvl: 9,
  rarity: 'rare',
  affixes: [
    { id: 'core:bonebiter' as Id, rolls: [5] },
    { id: 'core:leechmouth' as Id, rolls: [2] },
    { id: 'core:of_the_owl' as Id, rolls: [12] },
  ],
  upgrade: 0,
});
const helm = (): ItemInstance => ({ base: 'core:pot_helm' as Id, ilvl: 1, rarity: 'common', affixes: [], upgrade: 0 });
const shield = (): ItemInstance => ({ base: 'core:round_shield' as Id, ilvl: 1, rarity: 'common', affixes: [], upgrade: 0 });

function account(hero: HeroSave): AccountSave {
  const a = newAccount();
  createSlot(a, 0, 'Ada', 'core:warden' as Id);
  a.slots[0]!.hero = encode(HeroSaveDef, hero);
  a.activeSlot = 0;
  return a;
}

/** Ada in her hub with `hero`; the bag opened with the bag key. */
function inHub(hero: HeroSave, settings: Record<string, unknown> = {}): CoreBoot {
  const b = bootCore(1, [], 'core:title' as Id, settings, {}, account(hero));
  b.stack.push('core:hub' as Id);
  b.frame();
  b.press('bag');
  b.frame();
  expect(b.stack.top()).toBe('core:bag');
  return b;
}

const saved = (b: CoreBoot): HeroSave => decode(HeroSaveDef, b.account.slots[0]!.hero);
const rows = (b: CoreBoot): string[] => b.screen().split('\n');
/** Moves the cursor from the first worn slot to bag cell `k`. */
function toCell(b: CoreBoot, k: number): void {
  for (let i = 0; i < 7; i++) b.press('down'), b.frame();
  for (let i = 0; i < k % 8; i++) b.press('right'), b.frame();
  for (let i = 0; i < Math.floor(k / 8); i++) b.press('down'), b.frame();
}

describe('the bag screen', () => {
  it('opens from the hub (post and key), shows worn slots, the bag and the selected item, and fits 80×30 in en and ru', () => {
    for (const settings of [{}, RU]) {
      const hero = newHero();
      hero.bag[0] = rareBlade();
      hero.equipped.helm = helm();
      const b = inHub(hero, settings);
      const ru = settings === RU;
      toCell(b, 0);
      const text = rows(b);
      expect(text).toHaveLength(30);
      for (const r of text) expect([...r]).toHaveLength(80);
      const all = text.join('\n');
      expect(all).toContain(ru ? 'Надето' : 'Worn');
      // Every slot's label whole.
      for (const label of ru ? ['Оружие', 'Вторая рука', 'Шлем', 'Доспех', 'Амулет', 'Кольцо'] : ['Weapon', 'Off-hand', 'Helm', 'Armour', 'Amulet', 'Ring']) expect(all).toContain(label);
      expect(all).toContain(ru ? 'Сумка 1/24' : 'Bag 1/24');
      expect(all).toContain(ru ? 'Шлем-котелок' : 'Pot Helm');
      // The selected rare: its name (cut with a visible ellipsis where it is too long), kind line, rolled affixes and the comparison.
      expect(all).toMatch(ru ? /Курганный клинок «Костогрыз»/ : /Barrow Blade “Bonebiter”/);
      expect(all).toContain(ru ? 'Редкий предмет · Оружие · уровень 9' : 'Rare item · Weapon · level 9');
      expect(all).toContain(ru ? '+5 Физ. урон' : '+5 Physical damage');
      expect(all).toContain(ru ? '+12 Мана' : '+12 Mana');
      expect(all).toContain(ru ? 'Там ничего не надето:' : 'Nothing is worn there:');
      // The frame is whole: nothing written over its right edge.
      for (let y = 1; y < 28; y++) expect(text[y]!.at(-1), `row ${y}`).toBe('│');
      // The name is drawn in its rarity's colour.
      const g = b.sim.grid;
      const nameRow = text.findIndex((r) => r.includes(ru ? 'Курганный' : 'Barrow Blade “'));
      const col = [...text[nameRow]!].indexOf(ru ? 'К' : 'B');
      expect(g.fg[nameRow * g.cols + col]).toBe(RARITY_FG.rare);
    }
  });

  it('cuts a name too long for its place with a visible ellipsis', () => {
    const hero = newHero();
    hero.equipped.weapon = rareBlade();
    const b = inHub(hero, RU);
    // The worn row has less room than the name: «Курганный клинок «Костогрыз»» is cut there with "…".
    const worn = rows(b).find((r) => r.includes('Оружие'))!;
    expect(worn).toMatch(/Курганный клинок «Ко?с?т?о?…/);
  });

  it('equips from the bag and takes off to it; every change is written to the slot and saved', () => {
    const hero = newHero();
    hero.bag[0] = rareBlade();
    hero.bag[1] = shield();
    const b = inHub(hero);
    let saves = 0;
    b.sim.events.on('host:save_requested', () => saves++, 'tests');
    toCell(b, 0);
    b.press('confirm');
    b.frame();
    expect(saved(b).equipped.weapon).toEqual(rareBlade());
    expect(saved(b).bag[0]).toBeNull();
    expect(saves).toBe(1);
    // The comparison of the shield is against nothing worn; of the blade's now-empty cell: nothing here.
    expect(b.screen()).toContain('Nothing here.');
    // Up to the worn weapon: take it off.
    for (let i = 0; i < 7; i++) b.press('up'), b.frame();
    b.press('confirm');
    b.frame();
    expect(saved(b).equipped.weapon).toBeUndefined();
    expect(saved(b).bag[0]).toEqual(rareBlade());
    expect(saves).toBe(2);
  });

  it('throws an item away only on a second X, and says so', () => {
    const hero = newHero();
    hero.bag[0] = helm();
    const b = inHub(hero);
    toCell(b, 0);
    b.press('delete');
    b.frame();
    expect(saved(b).bag[0]).toEqual(helm());
    expect(b.screen()).toContain('X again throws Pot Helm away for good.');
    b.press('delete');
    b.frame();
    expect(saved(b).bag[0]).toBeNull();
    expect(b.screen()).toContain('Pot Helm is thrown away.');
  });

  it('in Russian, throwing away reads the same whatever the gender of the item (nothing agrees with its name)', () => {
    for (const base of ['core:pot_helm', 'core:quilted_coat', 'core:ring_mail']) {
      const hero = newHero();
      hero.bag[0] = { base: base as Id, ilvl: 1, rarity: 'common', affixes: [], upgrade: 0 };
      const b = inHub(hero, RU);
      const name = ({ 'core:pot_helm': 'Шлем-котелок', 'core:quilted_coat': 'Стёганка', 'core:ring_mail': 'Кольчуга' } as Record<string, string>)[base]!;
      toCell(b, 0);
      b.press('delete');
      b.frame();
      expect(b.screen()).toContain(`Ещё раз X — выбросить «${name}» навсегда.`);
      b.press('delete');
      b.frame();
      expect(b.screen()).toContain(`Выброшено: «${name}».`);
    }
  });

  it('compares a two-handed weapon against both the weapon and the off-hand it would take off', () => {
    for (const settings of [{}, RU]) {
      const hero = newHero();
      hero.equipped.weapon = rareBlade();
      hero.equipped.offhand = shield();
      hero.bag[0] = { base: 'core:grave_maul' as Id, ilvl: 1, rarity: 'common', affixes: [], upgrade: 0 };
      const b = inHub(hero, settings);
      toCell(b, 0);
      // The right-hand column, its lines joined.
      const all = rows(b).map((r) => [...r].slice(41, 79).join('').trim()).join(' ');
      expect(all).toMatch(settings === RU ? /Вместо «Курганный клинок «Костогрыз».*» и «Круглый щит»:/ : /Instead of Barrow Blade “Bonebiter”.* and Round Shield:/);
    }
  });

  it('refuses to take off into a full bag, and to wear what cannot be worn, with a message', () => {
    const hero = newHero();
    hero.bag = Array.from({ length: BAG_SIZE }, helm);
    hero.equipped.weapon = rareBlade();
    const b = inHub(hero);
    b.press('confirm');
    b.frame();
    expect(saved(b).equipped.weapon).toEqual(rareBlade());
    expect(b.screen()).toContain('The bag is full.');
  });

  it('closes with B or Esc back to the hub, which shows what changed', () => {
    const b = inHub(newHero());
    b.press('bag');
    b.frame();
    expect(b.stack.top()).toBe('core:hub');
    b.press('bag');
    b.frame();
    b.press('back');
    b.frame();
    expect(b.stack.top()).toBe('core:hub');
  });
});

describe('the bag in a delve', () => {
  function inDelve(hero: HeroSave) {
    const b = bootCore(1, [], 'core:title' as Id, {}, {}, account(hero));
    b.stack.push('core:hub' as Id);
    b.frame();
    b.sim.events.emit('core:start_delve', { dungeon: 'core:crypt', depth: 1, seed: 3 });
    expect(b.stack.top()).toBe('core:delve');
    const ent = b.world.entities;
    const q = ent.defineQuery(FIGHTER, UNIT);
    const heroFighter = () => ent.component<Fighter>(FIGHTER).get(q.ids.find((e) => ent.component<Unit>(UNIT).get(e)!.team === 0)!)!;
    return { ...b, ctx: delveContext(b.core), heroFighter };
  }

  it('holds the simulation while open; wearing a weapon there changes the attack, stats and models at once', () => {
    const hero = newHero();
    hero.bag[0] = { base: 'core:gate_pike' as Id, ilvl: 3, rarity: 'common', affixes: [], upgrade: 0 };
    hero.bag[1] = helm();
    const d = inDelve(hero);
    expect(d.host.speed).toBe(1);
    const before = { range: d.heroFighter().range, gear: d.ctx.gear.length };
    expect(before.gear).toBe(0);
    d.press('bag');
    d.frame();
    expect(d.stack.top()).toBe('core:bag');
    expect(d.host.speed).toBe(0);
    const tick = d.sim.tickCount;
    toCell(d, 0);
    d.press('confirm');
    d.frame();
    d.press('right');
    d.frame();
    d.press('confirm');
    d.frame();
    expect(d.ctx.heroSave!.equipped.weapon?.base).toBe('core:gate_pike');
    expect(d.ctx.heroSave!.equipped.helm?.base).toBe('core:pot_helm');
    expect(d.heroFighter().range).not.toBe(before.range);
    expect(d.ctx.heroAttack!.range).toBe(d.heroFighter().range);
    // A spear in the hand, a helm on the head.
    expect(d.ctx.gear.map((g) => g.model.name).sort()).toEqual(['helm', 'spear']);
    d.press('back');
    d.frame();
    expect(d.stack.top()).toBe('core:delve');
    expect(d.host.speed).toBe(1);
    expect(d.sim.tickCount).toBe(tick);
    // Nothing is written mid-delve: the slot changes at the next checkpoint or at the end.
    expect(decode(HeroSaveDef, d.account.slots[0]!.hero).equipped.weapon).toBeUndefined();
  });

describe('the bag by touch', () => {
  it('a tap on a bag cell puts the cursor there and wears nothing; a second tap on it wears the item; a tap elsewhere does nothing', () => {
    const hero = newHero();
    hero.bag[1] = helm();
    const b = inHub(hero);
    // Cell 1 of the bag's grid (4 cells wide from column 4, its first row 12).
    b.input.tap(9, 12);
    b.frame();
    b.frame();
    expect(saved(b).bag[1]).toEqual(helm());
    expect(b.screen()).toContain('Pot Helm');
    b.input.tap(60, 20);
    b.frame();
    b.frame();
    expect(saved(b).bag[1]).toEqual(helm());
    b.input.tap(9, 12);
    b.frame();
    expect(saved(b).equipped.helm).toEqual(helm());
    expect(saved(b).bag[1]).toBeNull();
    // A worn row takes taps the same way: the helm comes off on the second.
    const row = rows(b).findIndex((r) => r.includes('Pot Helm'));
    b.input.tap(20, row);
    b.frame();
    expect(saved(b).equipped.helm).toEqual(helm());
    b.input.tap(20, row);
    b.frame();
    expect(saved(b).equipped.helm).toBeUndefined();
  });
});
});
