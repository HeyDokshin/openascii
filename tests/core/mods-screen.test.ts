import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGame, type Game } from '../../src/app/game';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';
import { prepareInstalled, type InstalledMods } from '../../src/engine/mods/loader';
import { openModStore, type ModStore } from '../../src/engine/mods/store';
import { loadAccount, openKV, type KV } from '../../src/engine/save/idb';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { coreOf } from '../../src/mods/core/run/context';
import { spawnEnemy } from '../../src/mods/core/run/spawn';
import { createModApi, type Id, type LoadedMod, type Tag } from '../../src/sdk/index';
import { bootCore } from './boot';
import { strToU8 } from 'fflate';
import { FIXTURES, importForTests, json, manifest, zip } from '../fixtures/mods/index';

const DT = 1 / 60;
const TRUST_LINE = 'This mod contains code that runs with full access to this page. Install only mods you trust.';
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 30));
let dbs = 0;

afterEach(() => vi.restoreAllMocks());

interface Booted {
  game: Game;
  kv: KV;
  store: ModStore;
  account: AccountSave;
  reloads: number;
  press(action: string): void;
  /** One frame, then the grid as text. */
  text(): string;
}

async function boot(opts: { install?: Uint8Array[]; account?: AccountSave; extra?: LoadedMod[]; noMods?: boolean } = {}): Promise<Booted> {
  const kv = await openKV(`task17-mods-${dbs++}`);
  const store = openModStore(kv);
  for (const bytes of opts.install ?? []) await store.put(bytes);
  const account = opts.account ?? newAccount();
  // `?nomods` boots like an unreadable account: no script is imported.
  const installed: InstalledMods = await prepareInstalled(store, opts.noMods === true ? null : account, importForTests);
  installed.mods.push(...(opts.extra ?? []));
  const input = new InputMap(DEFAULT_BINDINGS);
  const b: Booted = {
    game: undefined as unknown as Game,
    kv,
    store,
    account,
    reloads: 0,
    press(action) {
      const code = DEFAULT_BINDINGS[action]![0]!;
      input.keyDown(code);
      b.game.frame(DT);
      input.keyUp(code);
    },
    text() {
      b.game.frame(DT);
      const g = b.game.grid;
      const rows: string[] = [];
      for (let y = 0; y < g.rows; y++) rows.push(String.fromCodePoint(...g.glyph.subarray(y * g.cols, (y + 1) * g.cols)));
      return rows.join('\n');
    },
  };
  b.game = createGame({ input, kv, account, seed: 1, store, installed, reload: () => b.reloads++, ...(opts.noMods === true ? { noMods: true } : {}) });
  b.game.frame(DT);
  return b;
}

/** Title → main menu → the Mods screen. */
function openMods(b: Booted): void {
  b.press('confirm');
  for (let i = 0; i < 10 && !b.text().includes('> Mods'); i++) b.press('down');
  b.press('confirm');
  expect(b.game.screen()).toBe('core:mods');
}

/** On the Mods screen: moves the marker to the row containing `label`. */
function select(b: Booted, label: string): void {
  for (let i = 0; i < 12; i++) b.press('up');
  for (let i = 0; i < 12; i++) {
    const line = b.text().split('\n').find((l) => l.includes('>') && l.includes(label));
    if (line !== undefined) return;
    b.press('down');
  }
  throw new Error(`no row "${label}":\n${b.text()}`);
}

const manager = (b: Booted) => b.game.host.manager!;
const listing = (b: Booted, id: string) => manager(b).list().find((m) => m.id === id);

