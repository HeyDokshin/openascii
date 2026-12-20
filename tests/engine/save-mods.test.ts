// Saves across mod-set changes (Review Focus 3) and character-slot export/import.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGame, type Game } from '../../src/app/game';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';
import { prepareInstalled, type LoadedMod } from '../../src/engine/mods/loader';
import { openModStore } from '../../src/engine/mods/store';
import { SaveError } from '../../src/engine/save/codec';
import { ACCOUNT_KEY, loadAccount, openKV, saveAccount, type KV } from '../../src/engine/save/idb';
import {
  createSlot,
  exportSlot,
  importSlot,
  newAccount,
  reconcileAccount,
  type AccountSave,
} from '../../src/engine/save/schema';
import { z, type Id, type ModApi, type Versioned } from '../../src/sdk/index';
import { bootCore } from '../core/boot';
import { FIXTURES, importForTests } from '../fixtures/mods/index';

const DT = 1 / 60;
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 30));
let dbs = 0;
const freshKV = (): Promise<KV> => openKV(`task18-save-mods-${dbs++}`);

afterEach(() => vi.restoreAllMocks());

const WANDERER = 'core:wanderer' as Id;
const KNIGHT = 'x:knight' as Id;
const GUARD = 'x:knight/guard' as Id;
const VIGOR = 'core:wanderer/vigor' as Id;

type MedalsV1 = { medals: number };
type MedalsV2 = { medals: number; banner: string };
const X_SAVE_V1: Versioned<MedalsV1> = { version: 1, schema: z.object({ medals: z.number() }), migrate: {} };
const X_SAVE_V2: Versioned<MedalsV2> = {
  version: 2,
  schema: z.object({ medals: z.number(), banner: z.string() }),
  migrate: { 1: (o: MedalsV1) => ({ ...o, banner: 'plain' }) },
};

/** Mod "x": a knight class with its own tree (one node, `guard`) and a save section. */
function modX(version: string, def: Versioned<unknown>, seen: { value?: unknown } = {}): LoadedMod {
  return {
    manifest: { id: 'x', name: 'Knights', version, sdk: '^0.1.0', dependencies: { core: '*' } },
    builtIn: false,
    data: {
      'data/classes/knight.json': [
        {
          id: 'knight',
          name: 'Knight',
          glyph: 'K',
          baseStats: { 'core:max_hp': 120, 'core:move_speed': 1, 'core:damage': 9, 'core:attack_rate': 1, 'core:pickup_range': 2, 'core:xp_gain': 1, 'core:luck': 0 },
          startingWeapons: ['core:dart'],
          abilities: [],
          tree: 'x:knight',
        },
      ],
      'data/trees/knight.json': {
        id: 'knight',
        name: "Knight's oath",
        nodes: [{ id: 'guard', name: 'Guard', desc: '+5 max health.', cost: 5, requires: [], effects: [], pos: [0, 0] }],
      },
    },
    entry: (api: ModApi) => {
      let fresh = false;
      const section = api.save.define(def, () => {
        fresh = true;
        return { medals: 3 };
      });
      seen.value = section.get();
      if (fresh) section.set(section.get());
    },
  };
}

/** Two characters: Ada (wanderer, owns core's vigor) and Bo (x's knight, owns x's guard); x's class is unlocked. */
function accountWithX(): AccountSave {
  const a = newAccount();
  createSlot(a, 0, 'Ada', WANDERER);
  a.slots[0]!.treeNodes.push(VIGOR);
  createSlot(a, 1, 'Bo', KNIGHT);
  a.slots[1]!.treeNodes.push(GUARD);
  a.unlocks.push(WANDERER, KNIGHT);
  a.activeSlot = 0;
  return a;
}

interface Booted {
  game: Game;
  input: InputMap;
  press(action: string): void;
  text(): string;
}

function boot(kv: KV | null, account: AccountSave | SaveError, extra: LoadedMod[] = [], installed?: Awaited<ReturnType<typeof prepareInstalled>>): Booted {
  const input = new InputMap(DEFAULT_BINDINGS);
  const mods = installed ?? { mods: extra, withScript: new Set(extra.filter((m) => m.entry !== undefined).map((m) => m.manifest.id)) };
  const game = createGame({ input, kv, account, seed: 1, installed: mods });
  return {
    game,
    input,
    press(action) {
      const code = DEFAULT_BINDINGS[action]![0]!;
      input.keyDown(code);
      game.frame(DT);
      input.keyUp(code);
    },
    text() {
      game.frame(DT);
      const g = game.grid;
      const rows: string[] = [];
      for (let y = 0; y < g.rows; y++) rows.push(String.fromCodePoint(...g.glyph.subarray(y * g.cols, (y + 1) * g.cols)));
      return rows.join('\n');
    },
  };
}

