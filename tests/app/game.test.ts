import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOTICE_TIMES, NO_COUNTDOWNS, NoticeLine, createGame, saveQueue, type Game } from '../../src/app/game';
import { CoreConfigSchema } from '../../src/mods/core/config';
import { GridBuffer } from '../../src/engine/grid';
import { APP_STRINGS, type AppKey } from '../../src/app/strings';
import { SaveError, decode } from '../../src/engine/save/codec';
import { ACCOUNT_KEY, loadAccount, openKV, type KV } from '../../src/engine/save/idb';
import { AccountSaveDef, createSlot, newAccount } from '../../src/engine/save/schema';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';
import { MOD_FAILED_EVENT, createModApi, type Id, type LoadedMod, type ModApi } from '../../src/sdk/index';

const DT = 1 / 60;
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 30));
let dbs = 0;
const freshKV = (): Promise<KV> => openKV(`task16-game-${dbs++}`);

function boot(kv: KV | null, account = newAccount()): { game: Game; input: InputMap; press(action: string): void } {
  const input = new InputMap(DEFAULT_BINDINGS);
  const game = createGame({ input, kv, account, seed: 1 });
  return {
    game,
    input,
    press(action) {
      const code = DEFAULT_BINDINGS[action]![0]!;
      input.keyDown(code);
      game.frame(DT);
      input.keyUp(code);
    },
  };
}

const bottomRow = (g: Game): string => String.fromCodePoint(...g.grid.glyph.subarray((g.grid.rows - 1) * g.grid.cols));

afterEach(() => vi.restoreAllMocks());