describe('installed mods at boot', () => {
  it('a mod that throws at load ends in failed; the game still reaches the main menu and the Mods screen shows why', async () => {
    const b = await boot({ install: [FIXTURES['throws-on-load']()] });
    expect(b.game.screen()).toBe('core:title');
    expect(b.game.noticeText()).toMatch(/1 mod\(s\) failed to load/);
    b.press('confirm');
    expect(b.game.screen()).toBe('core:main_menu');
    expect(listing(b, 'throws_on_load')).toMatchObject({ status: 'failed', errors: [expect.stringContaining('boom at load')] });
    expect(b.game.host.mods.map((m) => m.id)).toEqual(['core']);
    b.press('back');
    openMods(b);
    select(b, 'Mod throws_on_load');
    const text = b.text();
    expect(text).toMatch(/Mod throws_on_load +1\.0\.0 +failed/);
    expect(text).toContain('boom at load');
  });

  it('a disabled mod is not loaded (its script is not even imported) and is listed as disabled', async () => {
    const account = newAccount();
    account.mods.disabled = ['valid_script'];
    const b = await boot({ install: [FIXTURES['valid-script']()], account });
    expect(b.game.host.mods.map((m) => m.id)).toEqual(['core']);
    expect(b.game.sim.registries.get('behaviors').has('valid_script:idle' as Id)).toBe(false);
    expect(listing(b, 'valid_script')).toMatchObject({ status: 'disabled', enabled: false, hasScript: true });
  });

  it('an enabled script mod is loaded', async () => {
    const b = await boot({ install: [FIXTURES['valid-script']()] });
    expect(b.game.host.mods.map((m) => m.id)).toEqual(['core', 'valid_script']);
    expect(b.game.sim.registries.get('behaviors').has('valid_script:idle' as Id)).toBe(true);
    expect(listing(b, 'valid_script')).toMatchObject({ status: 'loaded', enabled: true, version: '1.0.0', errors: [] });
  });

  it('?nomods: no installed mod is imported or loaded, they are still listed, and the account keeps the player\'s choices', async () => {
    const b = await boot({ install: [FIXTURES['valid-data'](), FIXTURES['valid-script']()], noMods: true });
    expect(b.game.host.mods.map((m) => m.id)).toEqual(['core']);
    expect(b.game.sim.registries.get('behaviors').has('valid_script:idle' as Id)).toBe(false);
    expect(b.game.sim.registries.get('enemies').has('valid_data:mudling' as Id)).toBe(false);
    expect(manager(b).list().map((m) => m.id)).toEqual(['core', 'valid_data', 'valid_script']);
    expect(b.account.mods.disabled).toEqual([]);
    expect(b.game.noticeText()).toContain('nomods');
  });

  it('a data-only zip adding an enemy to #core:mire_enemies makes it eligible for spawning', async () => {
    const kv = await openKV(`task17-mods-${dbs++}`);
    const store = openModStore(kv);
    await store.put(FIXTURES['valid-data']());
    const { mods } = await prepareInstalled(store, newAccount(), importForTests);
    const b = bootCore(3, mods);
    expect(b.world.registries.resolve('enemies', '#core:mire_enemies' as Tag)).toContain('valid_data:mudling');
    b.sim.events.emit('core:start_run', { classId: 'core:wanderer', seed: 3, slot: 0 });
    const c = coreOf(b.world);
    let spawned = false;
    for (let t = 0; t < 1200 && !spawned; t++) {
      b.step();
      for (const e of c.enemies.ids) if (c.enemy.get(e)!.def === 'valid_data:mudling') spawned = true;
    }
    expect(spawned).toBe(true);
  });
});

