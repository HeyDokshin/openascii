// Every persisted shape's migration chain is tested here. When a save version is bumped,
// add a test that a payload of the previous version decodes to the new shape.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SaveError, decode, encode, type Versioned } from '../src/engine/save/codec';
import { AccountSaveDef, MIGRATED_CLASS_ID, SlotExportDef, createSlot, exportSlot, newAccount } from '../src/engine/save/schema';
import coreManifest from '../src/mods/core/mod.json';
import { bootCore } from './core/boot';
import { runnerAccountV1, runnerAccountV2, runnerSlot } from './fixtures/saves';
import { allAuto } from '../src/mods/core/game/autoUse';
import { ownsAll } from '../src/mods/core/game/conveniences';
import { HeroSaveDef, MIGRATED_GOLD_CAP, PURSE_MAX, newHero, type ItemInstance } from '../src/mods/core/game/hero';
import { ParkedItemDef, StoredItemDef, type ParkedItem } from '../src/mods/core/game/parking';
import { newCompanion } from '../src/mods/core/game/companion';
import { DEFAULT_BINDINGS, InputMap } from '../src/engine/input';
import { Simulation } from '../src/engine/sim';
import { StoredModDef } from '../src/engine/mods/store';
import { DisplaySettingsDef, InputSettingsDef, applySavedBindings, createModApi, createModHost, type Id } from '../src/sdk/index';

describe('migration chain (synthetic def)', () => {
  const def: Versioned<{ name: string; hp: number; tags: string[] }> = {
    version: 3,
    schema: z.object({ name: z.string(), hp: z.number(), tags: z.array(z.string()) }),
    migrate: {
      1: (o: { n: string }) => ({ name: o.n, hp: 10 }),
      2: (o: { name: string; hp: number }) => ({ ...o, tags: [] }),
    },
  };

  it('upgrades v1 → v3 through every step', () => {
    expect(decode(def, { v: 1, data: { n: 'a' } })).toEqual({ name: 'a', hp: 10, tags: [] });
  });

  it('upgrades v2 → v3', () => {
    expect(decode(def, { v: 2, data: { name: 'a', hp: 4 } })).toEqual({ name: 'a', hp: 4, tags: [] });
  });

  it('current version round-trips', () => {
    const x = { name: 'a', hp: 1, tags: ['t'] };
    expect(decode(def, encode(def, x))).toEqual(x);
  });

  it('a migrate step that throws becomes SaveError(schema) with the original message', () => {
    const bad: Versioned<{ a: number }> = {
      version: 2,
      schema: z.object({ a: z.number() }),
      migrate: { 1: (o: { x: { y: number } }) => ({ a: o.x.y }) },
    };
    let err: unknown;
    try {
      decode(bad, { v: 1, data: {} });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(SaveError);
    expect((err as SaveError).code).toBe('schema');
    expect((err as SaveError).message).toContain('undefined');
  });
});

describe('AccountSaveDef', () => {
  it('round-trips newAccount() at its current version', () => {
    const a = newAccount();
    const enc = encode(AccountSaveDef, a);
    expect(enc.v).toBe(AccountSaveDef.version);
    expect(decode(AccountSaveDef, enc)).toEqual(a);
  });
});

/** What a runner-era character becomes in version 3: its name, the default class, its coins handed to core's hero. */
const migratedSlot = (name: string, coins: number) => ({
  name,
  classId: MIGRATED_CLASS_ID,
  hero: { v: 0, data: { coins } },
  parked: [],
  counters: {},
  createdAt: 0,
});

const migratedAccount = () => ({
  slots: [migratedSlot('Ada', 120), null, migratedSlot('Bo', 2400), null, null, null],
  activeSlot: 2,
  settings: { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } } },
  mods: { order: ['x'], disabled: [] },
  writtenWith: { core: '0.1.3', x: '1.0.0' },
  modData: { x: { v: 1, data: { medals: 3 } } },
  stash: [],
  parkedStash: [],
});