const stored = async (kv: KV): Promise<{ v: number; data: AccountSave }> => (await kv.get(ACCOUNT_KEY)) as { v: number; data: AccountSave };

describe('reconcileAccount', () => {
  it('without mod x: x\'s node and unlock leave the live state (kept aside), Bo is unplayable, warnings name x', () => {
    const b = bootCore(1);
    const a = accountWithX();
    a.writtenWith = { core: '0.1.3', x: '1.0.0' };
    a.modData.x = { v: 1, data: { medals: 3 } };
    const r = reconcileAccount(a, b.host.mods, b.sim.registries);
    expect(a.slots[0]!.treeNodes).toEqual([VIGOR]);
    expect(a.slots[1]!.treeNodes).toEqual([]);
    expect(a.slots[1]!.parkedNodes).toEqual([GUARD]);
    expect(a.slots[1]!.classId).toBe(KNIGHT);
    expect(a.unlocks).toEqual([WANDERER]);
    expect(a.parkedUnlocks).toEqual([KNIGHT]);
    expect(a.modData.x).toEqual({ v: 1, data: { medals: 3 } });
    expect(r.unplayable).toEqual([1]);
    expect(r.missingMods).toEqual(['x']);
    expect(r.warnings.some((w) => w.includes('"x"') && w.includes('1.0.0'))).toBe(true);
    expect(r.warnings.some((w) => w.includes('Bo') && w.includes(KNIGHT))).toBe(true);
  });

  it('with mod x back: the kept-aside ids return and nothing is reported', () => {
    const b = bootCore(1, [modX('1.0.0', X_SAVE_V1 as Versioned<unknown>)]);
    const a = accountWithX();
    a.slots[1]!.treeNodes = [];
    a.slots[1]!.parkedNodes = [GUARD];
    a.unlocks = [WANDERER];
    a.parkedUnlocks = [KNIGHT];
    const r = reconcileAccount(a, b.host.mods, b.sim.registries);
    expect(a.slots[1]!.treeNodes).toEqual([GUARD]);
    expect(a.slots[1]!.parkedNodes).toEqual([]);
    expect(a.unlocks).toEqual([WANDERER, KNIGHT]);
    expect(a.parkedUnlocks).toEqual([]);
    expect(r).toEqual({ warnings: [], missingMods: [], unplayable: [] });
  });

  it('an id of a loaded mod that no longer exists is kept aside too, with a warning naming it', () => {
    const b = bootCore(1);
    const a = newAccount();
    a.unlocks.push('core:retired_thing' as Id);
    const r = reconcileAccount(a, b.host.mods, b.sim.registries);
    expect(a.unlocks).toEqual([]);
    expect(a.parkedUnlocks).toEqual(['core:retired_thing']);
    expect(r.missingMods).toEqual([]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain('core:retired_thing');
  });
});

describe('a save written with mod x, loaded without it, then with x again', () => {
  it('warns naming x, drops its ids from the live state, keeps modData.x byte-identical, and restores it all when x returns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const kv = await freshKV();

    // 1. Played with x 1.0.0: its save section is written by x itself.
    const first = boot(kv, accountWithX(), [modX('1.0.0', X_SAVE_V1 as Versioned<unknown>)]);
    first.game.sim.events.emit('host:save_requested', { by: 'tests' });
    await flush();
    const withX = await stored(kv);
    expect(withX.data.writtenWith).toEqual({ core: first.game.host.mods.find((m) => m.id === 'core')!.version, x: '1.0.0' });
    expect(withX.data.modData.x).toEqual({ v: 1, data: { medals: 3 } });
    const xBytes = JSON.stringify(withX.data.modData.x);

    // 2. Loaded without x.
    const account = await loadAccount(kv);
    const second = boot(kv, account);
    expect(warn.mock.calls.flat().join('\n')).toMatch(/"x" 1\.0\.0/);
    expect(second.game.noticeText()).toContain('x');
    expect(account.slots[1]!.treeNodes).toEqual([]);
    expect(account.slots[0]!.treeNodes).toEqual([VIGOR]);
    expect(account.unlocks).toEqual([WANDERER]);
    second.game.sim.events.emit('host:save_requested', { by: 'tests' });
    await flush();
    const without = await stored(kv);
    expect(JSON.stringify(without.data.modData.x)).toBe(xBytes);
    expect(Object.keys(without.data.writtenWith)).toEqual(['core']);
    expect(without.data.slots[1]!.parkedNodes).toEqual([GUARD]);

    // 3. x 2.0.0 is back: its section goes through its own migrate; its ids return.
    const seen: { value?: unknown } = {};
    const again = await loadAccount(kv);
    boot(kv, again, [modX('2.0.0', X_SAVE_V2 as Versioned<unknown>, seen)]);
    expect(seen.value).toEqual({ medals: 3, banner: 'plain' });
    expect(again.slots[1]!.treeNodes).toEqual([GUARD]);
    expect(again.slots[1]!.parkedNodes).toEqual([]);
    expect(again.unlocks).toEqual([WANDERER, KNIGHT]);
  });

  it('a character whose class is missing shows as unplayable and cannot start a run', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const account = accountWithX();
    account.activeSlot = 1;
    const b = boot(null, account);
    b.press('confirm'); // title → main menu
    expect(b.text()).toMatch(/> Characters/); // Play is disabled, so the marker skips it
    b.game.host.stack!.push('core:play' as Id); // and opening Play anyway starts nothing
    b.game.frame(DT);
    expect(b.game.screen()).toBe('core:main_menu');
    expect(b.game.stage()).toBe('');
    b.press('confirm');
    expect(b.game.screen()).toBe('core:characters');
    expect(b.text()).toMatch(/Cannot play: class not loaded/);
  });
});

