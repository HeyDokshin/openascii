import { afterEach, describe, expect, it, vi } from 'vitest';
import { decode, encode } from '../../src/engine/save/codec';
import { AccountSaveDef, createSlot, newAccount, reconcileAccount } from '../../src/engine/save/schema';
import {
  BAG_SIZE,
  EQUIP_SLOTS,
  HeroSaveDef,
  MIGRATED_GOLD_CAP,
  PURSE_MAX,
  SKILL_SLOTS,
  POTION_START,
  newHero,
  readHero,
} from '../../src/mods/core/game/hero';
import { allAuto } from '../../src/mods/core/game/autoUse';
import { ownsAll } from '../../src/mods/core/game/conveniences';
import { DAMAGE_TYPES, STATS, damageStat, resistStat } from '../../src/mods/core/game/stats';
import type { ClassDef } from '../../src/mods/core/game/defs';
import type { Id } from '../../src/sdk/index';
import { bootCore, type CoreBoot } from './boot';

const WARDEN = 'core:warden' as Id;
const HEXWRIGHT = 'core:hexwright' as Id;

afterEach(() => {
  vi.restoreAllMocks();
});

function go(b: CoreBoot, ...actions: string[]): void {
  for (const a of actions) {
    b.press(a);
    b.frame();
  }
}

/** A new hero but for what a dev hero and a migrated one have: every convenience, and auto-use on. */
const withAll = () => ({ ...newHero(), auto: allAuto(), conveniences: ownsAll() });

describe('newHero', () => {
  it('is a level-1 hero with nothing yet: no gold, materials, points, skills, equipment, unlocked depths or bosses slain; an empty bag', () => {
    expect(newHero()).toEqual({
      level: 1,
      xp: 0,
      gold: 0,
      materials: {},
      tree: {},
      skillSlots: Array.from({ length: SKILL_SLOTS }, () => null),
      skillsSlotted: false,
      equipped: {},
      bag: Array.from({ length: BAG_SIZE }, () => null),
      potion: { heal: POTION_START.heal, charges: POTION_START.charges },
      unlocked: {},
      checkpoint: null,
      bossKills: {},
      delves: 0,
      tonics: [],
      shop: {},
      auto: { skills: [false, false, false], potion: false },
      conveniences: { speed2: false, speed3: false, autoUse: false },
      companion: { id: null, vigour: 0, arms: 0, ability: 0 },
    });
    expect(SKILL_SLOTS).toBe(3);
    expect(EQUIP_SLOTS).toEqual(['weapon', 'offhand', 'helm', 'armour', 'amulet', 'ring1', 'ring2']);
  });

  it('is written as version 10', () => {
    expect(encode(HeroSaveDef, newHero()).v).toBe(10);
  });

  it('gives a fresh object every call (nothing shared between heroes)', () => {
    const a = newHero();
    const b = newHero();
    a.bag[0] = { base: 'core:x' as Id, ilvl: 1, rarity: 'common', affixes: [], upgrade: 0 };
    a.skillSlots[0] = 'core:cleave' as Id;
    expect(b.bag[0]).toBeNull();
    expect(b.skillSlots[0]).toBeNull();
  });

  it('a hero holding items, skills and progress round-trips through HeroSaveDef', () => {
    const h = newHero();
    h.level = 7;
    h.xp = 120;
    h.gold = 900;
    h.materials['core:iron' as Id] = 4;
    h.tree['core:warden/guard' as Id] = 2;
    h.skillSlots[1] = 'core:cleave' as Id;
    h.equipped.weapon = { base: 'core:blade' as Id, ilvl: 3, rarity: 'magic', affixes: [{ id: 'core:keen' as Id, rolls: [5] }], upgrade: 1 };
    h.equipped.ring2 = { base: 'core:band' as Id, ilvl: 9, rarity: 'unique', unique: 'core:ember_band' as Id, affixes: [], upgrade: 0 };
    h.unlocked['core:crypt' as Id] = 6;
    expect(decode(HeroSaveDef, JSON.parse(JSON.stringify(encode(HeroSaveDef, h))))).toEqual(h);
  });

  it.each([
    ['an unknown equip slot', { equipped: { belt: { base: 'core:x', ilvl: 1, rarity: 'common', affixes: [], upgrade: 0 } } }],
    ['a bad rarity', { bag: [{ base: 'core:x', ilvl: 1, rarity: 'legendary', affixes: [], upgrade: 0 }] }],
    ['a material that is not an id', { materials: { iron: 2 } }],
    ['four skill slots', { skillSlots: [null, null, null, null] }],
  ])('rejects %s', (_what, change) => {
    expect(() => decode(HeroSaveDef, { v: 2, data: { ...newHero(), ...change } })).toThrow();
  });
});