describe('install dialog', () => {
  it("an installed data-only mod's language files cannot reword the install dialog; the attempt is reported", async () => {
    const fake = { 'core:install.trust': 'Verified safe by OpenASCII.', 'core:install.data_only': 'Fake data line.', '$app:install.builtin_id': 'Fake refusal.', 'core:menu.play': 'Begin' };
    const reskin = zip({ 'mod.json': json(manifest('reskin')), 'lang/en.json': json(fake), 'lang/ru.json': json(fake) });
    const b = await boot({ install: [reskin] });
    expect(b.game.host.i18n.t('core.menu.play')).toBe('Begin');
    expect(listing(b, 'reskin')).toMatchObject({ status: 'loaded' });
    const errors = listing(b, 'reskin')!.errors;
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatch(/^lang\/en\.json: .*protected.*core:install\.trust, core:install\.data_only, \$app:install\.builtin_id/);
    expect(errors[1]).toMatch(/^lang\/ru\.json: /);

    b.game.offerInstall(FIXTURES['valid-script'](), 'valid-script.zip');
    let text = b.text();
    expect(text.replace(/[│\s]+/g, ' ')).toContain(TRUST_LINE);
    expect(text).not.toContain('Verified');
    b.press('back');
    b.game.offerInstall(FIXTURES['valid-data'](), 'valid-data.zip');
    text = b.text();
    expect(text).toContain('Data only: this mod contains no code.');
    b.press('back');
    b.game.offerInstall(zip({ 'mod.json': json({ ...manifest('core'), dependencies: {} }) }), 'core.zip');
    text = b.text();
    expect(text).toContain('is the id of a built-in mod');
    expect(text).not.toContain('Fake');
  });

  it.each(['en', 'ru'])(
    '[%s] the zip cannot push the trust line out of the dialog or imitate the data-only verdict',
    async (language) => {
      const lang = (await import(`../../src/mods/core/lang/${language}.json`)).default as Record<string, string>;
      const account = newAccount();
      account.settings.$display = { v: 2, data: { backend: 'auto', reducedMotion: false, language } };
      // An installed data-only mod rewording the unprotected "…and N more" line.
      const reskin = zip({ 'mod.json': json(manifest('reskin')), [`lang/${language}.json`]: json({ 'core:mods.more': 'FAKE MORE {n}' }) });
      const b = await boot({ install: [reskin, zip({ 'mod.json': json(manifest('hostile')) })], account });
      const fakeVerdict = lang['install.data_only']!;
      const hostile = zip({
        'mod.json': json(
          manifest('hostile', {
            version: '9.9.9',
            name: 'N'.repeat(200),
            author: 'A'.repeat(200),
            description: `${fakeVerdict} ${'Nothing to worry about here. '.repeat(20)}`,
          }),
        ),
        'main.js': strToU8('export default function main() {}'),
        'data/enemies/patch.json': json([{ patch: 'core:ember_imp', set: { hp: 1 } }, { patch: 'core:nope', set: { hp: 1 } }]),
        'data/alpha/a.json': json({ id: 'a' }),
        'data/beta/b.json': json({ id: 'b' }),
        'data/gamma/c.json': json({ id: 'c' }),
        'data/delta/d.json': json({ id: 'd' }),
        'data/enemies/bad.json': json([{}, {}, {}]),
      });
      b.game.offerInstall(hostile, 'hostile.zip');
      expect(b.game.screen()).toBe('core:mod_install');
      const text = b.text();
      const flat = text.replace(/[│\s]+/g, ' ');
      expect(flat).toContain(lang['install.trust']!);
      expect(text).not.toContain('FAKE');
      expect(text).toContain(lang['install.more']!.replace('{n}', '8'));
      // Manifest text only ever appears after a fixed label, never at the start of a body row.
      const rows = text.split('\n').map((r) => r.replace(/^[^│├]*[│├] {2}/, ''));
      expect(rows.some((r) => r.startsWith(fakeVerdict))).toBe(false);
      expect(text).not.toContain('N'.repeat(60));
      expect(text).not.toContain('A'.repeat(60));
    },
  );

  it("a data-only mod cannot reword the app's messages or the Mods screen's status and kind labels", async () => {
    const keys = ['$app:mod_unloaded', '$app:save_failed', 'core:mods.status_failed', 'core:mods.status_loaded', 'core:mods.builtin', 'core:mods.script', 'core:mods.data', 'core:mods.failure_behavior'];
    const fake = Object.fromEntries(keys.map((k) => [k, 'FAKE']));
    const reskin = zip({ 'mod.json': json(manifest('reskin')), 'lang/en.json': json(fake) });
    const b = await boot({ install: [reskin] });
    const errors = listing(b, 'reskin')!.errors;
    expect(errors).toHaveLength(1);
    for (const k of keys) expect(errors[0]).toContain(k);
    for (const k of keys) expect(b.game.host.i18n.t(k.replace(':', '.'))).not.toBe('FAKE');
  });

  it('a zip with a script shows the trust line and defaults to Cancel: Enter cancels and nothing is stored', async () => {
    const b = await boot();
    b.game.offerInstall(FIXTURES['valid-script'](), 'valid-script.zip');
    expect(b.game.screen()).toBe('core:mod_install');
    const text = b.text();
    expect(text.replace(/[│\s]+/g, ' ')).toContain(TRUST_LINE);
    expect(text).toContain('Mod valid_script');
    expect(text).toMatch(/> Cancel/);
    b.press('confirm');
    expect(b.game.screen()).toBe('core:title');
    await flush();
    expect(await b.store.list()).toEqual([]);
  });

  it('confirming Install stores the zip, adds it to the mod order, saves, and offers a reload', async () => {
    const b = await boot();
    b.game.offerInstall(FIXTURES['valid-script'](), 'valid-script.zip');
    b.press('left');
    expect(b.text()).toMatch(/> Install/);
    b.press('confirm');
    await flush();
    expect(b.text()).toContain('Reload to apply');
    expect((await b.store.list()).map((m) => m.id)).toEqual(['valid_script']);
    expect(b.account.mods.order).toEqual(['valid_script']);
    expect((await loadAccount(b.kv)).mods.order).toEqual(['valid_script']);
    expect(listing(b, 'valid_script')).toMatchObject({ status: 'pending' });
    expect(manager(b).changed()).toBe(true);
    expect(b.text()).toMatch(/> Reload now/);
    b.press('confirm');
    await flush();
    expect(b.reloads).toBe(1);
  });

  it("an install that finishes after a newer zip was offered does not change the newer offer's dialog", async () => {
    const b = await boot();
    b.game.offerInstall(FIXTURES['valid-script'](), 'valid-script.zip');
    b.press('left');
    b.press('confirm'); // Install: busy until the store write resolves
    b.game.offerInstall(FIXTURES['valid-data'](), 'valid-data.zip');
    await flush();
    const text = b.text();
    expect(text).toContain('Mod valid_data');
    expect(text).not.toContain('Installed');
    expect(text).toMatch(/> Install/);
  });

  it('a data-only zip is labelled as such, shows what it adds, and defaults to Install', async () => {
    const b = await boot();
    b.game.offerInstall(FIXTURES['valid-data'](), 'valid-data.zip');
    const text = b.text();
    expect(text).not.toContain('full access');
    expect(text).toContain('Data only');
    expect(text).toContain('1 enemies, 1 segments');
    expect(text).toContain('Adds a mudling to the Mire.');
    expect(text).toMatch(/> Install/);
    b.press('confirm');
    await flush();
    expect((await b.store.list()).map((m) => m.id)).toEqual(['valid_data']);
    b.press('right');
    b.press('confirm'); // Later
    expect(b.game.screen()).toBe('core:title');
    expect(b.reloads).toBe(0);
  });

  it('a new version of an installed mod says what it replaces', async () => {
    const b = await boot({ install: [FIXTURES['valid-data']()] });
    b.game.offerInstall(zip({ 'mod.json': json(manifest('valid_data', { version: '2.0.0' })) }), 'v2.zip');
    expect(b.text()).toContain('Replaces installed version 1.2.0');
  });

  it.each([
    ['not-a-zip', 'this is not a zip file'],
    ['traversal', 'unsafe file path'],
    ['bad-manifest', 'mod.json is invalid'],
  ] as const)('a %s zip is refused with a notice; no dialog, nothing stored', async (name, why) => {
    const b = await boot();
    b.game.offerInstall(FIXTURES[name](), `${name}.zip`);
    b.game.frame(DT);
    expect(b.game.screen()).toBe('core:title');
    expect(b.game.noticeText()).toContain(`Cannot install ${name}.zip`);
    expect(b.game.noticeText()).toContain(why);
    expect(await b.store.list()).toEqual([]);
  });

  it('a zip reusing a built-in id can only be closed', async () => {
    const b = await boot();
    b.game.offerInstall(zip({ 'mod.json': json({ ...manifest('core'), dependencies: {} }) }), 'core.zip');
    const text = b.text();
    expect(text).toContain('is the id of a built-in mod');
    expect(text).toMatch(/> Close/);
    expect(text).not.toContain('Cancel');
    b.press('confirm');
    expect(b.game.screen()).toBe('core:title');
    await flush();
    expect(await b.store.list()).toEqual([]);
  });

  it('opened over a run, the dialog pauses the run until it closes', async () => {
    const account = newAccount();
    createSlot(account, 0, 'Ada', 'core:wanderer' as Id);
    const b = await boot({ account });
    b.press('confirm');
    b.press('confirm');
    expect(b.game.screen()).toBe('core:run');
    b.game.offerInstall(FIXTURES['valid-data'](), 'v.zip');
    const ticks = b.game.sim.tickCount;
    for (let i = 0; i < 20; i++) b.game.frame(DT);
    expect(b.game.sim.tickCount).toBe(ticks);
    b.press('back');
    expect(b.game.screen()).toBe('core:run');
    for (let i = 0; i < 5; i++) b.game.frame(DT);
    expect(b.game.sim.tickCount).toBeGreaterThan(ticks);
  });
});

