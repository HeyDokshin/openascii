import { afterEach, describe, expect, it, vi } from 'vitest';
import { encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';
import { createGame } from '../../src/app/game';
import type { Core } from '../../src/mods/core/core';
import { gapBetween } from '../../src/mods/core/delve/ai';
import { ARENA_LIMITS, addPart, newSnapshot } from '../../src/mods/core/delve/arena';
import { DELVE, FIGHTER, POS, UNIT, type DelveState, type Fighter, type Pos, type Unit } from '../../src/mods/core/delve/components';
import { applySpeed, delveContext, type DelveContext } from '../../src/mods/core/delve/context';
import { createBehaviours } from '../../src/mods/core/delve/behaviours';
import { createCombat } from '../../src/mods/core/delve/attack';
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
const charger = (o: Data = {}): Data => foe('charger', 'core:charger', { sprite: 'core:cultist', ...o });
const warder = (o: Data = {}): Data => foe('warder', 'core:warder', o);
const mender = (o: Data = {}): Data => foe('mender', 'core:mender', { sprite: 'core:cultist', ...o });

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

  it.each(['core:powder_wretch', 'core:slag_bloat'])("%s's burst reaches well into a hero it came up to, and one that fells it a few columns off", (id) => {
    const f = fight(arena([grunt()], [one(0.3, 1, id)]));
    f.step();
    f.hold();
    const e = f.enemies()[0]!;
    noCrits(f);
    f.until(() => f.killed().length > 0);
    const [k] = f.killed();
    expect(k).toMatchObject({ e, def: id, by: e });
    const hero = f.pos(f.hero());
    const front = hero.x - (hero.w >> 1) + hero.w;
    const [h] = f.hazards();
    // Two columns of the hero, so half a column of rounding or a push does not save it.
    expect(front - (h!.x - h!.width / 2)).toBeGreaterThanOrEqual(2);
    f.until(() => f.hazards().length === 0);
    expect(f.hitsOn(f.hero()).filter((hit) => hit.src === e)).toHaveLength(1);

    // Nor does walking on over it once the way is free.
    const w = fight(arena([grunt()], [one(0.3, 1, id)]));
    w.step();
    w.hold();
    const first = w.enemies()[0]!;
    w.until(() => w.killed().length > 0);
    w.heroFighter().stunTicks = 0;
    const from = w.pos(w.hero()).x;
    w.until(() => w.hazards().length === 0);
    expect(w.pos(w.hero()).x).toBeGreaterThan(from);
    expect(w.hitsOn(w.hero()).filter((hit) => hit.src === first)).toHaveLength(1);

    const g = fight(arena([grunt()], [one(0.3, 1, id)]));
    g.step();
    g.hold();
    const far = g.enemies()[0]!;
    g.put(far, 3);
    g.fighter(far).life = 0;
    g.until(() => g.killed().length > 0 && g.hazards().length === 0);
    expect(g.hitsOn(g.hero()).filter((hit) => hit.src === far)).toHaveLength(1);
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

  it('its rising is its `cast`, where its model has one', () => {
    for (const [sprite, action] of [['core:grave_clutcher', 'cast'], ['core:skeleton', 'idle']] as const) {
      const f = fight(arena([lurker({ sprite, speed: 1 })], [one(0.4)]));
      const e = f.enemies()[0]!;
      f.until(() => f.gap(e) <= 7.5);
      f.until(() => !f.fighter(e).hidden);
      if (action === 'cast') expect(f.sprite(e).anim.action, sprite).toBe('cast');
      else expect(f.sprite(e).anim.action, sprite).not.toBe('cast');
    }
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

  it('one a boss summons gives its place away by no burst', () => {
    const f = fight(arena([lurker({ behaviour: { lurk: { reach: 0 } } })], []), { dungeon: 'arena:lair' });
    const emit = vi.spyOn(f.ctx.scene.particles, 'emit');
    f.until(() => f.enemies().length === 2, 60 * 120);
    const boss = f.ctx.bossQuery.ids[0]!;
    const add = f.enemies().find((e) => e !== boss)!;
    expect(f.fighter(add).hidden).toBe(true);
    expect(emit.mock.calls.filter(([, x]) => x === f.pos(add).x)).toEqual([]);
    expect(f.sprite(add).tweens.every((t) => t.preset === null)).toBe(true);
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

/** `mod` with an elite modifier that is nearly always the one drawn: its blows poison. */
const venomous = (mod: LoadedMod): LoadedMod => {
  mod.data['data/enemy_modifiers/venom.json'] = [
    { id: 'venom', name: 'Venomous', nameAffix: 'Venom', aura: 'core:aura_elite', weight: 1000, onHit: [{ effect: 'core:poison', params: { dps: 2, seconds: 4 } }] },
  ];
  return mod;
};

describe('elites with a behaviour', () => {
  it("a lurker's aura is unseen with it, and shows when it rises", () => {
    const f = fight(arena([lurker()], [{ ...one(0.25), elite: [1, 1] }]));
    f.step();
    f.hold();
    const e = f.enemies()[0]!;
    const aura = f.ctx.elites.get(e)!.aura!;
    f.put(e, 20);
    f.sprite(e).x = f.pos(e).x;
    /** Whether taking the aura away changes the picture. */
    const seen = (): boolean => {
      const shown = f.screen();
      aura.visible = false;
      const without = f.screen();
      aura.visible = true;
      return shown !== without;
    };
    // The hero stands still and nobody else is there, so it would rise on the next tick.
    expect(f.fighter(e).hidden).toBe(true);
    expect(seen()).toBe(false);
    f.step(2);
    expect(f.fighter(e).hidden).toBe(false);
    expect(seen()).toBe(true);
  });

  it("a bomber's burst carries what its modifiers put on its blows", () => {
    const f = fight(venomous(arena([bomber()], [{ ...one(0.3), elite: [1, 1] }])));
    f.step();
    f.hold();
    const e = f.enemies()[0]!;
    expect(f.ctx.elites.get(e)!.mods[0]).toBe('arena:venom');
    noCrits(f);
    const { damage } = f.fighter(e);
    f.put(e, 1);
    f.fighter(e).life = 0;
    f.step();
    expect(f.heroFighter().poisonTicks).toBe(0);
    f.until(() => f.hitsOn(f.hero()).length === 1, 60);
    expect(f.hitsOn(f.hero())[0]!.amount).toBe(Math.round(damage * 1.5));
    expect(f.heroFighter().poisonDps).toBe(2);
  });
});

/** Stuns `e` for `seconds`. */
const stun = (f: Fight, e: number, seconds: number): void => f.core.api.effects.apply(e, [{ effect: 'core:stun' as Id, params: { seconds } }]);

/** Bursts of `emitter` so far, counted from now on. */
const burstsOf = (f: Fight, emitter: string): (() => number) => {
  const emit = vi.spyOn(f.ctx.scene.particles, 'emit');
  const def = f.world.registries.get('emitters', emitter as Id);
  expect(def).toBeDefined();
  return () => emit.mock.calls.filter(([d]) => d === def).length;
};

describe('core:charger', () => {
  /** A lone charger 40 columns from a hero that stands still. */
  const alone = (o: Data = {}): { f: Fight; e: number } => {
    const f = fight(arena([charger(o)], [one(0.3)]));
    f.step();
    f.hold();
    const e = f.enemies()[0]!;
    noCrits(f);
    f.put(e, 40);
    return { f, e };
  };
  const winding = (f: Fight, e: number): void => f.until(() => f.fighter(e).windup >= 0, 60 * 10);

  it('stands off, winds up, rushes, recovers', () => {
    const { f, e } = alone();
    winding(f, e);
    const x = f.pos(e).x;
    expect(f.gap(e)).toBeLessThanOrEqual(24 + 1e-6);
    expect(f.gap(e)).toBeGreaterThan(23.5);
    expect(f.sprite(e).anim.action).toBe('cast');
    f.step(0.9 * TICK_HZ - 1);
    expect(f.pos(e).x).toBe(x);
    // One column a tick, all the way to its range.
    let ticks = 0;
    for (let last = x; f.hitsOn(f.hero()).length === 0; last = f.pos(e).x) {
      f.step();
      ticks++;
      if (f.hitsOn(f.hero()).length === 0) expect(last - f.pos(e).x).toBeCloseTo(1);
      expect(ticks).toBeLessThan(40);
    }
    expect(ticks).toBe(Math.ceil(x - f.pos(e).x));
    expect(f.gap(e)).toBeCloseTo(1);
    expect(f.hitsOn(f.hero())).toEqual([expect.objectContaining({ src: e, amount: 20 })]);
    f.step(2.5 * TICK_HZ);
    expect(f.hitsOn(f.hero())).toHaveLength(1);
    expect(f.gap(e)).toBeCloseTo(1);
    // Beside the hero it then strikes as any other.
    f.until(() => f.hitsOn(f.hero()).length === 3, 120);
  });

  it('someone between: it does not start until the way is free', () => {
    const f = fight(arena([charger(), grunt()], [one(0.3, 1, '#arena:grunts'), one(0.6, 1, '#arena:chargers')]));
    f.step();
    f.hold();
    const [g, e] = f.enemies() as [number, number];
    f.put(g, 5);
    f.put(e, 20);
    f.fighter(g).stunTicks = 1e9;
    for (let t = 0; t < 300; t++) {
      f.step();
      expect(f.fighter(e).windup).toBe(-1);
    }
    expect(f.gap(e)).toBeCloseTo(20);
    f.fighter(g).life = 0;
    f.until(() => f.hitsOn(f.hero()).length === 1, 120);
    expect(f.gap(e)).toBeCloseTo(1);
  });

  it('an ally stepping in ends the rush there: no blow, nobody overlapped, and it recovers', () => {
    const f = fight(arena([charger(), grunt()], [one(0.3, 1, '#arena:chargers'), one(1, 1, '#arena:grunts')]));
    f.step();
    f.hold();
    const [e, g] = f.enemies() as [number, number];
    f.fighter(g).stunTicks = 1e9;
    f.put(e, 24);
    f.until(() => f.gap(e) < 20, 120);
    f.put(g, 4);
    f.until(() => f.fighter(e).mode === 3, 30);
    const x = f.pos(e).x;
    expect(gapBetween(f.pos(g), f.pos(e))).toBeGreaterThanOrEqual(1);
    f.fighter(g).life = 0;
    f.step(2.5 * TICK_HZ - 1);
    expect(f.pos(e).x).toBe(x);
    expect(f.hitsOn(f.hero())).toEqual([]);
    f.until(() => f.hitsOn(f.hero()).length === 1, 180);
  });

  it.each(['wind-up', 'rush'])('stunned in the %s: no blow, and it recovers', (when) => {
    const { f, e } = alone();
    winding(f, e);
    if (when === 'rush') f.until(() => f.gap(e) < 15, 120);
    stun(f, e, 0.2);
    const x = f.pos(e).x;
    f.step(2.5 * TICK_HZ);
    expect(f.pos(e).x).toBe(x);
    expect(f.fighter(e).windup).toBe(-1);
    expect(f.hitsOn(f.hero())).toEqual([]);
    f.until(() => f.hitsOn(f.hero()).length === 1, 120);
  });

  it('the hero walking towards it: still one blow, never past the hero', () => {
    const f = fight(arena([charger()], [one(0.5)]));
    f.step();
    const e = f.enemies()[0]!;
    winding(f, e);
    const x = f.pos(f.hero()).x;
    for (let t = 0; t < 300 && f.hitsOn(f.hero()).length === 0; t++) {
      f.step();
      expect(f.gap(e)).toBeGreaterThanOrEqual(1 - 1e-6);
    }
    expect(f.pos(f.hero()).x).toBeGreaterThan(x);
    f.step(2.5 * TICK_HZ);
    expect(f.hitsOn(f.hero())).toHaveLength(1);
    expectApart(f, 'after the rush');
  });

  it('a slain charger leaves nothing: a kill in the rush is one ordinary kill', () => {
    const { f, e } = alone();
    f.until(() => f.gap(e) < 15, 60 * 10);
    f.fighter(e).life = 0;
    f.until(() => f.ofType('core:room_cleared').length === 1, 120);
    expect(f.killed()).toEqual([expect.objectContaining({ e, summoned: false })]);
    expect(f.hitsOn(f.hero())).toEqual([]);
  });
});

/** The hero strikes every foe within 80 columns for exactly `amount`. */
const strikeAll = (f: Fight, amount = 100): void => {
  const stats = f.world.stats(f.hero());
  for (const type of f.world.registries.ids('damage_types')) stats.setBase(type.replace(':', ':damage_') as Id, type === 'core:physical' ? amount : 0);
  f.core.api.effects.apply(f.hero(), [{ effect: 'core:damage_area' as Id, params: { range: 80, damage: 1 } }]);
};
const lastHit = (f: Fight, e: number): number | undefined => f.hitsOn(e).at(-1)?.amount;

describe('core:warder', () => {
  /** `n` warders and one grunt behind them, before a hero that stands still. */
  const guarded = (n: number, o: Data = {}): { f: Fight; warders: number[]; g: number } => {
    const f = fight(arena([warder(o), grunt()], [one(0.2, n, '#arena:warders'), one(0.35, 1, '#arena:grunts')]));
    f.step();
    f.hold();
    const all = f.enemies();
    return { f, warders: all.slice(0, n), g: all[n]! };
  };

  it.each([1, 2])('%d in front: what stands behind takes half of a blow, a warder all of it', (n) => {
    const { f, warders, g } = guarded(n);
    const bursts = burstsOf(f, 'core:ward');
    strikeAll(f);
    expect(lastHit(f, g)).toBe(50);
    expect(f.fighter(g).life).toBe(950);
    for (const w of warders) expect(lastHit(f, w)).toBe(100);
    expect(bursts()).toBe(1);
  });

  it('of several the largest share counts; none once they are dead', () => {
    const f = fight(
      arena(
        [warder({ behaviour: { guard: { share: 0.2 } } }), foe('bulwark', 'core:warder', { behaviour: { guard: { share: 0.7 } } }), grunt()],
        [one(0.2, 1, '#arena:warders'), one(0.25, 1, '#arena:bulwarks'), one(0.35, 1, '#arena:grunts')],
      ),
    );
    f.step();
    f.hold();
    const [a, b, g] = f.enemies() as [number, number, number];
    strikeAll(f);
    expect(lastHit(f, g)).toBe(30);
    f.fighter(b).life = 0;
    f.step();
    strikeAll(f);
    expect(lastHit(f, g)).toBe(80);
    f.fighter(a).life = 0;
    f.step();
    strikeAll(f);
    expect(lastHit(f, g)).toBe(100);
  });

  it('one before the warder is not guarded', () => {
    const { f, warders, g } = guarded(1);
    f.put(g, 3);
    f.put(warders[0]!, 20);
    strikeAll(f);
    expect(lastHit(f, g)).toBe(100);
  });

  it('a blow from behind it lands whole; so does poison', () => {
    const { f, g } = guarded(1);
    const combat = createCombat(f.core);
    combat.behaviours = createBehaviours(f.core, combat);
    const hit = newSnapshot();
    addPart(hit, 'core:physical' as Id, 100);
    f.step();
    combat.deal(f.hero(), g, hit, 1);
    expect(f.fighter(g).life).toBe(950);
    combat.deal(f.hero(), g, hit, -1);
    expect(f.fighter(g).life).toBe(850);
    expect(f.hitsOn(g).map((h) => h.amount)).toEqual([50, 100]);
    f.core.api.effects.apply(g, [{ effect: 'core:poison' as Id, params: { dps: 60, seconds: 1 } }]);
    f.until(() => f.hitsOn(g).length === 3, 60);
    expect(lastHit(f, g)).toBe(30);
  });

  it.each([[100, 1], [1, 0.9]])('a guarded blow of %d (share %d) still does 1', (amount, share) => {
    const { f, g } = guarded(1, { behaviour: { guard: { share } } });
    strikeAll(f, amount);
    expect(lastHit(f, g)).toBe(1);
    expect(f.fighter(g).life).toBe(999);
  });

  it('two that change places are drawn sliding over from where each stood', () => {
    // The warder's model is narrower than the grunt's, so the two move by different distances.
    const f = fight(arena([warder({ sprite: 'core:hazard_mark' }), grunt()], [one(0.2, 1, '#arena:grunts'), one(0.3, 1, '#arena:warders')]));
    f.step();
    f.hold();
    const [g, w] = f.enemies() as [number, number];
    expect(f.pos(w).w).not.toBe(f.pos(g).w);
    const at = { g: 0, w: 0 };
    f.until(() => {
      if (f.enemies()[0] === w) return true;
      at.g = f.pos(g).x;
      at.w = f.pos(w).x;
      return false;
    });
    expect(Math.abs(f.pos(w).x + f.sprite(w).dx - at.w)).toBeLessThanOrEqual(0.51);
    expect(Math.abs(f.pos(g).x + f.sprite(g).dx - at.g)).toBeLessThanOrEqual(0.51);
  });

  it('a boss behind it is not guarded', () => {
    const f = fight(arena([warder()], []), { dungeon: 'arena:lair' });
    f.until(() => f.enemies().length === 2, 60 * 120);
    f.hold();
    const boss = f.ctx.bossQuery.ids[0]!;
    const add = f.enemies().find((e) => e !== boss)!;
    f.put(boss, 30);
    f.put(add, 10);
    f.step();
    strikeAll(f);
    expect(lastHit(f, boss)).toBe(100);
    expect(lastHit(f, add)).toBe(100);
  });

  it('does not queue: come up behind the others it takes the front, and nobody ever overlaps', () => {
    const f = fight(arena([warder(), grunt()], [one(0.2, 2, '#arena:grunts'), one(0.3, 1, '#arena:warders')]));
    f.step();
    f.hold();
    const w = f.enemies()[2]!;
    expect(f.fighter(w).ai).toBe('core:warder');
    for (let t = 0; t < 60 * 15; t++) {
      f.step();
      expectApart(f, `tick ${t}`);
    }
    expect(f.enemies()[0]).toBe(w);
    expect(f.gap(w)).toBeCloseTo(1);
    expect(f.hitsOn(f.hero()).some((h) => h.src === w)).toBe(true);
  });
});

describe('core:mender', () => {
  /** `n` grunts that stand stunned, then a mender about to look, before a hero that stands still. */
  const tended = (n: number, o: Data = {}): { f: Fight; allies: number[]; m: number } => {
    const f = fight(arena([mender(o), grunt()], [one(0.2, n, '#arena:grunts'), one(0.35, 1, '#arena:menders')]));
    f.step();
    f.hold();
    const all = f.enemies();
    for (const e of all.slice(0, n)) f.fighter(e).stunTicks = 1e9;
    return { f, allies: all.slice(0, n), m: all[n]! };
  };

  it('heals the one worst off, after its wind-up, every so often', () => {
    const { f, allies, m } = tended(2);
    const [a, b] = allies as [number, number];
    const bursts = burstsOf(f, 'core:mend');
    f.fighter(a).life = 700;
    f.fighter(b).life = 400;
    f.until(() => f.fighter(m).windup >= 0, 60 * 6);
    const began = f.sim.tickCount;
    expect(f.sprite(m).anim.action).toBe('cast');
    expect(bursts()).toBe(0);
    f.until(() => f.fighter(b).life !== 400, 60);
    expect(f.sim.tickCount - began).toBe(0.5 * TICK_HZ - 1);
    expect(f.fighter(b).life).toBe(600);
    expect(f.fighter(a).life).toBe(700);
    expect(bursts()).toBe(1);
    const healed = f.sim.tickCount;
    f.until(() => f.fighter(b).life !== 600, 60 * 7);
    expect(f.fighter(b).life).toBe(800);
    expect(f.sim.tickCount - healed).toBeGreaterThanOrEqual(5 * TICK_HZ);
    expect(f.hitsOn(f.hero())).toEqual([]);
  });

  it('ties go to the one nearest the hero', () => {
    const { f, allies } = tended(2);
    for (const e of allies) f.fighter(e).life = 500;
    f.until(() => allies.some((e) => f.fighter(e).life !== 500), 60 * 7);
    expect(allies.map((e) => f.fighter(e).life)).toEqual([700, 500]);
  });

  it('leaves alone one above its threshold, out of its range, or itself; its timer waits', () => {
    const { f, allies, m } = tended(2);
    const [a, b] = allies as [number, number];
    f.fighter(a).life = 950;
    f.fighter(b).life = 100;
    f.fighter(m).life = 100;
    f.fighter(m).speed = 0;
    f.put(b, 100);
    f.step(60 * 12);
    expect([a, b, m].map((e) => f.fighter(e).life)).toEqual([950, 100, 100]);
    // Ready since long ago: it starts the moment someone needs it.
    f.fighter(a).life = 500;
    f.step();
    expect(f.fighter(m).windup).toBeGreaterThan(0);
  });

  it('never heals above the maximum', () => {
    const { f, allies } = tended(1, { behaviour: { mend: { share: 1 } } });
    f.fighter(allies[0]!).life = 790;
    f.until(() => f.fighter(allies[0]!).life !== 790, 60 * 7);
    expect(f.fighter(allies[0]!).life).toBe(1000);
  });

  it('a boss is not healed', () => {
    const f = fight(arena([mender()], []), { dungeon: 'arena:lair' });
    f.until(() => f.enemies().length === 2, 60 * 120);
    f.hold();
    const boss = f.ctx.bossQuery.ids[0]!;
    f.fighter(boss).life = f.fighter(boss).maxLife * 0.1;
    f.step(60 * 12);
    expect(f.fighter(boss).life).toBe(f.fighter(boss).maxLife * 0.1);
  });

  it('keeps its distance and never strikes, until it is the last: then it fights, and the room ends', () => {
    const { f, allies, m } = tended(1);
    f.put(allies[0]!, 1);
    f.put(m, 30);
    f.step(60 * 6);
    expect(f.gap(m)).toBeLessThanOrEqual(16);
    expect(f.gap(m)).toBeGreaterThan(15);
    expect(f.hitsOn(f.hero())).toEqual([]);
    f.fighter(allies[0]!).life = 0;
    f.until(() => f.hitsOn(f.hero()).some((h) => h.src === m), 60 * 10);
    f.fighter(m).life = 0;
    f.until(() => f.ofType('core:room_cleared').length === 1, 60);
  });

  it('does not mend another mender', () => {
    const f = fight(arena([mender(), grunt()], [one(0.2, 1, '#arena:grunts'), one(0.3, 2, '#arena:menders')]));
    f.step();
    f.hold();
    const [g, a, b] = f.enemies() as [number, number, number];
    f.fighter(g).stunTicks = 1e9;
    f.fighter(a).life = f.fighter(b).life = 100;
    f.step(60 * 12);
    expect([a, b].map((e) => f.fighter(e).life)).toEqual([100, 100]);
    expect(f.hitsOn(f.hero())).toEqual([]);
  });

  it('only menders left, of much life: they fight, mend nobody, and the room ends', () => {
    const f = fight(arena([mender({ life: 400 })], [one(0.3, 2)]));
    f.step();
    const mends = burstsOf(f, 'core:mend');
    f.until(() => f.ofType('core:room_cleared').length === 1, 60 * 240);
    expect(f.killed()).toHaveLength(2);
    expect(new Set(f.hitsOn(f.hero()).map((h) => h.src)).size).toBe(2);
    expect(mends()).toBe(0);
  });

  it('stunned in the cast: that heal is lost, and its timer starts again', () => {
    const { f, allies, m } = tended(1);
    f.fighter(allies[0]!).life = 400;
    f.until(() => f.fighter(m).windup >= 0, 60 * 6);
    f.step(5);
    stun(f, m, 0.2);
    f.step(5 * TICK_HZ);
    expect(f.fighter(allies[0]!).life).toBe(400);
    f.until(() => f.fighter(allies[0]!).life === 600, 60);
  });

  it('an ally that died meanwhile gets nothing', () => {
    const { f, allies, m } = tended(2);
    f.fighter(allies[0]!).life = 400;
    f.until(() => f.fighter(m).windup >= 0, 60 * 6);
    f.fighter(allies[0]!).life = 0;
    f.step(60);
    expect(f.killed()).toHaveLength(1);
    expect(f.fighter(allies[1]!).life).toBe(1000);
  });

  it('heals pay nothing: a healed enemy gives its xp once', () => {
    const { f, allies } = tended(1);
    f.fighter(allies[0]!).life = 400;
    f.until(() => f.fighter(allies[0]!).life === 600, 60 * 7);
    expect(f.state()!.found.xp).toBe(0);
    f.fighter(allies[0]!).life = 0;
    f.step(5);
    expect(f.state()!.found.xp).toBe(3);
    expect(f.killed()).toHaveLength(1);
  });
});

describe('a boss with one of these ais', () => {
  it.each(['core:bomber', 'core:charger', 'core:warder', 'core:mender'])('%s: it fights like melee', (ai) => {
    const mod = arena([grunt()], []);
    (mod.data['data/bosses/keeper.json'] as Data[])[0]!.phases = [{ below: 1, ai }];
    const f = fight(mod, { dungeon: 'arena:lair' });
    f.until(() => f.ctx.bossQuery.ids.length > 0 && f.hitsOn(f.hero()).length === 2, 60 * 120);
    const boss = f.ctx.bossQuery.ids[0]!;
    expect(f.fighter(boss)).toMatchObject({ ai, mode: 0, rush: 0 });
    expect(f.gap(boss)).toBeCloseTo(1);
  });
});

describe('warders and menders with a hands-off hero', () => {
  it('a room of both ends in time, whoever of them is left last', () => {
    const plain = { life: 22, attack: { damage: 4, type: 'core:physical', interval: 1.8, range: 1, windup: 0.4 } };
    const f = fight(arena([warder(plain), mender(plain)], [one(0.4, 2, '#arena:warders'), one(0.6, 2, '#arena:menders')]), { immortal: false });
    f.until(() => f.ofType('core:room_cleared').length > 0, 60 * 120);
    expect(f.killed()).toHaveLength(4);
    expect(f.ofType('core:hero_died')).toEqual([]);
  });
});

describe('all six in one room', () => {
  const KINDS = ['bomber', 'splitter', 'lurker', 'charger', 'warder', 'mender'];
  /** The event log of the first room fought by the app at `speed`, drawn or not. */
  const run = (speed: number, draw: boolean): string[] => {
    const input = new InputMap(DEFAULT_BINDINGS);
    const account = newAccount();
    createSlot(account, 0, 'Ada', 'core:warden' as Id);
    account.slots[0]!.hero = encode(HeroSaveDef, equipped({ ...newHero(), companion: { id: 'core:shieldbearer' as Id, vigour: 0, arms: 0, ability: 2 } }));
    const room = arena([bomber({ life: 60 }), splitter({ life: 80 }), lurker({ life: 60 }), charger({ life: 60 }), warder({ life: 60 }), mender({ life: 60 })], KINDS.map((id) => ({ enemies: `#arena:${id}s`, count: [2, 4], at: [0.2, 1] })));
    const game = createGame({ input, kv: null, account, seed: 1, installed: { mods: [room], withScript: new Set() } });
    const core: Core = { api: createModApi(game.sim, game.host, 'core') };
    if (!draw) game.host.stack!.draw = () => {};
    const log: string[] = [];
    for (const type of EVENTS) game.sim.events.on(type, (p) => log.push(`${game.sim.tickCount} ${type} ${JSON.stringify(p)}`), 'tests');
    game.frame(1 / TICK_HZ);
    game.sim.events.emit('core:start_delve', { dungeon: 'arena:hall', depth: 1, seed: 5 });
    const ctx = delveContext(core);
    // Where everyone stands and what it is doing, each tick, and who was healed or guarded.
    core.api.systems.add('probe', 99, () => {
      for (const e of ctx.fighterQuery.ids) {
        const f = ctx.fighters.get(e)!;
        log.push(`${game.sim.tickCount} ${f.ai || 'hero'} mode ${f.mode} at ${ctx.pos.get(e)!.x} life ${f.life}`);
      }
    });
    const particles = ctx.scene.particles;
    const emit = particles.emit.bind(particles);
    vi.spyOn(particles, 'emit').mockImplementation((def, x, y, rng) => {
      emit(def, x, y, rng);
      for (const id of ['core:mend', 'core:ward']) if (def === core.api.registries.get('emitters', id as Id)) log.push(`${game.sim.tickCount} burst ${id}`);
    });
    const h = ctx.fighters.get(ctx.hero)!;
    h.life = h.maxLife = 1e6;
    ctx.speedIndex = ctx.config().speeds.indexOf(speed);
    applySpeed(core, ctx);
    expect(game.host.speed).toBe(speed);
    let cleared = 0;
    game.sim.events.on('core:room_cleared', () => (cleared ||= log.length), 'tests');
    for (let i = 0; i < 60 * 180 && cleared === 0; i++) game.frame(1 / TICK_HZ);
    expect(cleared).toBeGreaterThan(0);
    return log.slice(0, cleared);
  };

  it('fights the same at any speed: 1×, 3× and undrawn give one event log', () => {
    const a = run(1, true);
    for (const id of KINDS) expect(a.some((l) => l.includes('core:killed') && l.includes(`arena:${id}`)), id).toBe(true);
    expect(a.some((l) => l.includes('core:killed') && l.includes('"summoned":true'))).toBe(true);
    // Each new step was taken: a rush, a change of places, a cast; someone was healed, someone guarded.
    for (const step of ['core:charger mode 2', 'core:warder mode 1', 'core:mender mode 1', 'burst core:mend', 'burst core:ward']) expect(a.some((l) => l.includes(step)), step).toBe(true);
    // The first line that differs, if any (the logs are too long to print whole).
    const differs = (b: string[]): unknown => {
      const at = a.findIndex((l, k) => l !== b[k]);
      return at < 0 && a.length === b.length ? null : [a[at], b[at], a.length, b.length];
    };
    expect(differs(run(3, true))).toBeNull();
    expect(differs(run(1, false))).toBeNull();
  });
});
