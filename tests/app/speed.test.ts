import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_TICKS_PER_FRAME, createGame, type Game } from '../../src/app/game';
import { MAX_CATCHUP_TICKS } from '../../src/engine/loop';
import { createSlot, newAccount } from '../../src/engine/save/schema';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';
import { SPEED_LIMITS, createModApi, type ModApi } from '../../src/sdk/index';

const DT = 1 / 60;

interface Probe {
  game: Game;
  input: InputMap;
  api: ModApi;
  /** Ticks on which the probe system saw `pressedTick('confirm')`. */
  seen: number[];
  tap(action: string): void;
}

/** The game booted to its title, with a probe system that records the ticks seeing a `confirm` press. */
function probe(): Probe {
  const input = new InputMap(DEFAULT_BINDINGS);
  const game = createGame({ input, kv: null, account: newAccount(), seed: 1 });
  const api = createModApi(game.sim, game.host, 'probe');
  const seen: number[] = [];
  api.systems.add('watch', 0, (w) => {
    if (w.input.pressedTick('confirm')) seen.push(w.tickCount);
  });
  return {
    game,
    input,
    api,
    seen,
    tap(action) {
      const code = DEFAULT_BINDINGS[action]![0]!;
      input.keyDown(code);
      input.keyUp(code);
    },
  };
}

afterEach(() => vi.restoreAllMocks());

describe('the app runs the simulation at the speed mods set (api.time)', () => {
  it('runs no tick at speed 0, and `speed` ticks per 1/60 s step otherwise', () => {
    const p = probe();
    for (let i = 0; i < 10; i++) p.game.frame(DT);
    expect(p.game.sim.tickCount).toBe(0);
    for (const speed of [1, 2, 3]) {
      p.api.time.setSpeed(speed);
      const before = p.game.sim.tickCount;
      for (let i = 0; i < 10; i++) p.game.frame(DT);
      expect(p.game.sim.tickCount - before).toBe(10 * speed);
    }
  });

  it('a press made in a frame that runs no tick lands on the next tick, exactly once', () => {
    const p = probe();
    p.api.time.setSpeed(1);
    // Find a 1/120 s frame that runs a tick: the next one then runs none.
    const t0 = p.game.sim.tickCount;
    for (let i = 0; i < 4 && p.game.sim.tickCount === t0; i++) p.game.frame(1 / 120);
    p.tap('confirm');
    const before = p.game.sim.tickCount;
    p.game.frame(1 / 120);
    expect(p.game.sim.tickCount).toBe(before);
    for (let i = 0; i < 6; i++) p.game.frame(1 / 120);
    expect(p.game.sim.tickCount).toBeGreaterThan(before);
    expect(p.seen).toEqual([before]);
  });

  it.each([
    ['three ticks of one step at 3×', 3, DT],
    ['three steps at 1×', 1, 3 * DT + 1e-6],
  ])('one press does not act twice when a frame runs %s', (_name, speed, dt) => {
    const p = probe();
    p.api.time.setSpeed(speed);
    p.tap('confirm');
    const before = p.game.sim.tickCount;
    p.game.frame(dt);
    expect(p.game.sim.tickCount).toBe(before + 3);
    expect(p.seen).toEqual([before]);
  });

  it('a press made while the simulation is stopped never reaches a later tick', () => {
    const p = probe();
    p.tap('confirm');
    p.game.frame(DT);
    p.api.time.setSpeed(1);
    for (let i = 0; i < 3; i++) p.game.frame(DT);
    expect(p.seen).toEqual([]);
  });

  it('a system that stops the simulation stops the rest of the frame at once', () => {
    const p = probe();
    p.api.systems.add('stopper', 1, (w) => {
      if (w.tickCount === 4) p.api.time.setSpeed(0);
    });
    p.api.time.setSpeed(3);
    for (let i = 0; i < 4; i++) p.game.frame(DT);
    expect(p.game.sim.tickCount).toBe(5);
  });

  it(`runs at most MAX_TICKS_PER_FRAME (${MAX_TICKS_PER_FRAME}) ticks in one long frame, and drops the backlog`, () => {
    const p = probe();
    expect(MAX_TICKS_PER_FRAME).toBeGreaterThanOrEqual(3 * MAX_CATCHUP_TICKS);
    expect(MAX_TICKS_PER_FRAME).toBeLessThan(SPEED_LIMITS.max * MAX_CATCHUP_TICKS + 1);
    p.api.time.setSpeed(SPEED_LIMITS.max);
    p.game.frame(10);
    expect(p.game.sim.tickCount).toBe(MAX_TICKS_PER_FRAME);
    p.game.frame(DT);
    expect(p.game.sim.tickCount).toBe(MAX_TICKS_PER_FRAME + SPEED_LIMITS.max);
  });

  it('a character in its hub runs no tick', () => {
    const account = newAccount();
    createSlot(account, 0, 'Ada', 'core:warden' as never);
    const input = new InputMap(DEFAULT_BINDINGS);
    const game = createGame({ input, kv: null, account, seed: 1 });
    const press = (a: string): void => {
      input.keyDown(DEFAULT_BINDINGS[a]![0]!);
      game.frame(DT);
      input.keyUp(DEFAULT_BINDINGS[a]![0]!);
    };
    press('confirm');
    press('confirm');
    expect(game.screen()).toBe('core:hub');
    for (let i = 0; i < 30; i++) game.frame(DT);
    expect(game.sim.tickCount).toBe(0);
  });
});

