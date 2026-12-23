import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_TICKS_PER_FRAME, createGame, type Game } from '../../src/app/game';
import { MAX_CATCHUP_TICKS } from '../../src/engine/loop';
import { createSlot, newAccount } from '../../src/engine/save/schema';
import { encode } from '../../src/engine/save/codec';
import { HeroSaveDef, newHero } from '../../src/mods/core/game/hero';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';
import { SPEED_LIMITS, createModApi, type ModApi } from '../../src/sdk/index';
import { delveContext } from '../../src/mods/core/delve/context';
import { equipped, keysOnly } from '../core/boot';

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

  it('`turbo` (the debug `?turbo=N` for automated checks) runs N times as many 1/60 s steps a frame, the same ticks in the same order', () => {
    const plain = probe();
    const input = new InputMap(DEFAULT_BINDINGS);
    const fast = createGame({ input, kv: null, account: newAccount(), seed: 1, turbo: 4 });
    const fastApi = createModApi(fast.sim, fast.host, 'probe');
    plain.api.time.setSpeed(3);
    fastApi.time.setSpeed(3);
    for (let i = 0; i < 10; i++) fast.frame(DT);
    expect(fast.sim.tickCount).toBe(10 * 3 * 4);
    for (let i = 0; i < 40; i++) plain.game.frame(DT);
    expect(plain.game.sim.tickCount).toBe(10 * 3 * 4);
    // A stalled frame still runs at most MAX_TICKS_PER_FRAME ticks a step it catches up, times the turbo.
    const before = fast.sim.tickCount;
    fast.frame(10);
    expect(fast.sim.tickCount - before).toBeLessThanOrEqual(MAX_TICKS_PER_FRAME * 4);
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

interface DelveGame {
  game: Game;
  input: InputMap;
  tap(action: string): void;
  snapshots: Map<number, string>;
  phase(): string;
  /** `core:hit`, `core:killed`, `core:hero_died`, `core:delve_end`, `core:skill_cast`, `core:potion`, `core:loot_dropped`, `core:loot_picked` and `core:level_up`, with the tick each came on. */
  log: string[];
  /** Takes the hero's life down to `share` of its maximum. */
  hurt(share: number): void;
  /** The option the choice screen's cursor is on. */
  cursor(): number;
}

/**
 * A game with Ada (a Warden) in her hub, gone down through the Portal: the delve is being walked at 1×. `life`: the hero's
 * life is set to it at the start of every tick (a huge one keeps it alive through every fight), or once on the first
 * tick with `once`.
 */
function delveGame(seed = 7, life?: { value: number; once?: boolean }, byKeys = false): DelveGame {
  const account = newAccount();
  createSlot(account, 0, 'Ada', 'core:warden' as never);
  // A hero who has bought everything; with `byKeys`, no skill and no potion uses itself.
  account.slots[0]!.hero = encode(HeroSaveDef, byKeys ? keysOnly(newHero()) : equipped(newHero()));
  const input = new InputMap(DEFAULT_BINDINGS);
  const game = createGame({ input, kv: null, account, seed });
  const tap = (a: string): void => {
    input.keyDown(DEFAULT_BINDINGS[a]![0]!);
    input.keyUp(DEFAULT_BINDINGS[a]![0]!);
  };
  // Title → menu → the hub (its cursor at the Portal) → the Portal → down.
  for (const a of ['confirm', 'confirm', 'confirm', 'confirm']) {
    tap(a);
    game.frame(DT);
  }
  expect(game.screen()).toBe('core:delve');
  // The delve's state at chosen ticks, recorded by a system that runs after core's.
  const api = createModApi(game.sim, game.host, 'probe');
  const delves = api.world.entities.defineQuery('core:delve');
  const units = api.world.entities.defineQuery('core:unit', 'core:pos');
  const fighters = api.world.entities.defineQuery('core:fighter', 'core:unit');
  const fighter = (e: number) => api.world.entities.component<{ life: number; maxLife: number; windup: number; cooldown: number }>('core:fighter').get(e)!;
  const team = (e: number) => api.world.entities.component<{ team: number }>('core:unit').get(e)!.team;
  if (life !== undefined) {
    let done = false;
    api.systems.add('life', 11, () => {
      if (done) return;
      for (const e of fighters.ids) if (team(e) === 0) fighter(e).life = life.value;
      done = life.once === true;
    });
  }
  const snapshots = new Map<number, string>();
  api.systems.add('record', 1000, (w) => {
    if (w.tickCount % 50 !== 0) return;
    const d = delves.ids[0];
    const state = d === undefined ? null : w.entities.component('core:delve').get(d);
    const pos = units.ids.map((e) => w.entities.component<{ x: number }>('core:pos').get(e)!.x);
    const fights = fighters.ids.map((e) => {
      const f = fighter(e);
      return [f.life, f.windup, f.cooldown];
    });
    snapshots.set(w.tickCount, JSON.stringify({ state, pos, fights }));
  });
  const log: string[] = [];
  for (const type of ['core:hit', 'core:killed', 'core:hero_died', 'core:delve_end', 'core:skill_cast', 'core:potion', 'core:loot_dropped', 'core:loot_picked', 'core:level_up']) api.events.on(type, (p) => log.push(`${game.sim.tickCount} ${type} ${JSON.stringify(p)}`));
  const phase = (): string => {
    const d = delves.ids[0];
    return d === undefined ? '' : api.world.entities.component<{ phase: string }>('core:delve').get(d)!.phase;
  };
  const hurt = (share: number): void => {
    for (const e of fighters.ids) if (team(e) === 0) fighter(e).life = Math.max(1, fighter(e).maxLife * share);
  };
  const cursor = (): number => delveContext({ api }).choiceCursor;
  return { game, input, tap, snapshots, phase, log, hurt, cursor };
}

/** More options than any choice screen lists. */
const MAX_OPTIONS = 8;

/** Plays `r` frame by frame until tick `end` (or the hub), alternating doors at forks and descending at the stairs. */
function play(r: DelveGame, end: number, before?: (tick: number) => void): { forks: number; stairs: number } {
  let forks = 0;
  let stairs = 0;
  for (let frame = 0; frame < 2 * end && r.game.sim.tickCount < end && r.game.screen() !== 'core:summary'; frame++) {
    if (r.game.screen() === 'core:delve') before?.(r.game.sim.tickCount);
    if (r.game.screen() === 'core:fork') {
      if (r.phase() === 'stairs') stairs++;
      else if (r.phase() === 'fork') {
        // Door 0, door 1, door 0, …: the cursor starts on the best door.
        const door = forks++ % 2;
        for (let i = 0; i < MAX_OPTIONS && r.cursor() !== door; i++) {
          r.tap('right');
          r.game.frame(DT);
        }
      } else if (forks++ % 2 === 1) r.tap('right');
      r.game.frame(DT);
      r.tap('confirm');
    }
    r.game.frame(DT);
  }
  return { forks, stairs };
}

/** Runs: 1× drawn, 3× drawn, 1× never drawn. */
const RUNS = [
  { speed: 1, draw: true },
  { speed: 3, draw: true },
  { speed: 1, draw: false },
] as const;

describe('a delve at game speed', () => {
  it('fights, drops and levels up the same at 1× and 3×, drawn or not: the same seed and choices give the same delve at the same tick', () => {
    const END = 60 * 90;
    const runs = RUNS.map(({ speed, draw }) => {
      const r = delveGame(7, { value: 1e9 });
      if (!draw) r.game.host.stack!.draw = () => {};
      createModApi(r.game.sim, r.game.host, 'speedy').time.setSpeed(speed);
      return { ...r, ...play(r, END) };
    });
    const [one] = runs;
    for (const r of runs) {
      expect(r.game.sim.tickCount).toBeGreaterThanOrEqual(END);
      expect(r.forks).toBeGreaterThan(1);
      expect(r.stairs).toBeGreaterThan(0);
    }
    // There was fighting: blows both ways and enemies killed.
    expect(one!.log.filter((l) => l.includes('core:killed')).length).toBeGreaterThan(5);
    // And drops: items among them, picked up (the snapshots hold what was found, the items included).
    expect(one!.log.filter((l) => l.includes('core:loot_dropped') && l.includes('"kind":"item"')).length).toBeGreaterThan(0);
    expect(one!.log.filter((l) => l.includes('core:loot_picked')).length).toBeGreaterThan(2);
    // And experience: the hero reached a level on a tick (the same tick in every run, with the log below).
    expect(one!.log.filter((l) => l.includes('core:level_up')).length).toBeGreaterThan(0);
    const ticks = [...one!.snapshots.keys()].filter((t) => t <= END);
    expect(ticks.length).toBeGreaterThan(END / 50 - 2);
    for (const r of runs.slice(1)) {
      for (const t of ticks) expect(r.snapshots.get(t), `tick ${t}`).toBe(one!.snapshots.get(t));
      const upTo = (log: string[]) => log.filter((l) => Number(l.slice(0, l.indexOf(' '))) < END);
      expect(upTo(r.log)).toEqual(upTo(one!.log));
    }
  });

  it('a hero who falls falls the same at 1× and 3×, drawn or not: the same blows, the same death, one outcome', () => {
    const END = 60 * 60;
    const runs = RUNS.map(({ speed, draw }) => {
      const r = delveGame(7, { value: 5, once: true }, true);
      if (!draw) r.game.host.stack!.draw = () => {};
      createModApi(r.game.sim, r.game.host, 'speedy').time.setSpeed(speed);
      play(r, END);
      return r;
    });
    const [one] = runs;
    expect(one!.game.screen()).toBe('core:summary');
    expect(one!.log.filter((l) => l.includes('core:hero_died'))).toHaveLength(1);
    const ends = one!.log.filter((l) => l.includes('core:delve_end'));
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatch(/"reason":"died"/);
    for (const r of runs.slice(1)) expect(r.log).toEqual(one!.log);
  });

  it('skill and potion presses at the same ticks give the same fight at 1× and 3×, drawn or not, and none is lost', () => {
    const END = 60 * 80;
    /** A frame starts 3 ticks after the last at 3× and 1 tick after at 1×: a press every 90 ticks from the first is seen by the same tick at either. */
    const SKILL_EVERY = 90;
    const runs = RUNS.map(({ speed, draw }) => {
      const r = delveGame(7, undefined, true);
      if (!draw) r.game.host.stack!.draw = () => {};
      createModApi(r.game.sim, r.game.host, 'speedy').time.setSpeed(speed);
      let first = -1;
      let last = -1;
      play(r, END, (tick) => {
        if (first < 0) first = tick;
        if ((tick - first) % SKILL_EVERY !== 0 || tick === last) return;
        last = tick;
        const n = (tick - first) / SKILL_EVERY;
        r.tap(`skill${(n % 3) + 1}`);
        if (n % 4 === 0) {
          r.hurt(0.3);
          r.tap('potion');
        }
      });
      return r;
    });
    const [one] = runs;
    const upTo = (log: string[]) => log.filter((l) => Number(l.slice(0, l.indexOf(' '))) < END);
    expect(upTo(one!.log).filter((l) => l.includes('core:skill_cast')).length).toBeGreaterThan(3);
    expect(upTo(one!.log).filter((l) => l.includes('core:potion')).length).toBeGreaterThan(0);
    for (const r of runs.slice(1)) {
      expect(upTo(r.log)).toEqual(upTo(one!.log));
      const ticks = [...one!.snapshots.keys()].filter((t) => t <= END);
      for (const t of ticks) expect(r.snapshots.get(t), `tick ${t}`).toBe(one!.snapshots.get(t));
    }
  });

  it('with every auto flag on and no key pressed, skills and the potion use themselves the same at 1× and 3×, drawn or not', () => {
    const END = 60 * 80;
    const runs = RUNS.map(({ speed, draw }) => {
      const r = delveGame(7);
      if (!draw) r.game.host.stack!.draw = () => {};
      createModApi(r.game.sim, r.game.host, 'speedy').time.setSpeed(speed);
      play(r, END);
      return r;
    });
    const [one] = runs;
    const upTo = (log: string[]) => log.filter((l) => Number(l.slice(0, l.indexOf(' '))) < END);
    expect(upTo(one!.log).filter((l) => l.includes('core:skill_cast')).length).toBeGreaterThan(3);
    for (const r of runs.slice(1)) {
      expect(upTo(r.log)).toEqual(upTo(one!.log));
      const ticks = [...one!.snapshots.keys()].filter((t) => t <= END);
      for (const t of ticks) expect(r.snapshots.get(t), `tick ${t}`).toBe(one!.snapshots.get(t));
    }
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

describe('a delve with room features and elites at game speed', () => {
  /** Kinds of door taken first, in this order of preference. */
  const PREFER = ['cursed', 'treasure', 'shrine', 'elite', 'rest', 'fight'];

  /** Ada in her hub, a crypt delve started at `depth` with `seed`; the hero is kept alive; doors taken by `PREFER`. */
  /** `dungeon` (the crypt by default); `damage`: the hero's physical damage is set to it (every tick). */
  function featureGame(seed: number, depth: number, opts: { dungeon?: string; damage?: number } = {}) {
    const account = newAccount();
    createSlot(account, 0, 'Ada', 'core:warden' as never);
    account.slots[0]!.hero = encode(HeroSaveDef, equipped(newHero()));
    const input = new InputMap(DEFAULT_BINDINGS);
    const game = createGame({ input, kv: null, account, seed: 1 });
    const tap = (a: string): void => {
      input.keyDown(DEFAULT_BINDINGS[a]![0]!);
      input.keyUp(DEFAULT_BINDINGS[a]![0]!);
    };
    for (const a of ['confirm', 'confirm']) {
      tap(a);
      game.frame(DT);
    }
    expect(game.screen()).toBe('core:hub');
    const api = createModApi(game.sim, game.host, 'probe');
    const delves = api.world.entities.defineQuery('core:delve');
    const fighters = api.world.entities.defineQuery('core:fighter', 'core:unit');
    const elites = api.world.entities.defineQuery('core:elite');
    const state = () => {
      const d = delves.ids[0];
      return d === undefined ? undefined : api.world.entities.component<{ phase: string; feature: string; room: number; floor: { rooms: { doors: { label: string }[] }[] } }>('core:delve').get(d)!;
    };
    // Every tick: a level reached sets the class's stats of the new level again.
    api.systems.add('life', 11, (w) => {
      for (const e of fighters.ids)
        if (api.world.entities.component<{ team: number }>('core:unit').get(e)!.team === 0) {
          api.world.entities.component<{ life: number }>('core:fighter').get(e)!.life = 1e9;
          if (opts.damage !== undefined) w.stats(e).setBase('core:damage_physical' as never, opts.damage);
        }
    });
    const log: string[] = [];
    let elitesSeen = 0;
    api.systems.add('record', 1000, (w) => {
      elitesSeen = Math.max(elitesSeen, elites.ids.length);
      if (w.tickCount % 50 === 0) log.push(`${w.tickCount} ${JSON.stringify(state() ?? null)}`);
    });
    for (const type of ['core:hit', 'core:killed', 'core:feature_used', 'core:loot_dropped', 'core:loot_picked', 'core:room_entered', 'core:delve_end', 'core:boss_spawned', 'core:boss_phase', 'core:boss_killed'])
      api.events.on(type, (p) => log.push(`${game.sim.tickCount} ${type} ${JSON.stringify(p)}`));
    api.events.emit('core:start_delve', { dungeon: opts.dungeon ?? 'core:crypt', depth, seed });
    expect(game.screen()).toBe('core:delve');
    /** Plays frame by frame until tick `end`: doors by `PREFER`, a feature's first option (a chest that asks: opened), descending at the stairs. */
    const play = (end: number): void => {
      for (let frame = 0; frame < 2 * end && game.sim.tickCount < end && game.screen() !== 'core:summary'; frame++) {
        if (game.screen() === 'core:fork') {
          const s = state()!;
          // A chest that asks starts the cursor on Pass by: move it to the chest's first option.
          if (s.phase === 'offer' && s.feature === 'core:cursed_chest') {
            tap('left');
            game.frame(DT);
          }
          if (s.phase === 'fork') {
            const labels = s.floor.rooms[s.room]!.doors.map((d) => d.label);
            const want = labels.indexOf([...PREFER].sort((a, b) => (labels.includes(a) ? 0 : 1) - (labels.includes(b) ? 0 : 1))[0]!);
            for (let i = 0; i < MAX_OPTIONS && delveContext({ api }).choiceCursor !== want; i++) {
              tap('right');
              game.frame(DT);
            }
          }
          tap('confirm');
        }
        game.frame(DT);
      }
    };
    return { game, log, play, elitesSeen: () => elitesSeen };
  }

  it('opens chests, takes a shrine and fights elites the same at 1× and 3×, drawn or not', () => {
    const END = 60 * 60;
    const runs = RUNS.map(({ speed, draw }) => {
      const r = featureGame(40, 3);
      if (!draw) r.game.host.stack!.draw = () => {};
      createModApi(r.game.sim, r.game.host, 'speedy').time.setSpeed(speed);
      r.play(END);
      return r;
    });
    const [one] = runs;
    const used = one!.log.filter((l) => l.includes('core:feature_used'));
    expect(used.some((l) => l.includes('core:treasure_chest'))).toBe(true);
    expect(used.some((l) => l.includes('core:cursed_chest'))).toBe(true);
    expect(used.some((l) => /core:shrine_(might|ward|fortune)/.test(l))).toBe(true);
    expect(one!.elitesSeen()).toBeGreaterThan(0);
    const upTo = (log: string[]) => log.filter((l) => Number(l.slice(0, l.indexOf(' '))) < END);
    for (const r of runs.slice(1)) expect(upTo(r.log)).toEqual(upTo(one!.log));
  });

  it.each([
    ['core:crypt', 5],
    ['core:sunken_mine', 10],
  ])('fights the boss of %s at depth %i the same at 1× and 3×, drawn or not: entrance, phases, summons, its fall and its spoils', (dungeon, depth) => {
    // Long enough for a whole boss floor of the tuned dungeons (docs/balance.md) with the hero's blows at `damage`.
    const END = 60 * 240;
    const runs = RUNS.map(({ speed, draw }) => {
      const r = featureGame(9, depth, { dungeon, damage: 60 });
      if (!draw) r.game.host.stack!.draw = () => {};
      createModApi(r.game.sim, r.game.host, 'speedy').time.setSpeed(speed);
      r.play(END);
      return r;
    });
    const [one] = runs;
    const upTo = (log: string[]) => log.filter((l) => Number(l.slice(0, l.indexOf(' '))) < END);
    const log = upTo(one!.log);
    expect(log.filter((l) => l.includes('core:boss_spawned'))).toHaveLength(1);
    expect(log.filter((l) => l.includes('core:boss_phase')).length).toBeGreaterThanOrEqual(2);
    expect(log.filter((l) => l.includes('core:boss_killed') && l.includes('"won":true'))).toHaveLength(1);
    expect(log.some((l) => l.includes('core:killed') && l.includes('"summoned":true'))).toBe(true);
    for (const r of runs.slice(1)) expect(upTo(r.log)).toEqual(log);
  });
});