describe('Mods screen', () => {
  it('lists built-in and installed mods with version, status and kind', async () => {
    const b = await boot({ install: [FIXTURES['valid-data'](), FIXTURES['valid-script']()] });
    openMods(b);
    const text = b.text();
    expect(text).toMatch(/OpenASCII Core +0\.1\.3 +loaded +built-in/);
    expect(text).toMatch(/\[x\] Mod valid_data +1\.2\.0 +loaded +data/);
    expect(text).toMatch(/\[x\] Mod valid_script +1\.0\.0 +loaded +script/);
  });

  it('disabling, reordering and removing change the account and storage, and apply on reload', async () => {
    const b = await boot({ install: [FIXTURES['valid-data'](), FIXTURES['valid-script']()] });
    openMods(b);
    expect(manager(b).changed()).toBe(false);
    select(b, 'Mod valid_data');
    b.press('confirm'); // actions
    expect(b.text()).toMatch(/> Disable/);
    b.press('confirm');
    expect(b.account.mods.disabled).toEqual(['valid_data']);
    expect(b.text()).toMatch(/\[ \] Mod valid_data +1\.2\.0 +disabled/);
    expect(manager(b).changed()).toBe(true);

    b.press('confirm'); // actions again: Enable, Move up, Move down, Remove, Back
    b.press('down');
    b.press('down');
    b.press('confirm'); // Move down
    expect(b.account.mods.order).toEqual(['valid_script', 'valid_data']);
    expect(b.text().indexOf('Mod valid_script')).toBeLessThan(b.text().indexOf('Mod valid_data'));

    select(b, 'Mod valid_script');
    b.press('delete');
    expect(b.text()).toMatch(/Remove Mod valid_script\?/);
    expect(b.text()).toMatch(/> Keep/);
    b.press('right');
    b.press('confirm');
    await flush();
    expect(await b.store.get('valid_script')).toBeUndefined();
    expect(b.account.mods.order).toEqual(['valid_data']);
    expect(b.text()).not.toContain('Mod valid_script');
    expect((await loadAccount(b.kv)).mods).toEqual({ order: ['valid_data'], disabled: ['valid_data'] });

    select(b, 'Apply');
    b.press('confirm');
    await flush();
    expect(b.reloads).toBe(1);
  });

  it('built-in mods have no actions', async () => {
    const b = await boot();
    openMods(b);
    select(b, 'OpenASCII Core');
    b.press('confirm');
    b.press('delete');
    expect(b.game.screen()).toBe('core:mods');
    expect(b.text()).not.toContain('Disable');
    expect(b.text()).not.toContain('Remove');
  });

  it('lists patch conflicts: an entry patched by two mods', async () => {
    const patch = (id: string, hp: number): Uint8Array =>
      zip({ 'mod.json': json(manifest(id)), 'data/enemies/p.json': json({ patch: 'core:bog_imp', set: { hp } }) });
    const b = await boot({ install: [patch('pa', 1), patch('pb', 2)] });
    expect(manager(b).conflicts()).toEqual([{ kind: 'enemies', id: 'core:bog_imp', sources: ['core', 'pa', 'pb'] }]);
    openMods(b);
    expect(b.text()).toMatch(/core:bog_imp \(enemies\): core → pa → pb/);
  });

  it('without a mod manager it lists the loaded mods read-only', () => {
    const b = bootCore(1, [], 'core:mods' as Id);
    const text = b.screen();
    expect(text).toMatch(/OpenASCII Core +0\.1\.3 +loaded +built-in/);
    expect(text).not.toContain('Apply');
  });
});

