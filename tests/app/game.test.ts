import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGame, saveQueue, type Game } from '../../src/app/game';
import { APP_STRINGS, type AppKey } from '../../src/app/strings';
import { SaveError, decode } from '../../src/engine/save/codec';
import { ACCOUNT_KEY, loadAccount, openKV, type KV } from '../../src/engine/save/idb';
import { AccountSaveDef, createSlot, newAccount } from '../../src/engine/save/schema';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';
import { createModApi, type Id } from '../../src/sdk/index';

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
    game.frame(DT);
    expect(bottomRow(game)).toContain('Hello there');
    expect(game.noticeText()).toBe('Hello there');
    for (let i = 0; i < 10; i++) game.frame(1);
    expect(game.noticeText()).toBe('');
    expect(bottomRow(game)).not.toContain('Hello there');
  });

  it('only ticks the simulation while a run is being played', () => {
    const account = newAccount();
    createSlot(account, 0, 'Ada', 'core:wanderer' as never);
    const { game, press } = boot(null, account);
    for (let i = 0; i < 30; i++) game.frame(DT);
    expect(game.sim.tickCount).toBe(0);
    press('confirm'); // title → main menu
    press('confirm'); // Play
    expect(game.screen()).toBe('core:run');
    const before = game.sim.tickCount;
    for (let i = 0; i < 30; i++) game.frame(DT);
    expect(game.sim.tickCount).toBeGreaterThan(before);
    press('pause');
    const paused = game.sim.tickCount;
    for (let i = 0; i < 30; i++) game.frame(DT);
    expect(game.screen()).toBe('core:pause');
    expect(game.sim.tickCount).toBe(paused);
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
    await flush();
    expect((await loadAccount(kv)).slots[0]).toMatchObject({ name: 'Ada', classId: 'core:wanderer' });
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

/** Boots with a character and starts a run on `core:run`. */
function bootRun(): ReturnType<typeof boot> & { lane(): number; tap(action: string): void } {
  const account = newAccount();
  createSlot(account, 0, 'Ada', 'core:wanderer' as never);
  const b = boot(null, account);
  b.press('confirm'); // title → main menu
  b.press('confirm'); // Play
  expect(b.game.screen()).toBe('core:run');
  const world = createModApi(b.game.sim, b.game.host, 'tests').world;
  const heroes = world.entities.defineQuery('hero');
  const pos = world.entities.component<{ lane: number }>('pos');
  return {
    ...b,
    lane: () => pos.get(heroes.ids[0]!)!.lane,
    tap(action) {
      const code = DEFAULT_BINDINGS[action]![0]!;
      b.input.keyDown(code);
      b.input.keyUp(code);
    },
  };
}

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

describe('input reaches the simulation', () => {
  it('at 120 Hz a press made before a frame that runs no tick still moves the hero exactly one lane', () => {
    const r = bootRun();
    const t0 = r.game.sim.tickCount;
    // Find a frame that runs a tick: the next 1/120 s frame then runs none.
    for (let i = 0; i < 4 && r.game.sim.tickCount === t0; i++) r.game.frame(1 / 120);
    expect(r.game.sim.tickCount).toBeGreaterThan(t0);
    const lane = r.lane();
    const dir = lane > 0 ? 'up' : 'down';
    r.tap(dir);
    const before = r.game.sim.tickCount;
    r.game.frame(1 / 120);
    expect(r.game.sim.tickCount).toBe(before); // the press's frame ran no tick
    for (let i = 0; i < 6; i++) r.game.frame(1 / 120);
    expect(r.game.sim.tickCount).toBeGreaterThan(before);
    expect(r.lane()).toBe(lane + (dir === 'up' ? -1 : 1));
  });

  it('a single press does not move two lanes when one frame runs two ticks', () => {
    const r = bootRun();
    const lane = r.lane();
    const dir = lane > 0 ? 'up' : 'down';
    r.tap(dir);
    const before = r.game.sim.tickCount;
    r.game.frame(2 / 60 + 1e-6);
    expect(r.game.sim.tickCount).toBe(before + 2);
    expect(r.lane()).toBe(lane + (dir === 'up' ? -1 : 1));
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
    expect(game.noticeText()).toContain('boom');
    for (let i = 0; i < 5; i++) game.frame(DT);
    expect(game.screen()).toBe('core:main_menu');
    expect(errors).toHaveBeenCalled();
    press('down');
    press('confirm');
    expect(game.screen()).toBe('core:characters');
  });

  it('a press made while it throws (no run being played) does not reach the simulation later', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { game, input } = boot(null);
    game.frame(DT);
    game.host.screens.add('tests:boom' as Id, { id: 'tests:boom' as Id, ...boom }, 'tests');
    game.host.stack!.push('tests:boom' as Id);
    const code = DEFAULT_BINDINGS.dash![0]!;
    input.keyDown(code);
    game.frame(DT);
    input.keyUp(code);
    expect(input.pressedTick('dash')).toBe(false);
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