/** A game with Ada (a Warden) in her hub, the delve post opened: the delve is being walked at 1×. */
function delveGame(seed = 7): { game: Game; input: InputMap; tap(action: string): void; snapshots: Map<number, string>; phase(): string } {
  const account = newAccount();
  createSlot(account, 0, 'Ada', 'core:warden' as never);
  const input = new InputMap(DEFAULT_BINDINGS);
  const game = createGame({ input, kv: null, account, seed });
  const tap = (a: string): void => {
    input.keyDown(DEFAULT_BINDINGS[a]![0]!);
    input.keyUp(DEFAULT_BINDINGS[a]![0]!);
  };
  for (const a of ['confirm', 'confirm', 'confirm']) {
    tap(a);
    game.frame(DT);
  }
  expect(game.screen()).toBe('core:delve');
  // The delve's state at chosen ticks, recorded by a system that runs after core's.
  const api = createModApi(game.sim, game.host, 'probe');
  const delves = api.world.entities.defineQuery('core:delve');
  const units = api.world.entities.defineQuery('core:unit', 'core:pos');
  const snapshots = new Map<number, string>();
  api.systems.add('record', 1000, (w) => {
    if (w.tickCount % 50 !== 0) return;
    const d = delves.ids[0];
    const state = d === undefined ? null : w.entities.component('core:delve').get(d);
    const pos = units.ids.map((e) => w.entities.component<{ x: number }>('core:pos').get(e)!.x);
    snapshots.set(w.tickCount, JSON.stringify({ state, pos }));
  });
  const phase = (): string => {
    const d = delves.ids[0];
    return d === undefined ? '' : api.world.entities.component<{ phase: string }>('core:delve').get(d)!.phase;
  };
  return { game, input, tap, snapshots, phase };
}

describe('a delve at game speed', () => {
  it('runs the same at 1× and 3×: the same seed and choices give the same delve at the same tick', () => {
    const END = 60 * 90;
    const runs = [1, 3].map((speed) => {
      const r = delveGame();
      createModApi(r.game.sim, r.game.host, 'speedy').time.setSpeed(speed);
      let forks = 0;
      let stairs = 0;
      for (let frame = 0; frame < 2 * END && r.game.sim.tickCount < END; frame++) {
        if (r.game.screen() === 'core:fork') {
          // Alternate the first and second door at forks; descend at the stairs.
          if (r.phase() === 'stairs') stairs++;
          else if (forks++ % 2 === 1) r.tap('right');
          r.game.frame(DT);
          r.tap('confirm');
        }
        r.game.frame(DT);
      }
      return { ...r, forks, stairs };
    });
    const [one, three] = runs;
    for (const r of runs) {
      expect(r.game.sim.tickCount).toBeGreaterThanOrEqual(END);
      expect(r.forks).toBeGreaterThan(1);
      expect(r.stairs).toBeGreaterThan(0);
    }
    const ticks = [...one!.snapshots.keys()].filter((t) => t <= END);
    expect(ticks.length).toBeGreaterThan(END / 50 - 2);
    for (const t of ticks) expect(three!.snapshots.get(t), `tick ${t}`).toBe(one!.snapshots.get(t));
  });

  it('the speed key cycles 1× → 2× → 3× → 1×, once per press, also when one frame runs several ticks', () => {
    const r = delveGame();
    const api = createModApi(r.game.sim, r.game.host, 'look');
    expect(api.time.speed()).toBe(1);
    r.tap('speed');
    r.game.frame(3 * DT + 1e-6);
    expect(api.time.speed()).toBe(2);
    r.tap('speed');
    r.game.frame(DT);
    expect(api.time.speed()).toBe(3);
    r.tap('speed');
    r.game.frame(DT); // one step: three ticks, one press
    expect(api.time.speed()).toBe(1);
  });

  it('pause stops the ticks until it is closed', () => {
    const r = delveGame();
    r.game.frame(DT);
    r.tap('pause');
    r.game.frame(DT);
    expect(r.game.screen()).toBe('core:pause');
    const paused = r.game.sim.tickCount;
    for (let i = 0; i < 30; i++) r.game.frame(DT);
    expect(r.game.sim.tickCount).toBe(paused);
    r.tap('back');
    r.game.frame(DT);
    expect(r.game.screen()).toBe('core:delve');
    for (let i = 0; i < 5; i++) r.game.frame(DT);
    expect(r.game.sim.tickCount).toBeGreaterThan(paused);
    // Escape closed the pause screen; the same press did not open it again.
    expect(r.game.screen()).toBe('core:delve');
  });
});
