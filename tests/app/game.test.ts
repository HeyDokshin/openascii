import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGame, saveQueue, type Game } from '../../src/app/game';
import { SaveError, decode } from '../../src/engine/save/codec';
import { ACCOUNT_KEY, loadAccount, openKV, type KV } from '../../src/engine/save/idb';
import { AccountSaveDef, createSlot, newAccount } from '../../src/engine/save/schema';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';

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
    account.settings.$input = { confirm: ['KeyQ'] };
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
    const request = saveQueue(kv, newAccount(), () => {});
    for (let i = 0; i < 5; i++) request();
    await flush();
    expect(maxInFlight).toBe(1);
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
    const request = saveQueue(kv, newAccount(), (e) => errors.push(e));
    request();
    await flush();
    fail = false;
    request();
    await flush();
    expect(errors).toHaveLength(1);
  });
});