describe('createGame', () => {
  it('boots to core:title; host:notice shows on the bottom grid row for a few seconds', () => {
    const { game } = boot(null);
    game.frame(DT);
    expect(game.screen()).toBe('core:title');
    game.sim.events.emit('host:notice', { by: 'x', text: 'Hello there' });
    // Without storage the boot's own notice is shown first; this one follows it.
    for (let i = 0; i < 60 * 10 && game.noticeText() !== 'Hello there'; i++) game.frame(DT);
    expect(bottomRow(game)).toContain('Hello there');
    expect(game.noticeText()).toBe('Hello there');
    for (let i = 0; i < 10; i++) game.frame(1);
    expect(game.noticeText()).toBe('');
    expect(bottomRow(game)).not.toContain('Hello there');
  });

  it('does not tick the simulation in the menus and the hub; presses do not wait for a later tick', () => {
    const account = newAccount();
    createSlot(account, 0, 'Ada', 'core:warden' as never);
    const { game, press, input } = boot(null, account);
    for (let i = 0; i < 30; i++) game.frame(DT);
    press('confirm'); // title → main menu
    press('confirm'); // Play
    expect(game.screen()).toBe('core:hub');
    for (let i = 0; i < 30; i++) game.frame(DT);
    expect(game.sim.tickCount).toBe(0);
    expect(input.pressedTick('confirm')).toBe(false);
  });

  it('saves on request; the slot persists', async () => {
    const kv = await freshKV();
    const { game, press, input } = boot(kv);
    press('confirm');
    press('down'); // Characters
    press('confirm');
    expect(game.screen()).toBe('core:characters');
    press('confirm');
    input.textInput('Ada\n');
    game.frame(DT);
    press('confirm');
    expect(game.screen()).toBe('core:hub');
    await flush();
    expect((await loadAccount(kv)).slots[0]).toMatchObject({ name: 'Ada', classId: 'core:warden' });
  });

  it("config overrides are what a mod reads and never reach storage", async () => {
    const kv = await freshKV();
    const account = newAccount();
    account.settings.core = { walkSpeed: 9 };
    const game = createGame({ input: new InputMap(DEFAULT_BINDINGS), kv, account, seed: 1, configOverrides: NO_COUNTDOWNS });
    const api = createModApi(game.sim, game.host, 'core');
    const config = api.config.define(CoreConfigSchema);
    expect(config().fork.seconds).toBe(0);
    expect(config().walkSpeed).toBe(9);
    // Settings shows (and writes back) the player's own values.
    expect((api.settings.get('core') as { fork: { seconds: number } }).fork.seconds).toBe(3);
    game.sim.events.emit('host:save_requested', {});
    await flush();
    expect((await loadAccount(kv)).settings.core).toEqual({ walkSpeed: 9 });
    // They hold over what is stored later, too.
    api.settings.set('core', { walkSpeed: 7, fork: { seconds: 5 } });
    expect([config().walkSpeed, config().fork.seconds]).toEqual([7, 0]);
  });

  it("an override of one value of a group keeps the group's other stored values", async () => {
    const account = newAccount();
    account.settings.core = { death: { retrySeconds: 9, lossShare: 0.3 } };
    const game = createGame({ input: new InputMap(DEFAULT_BINDINGS), kv: null, account, seed: 1, configOverrides: NO_COUNTDOWNS });
    const config = createModApi(game.sim, game.host, 'core').config.define(CoreConfigSchema);
    expect(config().death).toEqual({ retrySeconds: 0, lossShare: 0.3 });
  });

  it('applies saved key bindings at boot', () => {
    const account = newAccount();
    account.settings.$input = { v: 1, data: { confirm: ['KeyQ'] } };
    const { game, input } = boot(null, account);
    input.keyDown('KeyQ');
    game.frame(DT);
    expect(game.screen()).toBe('core:main_menu');
  });

  it('an unreadable save shows the save-error screen and leaves the stored value alone until Start fresh, which backs it up', async () => {
    const kv = await freshKV();
    const raw = { v: 1, data: { slots: 'garbage' } };
    await kv.set(ACCOUNT_KEY, raw);
    let err: unknown;
    try {
      await loadAccount(kv);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(SaveError);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const input = new InputMap(DEFAULT_BINDINGS);
    const game = createGame({ input, kv, account: err as SaveError, seed: 1 });
    expect(logged).toHaveBeenCalledWith('[app] the stored account could not be read:', err);
    game.frame(DT);
    expect(game.screen()).toBe('app:save_error');
    const text = String.fromCodePoint(...game.grid.glyph);
    expect(text).toContain('could not be read');
    expect(text).toContain('Start fresh (keeps a backup under key account.corrupt.<timestamp>)');
    for (let i = 0; i < 5; i++) game.frame(DT);
    expect(await kv.get(ACCOUNT_KEY)).toEqual(raw);
    input.keyDown('Enter');
    game.frame(DT);
    input.keyUp('Enter');
    await flush();
    game.frame(DT);
    const backups = await kv.keys('account.corrupt.');
    expect(backups).toHaveLength(1);
    expect(await kv.get(backups[0]!)).toEqual(raw);
    expect(decode(AccountSaveDef, await kv.get(ACCOUNT_KEY))).toEqual(newAccount());
    expect(game.screen()).toBe('core:title');
  });
});

describe('the window\'s orientation', () => {
  it('setPortrait sends host:orientation only when the orientation changes', () => {
    const { game } = boot(null);
    const seen: unknown[] = [];
    game.sim.events.on('host:orientation', (p) => seen.push(p), 'tests');
    game.setPortrait(false);
    expect(seen).toEqual([]);
    game.setPortrait(true);
    game.setPortrait(true);
    expect(seen).toEqual([{ portrait: true }]);
    game.setPortrait(false);
    expect(seen).toEqual([{ portrait: true }, { portrait: false }]);
  });

  it('the portrait notice is in the player\'s language', () => {
    expect(boot(null).game.text('portrait')).toBe('Turn your device to play');
    const account = newAccount();
    account.settings.$display = { v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } };
    expect(boot(null, account).game.text('portrait')).toBe('Поверните устройство, чтобы играть');
  });
});

describe('the app\'s text', () => {
  it('is English by default and follows the stored language (notices and core\'s screens)', () => {
    const en = boot(null);
    en.game.frame(DT);
    expect(en.game.noticeText()).toBe('Storage is unavailable: progress will not be saved.');
    const account = newAccount();
    account.settings.$display = { v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } };
    const ru = boot(null, account);
    ru.game.frame(DT);
    expect(ru.game.noticeText()).toBe('Хранилище недоступно: прогресс не сохранится.');
    expect(ru.game.text('mods_failed', { n: 2 })).toBe('Модов с ошибкой загрузки: 2; см. «Моды».');
    const rows = String.fromCodePoint(...ru.game.grid.glyph);
    expect(rows).toContain('Нажмите Enter');
  });

  it('every app string has a Russian translation with the same placeholders', () => {
    const { game } = boot(null);
    const ph = (s: string): string => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
    for (const key of Object.keys(APP_STRINGS.en!) as AppKey[]) {
      expect(APP_STRINGS.ru![key], key).toBeTypeOf('string');
      expect(ph(APP_STRINGS.ru![key]), key).toBe(ph(APP_STRINGS.en![key]));
    }
    expect(game.text('the_game')).toBe('the game');
  });
});