describe('exportSlot / importSlot', () => {
  it('export → import round-trips a character into another slot; the export records writtenWith', () => {
    const a = accountWithX();
    a.writtenWith = { core: '0.1.3', x: '1.0.0' };
    a.slots[0]!.metaCurrency = 42;
    a.slots[0]!.stats.runs = 7;
    const text = exportSlot(a, 0);
    expect(JSON.parse(text)).toMatchObject({ v: 1, data: { writtenWith: { core: '0.1.3', x: '1.0.0' }, slot: { name: 'Ada' } } });
    const b = newAccount();
    importSlot(b, 3, text);
    expect(b.slots[3]).toEqual(a.slots[0]);
    expect(b.slots[3]).not.toBe(a.slots[0]);
    expect(b.activeSlot).toBeNull();
  });

  it('an empty slot cannot be exported', () => {
    expect(() => exportSlot(newAccount(), 2)).toThrow(/empty/);
  });

  it.each([
    ['not JSON', 'not json at all', 'malformed'],
    ['not an envelope', '[1,2,3]', 'malformed'],
    ['a newer version', JSON.stringify({ v: 99, data: {} }), 'future'],
    ['a bad slot', JSON.stringify({ v: 1, data: { slot: { name: 'A' }, writtenWith: {} } }), 'schema'],
    ['an over-long name', JSON.stringify({ v: 1, data: { writtenWith: {}, slot: { ...newSlot(), name: 'N'.repeat(500) } } }), 'schema'],
  ])('importing %s throws SaveError and leaves the target slot unchanged', (_what, text, code) => {
    const a = accountWithX();
    let err: unknown;
    try {
      importSlot(a, 4, text);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(SaveError);
    expect((err as SaveError).code).toBe(code);
    expect(a.slots[4]).toBeNull();
  });

  it('importing into an occupied slot throws and leaves it unchanged', () => {
    const a = accountWithX();
    const before = a.slots[1];
    expect(() => importSlot(a, 1, exportSlot(a, 0))).toThrow(/occupied/);
    expect(a.slots[1]).toBe(before);
  });
});

function newSlot() {
  const a = newAccount();
  createSlot(a, 0, 'Ada', WANDERER);
  return a.slots[0]!;
}

describe('Characters screen: export and import', () => {
  function setup(open: () => Promise<string | null>) {
    const b = bootCore(1, [], 'core:title' as Id);
    createSlot(b.account, 0, 'Ada', WANDERER);
    b.account.slots[0]!.metaCurrency = 12;
    const files: { name: string; text: string }[] = [];
    b.host.files = { save: (name, text) => void files.push({ name, text }), open };
    const saves: unknown[] = [];
    b.sim.events.on('host:save_requested', (p) => saves.push(p), 'tests');
    const notices: string[] = [];
    b.sim.events.on('host:notice', (p) => notices.push((p as { text: string }).text), 'tests');
    const go = (...actions: string[]): void => {
      for (const action of actions) {
        b.press(action);
        b.frame();
      }
    };
    go('confirm', 'down', 'confirm'); // title → menu → Characters
    expect(b.stack.top()).toBe('core:characters');
    return { b, files, saves, notices, go };
  }

  it('E exports the highlighted character as a file; I on an empty slot imports a file into it', async () => {
    let give: (text: string) => void = () => {};
    const { b, files, saves, notices, go } = setup(() => new Promise((resolve) => (give = resolve)));
    go('export');
    expect(files).toHaveLength(1);
    expect(files[0]!.name).toBe('openascii-ada.json');
    expect(JSON.parse(files[0]!.text).data.slot.name).toBe('Ada');
    go('right', 'import');
    give(files[0]!.text);
    await flush();
    b.frame();
    expect(b.account.slots[1]).toEqual(b.account.slots[0]);
    expect(saves.length).toBeGreaterThan(0);
    expect(notices.at(-1)).toMatch(/Imported Ada/);
    expect(b.screen().split('Ada').length - 1).toBe(2);
  });

  it('a file that is not an export is refused with a notice; the slot stays empty', async () => {
    const { b, saves, notices, go } = setup(async () => '{"hello": "world"}');
    go('right', 'import');
    await flush();
    b.frame();
    expect(b.account.slots[1]).toBeNull();
    expect(saves).toEqual([]);
    expect(notices.at(-1)).toMatch(/Could not import/);
  });

  it('I on an occupied slot does not ask for a file', () => {
    const open = vi.fn(async () => null);
    const { notices, go } = setup(open);
    go('import');
    expect(open).not.toHaveBeenCalled();
    expect(notices.at(-1)).toMatch(/empty slot/);
  });
});

describe('an unreadable account fails closed for installed mods', () => {
  it('prepareInstalled imports no script when there is no readable account', async () => {
    const store = openModStore(await freshKV());
    await store.put(FIXTURES['valid-script']());
    const imported = vi.fn(importForTests);
    const prepared = await prepareInstalled(store, null, imported);
    expect(imported).not.toHaveBeenCalled();
    expect(prepared.mods.map((m) => [m.manifest.id, m.entry])).toEqual([['valid_script', undefined]]);
  });

  it('starting fresh after an unreadable save disables every installed mod (none runs) and says so', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const kv = await freshKV();
    await kv.set(ACCOUNT_KEY, { v: 1, data: { nonsense: true } });
    const store = openModStore(kv);
    await store.put(FIXTURES['valid-script']());
    await store.put(FIXTURES['valid-data']());
    const installed = await prepareInstalled(store, null, importForTests);
    let err: unknown;
    try {
      await loadAccount(kv);
    } catch (e) {
      err = e;
    }
    const b = boot(kv, err as SaveError, [], installed);
    b.game.frame(DT);
    expect(b.game.screen()).toBe('app:save_error');
    b.press('confirm');
    await flush();
    b.game.frame(DT);
    expect(b.game.screen()).toBe('core:title');
    expect(b.game.host.mods.map((m) => m.id)).toEqual(['core']);
    expect(b.game.host.account.mods.disabled.sort()).toEqual(['valid_data', 'valid_script']);
    expect(b.game.noticeText()).toMatch(/disabled/);
    await flush();
    expect((await stored(kv)).data.mods.disabled.sort()).toEqual(['valid_data', 'valid_script']);
  });
});

describe('saveAccount', () => {
  it('writes writtenWith from the loaded mod list and leaves sections of mods not loaded untouched', async () => {
    const kv = await freshKV();
    const a = newAccount();
    a.writtenWith = { gone: '9.9.9' };
    a.modData.gone = { v: 3, data: { deep: [1, { two: 2 }] } };
    await saveAccount(kv, a, [{ id: 'core', version: '0.1.3' }]);
    const s = await stored(kv);
    expect(s.data.writtenWith).toEqual({ core: '0.1.3' });
    expect(s.data.modData.gone).toEqual({ v: 3, data: { deep: [1, { two: 2 }] } });
  });
});