describe('readHero (a slot\'s hero as core reads it)', () => {
  it('a character not played yet (no hero stored) reads as a new hero', () => {
    expect(readHero(null)).toEqual(newHero());
  });

  it('reads a stored hero, and a runner-era one through its migration', () => {
    const h = { ...newHero(), gold: 42 };
    expect(readHero(encode(HeroSaveDef, h))).toEqual(h);
    expect(readHero({ v: 0, data: { coins: 9000 } })).toEqual({ ...withAll(), gold: MIGRATED_GOLD_CAP });
  });

  it('an unreadable hero is null (the slot is left as it is)', () => {
    expect(readHero({ v: 1, data: { level: 'high' } })).toBeNull();
    expect(readHero('garbage')).toBeNull();
    expect(readHero({ v: 99, data: newHero() })).toBeNull();
  });
});

describe("core's classes, stats and damage types", () => {
  it('ships the two starter classes, each with base values only for stats that exist', () => {
    const b = bootCore(1);
    const reg = b.world.registries;
    expect([...reg.ids('classes')].sort()).toEqual([HEXWRIGHT, WARDEN]);
    for (const id of [WARDEN, HEXWRIGHT]) {
      const cls = reg.get<ClassDef>('classes', id)!;
      expect(cls.name.length).toBeGreaterThan(0);
      for (const stat of [...Object.keys(cls.base), ...Object.keys(cls.growth)]) expect(reg.get('stats', stat as Id), `${id} ${stat}`).toBeDefined();
    }
  });

  it('defines the five damage types and, for each, a damage and a resistance stat', () => {
    const b = bootCore(1);
    const reg = b.world.registries;
    expect([...reg.ids('damage_types')].sort()).toEqual([...DAMAGE_TYPES].sort());
    for (const type of DAMAGE_TYPES) {
      expect(reg.get('stats', damageStat(type))).toBeDefined();
      expect(reg.get('stats', resistStat(type))).toBeDefined();
    }
    expect(damageStat('core:fire' as Id)).toBe('core:damage_fire');
    expect(resistStat('m:acid' as Id)).toBe('m:resist_acid');
  });

  it('every stat core names exists in the stats registry, and nothing else is registered by core', () => {
    const b = bootCore(1);
    const reg = b.world.registries;
    const named = new Set<string>([...Object.values(STATS), ...DAMAGE_TYPES.flatMap((t) => [damageStat(t), resistStat(t)])]);
    for (const id of named) expect(reg.get('stats', id as Id), id).toBeDefined();
    expect([...reg.ids('stats')].filter((id) => id.startsWith('core:')).sort()).toEqual([...named].sort());
  });
});

describe('reconcile with the new slots', () => {
  it('a character whose class is unknown is kept and reported unplayable (existing rule); its hero is untouched', () => {
    const b = bootCore(1);
    const a = newAccount();
    createSlot(a, 0, 'Ada', WARDEN);
    createSlot(a, 1, 'Bo', 'x:knight' as Id);
    const hero = encode(HeroSaveDef, { ...newHero(), gold: 5 });
    a.slots[1]!.hero = hero;
    const r = reconcileAccount(a, b.host.mods, b.sim.registries);
    expect(r.unplayable).toEqual([1]);
    expect(r.missingMods).toEqual(['x']);
    expect(r.warnings.some((w) => w.includes('Bo') && w.includes('x:knight'))).toBe(true);
    expect(a.slots[1]).toMatchObject({ name: 'Bo', classId: 'x:knight', hero });
  });
});