describe('a screen that keeps throwing', () => {
  const boom = { update() { throw new Error('boom'); }, draw() {} };

  it('does not stop the loop: the error is shown, and after a few failing frames the screen is removed', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { game, press } = boot(null);
    game.frame(DT);
    press('confirm');
    expect(game.screen()).toBe('core:main_menu');
    game.host.screens.add('tests:boom' as Id, { id: 'tests:boom' as Id, ...boom }, 'tests');
    game.host.stack!.push('tests:boom' as Id);
    expect(() => game.frame(DT)).not.toThrow();
    expect(game.noticeLog().at(-1)).toContain('boom');
    for (let i = 0; i < 5; i++) game.frame(DT);
    expect(game.screen()).toBe('core:main_menu');
    expect(errors).toHaveBeenCalled();
    press('down');
    press('confirm');
    expect(game.screen()).toBe('core:characters');
  });

  it('a press made while it throws does not reach the simulation later', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { game, input } = boot(null);
    game.frame(DT);
    game.host.screens.add('tests:boom' as Id, { id: 'tests:boom' as Id, ...boom }, 'tests');
    game.host.stack!.push('tests:boom' as Id);
    const code = DEFAULT_BINDINGS.confirm![0]!;
    input.keyDown(code);
    game.frame(DT);
    input.keyUp(code);
    expect(input.pressedTick('confirm')).toBe(false);
  });

  it('when it is the last screen, it is replaced by the main menu', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { game } = boot(null);
    game.host.screens.add('tests:boom' as Id, { id: 'tests:boom' as Id, ...boom }, 'tests');
    game.host.stack!.replace('tests:boom' as Id);
    for (let i = 0; i < 6; i++) game.frame(DT);
    expect(game.screen()).toBe('core:main_menu');
  });
});

describe('mod code failing at tick time', () => {
  const victim = (entry: (api: ModApi) => void): LoadedMod => ({
    manifest: { id: 'victim', name: 'Victim', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
    data: {},
    builtIn: false,
    entry,
  });
  const withMod = (mod: LoadedMod): Game =>
    createGame({ input: new InputMap(DEFAULT_BINDINGS), kv: null, account: newAccount(), seed: 1, installed: { mods: [mod], withScript: new Set(['victim']) } });

  it('host:mod_failed naming a running third-party mod unloads it, with a notice', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let heard = 0;
    const game = withMod(victim((api) => api.events.on('victim:ping', () => heard++)));
    expect(game.host.mods.map((m) => m.id)).toContain('victim');
    game.sim.events.emit(MOD_FAILED_EVENT, { mod: 'victim', reason: 'its behaviour threw' });
    expect(game.host.mods.map((m) => m.id)).not.toContain('victim');
    game.sim.events.emit('victim:ping');
    expect(heard).toBe(0);
    expect(game.noticeLog().at(-1)).toContain('Victim');
    expect(game.noticeLog().at(-1)).toContain('its behaviour threw');
  });

  it("a built-in mod's system that throws is kept and runs again; its failure is shown once", () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const game = boot(null).game;
    let runs = 0;
    game.sim.addSystem({ id: 'core:flaky' as Id, order: 1, owner: 'core', tick: () => {
      runs++;
      throw new Error('again');
    } });
    for (let i = 0; i < 3; i++) game.sim.tick();
    expect(runs).toBe(3);
    expect(game.sim.systemIds()).toContain('core:flaky');
    expect(game.noticeLog().filter((n) => n.includes('again'))).toHaveLength(1);
    expect(errors).toHaveBeenCalledTimes(1);
  });

  it("a third-party mod's event listener that throws unloads its mod once: it is not called again, nor logged on every emit", () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let calls = 0;
    const game = withMod(victim((api) => api.events.on('victim:pulse', () => {
      calls++;
      throw new Error('bad pulse');
    })));
    for (let i = 0; i < 5; i++) game.sim.events.emit('victim:pulse');
    expect(calls).toBe(1);
    expect(game.host.mods.map((m) => m.id)).not.toContain('victim');
    expect(game.noticeLog().filter((n) => n.includes('bad pulse'))).toHaveLength(1);
    expect(errors.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("a built-in listener that throws is kept and shown once, however often it throws", () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const game = boot(null).game;
    let calls = 0;
    game.sim.events.on('core:pulse', () => {
      calls++;
      throw new Error('core pulse');
    }, 'core');
    for (let i = 0; i < 5; i++) game.sim.events.emit('core:pulse');
    expect(calls).toBe(5);
    expect(game.noticeLog().filter((n) => n.includes('core pulse'))).toHaveLength(1);
  });

  it("a third-party mod's system that throws is removed and its mod unloaded", () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const game = withMod(victim((api) => api.systems.add('boom', 1, () => {
      throw new Error('kaboom');
    })));
    game.sim.tick();
    game.sim.tick();
    expect(game.sim.systemIds()).not.toContain('victim:boom');
    expect(game.host.mods.map((m) => m.id)).not.toContain('victim');
  });
});

