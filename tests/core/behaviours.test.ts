import { afterEach, describe, expect, it, vi } from 'vitest';
import { encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';
import { createGame } from '../../src/app/game';
import type { Core } from '../../src/mods/core/core';
import { gapBetween } from '../../src/mods/core/delve/ai';
import { ARENA_LIMITS } from '../../src/mods/core/delve/arena';
import { DELVE, FIGHTER, POS, UNIT, type DelveState, type Fighter, type Pos, type Unit } from '../../src/mods/core/delve/components';
import { applySpeed, delveContext, type DelveContext } from '../../src/mods/core/delve/context';
import { queueChild } from '../../src/mods/core/delve/spawn';
import { BEHAVIOUR_DEFAULTS, EnemyDefSchema } from '../../src/mods/core/game/defs';
import { HeroSaveDef, newHero, type HeroSave } from '../../src/mods/core/game/hero';
import { TICK_HZ, createModApi, type Id, type LoadedMod } from '../../src/sdk/index';
import { bootCore, equipped, keysOnly, type CoreBoot } from './boot';

afterEach(() => vi.restoreAllMocks());

type Data = Record<string, unknown>;

/** A foe that comes at the hero, hits for 20 and hardly dies by itself. */
const foe = (id: string, ai: string, o: Data = {}): Data => ({
  id,
  tags: ['#arena:foes', `#arena:${id}s`],
  name: id,
  sprite: 'core:skeleton',
  life: 1000,
  ai,
  attack: { damage: 20, type: 'core:physical', interval: 1, range: 1, windup: 0.5 },
  speed: 8,
  xp: 3,
  loot: 'arena:spoils',
  ...o,
});
const bomber = (o: Data = {}): Data => foe('bomber', 'core:bomber', o);
const splitter = (o: Data = {}): Data => foe('splitter', 'core:splitter', o);
const lurker = (o: Data = {}): Data => foe('lurker', 'core:lurker', o);
const grunt = (o: Data = {}): Data => foe('grunt', 'core:melee', o);

interface Pack {
  enemies: string;
  count: [number, number];
  at: [number, number];
  elite?: [number, number];
}
const one = (at = 0.5, n = 1, enemies = '#arena:foes'): Pack => ({ enemies, count: [n, n], at: [at, at] });

/** A mod with dungeon `arena:hall` (a fight room with `packs`, then the stairs) and `arena:lair` (an empty room, then a boss that summons `#arena:foes`). */
function arena(enemies: Data[], packs: Pack[]): LoadedMod {
  return {
    manifest: { id: 'arena', name: 'Arena', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
    data: {
      'data/dungeons/hall.json': [
        { id: 'hall', name: 'Hall', rooms: '#arena:rooms', backdrop: 'core:crypt_walls', floorRooms: [2, 2], bossEvery: 0 },
        { id: 'lair', name: 'Lair', rooms: '#arena:lair_rooms', backdrop: 'core:crypt_walls', floorRooms: [2, 2], bossEvery: 1, bosses: ['arena:keeper'] },
      ],
      'data/rooms/hall.json': [
        { id: 'pit', tags: ['#arena:rooms'], kind: 'fight', width: 220, packs },
        { id: 'down', tags: ['#arena:rooms', '#arena:lair_rooms'], kind: 'stairs', width: 100 },
        { id: 'entry', tags: ['#arena:lair_rooms'], kind: 'fight', width: 60 },
        { id: 'den', tags: ['#arena:lair_rooms'], kind: 'boss', width: 200 },
      ],
      'data/enemies/foes.json': enemies,
      'data/bosses/keeper.json': [
        {
          id: 'keeper',
          name: 'Keeper',
          sprite: 'core:gravelord',
          life: 100000,
          speed: 6,
          xp: 50,
          attack: { damage: 1, type: 'core:physical', interval: 2, range: 1, windup: 0.5 },
          loot: 'arena:spoils',
          phases: [{ below: 1, summon: { enemies: '#arena:foes', count: 1, every: 60, first: 0 } }],
        },
      ],
      'data/loot_tables/spoils.json': [{ id: 'spoils', entries: [{ type: 'gold', weight: 1, amount: [10, 10] }] }],
    },
    builtIn: false,
  };
}

interface Killed {
  e: number;
  def: string;
  by: number;
  x: number;
  summoned: boolean;
}
interface Hit {
  src: number;
  dst: number;
  amount: number;
}

interface Fight extends CoreBoot {
  ctx: DelveContext;
  events: [string, unknown, number][];
  state(): DelveState | undefined;
  hero(): number;
  heroFighter(): Fighter;
  enemies(): number[];
  fighter(e: number): Fighter;
  pos(e: number): Pos;
  sprite(e: number): NonNullable<Unit['sprite']>;
  gap(e: number): number;
  until(done: () => boolean, max?: number): void;
  ofType(type: string): unknown[];
  killed(): Killed[];
  /** Blows on `dst`. */
  hitsOn(dst: number): Hit[];
  hazards(): { x: number; width: number }[];
  /** The hero stands where it is, and strikes nothing. */
  hold(): void;
  /** Enemy `e` stands `gap` columns from the hero's front. */
  put(e: number, gap: number): void;
}

const EVENTS = ['core:room_entered', 'core:room_cleared', 'core:hit', 'core:killed', 'core:hero_died', 'core:delve_end', 'core:loot_dropped', 'core:boss_killed'];

function fight(mod: LoadedMod, opts: { hero?: Partial<HeroSave>; immortal?: boolean; settings?: Data; dungeon?: string } = {}): Fight {
  const acc: AccountSave = newAccount();
  createSlot(acc, 0, 'Ada', 'core:warden' as Id);
  acc.slots[0]!.hero = encode(HeroSaveDef, keysOnly({ ...newHero(), ...opts.hero }));
  const b = bootCore(1, [mod], 'core:title' as Id, {}, {}, acc);
  if (opts.settings !== undefined) b.core.api.settings.set('core', { ...(b.core.api.settings.get('core') as object), ...opts.settings });
  const events: [string, unknown, number][] = [];
  for (const type of EVENTS) b.sim.events.on(type, (p) => events.push([type, structuredClone(p), b.sim.tickCount]), 'tests');
  b.stack.push('core:hub' as Id);
  b.sim.events.emit('core:start_delve', { dungeon: opts.dungeon ?? 'arena:hall', depth: 1, seed: 11 });
  const ctx = delveContext(b.core);
  const ent = b.world.entities;
  const delves = ent.component<DelveState>(DELVE);
  const delveQuery = ent.defineQuery(DELVE);
  const fighters = ent.component<Fighter>(FIGHTER);
  const units = ent.component<Unit>(UNIT);
  const posOf = ent.component<Pos>(POS);
  const query = ent.defineQuery(FIGHTER, UNIT, POS);
  const f: Fight = {
    ...b,
    ctx,
    events,
    state: () => delves.get(delveQuery.ids[0] ?? 0),
    hero: () => ctx.hero,
    heroFighter: () => fighters.get(ctx.hero)!,
    enemies: () => query.ids.filter((e) => units.get(e)!.team === 1).sort((a, c) => posOf.get(a)!.x - posOf.get(c)!.x),
    fighter: (e) => fighters.get(e)!,
    pos: (e) => posOf.get(e)!,
    sprite: (e) => units.get(e)!.sprite!,
    gap: (e) => gapBetween(posOf.get(ctx.hero)!, posOf.get(e)!),
    until(done, max = 60 * 60) {
      for (let i = 0; i < max; i++) {
        if (done()) return;
        b.step();
      }
      throw new Error('never happened');
    },
    ofType: (type) => events.filter(([t]) => t === type).map(([, p]) => p),
    killed: () => f.ofType('core:killed') as Killed[],
    hitsOn: (dst) => (f.ofType('core:hit') as Hit[]).filter((p) => p.dst === dst),
    hazards: () => ctx.arena.hazards.filter((h) => h.active),
    hold: () => {
      f.heroFighter().stunTicks = 1e9;
    },
    put(e, gap) {
      posOf.get(e)!.x += gap - f.gap(e);
    },
  };
  // Blows land for what they are: no block, no crit, no armour.
  const stats = b.world.stats(ctx.hero);
  for (const s of ['core:block', 'core:armour', 'core:crit_chance']) stats.setBase(s as Id, 0);
  if (opts.immortal !== false) {
    const h = f.heroFighter();
    h.life = h.maxLife = 1e9;
  }
  return f;
}

const noCrits = (f: Fight): void => {
  for (const e of f.enemies()) f.world.stats(e).setBase('core:crit_chance' as Id, 0);
};

/** Nobody in `f`'s fight that can be seen stands in another (nor in the hero). */
const expectApart = (f: Fight, where: string): void => {
  const line = [f.hero(), ...f.enemies().filter((e) => !f.fighter(e).hidden)];
  for (let k = 1; k < line.length; k++) expect(gapBetween(f.pos(line[k - 1]!), f.pos(line[k]!)), where).toBeGreaterThanOrEqual(-1e-6);
};

describe('behaviour data', () => {
  it('fills the numbers it does not give, and refuses those out of bounds', () => {
    const base = { name: 'X', sprite: 'x:x', life: 1, speed: 1, xp: 0, attack: { damage: 1, type: 'core:physical', interval: 1, range: 1, windup: 0.3 } };
    expect(EnemyDefSchema.parse(base).behaviour).toBeUndefined();
    expect(EnemyDefSchema.parse({ ...base, behaviour: { burst: { width: 5 } } }).behaviour).toEqual({ burst: { width: 5, warn: 0.6, damage: 1.5 } });
    expect(BEHAVIOUR_DEFAULTS).toEqual({
      charge: { from: 24, windup: 0.9, speed: 60, recover: 2.5 },
      burst: { width: 9, warn: 0.6, damage: 1.5 },
      guard: { share: 0.5 },
      mend: { every: 5, share: 0.2, below: 0.8, range: 30, keep: 16 },
      split: { count: 2, life: 0.4, damage: 0.5 },
      lurk: { reach: 7, damage: 2, windup: 0.5 },
    });
    for (const behaviour of [{ burst: { width: 1000 } }, { split: { count: 99 } }, { lurk: { damage: Infinity } }, { charge: { speed: 1e6 } }, { mend: { every: 0 } }, { guard: { share: 2 } }])
      expect(EnemyDefSchema.safeParse({ ...base, behaviour }).success, JSON.stringify(behaviour)).toBe(false);
  });
});

describe('core:bomber', () => {
  it('bursts where it falls: one hazard on its column, the hero in it is hurt once, one ordinary kill', () => {
    const f = fight(arena([bomber()], [one(0.3)]));
    f.step();
    f.hold();
    const e = f.enemies()[0]!;
    noCrits(f);
    f.put(e, 1);
    f.fighter(e).life = 0;
    f.step();
    const [k] = f.killed();
    expect(k).toMatchObject({ e, def: 'arena:bomber', summoned: false });
    expect(f.hazards()).toHaveLength(1);
    expect(f.hazards()[0]).toMatchObject({ x: k!.x, width: 9 });
    expect(f.hitsOn(f.hero())).toEqual([]);
    f.step(60);
    expect(f.hitsOn(f.hero())).toEqual([expect.objectContaining({ src: e, amount: 30 })]);
    expect(f.killed()).toHaveLength(1);
    expect(f.ofType('core:loot_dropped').filter((p) => (p as { kind: string }).kind === 'gold')).toHaveLength(1);
    // It warns for its seconds: the blow comes that long after the fall.
    const at = (type: string): number => f.events.find(([t]) => t === type)![2];
    expect(at('core:hit') - at('core:killed')).toBe(0.6 * TICK_HZ);
  });

  it('bursts on reaching the hero: untouched, it winds up and dies by itself, its xp paid once; it never strikes', () => {
    const f = fight(arena([bomber()], [one(0.3)]));
    f.step();
    f.hold();
    const e = f.enemies()[0]!;
    noCrits(f);
    f.until(() => f.fighter(e).windup >= 0);
    const began = f.sim.tickCount - 1;
    expect(f.gap(e)).toBeCloseTo(1);
    expect(f.sprite(e).anim.action).toBe('attack');
    f.until(() => f.killed().length > 0);
    // Like a blow of its attack: it falls on the last tick of the wind-up's 0.5 s.
    expect(f.events.find(([t]) => t === 'core:killed')![2] - began).toBe(0.5 * TICK_HZ - 1);
    expect(f.killed()[0]).toMatchObject({ e, by: e, summoned: false });
    f.step(120);
    expect(f.hitsOn(f.hero()).map((h) => h.amount)).toEqual([30]);
    expect(f.state()!.found.xp).toBe(3);
    expect(f.killed()).toHaveLength(1);
  });

  it('a stun stops the wind-up: it lives, and winds up afresh after', () => {
    const f = fight(arena([bomber()], [one(0.3)]));
    f.step();
    f.hold();
    const e = f.enemies()[0]!;
    f.until(() => f.fighter(e).windup >= 0 && f.fighter(e).windup < 10);
    f.core.api.effects.apply(e, [{ effect: 'core:stun' as Id, params: { seconds: 1 } }]);
    f.step(55);
    expect(f.killed()).toEqual([]);
    expect(f.fighter(e).windup).toBe(-1);
    f.until(() => f.fighter(e).windup >= 0, 10);
    expect(f.fighter(e).windup).toBeGreaterThan(25);
    f.until(() => f.killed().length === 1, 40);
  });

  it('a burst that kills the hero as the last enemy falls: one delve_end, died, no room cleared', () => {
    const f = fight(arena([bomber(), grunt()], [one(0.3, 1, '#arena:bombers'), one(0.6, 1, '#arena:grunts')]), { immortal: false });
    f.step();
    f.hold();
    const [a, b] = f.enemies();
    f.put(a!, 1);
    f.fighter(a!).life = 0;
    f.step();
    f.heroFighter().life = 1;
    f.until(() => f.ctx.arena.hazards.some((h) => h.active && h.warn === 1));
    f.fighter(b!).life = 0;
    f.step();
    expect(f.killed()).toHaveLength(2);
    expect(f.ofType('core:hero_died')).toHaveLength(1);
    f.until(() => f.state() === undefined, 60 * 30);
    expect(f.ofType('core:room_cleared')).toEqual([]);
    expect(f.ofType('core:delve_end')).toEqual([expect.objectContaining({ reason: 'died', kills: 2 })]);
  });

  it('nine at once: a full hazard pool drops the ninth burst, every one dies once', () => {
    const f = fight(arena([bomber()], [one(0.5, 9)]), { settings: { maxEnemiesOnScreen: 16 } });
    f.step();
    f.hold();
    expect(f.enemies()).toHaveLength(9);
    for (const e of f.enemies()) f.fighter(e).life = 0;
    f.step();
    expect(ARENA_LIMITS.hazards).toBe(8);
    expect(f.hazards()).toHaveLength(8);
    expect(new Set(f.killed().map((k) => k.e)).size).toBe(9);
    expect(f.killed()).toHaveLength(9);
    f.step(120);
    expect(f.killed()).toHaveLength(9);
    expect(f.ofType('core:room_cleared')).toHaveLength(1);
  });

  it.each([true, false])('strikes the companion in it once (its taunt up: %s)', (taunt) => {
    const f = fight(arena([bomber({ behaviour: { burst: { width: 30 } } }), grunt()], [one(0.3, 1, '#arena:bombers'), one(1, 1, '#arena:grunts')]), {
      hero: { companion: { id: 'core:shieldbearer' as Id, vigour: 0, arms: 0, ability: 0 } },
    });
    f.step();
    f.hold();
    const mate = f.ctx.companion;
    f.fighter(mate).life = f.fighter(mate).maxLife = 1e6;
    if (taunt) f.core.api.effects.apply(mate, [{ effect: 'core:taunt' as Id, params: { seconds: 30 } }]);
    const e = f.enemies()[0]!;
    f.put(e, 1);
    f.fighter(e).life = 0;
    f.step(60);
    const from = (dst: number): number => f.hitsOn(dst).filter((h) => h.src === e).length;
    expect(from(mate)).toBe(1);
    expect(from(f.hero())).toBe(taunt ? 0 : 1);
  });
});

describe('core:splitter', () => {
  const alone = (o: Data = {}): Fight => {
    const f = fight(arena([splitter(o)], [one(0.3)]));
    f.step();
    f.hold();
    return f;
  };

  it('leaves two smaller ones beside it that do not split; xp, loot and marks come once', () => {
    const f = alone();
    const marks = vi.spyOn(f.ctx.marksRng, 'next');
    const e = f.enemies()[0]!;
    const x = f.pos(e).x;
    f.fighter(e).life = 0;
    f.step();
    const rolled = marks.mock.calls.length;
    expect(rolled).toBeGreaterThan(0);
    const kids = f.enemies();
    expect(kids).toHaveLength(2);
    for (const k of kids) {
      expect(f.fighter(k)).toMatchObject({ def: 'arena:splitter', life: 400, maxLife: 400, damage: 10, xp: 0, summoned: true, canSplit: false, summoner: 0 });
      expect(Math.abs(f.pos(k).x - x)).toBeLessThanOrEqual(f.pos(k).w);
      expect(f.world.stats(k).get('core:life' as Id)).toBe(400);
    }
    expectApart(f, 'just split');
    for (const k of kids) f.fighter(k).life = 0;
    f.step(5);
    expect(f.enemies()).toEqual([]);
    expect(f.killed().map((k) => k.summoned)).toEqual([false, true, true]);
    expect(f.ofType('core:loot_dropped').filter((p) => (p as { kind: string }).kind === 'gold')).toHaveLength(1);
    expect(marks.mock.calls.length).toBe(rolled);
    expect(f.state()!.found.xp).toBe(3);
  });

  it('the room is not over while a child lives', () => {
    const f = alone();
    f.fighter(f.enemies()[0]!).life = 0;
    f.step(60);
    expect(f.state()!.phase).toBe('fight');
    f.fighter(f.enemies()[0]!).life = 0;
    f.step(60);
    expect(f.enemies()).toHaveLength(1);
    expect(f.ofType('core:room_cleared')).toEqual([]);
    f.fighter(f.enemies()[0]!).life = 0;
    f.step(60);
    expect(f.ofType('core:room_cleared')).toHaveLength(1);
  });

  it('they take the split sprite, count and shares its data gives, and stay inside the room at its very end', () => {
    const f = alone({ behaviour: { split: { count: 3, life: 0.1, damage: 1, sprite: 'core:rat_pack' } } });
    const e = f.enemies()[0]!;
    const s = f.state()!;
    f.pos(e).x = s.roomEnd - 3;
    f.fighter(e).life = 0;
    f.step();
    expect(f.enemies()).toHaveLength(3);
    for (const k of f.enemies()) {
      expect(f.sprite(k).model.name).toBe('rat_pack');
      expect(f.fighter(k)).toMatchObject({ life: 100, damage: 20 });
      expect(f.pos(k).x - (f.pos(k).w >> 1) + f.pos(k).w).toBeLessThanOrEqual(s.roomEnd);
    }
    expectApart(f, 'at the room end');
  });

  it('several fallen on one tick in a packed line leave theirs apart from everyone', () => {
    const f = fight(arena([splitter(), grunt()], [one(0.3, 2, '#arena:splitters'), one(0.32, 3, '#arena:grunts')]), { settings: { maxEnemiesOnScreen: 16 } });
    f.step();
    f.hold();
    f.step(60 * 8);
    for (const e of f.enemies()) if (f.fighter(e).def === 'arena:splitter') f.fighter(e).life = 0;
    f.step();
    expect(f.enemies()).toHaveLength(7);
    for (let t = 0; t < 120; t++) {
      expectApart(f, `tick ${t}`);
      f.step();
    }
  });

  describe('summoned by a boss', () => {
    /** The keeper is awake and has summoned one splitter. */
    const summoned = (settings: Data = {}): { f: Fight; boss: number; add: number } => {
      const f = fight(arena([splitter()], []), { dungeon: 'arena:lair', settings });
      f.until(() => f.enemies().length === 2, 60 * 120);
      const boss = f.ctx.bossQuery.ids[0]!;
      return { f, boss, add: f.enemies().find((e) => e !== boss)! };
    };

    it('its children fall with the boss, and the room ends', () => {
      const { f, boss, add } = summoned();
      expect(f.fighter(add)).toMatchObject({ summoner: boss, summoned: true });
      f.fighter(add).life = 0;
      f.step();
      const kids = f.enemies().filter((e) => e !== boss);
      expect(kids).toHaveLength(2);
      for (const k of kids) expect(f.fighter(k).summoner).toBe(boss);
      f.fighter(boss).life = 0;
      f.step();
      expect(f.enemies()).toEqual([]);
      expect(f.killed().filter((k) => k.summoned)).toHaveLength(3);
      f.until(() => f.ofType('core:room_cleared').length === 2);
    });

    it('one that falls with the boss leaves none', () => {
      const { f, boss } = summoned();
      f.fighter(boss).life = 0;
      f.step();
      expect(f.enemies()).toEqual([]);
      expect(f.killed()).toHaveLength(2);
    });

    it('a child still waiting to enter when the boss falls never comes', () => {
      const { f, boss, add } = summoned({ maxEnemiesOnScreen: 2 });
      f.fighter(add).life = 0;
      f.step();
      expect(f.enemies()).toHaveLength(2);
      expect(f.ctx.arena.waitingLeft).toBe(1);
      f.fighter(boss).life = 0;
      f.step();
      expect(f.enemies()).toEqual([]);
      expect(f.ctx.arena.waitingLeft).toBe(0);
      f.until(() => f.ofType('core:room_cleared').length === 2);
    });
  });

  it('at the cap of enemies on screen the children past it wait, and both appear in the end', () => {
    const f = fight(arena([splitter()], [one(0.5, 4)]), { settings: { maxEnemiesOnScreen: 2 } });
    f.step();
    f.hold();
    for (let guard = 0; f.ofType('core:room_cleared').length === 0 && guard < 100; guard++) {
      expect(f.enemies().length).toBeLessThanOrEqual(2);
      for (const e of f.enemies()) f.fighter(e).life = 0;
      f.step(2);
    }
    expect(f.killed().filter((k) => !k.summoned)).toHaveLength(4);
    expect(f.killed().filter((k) => k.summoned)).toHaveLength(8);
    expect(f.ofType('core:room_cleared')).toHaveLength(1);
  });

  it('a full waiting list with no place free takes no more', () => {
    const f = alone();
    const a = f.ctx.arena;
    a.waitingNext = 0;
    a.waitingCount = ARENA_LIMITS.waiting;
    expect(queueChild(f.ctx, 'arena:splitter' as Id, 0, 1, 1, 0)).toBe(false);
    a.waitingNext = 1;
    expect(queueChild(f.ctx, 'arena:splitter' as Id, 0, 1, 1, 0)).toBe(true);
    expect(a.waitingLeft).toBe(ARENA_LIMITS.waiting);
  });

  it("an elite one's children are plain, with shares of the elite's own life and damage", () => {
    const f = fight(arena([splitter()], [{ ...one(0.3), elite: [1, 1] }]));
    f.step();
    f.hold();
    const e = f.enemies()[0]!;
    expect(f.ctx.elites.has(e)).toBe(true);
    const { maxLife, damage } = f.fighter(e);
    expect(maxLife).toBeGreaterThan(1000);
    f.fighter(e).life = 0;
    f.step();
    expect(f.enemies()).toHaveLength(2);
    for (const k of f.enemies()) {
      expect(f.ctx.elites.has(k)).toBe(false);
      expect(f.fighter(k).maxLife).toBe(Math.round(maxLife * 0.4));
      expect(f.fighter(k).damage).toBeCloseTo(damage * 0.5);
      expect(f.fighter(k).shield).toBe(0);
    }
  });
});

describe('core:lurker', () => {
  it('unseen and untouched until near: at gap 8 the hero walks on and nothing strikes it, at gap 7 it is there', () => {
    // A grunt far behind it keeps it from being alone.
    const f = fight(arena([lurker(), grunt({ speed: 1 })], [one(0.4, 1, '#arena:lurkers'), one(1, 1, '#arena:grunts')]));
    const e = f.enemies()[0]!;
    f.step();
    expect(f.fighter(e).hidden).toBe(true);
    expect(f.sprite(e).visible).toBe(false);
    expect(f.state()!.phase).toBe('fight');
    f.until(() => f.gap(e) <= 8.3);
    f.core.api.effects.apply(f.hero(), [{ effect: 'core:damage_area' as Id, params: { range: 40, damage: 5 } }]);
    const x = f.pos(f.hero()).x;
    f.step();
    expect(f.gap(e)).toBeGreaterThan(7);
    expect(f.sprite(e).visible).toBe(false);
    expect(f.hitsOn(e)).toEqual([]);
    expect(f.fighter(e).life).toBe(1000);
    expect(f.ctx.arena.order).not.toContain(e);
    expect(f.pos(f.hero()).x).toBeGreaterThan(x);
    f.until(() => f.gap(e) <= 7);
    expect(f.fighter(e).hidden).toBe(false);
    expect(f.sprite(e).visible).toBe(true);
    expect(f.ctx.arena.order[0]).toBe(e);
  });

  it.each([2, 1])('its first blow (damage × %d) takes its own wind-up; the next are its attack', (damage) => {
    const f = fight(arena([lurker({ behaviour: { lurk: { windup: 1, damage } } })], [one(0.4)]));
    const e = f.enemies()[0]!;
    f.step();
    noCrits(f);
    f.until(() => !f.fighter(e).hidden);
    f.hold();
    f.until(() => f.fighter(e).windup >= 0);
    expect(f.fighter(e).windup).toBe(TICK_HZ - 1);
    f.until(() => f.hitsOn(f.hero()).length === 1);
    f.until(() => f.fighter(e).windup >= 0);
    expect(f.fighter(e).windup).toBe(0.5 * TICK_HZ - 1);
    f.until(() => f.hitsOn(f.hero()).length === 3);
    expect(f.hitsOn(f.hero()).map((h) => h.amount)).toEqual([20 * damage, 20, 20]);
  });

  it('a first wind-up a stun stops does not spend the heavy blow', () => {
    const f = fight(arena([lurker()], [one(0.4)]));
    const e = f.enemies()[0]!;
    f.step();
    noCrits(f);
    f.until(() => !f.fighter(e).hidden);
    f.hold();
    f.until(() => f.fighter(e).windup >= 0);
    f.core.api.effects.apply(e, [{ effect: 'core:stun' as Id, params: { seconds: 0.5 } }]);
    f.until(() => f.hitsOn(f.hero()).length === 1);
    expect(f.hitsOn(f.hero())[0]!.amount).toBe(40);
  });

  it('alone at the far end of a room, out of reach, it comes out: the room ends within 60 s', () => {
    const f = fight(arena([lurker({ life: 10, behaviour: { lurk: { reach: 0 } } })], [one(1, 3)]));
    f.until(() => f.ofType('core:room_cleared').length > 0, 60 * 60);
    expect(f.killed()).toHaveLength(3);
  });

  it('as many as the screen holds, all unseen, let the rest of the room in', () => {
    const f = fight(arena([lurker({ life: 10, behaviour: { lurk: { reach: 0 } } }), grunt({ life: 10 })], [one(0.9, 2, '#arena:lurkers'), one(1, 2, '#arena:grunts')]), { settings: { maxEnemiesOnScreen: 2 } });
    f.until(() => f.ofType('core:room_cleared').length > 0, 60 * 60);
    expect(f.killed()).toHaveLength(4);
  });

  it('the stall guard makes it rise', () => {
    const f = fight(arena([lurker(), grunt({ speed: 1 })], [one(0.6, 1, '#arena:lurkers'), one(1, 1, '#arena:grunts')]));
    f.step();
    f.hold();
    const e = f.enemies()[0]!;
    f.step(5);
    expect(f.fighter(e).hidden).toBe(true);
    f.ctx.arena.stalled = true;
    f.step();
    expect(f.fighter(e).hidden).toBe(false);
  });

  it('an ally behind it walks past; then it rises in nobody', () => {
    const f = fight(arena([lurker(), grunt()], [one(0.25, 1, '#arena:lurkers'), one(0.3, 3, '#arena:grunts')]), { settings: { aggroRange: 120 } });
    f.step();
    f.hold();
    const e = f.enemies()[0]!;
    f.put(e, 12);
    // The grunts queue across its column.
    f.step(60 * 12);
    const over = f.enemies().filter((o) => o !== e && gapBetween(f.pos(e), f.pos(o)) < 0 && gapBetween(f.pos(o), f.pos(e)) < 0);
    expect(over.length).toBeGreaterThan(0);
    expect(f.enemies().filter((o) => f.pos(o).x < f.pos(e).x).length).toBeGreaterThan(0);
    expect(f.fighter(e).hidden).toBe(true);
    f.ctx.arena.stalled = true;
    f.step();
    f.ctx.arena.stalled = false;
    expect(f.fighter(e).hidden).toBe(false);
    for (let t = 0; t < 120; t++) {
      expectApart(f, `tick ${t}`);
      f.step();
    }
  });

  it('one a boss summoned falls with it unseen, on the same tick', () => {
    const f = fight(arena([lurker({ behaviour: { lurk: { reach: 0 } } })], []), { dungeon: 'arena:lair' });
    f.until(() => f.enemies().length === 2, 60 * 120);
    const boss = f.ctx.bossQuery.ids[0]!;
    const add = f.enemies().find((e) => e !== boss)!;
    expect(f.fighter(add).hidden).toBe(true);
    f.fighter(boss).life = 0;
    f.step();
    expect(f.enemies()).toEqual([]);
    expect(f.killed().map((k) => k.e).sort()).toEqual([boss, add].sort());
  });
});

describe('all three in one room', () => {
  /** The event log of the first room fought by the app at `speed`, drawn or not. */
  const run = (speed: number, draw: boolean): string[] => {
    const input = new InputMap(DEFAULT_BINDINGS);
    const account = newAccount();
    createSlot(account, 0, 'Ada', 'core:warden' as Id);
    account.slots[0]!.hero = encode(HeroSaveDef, equipped({ ...newHero(), companion: { id: 'core:shieldbearer' as Id, vigour: 0, arms: 0, ability: 2 } }));
    const room = arena([bomber({ life: 60 }), splitter({ life: 80 }), lurker({ life: 60 }), grunt({ life: 40 })], ['bomber', 'splitter', 'lurker', 'grunt'].map((id) => ({ enemies: `#arena:${id}s`, count: [2, 4], at: [0.2, 1] })));
    const game = createGame({ input, kv: null, account, seed: 1, installed: { mods: [room], withScript: new Set() } });
    const core: Core = { api: createModApi(game.sim, game.host, 'core') };
    if (!draw) game.host.stack!.draw = () => {};
    const log: string[] = [];
    for (const type of EVENTS) game.sim.events.on(type, (p) => log.push(`${game.sim.tickCount} ${type} ${JSON.stringify(p)}`), 'tests');
    game.frame(1 / TICK_HZ);
    game.sim.events.emit('core:start_delve', { dungeon: 'arena:hall', depth: 1, seed: 5 });
    const ctx = delveContext(core);
    const h = ctx.fighters.get(ctx.hero)!;
    h.life = h.maxLife = 1e6;
    ctx.speedIndex = ctx.config().speeds.indexOf(speed);
    applySpeed(core, ctx);
    expect(game.host.speed).toBe(speed);
    const cleared = (): boolean => log.some((l) => l.includes('core:room_cleared'));
    for (let i = 0; i < 60 * 180 && !cleared(); i++) game.frame(1 / TICK_HZ);
    expect(cleared()).toBe(true);
    return log.slice(0, log.findIndex((l) => l.includes('core:room_cleared')) + 1);
  };

  it('fights the same at any speed: 1×, 3× and undrawn give one event log', () => {
    const a = run(1, true);
    for (const id of ['bomber', 'splitter', 'lurker']) expect(a.some((l) => l.includes('core:killed') && l.includes(`arena:${id}`)), id).toBe(true);
    expect(a.some((l) => l.includes('core:killed') && l.includes('"summoned":true'))).toBe(true);
    expect(run(3, true)).toEqual(a);
    expect(run(1, false)).toEqual(a);
  });
});