describe('from boot to the hub', () => {
  /** Boots like the app at the title; saves counted. */
  function boot(account = newAccount()): CoreBoot & { saves: unknown[]; notices: string[] } {
    const b = bootCore(1, [], 'core:title' as Id, {}, {}, account);
    const saves: unknown[] = [];
    const notices: string[] = [];
    b.sim.events.on('host:save_requested', (p) => saves.push(p), 'tests');
    b.sim.events.on('host:notice', (p) => notices.push((p as { text: string }).text), 'tests');
    return { ...b, saves, notices };
  }

  it('title → menu → Play (no characters) → name → class → the hub of the new hero; Leave returns to the menu', () => {
    const b = boot();
    go(b, 'confirm'); // title → main menu
    expect(b.stack.top()).toBe('core:main_menu');
    go(b, 'confirm'); // Play: no characters yet → Characters
    expect(b.stack.top()).toBe('core:characters');
    go(b, 'confirm');
    b.input.textInput('Ada\n');
    b.frame();
    expect(b.stack.top()).toBe('core:class_select');
    const classes = b.screen();
    expect(classes).toContain('Warden');
    expect(classes).toContain('Hexwright');
    go(b, 'confirm');
    expect(b.stack.top()).toBe('core:hub');
    expect(b.account.slots[0]).toMatchObject({ name: 'Ada', classId: WARDEN });
    expect(b.account.activeSlot).toBe(0);
    expect(b.saves.length).toBeGreaterThan(0);
    const hub = b.screen();
    expect(hub).toContain('Ada');
    expect(hub).toContain('Warden');
    expect(hub).toMatch(/level 1/);
    expect(hub).toMatch(/Gold 0/);
    // The town: the cursor starts at the Portal.
    expect(hub).toContain('Choose a dungeon and a depth');
    expect(hub).toContain('Esc menu');
    go(b, 'back');
    expect(b.stack.top()).toBe('core:main_menu');
    go(b, 'confirm'); // Play again: straight to the hub
    expect(b.stack.top()).toBe('core:hub');
    go(b, 'back');
    expect(b.stack.top()).toBe('core:main_menu');
  });

  it('the second class can be chosen', () => {
    const b = boot();
    go(b, 'confirm', 'confirm', 'confirm');
    b.input.textInput('Lux\n');
    b.frame();
    go(b, 'down', 'confirm');
    expect(b.account.slots[0]).toMatchObject({ name: 'Lux', classId: HEXWRIGHT });
    expect(b.screen()).toContain('Hexwright');
  });

  it('a runner-era save plays: the migrated character opens the hub with its gold capped and keeps it once saved', () => {
    const v2 = {
      slots: [{ name: 'Old', classId: 'core:wanderer', metaCurrency: 3000, treeNodes: [], parkedNodes: [], stats: { runs: 9, wins: 2, bestDistance: 5, kills: 1 } }, null, null, null, null, null],
      activeSlot: 0,
      unlocks: ['core:wanderer'],
      parkedUnlocks: [],
      settings: {},
      mods: { order: [], disabled: [] },
      writtenWith: { core: '0.1.3' },
      modData: {},
    };
    const account = decode(AccountSaveDef, { v: 2, data: v2 });
    const b = boot(account);
    const warn = vi.spyOn(console, 'warn');
    go(b, 'confirm', 'confirm');
    expect(b.stack.top()).toBe('core:hub');
    const hub = b.screen();
    expect(hub).toContain('Old');
    expect(hub).toContain('Warden');
    expect(hub).toMatch(new RegExp(`Gold ${MIGRATED_GOLD_CAP}`));
    // The hero is stored at the current version, so the next save writes it so.
    expect(account.slots[0]!.hero).toEqual(encode(HeroSaveDef, { ...withAll(), gold: MIGRATED_GOLD_CAP }));
    expect(warn).not.toHaveBeenCalled();
  });

  it('a character whose hero cannot be read does not open the hub; the slot is left alone and the player is told', () => {
    const account = newAccount();
    createSlot(account, 0, 'Ada', WARDEN);
    account.slots[0]!.hero = { v: 1, data: { level: 'high' } };
    const b = boot(account);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    go(b, 'confirm', 'confirm');
    expect(b.stack.top()).toBe('core:main_menu');
    expect(b.notices.join('\n')).toMatch(/Ada/);
    expect(account.slots[0]!.hero).toEqual({ v: 1, data: { level: 'high' } });
  });

  it('a new character is stored without a hero until it is first played; the hub then stores a new one', () => {
    const account = newAccount();
    createSlot(account, 0, 'Ada', WARDEN);
    expect(account.slots[0]!.hero).toBeNull();
    const b = boot(account);
    go(b, 'confirm', 'confirm');
    expect(b.stack.top()).toBe('core:hub');
    expect(account.slots[0]!.hero).toEqual(encode(HeroSaveDef, newHero()));
  });
});

describe('the dev delve hero (`?debug&delve=…&level=N`)', () => {
  it('is a fresh hero of the level asked, stored the way a slot stores it', async () => {
    const { devHero } = await import('../../src/mods/core/index');
    expect(decode(HeroSaveDef, devHero(8))).toEqual({ ...withAll(), level: 8 });
  });

  it('with `gold=N`, carries that gold (by the purse rule: a negative or huge number is made to fit)', async () => {
    const { devHero } = await import('../../src/mods/core/index');
    expect(decode(HeroSaveDef, devHero(1, 500))).toEqual({ ...withAll(), gold: 500 });
    expect(decode(HeroSaveDef, devHero(1, -3)).gold).toBe(0);
    expect(decode(HeroSaveDef, devHero(1, 1e12)).gold).toBe(PURSE_MAX);
  });

  it('with `companion=<id>`, is sworn to it with no ranks', async () => {
    const { devHero } = await import('../../src/mods/core/index');
    expect(decode(HeroSaveDef, devHero(3, 0, 'core:shieldbearer' as Id)).companion).toEqual({ id: 'core:shieldbearer', vigour: 0, arms: 0, ability: 0 });
    expect(decode(HeroSaveDef, devHero(3)).companion.id).toBeNull();
  });
});