describe('saveQueue', () => {
  it('keeps at most one write in flight and coalesces requests made meanwhile into one more', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let writes = 0;
    const kv: KV = {
      get: async () => undefined,
      async set() {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        writes++;
        inFlight--;
      },
      del: async () => {},
      keys: async () => [],
    };
    const request = saveQueue(kv, newAccount(), [], () => {});
    for (let i = 0; i < 5; i++) request();
    await flush();
    expect(maxInFlight).toBe(1);
    expect(writes).toBe(2);
  });

  it('idle() resolves once every requested write, including a coalesced one, is done', async () => {
    let writes = 0;
    const kv: KV = {
      get: async () => undefined,
      async set() {
        await new Promise((r) => setTimeout(r, 5));
        writes++;
      },
      del: async () => {},
      keys: async () => [],
    };
    const request = saveQueue(kv, newAccount(), [], () => {});
    await request.idle();
    request();
    request();
    await request.idle();
    expect(writes).toBe(2);
  });

  it('reports a failed write and keeps working', async () => {
    const errors: unknown[] = [];
    let fail = true;
    const kv: KV = {
      get: async () => undefined,
      async set() {
        if (fail) throw new Error('quota');
      },
      del: async () => {},
      keys: async () => [],
    };
    const request = saveQueue(kv, newAccount(), [], (e) => errors.push(e));
    request();
    await flush();
    fail = false;
    request();
    await flush();
    expect(errors).toHaveLength(1);
  });
});

describe('NoticeLine', () => {
  it('logs every notice shown, oldest first, keeping the latest 50', () => {
    const line = new NoticeLine();
    line.show('one');
    line.show('two');
    expect(line.log).toEqual(['one', 'two']);
    for (let i = 0; i < 60; i++) line.show(`n${i}`);
    expect(line.log).toHaveLength(50);
    expect(line.log[49]).toBe('n59');
  });

  it('queues notices: each is shown in turn, shorter while others wait; the last one stays its full time', () => {
    const line = new NoticeLine();
    const g = new GridBuffer();
    line.show('one');
    line.show('two');
    line.show('three');
    line.show('two'); // already waiting: not queued twice
    const seen: string[] = [];
    let frames = 0;
    for (; frames < 60 * 20 && line.current() !== ''; frames++) {
      line.draw(g, DT);
      if (seen.at(-1) !== line.current()) seen.push(line.current());
    }
    expect(seen).toEqual(['one', 'two', 'three', '']);
    expect(frames * DT).toBeGreaterThan(2 * NOTICE_TIMES.queued + NOTICE_TIMES.alone - 0.1);
    expect(frames * DT).toBeLessThan(3 * NOTICE_TIMES.alone);
  });

  it('a notice longer than the row ends in an ellipsis in the last cell', () => {
    const line = new NoticeLine();
    const g = new GridBuffer();
    line.show('x'.repeat(200));
    line.draw(g, DT);
    expect(String.fromCodePoint(g.glyph[g.rows * g.cols - 1]!)).toBe('…');
  });
});