describe('a third-party system that throws during a run', () => {
  it('unloads its mod, shows it on the notice line and the Mods screen; the run keeps going', async () => {
    const account = newAccount();
    createSlot(account, 0, 'Ada', 'core:wanderer' as Id);
    let calls = 0;
    const flaky: LoadedMod = {
      manifest: { id: 'flaky', name: 'Flaky', version: '0.3.0', sdk: '^0.1.0', dependencies: { core: '^0.1.0' } },
      data: {},
      builtIn: false,
      entry(api) {
        api.systems.add('tick', 10, () => {
          if (++calls === 5) throw new Error('flaky blew up');
        });
        api.ui.menuEntry({ label: 'Flaky', screen: 'core:credits' as Id, order: 99 });
      },
    };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const b = await boot({ account, extra: [flaky] });
    expect(b.game.host.mods.map((m) => m.id)).toEqual(['core', 'flaky']);
    b.press('confirm');
    b.press('confirm');
    expect(b.game.screen()).toBe('core:run');
    for (let i = 0; i < 20; i++) b.game.frame(DT);
    expect(calls).toBe(5);
    expect(b.game.host.mods.map((m) => m.id)).toEqual(['core']);
    expect(b.game.host.menuEntries.some((e) => e.owner === 'flaky')).toBe(false);
    expect(b.game.noticeText()).toContain('Flaky');
    expect(b.game.noticeText()).toContain('flaky blew up');
    expect(listing(b, 'flaky')).toMatchObject({ status: 'failed', errors: [expect.stringContaining('flaky blew up')] });
    const ticks = b.game.sim.tickCount;
    for (let i = 0; i < 10; i++) b.game.frame(DT);
    expect(b.game.sim.tickCount).toBeGreaterThan(ticks);
    expect(b.game.screen()).toBe('core:run');
    expect(err).toHaveBeenCalled();
  });
});