function saveError(run: () => unknown): SaveError {
  let err: unknown;
  try {
    run();
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(SaveError);
  return err as SaveError;
}

describe('AccountSaveDef v1 → v2 (content of missing mods is set aside)', () => {
  it('adds parkedUnlocks to the account and parkedNodes to every character (the v1 step alone)', () => {
    expect(AccountSaveDef.migrate[1]!(runnerAccountV1())).toEqual(runnerAccountV2());
  });

  it.each([null, 'x', 5, []])('a non-object payload %j is a SaveError(schema), not a TypeError', (data) => {
    expect(saveError(() => decode(AccountSaveDef, { v: 1, data })).code).toBe('schema');
  });
});

describe('AccountSaveDef v2 → v3 (the runner is gone: characters become heroes)', () => {
  it('is at version 3; migrated characters get the default melee class', () => {
    expect(AccountSaveDef.version).toBe(3);
    expect(MIGRATED_CLASS_ID).toBe('core:warden');
  });

  it("keeps each used slot's name, gives it the default class, hands its coins to core's hero and drops the rest of the runner", () => {
    expect(decode(AccountSaveDef, { v: 2, data: runnerAccountV2() })).toEqual(migratedAccount());
  });

  it('a version 1 save goes through both steps to the same result', () => {
    expect(decode(AccountSaveDef, { v: 1, data: runnerAccountV1() })).toEqual(migratedAccount());
  });

  it('a character with no class and no readable coins still gets the default class, and no coins', () => {
    const v2 = runnerAccountV2();
    v2.slots[0] = { name: 'Cy' } as never;
    expect(decode(AccountSaveDef, { v: 2, data: v2 }).slots[0]).toEqual(migratedSlot('Cy', 0));
  });

  it.each([null, 'x', 5, [], { slots: 'garbage' }, { ...runnerAccountV2(), slots: [1, 2, 3, 4, 5, 6] }])(
    'a broken version 2 payload %j is a SaveError(schema), not a TypeError',
    (data) => {
      expect(saveError(() => decode(AccountSaveDef, { v: 2, data })).code).toBe('schema');
    },
  );

  it('a save from a newer version is refused as before', () => {
    expect(saveError(() => decode(AccountSaveDef, { v: 4, data: migratedAccount() })).code).toBe('future');
  });
});

/** `newHero()` as a hero saved before version 10 reads: it keeps speed and auto-use. */
const oldHero = () => ({ ...newHero(), conveniences: ownsAll(), auto: allAuto() });

describe("HeroSaveDef (core's hero in a slot)", () => {
  it('is at version 10 and round-trips a new hero, and one with a delve checkpoint and slain bosses', () => {
    expect(HeroSaveDef.version).toBe(10);
    const h = newHero();
    expect(decode(HeroSaveDef, encode(HeroSaveDef, h))).toEqual(h);
    h.checkpoint = { dungeon: 'core:crypt' as Id, depth: 3, banked: { gold: 40, materials: { ['core:bone_dust' as Id]: 2 }, items: 1, xp: 90 } };
    h.bossKills = { ['core:gravelord' as Id]: 2 };
    expect(decode(HeroSaveDef, JSON.parse(JSON.stringify(encode(HeroSaveDef, h))))).toEqual(h);
  });

  it('a version 1 hero (no delve checkpoint yet) keeps everything and has no checkpoint', () => {
    const v1 = { ...newHero(), gold: 75, level: 4 } as Partial<ReturnType<typeof newHero>>;
    delete v1.checkpoint;
    expect(decode(HeroSaveDef, { v: 1, data: v1 })).toEqual({ ...oldHero(), gold: 75, level: 4, checkpoint: null });
  });

  it("a version 2 hero (before skills) keeps everything; its slots get its class's defaults when it is next played", () => {
    const { skillsSlotted: _, ...v2 } = { ...newHero(), gold: 75 };
    expect(decode(HeroSaveDef, { v: 2, data: v2 })).toEqual({ ...oldHero(), gold: 75, skillsSlotted: false });
    // A version 2 hero whose slots were somehow filled keeps them as chosen.
    const filled = { ...v2, skillSlots: ['core:gate_sweep', null, null] };
    expect(decode(HeroSaveDef, { v: 2, data: filled })).toEqual({ ...oldHero(), gold: 75, skillSlots: ['core:gate_sweep', null, null], skillsSlotted: true });
  });

  it('a hero without the skills-slotted flag, or with a skill slot that is not an id, is a SaveError(schema)', () => {
    const { skillsSlotted: _, ...noFlag } = newHero();
    expect(saveError(() => decode(HeroSaveDef, { v: 3, data: noFlag })).code).toBe('schema');
    expect(saveError(() => decode(HeroSaveDef, { v: 3, data: { ...newHero(), skillSlots: ['sweep', null, null] } })).code).toBe('schema');
  });

  it.each([
    ['a dungeon that is not an id', { dungeon: 'crypt', depth: 1, banked: { gold: 0, materials: {}, items: 0, xp: 0 } }],
    ['a depth below 1', { dungeon: 'core:crypt', depth: 0, banked: { gold: 0, materials: {}, items: 0, xp: 0 } }],
    ['negative banked gold', { dungeon: 'core:crypt', depth: 1, banked: { gold: -1, materials: {}, items: 0, xp: 0 } }],
  ])('a checkpoint with %s is a SaveError(schema)', (_what, checkpoint) => {
    expect(saveError(() => decode(HeroSaveDef, { v: 3, data: { ...newHero(), checkpoint } })).code).toBe('schema');
  });

  it("a migrated runner character's hero (version 0) is a new hero whose gold is its coins, up to the cap", () => {
    expect(MIGRATED_GOLD_CAP).toBe(500);
    const a = decode(AccountSaveDef, { v: 2, data: runnerAccountV2() });
    expect(decode(HeroSaveDef, a.slots[0]!.hero)).toEqual({ ...oldHero(), gold: 120 });
    expect(decode(HeroSaveDef, a.slots[2]!.hero)).toEqual({ ...oldHero(), gold: MIGRATED_GOLD_CAP });
  });

  it.each([null, 'x', { coins: -5 }, { coins: 'many' }])('a broken version 0 hero %j is a SaveError(schema)', (data) => {
    expect(saveError(() => decode(HeroSaveDef, { v: 0, data })).code).toBe('schema');
  });

  it('a hero from a newer version is refused', () => {
    expect(saveError(() => decode(HeroSaveDef, { v: 11, data: newHero() })).code).toBe('future');
  });
});

describe('HeroSaveDef v9 → v10 (speeds and auto-use are bought)', () => {
  // A stored version 9 hero, frozen as written by the game before anything was bought.
  const stored = (): { v: number; data: Record<string, unknown> } =>
    JSON.parse(`{
      "v": 9,
      "data": {
        "level": 5, "xp": 12, "gold": 57, "materials": { "core:bone_dust": 2 },
        "tree": { "core:warden_whetstone": 1 }, "skillSlots": ["core:gate_sweep", "core:bulwark_oath", null], "skillsSlotted": true,
        "equipped": { "weapon": { "base": "core:barrow_blade", "ilvl": 3, "rarity": "magic", "affixes": [{ "id": "core:keen", "rolls": [4] }], "upgrade": 0 } },
        "bag": [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null],
        "potion": { "heal": 0.35, "charges": 2 },
        "unlocked": { "core:crypt": 4 },
        "checkpoint": null,
        "bossKills": {},
        "delves": 3,
        "tonics": [],
        "shop": {},
        "auto": { "skills": [true, false, true], "potion": false },
        "companion": { "id": null, "vigour": 0, "arms": 0, "ability": 0 }
      }
    }`);

  it('keeps everything, the auto flags as they were, and owns every convenience', () => {
    const v9 = stored().data;
    expect(decode(HeroSaveDef, stored())).toEqual({ ...v9, conveniences: { speed2: true, speed3: true, autoUse: true } });
  });

  it('a runner-era, a version 1 and a version 6 hero end with all of them owned and auto-use on', () => {
    const { conveniences: _, checkpoint: __, ...v1 } = newHero();
    const { conveniences: ___, ...v6 } = newHero();
    for (const s of [{ v: 0, data: { coins: 3 } }, { v: 1, data: v1 }, { v: 6, data: v6 }]) {
      const h = decode(HeroSaveDef, s);
      expect(h.conveniences).toEqual(ownsAll());
      expect(h.auto).toEqual(allAuto());
    }
  });

  it('a purchase that is not a boolean is a SaveError(schema)', () => {
    const data = { ...newHero(), conveniences: { speed2: 'yes', speed3: false, autoUse: false } };
    expect(saveError(() => decode(HeroSaveDef, { v: 10, data })).code).toBe('schema');
  });
});

describe('HeroSaveDef v4 → v5 (progression: levels from experience, skill points from the level)', () => {
  // A stored version 4 hero, frozen as written by the game before levels existed: its xp is all it ever banked.
  const stored = (): { v: number; data: Record<string, unknown> } =>
    JSON.parse(`{
      "v": 4,
      "data": {
        "level": 1, "xp": 400, "gold": 57, "materials": { "core:bone_dust": 2 }, "skillPoints": 0,
        "tree": {}, "skillSlots": ["core:gate_sweep", "core:bulwark_oath", "core:barrow_slam"], "skillsSlotted": true,
        "equipped": { "weapon": { "base": "core:barrow_blade", "ilvl": 3, "rarity": "magic", "affixes": [{ "id": "core:keen", "rolls": [4] }], "upgrade": 0 } },
        "bag": [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null],
        "potion": { "heal": 0.35, "charges": 2 },
        "unlocked": { "core:crypt": 4 },
        "checkpoint": null,
        "bossKills": {}
      }
    }`);

  it('turns the experience it banked into levels (by the default curve), keeps the rest of the level as xp, and drops the stored points', () => {
    const h = decode(HeroSaveDef, stored());
    // 400 xp from level 1: 50 to level 2, 119 to 3, 197 to 4 (366), 34 left.
    expect([h.level, h.xp]).toEqual([4, 34]);
    expect('skillPoints' in h).toBe(false);
    const { skillPoints: _, level: _l, xp: _x, ...rest } = stored().data;
    expect(h).toMatchObject(rest);
  });

  it('a version 4 hero of a level above 1 (the dev path) counts its xp from that level; a level that is not a whole number from 1 starts from 1', () => {
    const s = stored();
    s.data.level = 3;
    s.data.xp = 200;
    expect(decode(HeroSaveDef, s)).toMatchObject({ level: 4, xp: 3 });
    s.data.level = 0;
    s.data.xp = 10;
    expect(decode(HeroSaveDef, s)).toMatchObject({ level: 1, xp: 10 });
  });

  it('reads ranks and levels that are out of range instead of refusing the hero (the hub makes them fit and says so)', () => {
    const h = { ...oldHero(), level: -2, xp: -5, tree: { 'core:tough': -1, nonsense: 3 } };
    expect(decode(HeroSaveDef, { v: 5, data: h })).toEqual(h);
  });
});

describe('HeroSaveDef v5 → v6 (the hub: delves counted, tonics, what was bought this round; one rule for the purse)', () => {
  // A stored version 5 hero, frozen as written by the game before the hub's vendors existed.
  const stored = (): { v: number; data: Record<string, unknown> } =>
    JSON.parse(`{
      "v": 5,
      "data": {
        "level": 6, "xp": 41, "gold": 318, "materials": { "core:bone_dust": 7, "core:iron_scrap": 2 },
        "tree": { "core:warden_guard": 1 }, "skillSlots": ["core:gate_sweep", null, null], "skillsSlotted": true,
        "equipped": { "weapon": { "base": "core:barrow_blade", "ilvl": 5, "rarity": "magic", "affixes": [{ "id": "core:keen", "rolls": [4] }], "upgrade": 0 } },
        "bag": [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null],
        "potion": { "heal": 0.35, "charges": 2 },
        "unlocked": { "core:crypt": 7 },
        "checkpoint": null,
        "bossKills": { "core:gravelord": 1 }
      }
    }`);

  it('keeps everything; the hero has made no delve yet, carries no tonic and has bought nothing', () => {
    const h = decode(HeroSaveDef, stored());
    expect(h).toEqual({ ...stored().data, delves: 0, tonics: [], shop: {}, auto: allAuto(), companion: newCompanion(), conveniences: ownsAll() });
  });

  it.each([
    ['negative', -40, 0],
    ['fractional', 12.7, 12],
    ['above the most a purse holds', PURSE_MAX * 3, PURSE_MAX],
    ['not a number', 'lots', 0],
    ['null (a NaN or Infinity written as JSON)', null, 0],
    ['huge (1e999 reads as Infinity)', Infinity, 0],
  ])('gold that is %s is read by one rule (a whole number in 0..PURSE_MAX; anything not finite is 0), at any version', (_what, gold, want) => {
    for (const v of [5, 6]) {
      const s = stored();
      s.data.gold = gold;
      if (v === 6) Object.assign(s.data, { delves: 0, tonics: [], shop: {} });
      s.v = v;
      expect(decode(HeroSaveDef, s).gold).toBe(want);
    }
  });

  it('material amounts follow the same rule; an amount that comes to 0 is dropped', () => {
    const s = stored();
    s.data.materials = { 'core:bone_dust': -3, 'core:iron_scrap': 4.5, 'core:ember_shard': null };
    expect(decode(HeroSaveDef, s).materials).toEqual({ 'core:iron_scrap': 4 });
  });

  it('a version 6 hero with a bad delve count, tonic or purchase record is a SaveError(schema)', () => {
    const v6 = { ...newHero() };
    expect(saveError(() => decode(HeroSaveDef, { v: 6, data: { ...v6, delves: -1 } })).code).toBe('schema');
    expect(saveError(() => decode(HeroSaveDef, { v: 6, data: { ...v6, tonics: ['ember'] } })).code).toBe('schema');
    expect(saveError(() => decode(HeroSaveDef, { v: 6, data: { ...v6, shop: { 'core:smith': [-1] } } })).code).toBe('schema');
  });
});

describe('HeroSaveDef v6 → v7 (bag items can be marked as junk)', () => {
  // A stored version 6 hero, frozen as written by the game before items could be marked.
  const stored = (): { v: number; data: Record<string, unknown> } =>
    JSON.parse(`{
      "v": 6,
      "data": {
        "level": 3, "xp": 12, "gold": 90, "materials": { "core:iron_scrap": 2 },
        "tree": {}, "skillSlots": ["core:gate_sweep", null, null], "skillsSlotted": true,
        "equipped": { "helm": { "base": "core:pot_helm", "ilvl": 2, "rarity": "common", "affixes": [], "upgrade": 1 } },
        "bag": [{ "base": "core:barrow_blade", "ilvl": 3, "rarity": "magic", "affixes": [{ "id": "core:keen", "rolls": [4] }], "upgrade": 0 },
          null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null],
        "potion": { "heal": 0.35, "charges": 2 },
        "unlocked": { "core:crypt": 2 },
        "checkpoint": null,
        "bossKills": {},
        "delves": 4, "tonics": [], "shop": { "core:smith": [1] }
      }
    }`);

  it('keeps everything; no item is marked', () => {
    const h = decode(HeroSaveDef, stored());
    expect(h).toEqual({ ...stored().data, auto: allAuto(), companion: newCompanion(), conveniences: ownsAll() });
    expect(h.bag[0]!.junk).toBeUndefined();
  });

  it('a version 7 bag item keeps its mark through JSON; a mark on a worn item, or one that is not `true`, is not kept / refused', () => {
    const v7 = { ...stored(), v: 7 };
    (v7.data.bag as Record<string, unknown>[])[0]!.junk = true;
    const h = decode(HeroSaveDef, JSON.parse(JSON.stringify(v7)));
    expect(h.bag[0]!.junk).toBe(true);
    expect(decode(HeroSaveDef, JSON.parse(JSON.stringify(encode(HeroSaveDef, h))))).toEqual(h);
    const worn = structuredClone(v7);
    (worn.data.equipped as Record<string, Record<string, unknown>>).helm!.junk = true;
    expect(decode(HeroSaveDef, worn).equipped.helm!.junk).toBeUndefined();
    const bad = structuredClone(v7);
    (bad.data.bag as Record<string, unknown>[])[0]!.junk = 'yes';
    expect(saveError(() => decode(HeroSaveDef, bad)).code).toBe('schema');
  });

  it('a stored stash or parked item never carries the mark (it is dropped when read)', () => {
    const marked = { base: 'core:pot_helm', ilvl: 2, rarity: 'common', affixes: [], upgrade: 0, junk: true };
    expect(decode(StoredItemDef, { v: 1, data: marked })).not.toHaveProperty('junk');
    expect(decode(ParkedItemDef, { v: 1, data: { kind: 'core:item', from: 'bag', item: marked } }).item).not.toHaveProperty('junk');
  });
});

describe('HeroSaveDef v7 → v8 (auto-use flags)', () => {
  // A stored version 7 hero, frozen as written by the game before skills and the potion could use themselves.
  const stored = (): { v: number; data: Record<string, unknown> } =>
    JSON.parse(`{
      "v": 7,
      "data": {
        "level": 3, "xp": 12, "gold": 90, "materials": { "core:iron_scrap": 2 },
        "tree": {}, "skillSlots": ["core:gate_sweep", null, null], "skillsSlotted": true,
        "equipped": { "helm": { "base": "core:pot_helm", "ilvl": 2, "rarity": "common", "affixes": [], "upgrade": 1 } },
        "bag": [{ "base": "core:barrow_blade", "ilvl": 3, "rarity": "magic", "affixes": [{ "id": "core:keen", "rolls": [4] }], "upgrade": 0, "junk": true },
          null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null],
        "potion": { "heal": 0.35, "charges": 2 },
        "unlocked": { "core:crypt": 2 },
        "checkpoint": null,
        "bossKills": {},
        "delves": 4, "tonics": [], "shop": { "core:smith": [1] }
      }
    }`);

  it('keeps everything and turns every auto flag on', () => {
    const h = decode(HeroSaveDef, stored());
    expect(h).toEqual({ ...stored().data, auto: { skills: [true, true, true], potion: true }, companion: newCompanion(), conveniences: ownsAll() });
    expect(h.bag[0]!.junk).toBe(true);
  });

  it('a version 8 hero keeps its flags through JSON', () => {
    const h = decode(HeroSaveDef, stored());
    h.auto = { skills: [true, false, true], potion: false };
    expect(decode(HeroSaveDef, JSON.parse(JSON.stringify(encode(HeroSaveDef, h))))).toEqual(h);
  });

  it('flags of the wrong length or kind are a SaveError(schema)', () => {
    const v8 = { ...stored(), v: 8 };
    expect(saveError(() => decode(HeroSaveDef, { ...v8, data: { ...v8.data, auto: { skills: [true, true], potion: true } } })).code).toBe('schema');
    expect(saveError(() => decode(HeroSaveDef, { ...v8, data: { ...v8.data, auto: { skills: [true, 1, true], potion: true } } })).code).toBe('schema');
    expect(saveError(() => decode(HeroSaveDef, { ...v8, data: { ...v8.data, auto: { skills: [true, true, true], potion: 'on' } } })).code).toBe('schema');
  });
});

describe('HeroSaveDef v8 → v9 (companion)', () => {
  // A stored version 8 hero, frozen as written by the game before a companion could be sworn.
  const stored = (): { v: number; data: Record<string, unknown> } =>
    JSON.parse(`{
      "v": 8,
      "data": {
        "level": 5, "xp": 20, "gold": 140, "materials": { "core:iron_scrap": 2, "core:oath_mark": 4 },
        "tree": { "core:warden_whetstone": 2 }, "skillSlots": ["core:gate_sweep", null, null], "skillsSlotted": true,
        "equipped": {},
        "bag": [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null],
        "potion": { "heal": 0.35, "charges": 2 },
        "unlocked": { "core:crypt": 3 },
        "checkpoint": null,
        "bossKills": {},
        "delves": 6, "tonics": [], "shop": {},
        "auto": { "skills": [true, false, true], "potion": false }
      }
    }`);

  it('keeps everything and gives the hero an empty companion', () => {
    const h = decode(HeroSaveDef, stored());
    expect(h).toEqual({ ...stored().data, companion: { id: null, vigour: 0, arms: 0, ability: 0 }, conveniences: ownsAll() });
    expect(h.auto).toEqual({ skills: [true, false, true], potion: false });
  });

  it('a version 9 hero round-trips through JSON with its companion', () => {
    const h = decode(HeroSaveDef, stored());
    h.companion = { id: 'core:shieldbearer' as Id, vigour: 3, arms: 1, ability: 2 };
    expect(decode(HeroSaveDef, JSON.parse(JSON.stringify(encode(HeroSaveDef, h))))).toEqual(h);
  });

  it('a negative or fractional rank, or an id that is not qualified, is a SaveError(schema)', () => {
    const v9 = { ...stored(), v: 9 };
    const withCompanion = (companion: unknown) => ({ ...v9, data: { ...v9.data, companion } });
    const ok = { id: null, vigour: 0, arms: 0, ability: 0 };
    expect(decode(HeroSaveDef, withCompanion(ok)).companion).toEqual(ok);
    for (const bad of [{ ...ok, vigour: -1 }, { ...ok, arms: 1.5 }, { ...ok, ability: -0.5 }, { ...ok, id: 'shieldbearer' }, { ...ok, id: 7 }])
      expect(saveError(() => decode(HeroSaveDef, withCompanion(bad))).code).toBe('schema');
  });
});

describe("core's items set aside and stored (ParkedItemDef, StoredItemDef)", () => {
  const item: ItemInstance = { base: 'gone:hammer' as Id, ilvl: 7, rarity: 'rare', affixes: [{ id: 'gone:tempered' as Id, rolls: [3.5] }], upgrade: 0 };

  it('are at version 1 and round-trip through JSON, every roll kept', () => {
    expect(ParkedItemDef.version).toBe(1);
    expect(StoredItemDef.version).toBe(1);
    const parked: ParkedItem = { kind: 'core:item', from: 'weapon', item };
    expect(decode(ParkedItemDef, JSON.parse(JSON.stringify(encode(ParkedItemDef, structuredClone(parked)))))).toEqual(parked);
    expect(decode(StoredItemDef, JSON.parse(JSON.stringify(encode(StoredItemDef, structuredClone(item)))))).toEqual(item);
  });

  it('a version 3 hero wearing and carrying items (the shape items had before they dropped) reads unchanged', () => {
    // A stored version 3 hero, frozen as written (not built from today's newHero()).
    const stored = JSON.parse(`{
      "v": 3,
      "data": {
        "level": 4, "xp": 37, "gold": 212, "materials": { "core:bone_dust": 3 }, "skillPoints": 1,
        "tree": { "core:warden_guard": 2 }, "skillSlots": ["core:cleave", null, null], "skillsSlotted": true,
        "equipped": {
          "weapon": { "base": "gone:hammer", "ilvl": 7, "rarity": "rare", "affixes": [{ "id": "gone:tempered", "rolls": [3.5] }], "upgrade": 0 },
          "helm": { "base": "core:pot_helm", "ilvl": 2, "rarity": "magic", "affixes": [{ "id": "core:of_the_owl", "rolls": [11] }], "upgrade": 0 }
        },
        "bag": [null, { "base": "core:barrow_blade", "ilvl": 3, "rarity": "unique", "unique": "core:gravecaller", "affixes": [], "upgrade": 0 },
          null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null],
        "potion": { "heal": 0.35, "charges": 2 },
        "unlocked": { "core:crypt": 3 },
        "checkpoint": { "dungeon": "core:crypt", "depth": 2, "banked": { "gold": 40, "materials": {}, "items": 1, "xp": 12 } }
      }
    }`);
    // Version 4 added the bosses slain (a version 3 hero has slain none); version 5 dropped the stored skill points
    // (37 xp at level 4 stays level 4); version 6 the hub's delve count, tonics and purchases.
    const { skillPoints: _, ...rest } = stored.data;
    expect(decode(HeroSaveDef, structuredClone(stored))).toEqual({ ...rest, bossKills: {}, delves: 0, tonics: [], shop: {}, auto: allAuto(), companion: newCompanion(), conveniences: ownsAll() });
  });

  it('a version 3 hero (before bosses) has slain none; a count that is not a whole number from 0 or a key that is not an id is a SaveError(schema)', () => {
    const { bossKills: _, ...v3 } = { ...newHero(), gold: 9 };
    expect(decode(HeroSaveDef, { v: 3, data: v3 })).toEqual({ ...oldHero(), gold: 9, bossKills: {} });
    expect(saveError(() => decode(HeroSaveDef, { v: 4, data: { ...newHero(), bossKills: { gravelord: 1 } } })).code).toBe('schema');
    expect(saveError(() => decode(HeroSaveDef, { v: 4, data: { ...newHero(), bossKills: { 'core:gravelord': -1 } } })).code).toBe('schema');
    expect(saveError(() => decode(HeroSaveDef, { v: 4, data: { ...newHero(), bossKills: { 'core:gravelord': 1.5 } } })).code).toBe('schema');
  });

  it('refuses entries that are not of their shape, and newer versions', () => {
    expect(saveError(() => decode(ParkedItemDef, { v: 1, data: { kind: 'core:item', from: 'pocket', item } })).code).toBe('schema');
    expect(saveError(() => decode(StoredItemDef, { v: 1, data: { ...item, ilvl: 0 } })).code).toBe('schema');
    expect(saveError(() => decode(ParkedItemDef, { v: 2, data: {} })).code).toBe('future');
  });
});

describe('SlotExportDef (exported character files)', () => {
  it('round-trips at version 2', () => {
    expect(SlotExportDef.version).toBe(2);
    const a = newAccount();
    createSlot(a, 0, 'Ada', 'core:warden' as never);
    const x = { slot: a.slots[0]!, writtenWith: { core: '0.1.3' } };
    expect(decode(SlotExportDef, encode(SlotExportDef, x))).toEqual(x);
  });

  it('a runner-era export (version 1) reads as a migrated character', () => {
    const v1 = { slot: { ...runnerSlot('Rook', 'core:wanderer', 77), parkedNodes: [] }, writtenWith: { core: '0.1.3' } };
    expect(decode(SlotExportDef, { v: 1, data: v1 })).toEqual({ slot: migratedSlot('Rook', 77), writtenWith: { core: '0.1.3' } });
  });

  it("an export written before core's 0.2.0 (the lane runner's and the crawler's first builds were 0.1.x) imports with no warning, hero and all", () => {
    expect(coreManifest.version).toBe('0.2.1');
    const old = newAccount();
    createSlot(old, 0, 'Ada', 'core:warden' as Id);
    old.slots[0]!.hero = encode(HeroSaveDef, { ...newHero(), gold: 50, level: 3 });
    old.writtenWith = { core: '0.1.3' };
    const file = exportSlot(old, 0);
    expect(JSON.parse(file)).toMatchObject({ v: 2, data: { writtenWith: { core: '0.1.3' } } });

    const b = bootCore(1);
    expect(b.host.mods.find((m) => m.id === 'core')?.version).toBe('0.2.1');
    const api = createModApi(b.sim, b.host, 'tests');
    expect(api.account.importSlot(1, file)).toEqual([]);
    expect(decode(HeroSaveDef, b.account.slots[1]!.hero)).toEqual({ ...newHero(), gold: 50, level: 3 });
  });

  it.each([null, 'x', { slot: 5, writtenWith: {} }])('a broken version 1 export %j is a SaveError(schema)', (data) => {
    expect(saveError(() => decode(SlotExportDef, { v: 1, data })).code).toBe('schema');
  });
});

describe('app settings in account.settings ($display, $input)', () => {
  const setup = (settings: Record<string, unknown>) => {
    const account = newAccount();
    Object.assign(account.settings, settings);
    const host = createModHost(account, new InputMap(DEFAULT_BINDINGS));
    const warnings: unknown[][] = [];
    host.log = (_id, level, args) => {
      if (level === 'warn') warnings.push(args);
    };
    const api = createModApi(new Simulation({ seed: 1 }), host, 'm');
    return { account, host, warnings, api };
  };

  it('DisplaySettingsDef round-trips at version 2', () => {
    expect(DisplaySettingsDef.version).toBe(2);
    const x = { backend: 'webgl2' as const, reducedMotion: true, language: 'ru' };
    expect(decode(DisplaySettingsDef, encode(DisplaySettingsDef, x))).toEqual(x);
  });

  it('DisplaySettingsDef v1 → v2 adds language "en" and keeps the rest', () => {
    expect(decode(DisplaySettingsDef, { v: 1, data: { backend: 'webgl2', reducedMotion: true } })).toEqual({
      backend: 'webgl2',
      reducedMotion: true,
      language: 'en',
    });
  });

  it('a stored v1 $display is read through the migration (language "en")', () => {
    const { api } = setup({ $display: { v: 1, data: { backend: 'webgpu', reducedMotion: true } } });
    expect(api.settings.get('$display')).toEqual({ backend: 'webgpu', reducedMotion: true, language: 'en' });
  });

  it('InputSettingsDef round-trips at version 1', () => {
    expect(InputSettingsDef.version).toBe(1);
    const x = { up: ['KeyI'], confirm: ['Enter', 'Space'] };
    expect(decode(InputSettingsDef, encode(InputSettingsDef, x))).toEqual(x);
  });

  it('api.settings stores $display as { v, data } and reads it back', () => {
    const { account, api } = setup({});
    api.settings.set('$display', { backend: 'webgpu', reducedMotion: false });
    expect(account.settings.$display).toEqual(encode(DisplaySettingsDef, { backend: 'webgpu', reducedMotion: false, language: 'en' }));
    expect(api.settings.get('$display')).toEqual({ backend: 'webgpu', reducedMotion: false, language: 'en' });
  });

  it('an unreadable $display falls back to defaults with one warning and is left as stored until changed', () => {
    const bad = { backend: 'webgpu', reducedMotion: true }; // unversioned
    const { account, api, warnings } = setup({ $display: bad });
    expect(api.settings.get('$display')).toEqual({ backend: 'auto', reducedMotion: false, language: 'en' });
    expect(api.settings.get('$display')).toEqual({ backend: 'auto', reducedMotion: false, language: 'en' });
    expect(warnings).toHaveLength(1);
    expect(account.settings.$display).toBe(bad);
    api.settings.set('$display', { backend: 'webgl2', reducedMotion: false });
    expect(account.settings.$display).toEqual({ v: 2, data: { backend: 'webgl2', reducedMotion: false, language: 'en' } });
  });

  it('an unreadable $input keeps the default bindings with one warning and is left as stored until a rebind', () => {
    const bad = { v: 1, data: { up: [] } };
    const { account, host, api, warnings } = setup({ $input: bad });
    applySavedBindings(host);
    expect(host.input.bindings()).toEqual(DEFAULT_BINDINGS);
    expect(warnings).toHaveLength(1);
    expect(account.settings.$input).toBe(bad);
    api.settings.rebind('up', ['KeyI']);
    expect(decode(InputSettingsDef, account.settings.$input)).toEqual({ ...DEFAULT_BINDINGS, up: ['KeyI'] });
  });

  it('a $input from a newer version is not applied', () => {
    const { host, warnings } = setup({ $input: { v: 2, data: { up: ['KeyI'] } } });
    applySavedBindings(host);
    expect(host.input.bindings().up).toEqual(['ArrowUp', 'KeyW']);
    expect(warnings).toHaveLength(1);
  });
});

describe('StoredModDef (installed mod records, key mod.<id>)', () => {
  const manifest = { id: 'm', name: 'M', version: '1.0.0', sdk: '^0.1.0' };

  it('round-trips at version 1 (no migrations yet)', () => {
    expect(StoredModDef.version).toBe(1);
    expect(StoredModDef.migrate).toEqual({});
    const x = { manifest, bytes: new Uint8Array([80, 75, 5, 6]) };
    expect(decode(StoredModDef, encode(StoredModDef, x))).toEqual(x);
  });

  it('rejects a record with an invalid manifest or no bytes', () => {
    expect(() => decode(StoredModDef, { v: 1, data: { manifest: { ...manifest, id: 'Bad' }, bytes: new Uint8Array() } })).toThrow();
    expect(() => decode(StoredModDef, { v: 1, data: { manifest } })).toThrow();
  });
});