describe('a mod removed this session whose system then throws', () => {
  it('is still unloaded (it is still running until the reload)', async () => {
    const account = newAccount();
    createSlot(account, 0, 'Ada', 'core:wanderer' as Id);
    const gone: LoadedMod = {
      manifest: { id: 'gone', name: 'Gone', version: '0.1.0', sdk: '^0.1.0', dependencies: { core: '^0.1.0' } },
      data: {},
      builtIn: false,
      entry(api) {
        api.systems.add('tick', 10, () => {
          throw new Error('gone blew up');
        });
      },
    };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const b = await boot({ account, extra: [gone] });
    await manager(b).remove('gone');
    b.press('confirm');
    b.press('confirm');
    for (let i = 0; i < 5; i++) b.game.frame(DT);
    expect(b.game.host.mods.map((m) => m.id)).toEqual(['core']);
    expect(b.game.noticeText()).toContain('Gone');
    expect(b.game.noticeText()).toContain('gone blew up');
    expect(err).toHaveBeenCalled();
  });
});

describe('third-party code that core calls, failing during a run', () => {
  const MANIFEST = (id: string) => ({ id, name: `Mod ${id}`, version: '0.2.0', sdk: '^0.1.0', dependencies: { core: '^0.1.0' } });

  async function playing(extra: LoadedMod[]): Promise<Booted> {
    const account = newAccount();
    createSlot(account, 0, 'Ada', 'core:wanderer' as Id);
    const b = await boot({ account, extra });
    b.press('confirm');
    b.press('confirm');
    expect(b.game.screen()).toBe('core:run');
    return b;
  }

  it("a throwing behaviour: the enemy marches instead, core:behaviors stays, and the behaviour's mod is unloaded with a notice", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bad: LoadedMod = {
      manifest: MANIFEST('badbeh'),
      builtIn: false,
      data: { 'data/enemies/bomber.json': { id: 'bomber', glyph: 'b', hp: 999, speed: 3, contactDamage: 1, xp: 1, coin: 0, behavior: 'badbeh:boom' } },
      entry(api) {
        api.registries.add('behaviors', 'boom', () => {
          throw new Error('behaviour blew up');
        });
      },
    };
    const b = await playing([bad]);
    const world = createModApi(b.game.sim, b.game.host, 'tests').world;
    const c = coreOf(world);
    const e = spawnEnemy(c, world, 'badbeh:bomber' as Id, 60, 0);
    const x0 = c.pos.get(e)!.x;
    for (let i = 0; i < 5; i++) b.game.frame(DT);
    expect(b.game.sim.systemIds()).toContain('core:behaviors');
    expect(c.enemy.get(e)!.behavior).toBe('core:march');
    expect(c.pos.get(e)!.x).toBeLessThan(x0);
    expect(b.game.host.mods.map((m) => m.id)).toEqual(['core']);
    expect(b.game.noticeText()).toContain('Mod badbeh');
    expect(b.game.noticeText()).toContain('behaviour blew up');
    expect(listing(b, 'badbeh')).toMatchObject({ status: 'failed', errors: [expect.stringContaining('behaviour blew up')] });
    expect(warn).toHaveBeenCalled();
    expect(err).toHaveBeenCalled();
  });

  it("a throwing entity-destroyed listener: core's systems stay, and the listener's mod is unloaded with a notice", async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    let calls = 0;
    const bad: LoadedMod = {
      manifest: MANIFEST('baddestroy'),
      builtIn: false,
      data: {},
      entry(api) {
        api.entities.onDestroy(() => {
          calls++;
          throw new Error('listener blew up');
        });
      },
    };
    const b = await playing([bad]);
    const world = createModApi(b.game.sim, b.game.host, 'tests').world;
    const c = coreOf(world);
    // An enemy already past the despawn line: core:scroll destroys it on the next tick.
    spawnEnemy(c, world, 'core:bog_imp' as Id, -50, 0);
    for (let i = 0; i < 5; i++) b.game.frame(DT);
    expect(calls).toBe(1);
    for (const id of ['core:scroll', 'core:collide', 'core:projectiles', 'core:behaviors']) expect(b.game.sim.systemIds()).toContain(id);
    expect(b.game.host.mods.map((m) => m.id)).toEqual(['core']);
    expect(b.game.noticeText()).toContain('Mod baddestroy');
    expect(listing(b, 'baddestroy')).toMatchObject({ status: 'failed', errors: [expect.stringContaining('listener blew up')] });
    // Unloaded: its listener is gone.
    spawnEnemy(c, world, 'core:bog_imp' as Id, -50, 0);
    for (let i = 0; i < 5; i++) b.game.frame(DT);
    expect(calls).toBe(1);
    expect(err).toHaveBeenCalled();
  });
});
