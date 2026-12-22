import { afterEach, describe, expect, it, vi } from 'vitest';
import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { DELVE, FIGHTER, POS, UNIT, type DelveState, type Fighter, type Pos, type Unit } from '../../src/mods/core/delve/components';
import { SCENE_ROWS } from '../../src/mods/core/delve/backdrop';
import { delveContext } from '../../src/mods/core/delve/context';
import { HeroSaveDef, newHero, type HeroSave } from '../../src/mods/core/game/hero';
import { MOD_FAILED_EVENT, type Id, type LoadedMod, type ModApi, type World } from '../../src/sdk/index';
import { bootCore, keysOnly, type CoreBoot } from './boot';

const WARDEN = 'core:warden' as Id;
const HEXWRIGHT = 'core:hexwright' as Id;

afterEach(() => vi.restoreAllMocks());

type EnemyData = Record<string, unknown>;

/** A melee enemy that hardly hurts and hardly dies: for watching how fights move. */
const grunt = (o: EnemyData = {}): EnemyData => ({
  id: 'grunt',
  tags: ['#arena:foes'],
  name: 'Grunt',
  sprite: 'core:skeleton',
  life: 100000,
  ai: 'core:melee',
  attack: { damage: 1, type: 'core:physical', interval: 1, range: 1, windup: 0.3 },
  speed: 8,
  xp: 3,
  ...o,
});

const archer = (o: EnemyData = {}): EnemyData => ({
  id: 'archer',
  tags: ['#arena:foes'],
  name: 'Archer',
  sprite: 'core:skeleton_archer',
  life: 100000,
  ai: 'core:ranged',
  attack: { damage: 2, type: 'core:physical', interval: 2, range: 30, windup: 0.4, projectile: { sprite: 'core:arrow', speed: 30 } },
  speed: 8,
  xp: 3,
  ...o,
});

const caster = (o: EnemyData = {}): EnemyData => ({
  id: 'caster',
  tags: ['#arena:foes'],
  name: 'Caster',
  sprite: 'core:cultist',
  life: 100000,
  ai: 'core:caster',
  attack: { damage: 5, type: 'core:shadow', interval: 3, range: 30, windup: 0.5, hazard: { warn: 1, width: 6 } },
  speed: 8,
  xp: 3,
  ...o,
});

interface Pack {
  enemies: string;
  count: [number, number];
  at: [number, number];
}

/** A mod with one dungeon `arena:hall`: a fight room with `packs`, then the stairs. */
function arena(enemies: EnemyData[], packs: Pack[], extra: Partial<LoadedMod> = {}): LoadedMod {
  return {
    manifest: { id: 'arena', name: 'Arena', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
    data: {
      'data/dungeons/hall.json': [{ id: 'hall', name: 'Hall', rooms: '#arena:rooms', backdrop: 'core:crypt_walls', floorRooms: [2, 2], bossEvery: 0 }],
      'data/rooms/hall.json': [
        { id: 'pit', tags: ['#arena:rooms'], kind: 'fight', width: 220, packs },
        { id: 'down', tags: ['#arena:rooms'], kind: 'stairs', width: 100 },
      ],
      'data/enemies/foes.json': enemies,
    },
    builtIn: false,
    ...extra,
  };
}

const one = (at = 0.5, n = 1): Pack[] => [{ enemies: '#arena:foes', count: [n, n], at: [at, at] }];

interface Fight extends CoreBoot {
  events: [string, unknown, number][];
  state(): DelveState | undefined;
  hero(): number;
  heroFighter(): Fighter;
  enemies(): number[];
  fighter(e: number): Fighter;
  pos(e: number): Pos;
  saved(): HeroSave;
  /** Steps until `done()` holds; fails after `max` ticks. */
  until(done: () => boolean, max?: number): void;
  ofType(type: string): unknown[];
}

function fight(
  mod: LoadedMod,
  opts: { cls?: Id; seed?: number; hero?: HeroSave; immortal?: boolean; extra?: LoadedMod[]; depth?: number; settings?: Record<string, unknown> } = {},
): Fight {
  const acc: AccountSave = newAccount();
  createSlot(acc, 0, 'Ada', opts.cls ?? WARDEN);
  acc.slots[0]!.hero = encode(HeroSaveDef, keysOnly(opts.hero ?? newHero()));
  const b = bootCore(1, [mod, ...(opts.extra ?? [])], 'core:title' as Id, {}, {}, acc);
  if (opts.settings !== undefined) b.core.api.settings.set('core', { ...(b.core.api.settings.get('core') as object), ...opts.settings });
  const events: [string, unknown, number][] = [];
  for (const type of ['core:room_entered', 'core:room_cleared', 'core:hit', 'core:killed', 'core:hero_died', 'core:delve_end', 'core:floor_done', MOD_FAILED_EVENT])
    b.sim.events.on(type, (p) => events.push([type, structuredClone(p), b.sim.tickCount]), 'tests');
  b.stack.push('core:hub' as Id);
  b.sim.events.emit('core:start_delve', { dungeon: 'arena:hall', depth: opts.depth ?? 1, seed: opts.seed ?? 11 });
  expect(b.stack.top()).toBe('core:delve');
  const ent = b.world.entities;
  const delves = ent.component<DelveState>(DELVE);
  const delveQuery = ent.defineQuery(DELVE);
  const fighters = ent.component<Fighter>(FIGHTER);
  const units = ent.component<Unit>(UNIT);
  const posOf = ent.component<Pos>(POS);
  const unitQuery = ent.defineQuery(FIGHTER, UNIT, POS);
  const f: Fight = {
    ...b,
    events,
    state: () => {
      const e = delveQuery.ids[0];
      return e === undefined ? undefined : delves.get(e);
    },
    hero: () => unitQuery.ids.find((e) => units.get(e)!.team === 0)!,
    heroFighter: () => fighters.get(f.hero())!,
    enemies: () => unitQuery.ids.filter((e) => units.get(e)!.team === 1).sort((a, c) => posOf.get(a)!.x - posOf.get(c)!.x),
    fighter: (e) => fighters.get(e)!,
    pos: (e) => posOf.get(e)!,
    saved: () => decode(HeroSaveDef, acc.slots[0]!.hero),
    until(done, max = 60 * 60) {
      for (let i = 0; i < max; i++) {
        if (done()) return;
        b.step();
      }
      throw new Error('never happened');
    },
    ofType: (type) => events.filter(([t]) => t === type).map(([, p]) => p),
  };
  if (opts.immortal !== false) {
    const h = f.heroFighter();
    h.life = h.maxLife = 1e9;
  }
  return f;
}

/** Columns between the right edge of the unit at `a` and the left edge of the unit at `b` (b to the right). */
const gapOf = (a: Pos, b: Pos): number => b.x - (b.w >> 1) - (a.x - (a.w >> 1) + a.w);

describe('enemies come at the hero and attack', () => {
  it('a room spawns its packs; they approach, and melee enemies queue with at most meleeSlots striking, never overlapping', () => {
    const f = fight(arena([grunt()], one(0.3, 5)));
    expect(f.enemies()).toHaveLength(5);
    const slots = f.core.api.settings.get('core') as { meleeSlots: number };
    let most = 0;
    let hits = 0;
    for (let t = 0; t < 60 * 20; t++) {
      f.step();
      const list = [f.hero(), ...f.enemies()];
      for (let k = 1; k < list.length; k++) expect(gapOf(f.pos(list[k - 1]!), f.pos(list[k]!)), `tick ${t}`).toBeGreaterThanOrEqual(-1e-9);
      const striking = f.enemies().filter((e) => f.fighter(e).windup >= 0).length;
      expect(striking).toBeLessThanOrEqual(slots.meleeSlots);
      most = Math.max(most, striking);
    }
    hits = f.ofType('core:hit').filter((p) => (p as { dst: number }).dst === f.hero()).length;
    expect(most).toBe(slots.meleeSlots);
    expect(hits).toBeGreaterThan(10);
    // The blows come from the two at the front of the queue only.
    const sources = new Set(f.ofType('core:hit').filter((p) => (p as { dst: number }).dst === f.hero()).map((p) => (p as { src: number }).src));
    expect([...sources].sort()).toEqual(f.enemies().slice(0, slots.meleeSlots).sort());
  });

  it('the hero stops, fights the enemy in front, kills it, and walks on; the room is cleared', () => {
    const f = fight(arena([grunt({ life: 40 })], one(0.4)), { immortal: false });
    const e = f.enemies()[0]!;
    f.until(() => f.heroFighter().windup >= 0);
    const x = f.pos(f.hero()).x;
    let at = 0;
    f.until(() => {
      if (f.ofType('core:killed').length === 1) return true;
      at = f.pos(e).x;
      return false;
    });
    expect(f.pos(f.hero()).x).toBe(x);
    // Where it fell (its drops lie there).
    expect(f.ofType('core:killed')[0]).toEqual({ e, def: 'arena:grunt', by: f.hero(), x: at, summoned: false, boss: false });
    expect(f.state()!.found.xp).toBe(3);
    expect(f.ofType('core:room_cleared')).toHaveLength(1);
    f.step(30);
    expect(f.pos(f.hero()).x).toBeGreaterThan(x);
  });

  it('an archer stops at its range and shoots arrows that travel to the hero and hit', () => {
    const f = fight(arena([archer()], one(0.5)));
    const a = f.enemies()[0]!;
    const ctx = delveContext(f.core);
    f.until(() => ctx.arena.projectiles.some((p) => p.active));
    const p = ctx.arena.projectiles.find((q) => q.active)!;
    const x0 = p.x;
    expect(p.sprite?.model.name).toBe('arrow');
    f.step(5);
    expect(p.x).toBeLessThan(x0);
    expect(gapOf(f.pos(f.hero()), f.pos(a))).toBeLessThanOrEqual(30);
    expect(gapOf(f.pos(f.hero()), f.pos(a))).toBeGreaterThan(10);
    f.until(() => f.ofType('core:hit').length > 0);
    expect(f.ofType('core:hit')[0]).toMatchObject({ src: a, dst: f.hero(), type: 'core:physical' });
  });

  it('a projectile whose target died flies on and vanishes without hitting anything', () => {
    const f = fight(arena([grunt({ life: 1000, speed: 1, attack: { damage: 1, type: 'core:physical', interval: 1, range: 1, windup: 0.3 } })], one(0.3)), { cls: HEXWRIGHT });
    const ctx = delveContext(f.core);
    f.until(() => ctx.arena.projectiles.some((p) => p.active));
    const e = f.enemies()[0]!;
    f.fighter(e).life = 0;
    f.step();
    expect(f.ofType('core:killed')).toHaveLength(1);
    const hits = f.ofType('core:hit').length;
    f.until(() => !ctx.arena.projectiles.some((p) => p.active), 60 * 10);
    expect(f.ofType('core:hit')).toHaveLength(hits);
  });

  it("a caster's hazard is telegraphed: it warns for its warn time before it does damage", () => {
    const f = fight(arena([caster()], one(0.5)));
    const ctx = delveContext(f.core);
    f.until(() => ctx.arena.hazards.some((h) => h.active));
    // Placed on the tick just run; the hero stands still from here so the hazard can find it.
    const placed = f.sim.tickCount - 1;
    f.state()!.stopAt = f.pos(f.hero()).x;
    const hz = ctx.arena.hazards.find((h) => h.active)!;
    // Its own mark lies on the ground across its whole width, one below the floor line the units stand on.
    const marks = hz.marks.slice(0, hz.markCount);
    expect(marks.map((m) => m!.model.name)).toEqual(Array(6).fill('hazard_mark'));
    expect(marks.map((m) => m!.y)).toEqual(Array(6).fill(SCENE_ROWS.floor + 1));
    expect(marks.map((m) => m!.x)).toEqual([0, 1, 2, 3, 4, 5].map((i) => Math.round(hz.x - 3) + i));
    f.until(() => f.ofType('core:hit').length > 0);
    const [, hit, tick] = f.events.find(([t]) => t === 'core:hit')!;
    expect(tick - placed).toBe(60); // warn: 1 s
    expect(hit).toMatchObject({ src: f.enemies()[0], dst: f.hero(), type: 'core:shadow' });
    // The strike takes the marks away.
    expect(hz.markCount).toBe(0);
    expect(hz.marks.every((m) => m === null)).toBe(true);
  });

  it('no more than maxEnemiesOnScreen are in the room at once; the rest enter as others fall', () => {
    const f = fight(arena([grunt({ life: 1 })], one(0.6, 12)));
    const max = (f.core.api.settings.get('core') as { maxEnemiesOnScreen: number }).maxEnemiesOnScreen;
    expect(f.enemies()).toHaveLength(max);
    let seen = 0;
    f.until(() => {
      expect(f.enemies().length).toBeLessThanOrEqual(max);
      seen = f.ofType('core:killed').length;
      return f.ofType('core:room_cleared').length > 0;
    });
    expect(seen).toBe(12);
  });

  it('enemies grow with depth by the dungeon scaling', () => {
    const f = fight(arena([grunt({ life: 100, attack: { damage: 10, type: 'core:physical', interval: 1, range: 1, windup: 0.3 } })], one(0.5)), { depth: 3 });
    const e = f.fighter(f.enemies()[0]!);
    expect(e.maxLife).toBe(124);
    expect(e.life).toBe(124);
    expect(e.damage).toBeCloseTo(11.6);
    expect(e.xp).toBeCloseTo(3.6);
  });
});

describe('no room hangs', () => {
  /** Steps until the fight room is cleared; fails (with what is left) after `max` ticks. */
  const clears = (f: Fight, max = 60 * 120): void => {
    for (let i = 0; i < max && f.ofType('core:room_cleared').length === 0; i++) f.step();
    const left = f.enemies().map((e) => [Math.round(f.pos(e).x), f.fighter(e).aggro]);
    expect({ cleared: f.ofType('core:room_cleared').length, killed: f.ofType('core:killed').length, left }).toMatchObject({ cleared: 1, left: [] });
  };

  it('a pack at the far end of the room larger than maxEnemiesOnScreen is all fought (late ones enter beyond aggroRange)', () => {
    for (const foe of [grunt({ life: 1 }), archer({ life: 1 })]) {
      const f = fight(arena([foe], one(1, 12)));
      clears(f);
      expect(f.ofType('core:killed')).toHaveLength(12);
    }
  });

  it('a small aggroRange and few enemies on screen still clear a room', () => {
    const f = fight(arena([grunt({ life: 1 }), archer({ life: 1 })], [{ enemies: '#arena:foes', count: [10, 10], at: [0.3, 1] }]), { settings: { aggroRange: 4, maxEnemiesOnScreen: 1 } });
    clears(f);
    expect(f.ofType('core:killed')).toHaveLength(10);
  });

  it('an enemy the hero can never reach is pulled in even when it has not noticed the hero', () => {
    const f = fight(arena([grunt({ life: 1 })], one(1)), { settings: { aggroRange: 4 } });
    const e = f.enemies()[0]!;
    const x = f.pos(e).x;
    f.until(() => f.pos(e).x < x);
    expect(f.fighter(e).aggro).toBe(false);
    expect(gapOf(f.pos(f.hero()), f.pos(e))).toBeGreaterThan(4);
    clears(f);
  });

  it('last resort: a room where nothing happens for a while has its enemies come at the hero whatever their ai does', () => {
    const lazy: LoadedMod = {
      manifest: { id: 'lazy', name: 'Lazy', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
      data: {},
      builtIn: false,
      entry: (api: ModApi) => {
        api.registries.add('ai', 'stay', (w: World, e: number) => {
          const me = w.entities.component<Fighter>(FIGHTER).get(e)!;
          me.speed = 0;
          me.advance = false;
          me.strike = false;
        });
      },
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fight(arena([grunt({ life: 1, ai: 'lazy:stay' })], one(1)), { extra: [lazy] });
    clears(f);
    expect(f.ofType('core:killed')).toHaveLength(1);
    expect(warn.mock.calls.flat().join('\n')).toMatch(/drawn to the hero/);
  });
});

describe('content that is missing or broken still fights', () => {
  it('an enemy whose sprite and ai are not loaded is drawn as the fallback block, moves and attacks as melee', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fight(arena([grunt({ sprite: 'arena:nope', ai: 'arena:nothing' })], one(0.3)));
    const e = f.enemies()[0]!;
    expect(delveContext(f.core).units.get(e)!.sprite!.model.name).toBe('arena:nope');
    f.until(() => f.ofType('core:hit').some((p) => (p as { src: number }).src === e));
    f.screen();
    expect(warn.mock.calls.flat().join('\n')).toMatch(/arena:nothing/);
  });

  it('a third-party ai that throws is isolated: its mod is reported failed once, the enemy fights on with the default', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const boom: LoadedMod = {
      manifest: { id: 'boomer', name: 'Boomer', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
      data: {},
      builtIn: false,
      entry: (api: ModApi) => {
        api.registries.add('ai', 'boom', () => {
          throw new Error('kaboom');
        });
      },
    };
    const f = fight(arena([grunt({ ai: 'boomer:boom' })], one(0.3)), { extra: [boom] });
    const e = f.enemies()[0]!;
    f.until(() => f.ofType('core:hit').some((p) => (p as { src: number }).src === e));
    const failed = f.ofType(MOD_FAILED_EVENT) as { mod: string; reason: string }[];
    expect(failed).toHaveLength(1);
    expect(failed[0]!.mod).toBe('boomer');
    expect(failed[0]!.reason).toMatch(/boomer:boom/);
    expect(f.fighter(e).ai).toBe('core:melee');
    expect(warn).toHaveBeenCalled();
  });
});

/** A test system that runs `fn` once, on the tick `when()` first holds, after the hero walked (order 11) and before combat. */
function onTick(f: Fight, when: (w: World) => boolean, fn: (w: World) => void): void {
  let done = false;
  f.sim.addSystem({
    id: 'tests:hook' as Id,
    order: 11,
    owner: 'tests',
    tick: () => {
      if (done || !when(f.world)) return;
      done = true;
      fn(f.world);
    },
  });
}

/** Steps until the delve has ended (the death animation played out). */
function untilEnded(f: Fight): void {
  f.until(() => f.state() === undefined, 60 * 30);
}

describe('the hero dies', () => {
  it('a killing blow plays the death, then the delve ends as died: a share of gold lost, xp and items kept, back in the hub', () => {
    const f = fight(arena([grunt({ attack: { damage: 500, type: 'core:physical', interval: 1, range: 1, windup: 0.3 } })], one(0.3)), { immortal: false, settings: { death: { retrySeconds: 0, lossShare: 0.5 } } });
    f.state()!.found.gold = 41;
    const startTick = f.state()!.startTick;
    // Experience earned goes into the hero at once; `found.xp` counts it for the delve's summary.
    f.state()!.found.xp = 7;
    delveContext(f.core).heroSave!.xp = 7;
    f.until(() => f.ofType('core:hero_died').length > 0);
    const died = f.sim.tickCount;
    expect(f.state()!.phase).toBe('dying');
    expect(delveContext(f.core).units.get(f.hero())!.sprite!.anim.action).toBe('die');
    expect(f.ofType('core:delve_end')).toHaveLength(0);
    // The outcome is already written: a game closed now keeps it.
    expect(f.saved()).toMatchObject({ gold: 21, xp: 7, checkpoint: null });
    untilEnded(f);
    expect(f.sim.tickCount - died).toBeGreaterThan(30);
    expect(f.ofType('core:delve_end')).toEqual([
      { reason: 'died', dungeon: expect.any(String), depth: 1, startDepth: 1, kept: { gold: 21, materials: {}, items: 0, xp: 7 }, lost: { gold: 20, materials: {}, items: 0, xp: 0 }, kills: 0, levels: 0, bosses: [], ticks: expect.any(Number) },
    ]);
    // The time it took is counted to the fall, not to the end of its animation.
    const ticks = (f.ofType('core:delve_end')[0] as { ticks: number }).ticks;
    expect(ticks).toBeGreaterThan(0);
    expect(ticks).toBeLessThanOrEqual(died - startTick);
    f.frame();
    expect(f.stack.top()).toBe('core:summary'); // The delve's summary, over the town.
  });

  it('dies on the tick the last enemy dies: both die, exactly one delve_end (died), the room is not cleared', () => {
    const f = fight(arena([grunt({ life: 5 })], one(0.3)), { immortal: false });
    f.until(() => f.heroFighter().windup >= 0 && f.enemies().length === 1);
    const e = f.enemies()[0]!;
    const hero = f.heroFighter();
    const foe = f.fighter(e);
    hero.life = 1;
    foe.life = 1;
    hero.windup = 1;
    foe.windup = 1;
    foe.target = f.hero();
    foe.cooldown = 99;
    f.step();
    expect(f.ofType('core:killed')).toHaveLength(1);
    expect(f.ofType('core:hero_died')).toHaveLength(1);
    untilEnded(f);
    expect(f.ofType('core:room_cleared')).toHaveLength(0);
    expect(f.ofType('core:delve_end')).toHaveLength(1);
    expect(f.ofType('core:delve_end')[0]).toMatchObject({ reason: 'died' });
  });

  it('dies on the tick the room exit is reached: no next room, no stairs checkpoint, one delve_end (died)', () => {
    const f = fight(arena([grunt({ life: 1 })], one(0.3)));
    f.until(() => f.ofType('core:room_cleared').length > 0);
    const s = f.state()!;
    const entered = f.ofType('core:room_entered').length;
    onTick(
      f,
      () => f.pos(f.hero()).x >= s.doorX,
      () => {
        f.heroFighter().life = 0;
      },
    );
    untilEnded(f);
    expect(f.ofType('core:room_entered')).toHaveLength(entered);
    expect(f.ofType('core:floor_done')).toHaveLength(0);
    expect(f.ofType('core:delve_end')).toEqual([expect.objectContaining({ reason: 'died' })]);
    expect(f.saved().checkpoint).toBeNull();
  });

  it('dies while an arrow is in flight: the arrow does nothing more, one delve_end (died)', () => {
    const f = fight(arena([archer()], one(0.5)));
    const ctx = delveContext(f.core);
    f.until(() => ctx.arena.projectiles.some((p) => p.active));
    f.heroFighter().life = 0;
    f.step();
    expect(f.ofType('core:hero_died')).toHaveLength(1);
    const hits = f.ofType('core:hit').length;
    untilEnded(f);
    expect(f.ofType('core:hit')).toHaveLength(hits);
    expect(f.ofType('core:delve_end')).toEqual([expect.objectContaining({ reason: 'died' })]);
  });

  it('two blows land on the same tick: both are dealt, the hero dies once', () => {
    const f = fight(arena([grunt({ attack: { damage: 70, type: 'core:physical', interval: 5, range: 1, windup: 0.3 } })], one(0.3, 2)), { immortal: false });
    f.until(() => f.enemies().every((e) => gapOf(f.pos(f.hero()), f.pos(e)) <= 8));
    const [a, b] = f.enemies();
    for (const e of [a!, b!]) {
      const x = f.fighter(e);
      x.windup = 1;
      x.target = f.hero();
      x.cooldown = 99;
    }
    f.heroFighter().life = 100;
    f.world.stats(f.hero()).setBase('core:block' as Id, 0);
    const tick = f.sim.tickCount; // the tick the next step runs
    f.step();
    const blows = f.events.filter(([t, p, k]) => t === 'core:hit' && k === tick && (p as { dst: number }).dst === f.hero());
    expect(blows.map(([, p]) => (p as { src: number }).src).sort()).toEqual([a, b].sort());
    expect(f.ofType('core:hero_died')).toHaveLength(1);
    untilEnded(f);
    expect(f.ofType('core:delve_end')).toHaveLength(1);
  });

  it('leaving (Abandon in the pause screen) while the death plays ends the delve once, as died', () => {
    const f = fight(arena([grunt()], one(0.3)), { settings: { death: { retrySeconds: 0, lossShare: 0.5 } } });
    f.state()!.found.gold = 10;
    f.heroFighter().life = 0;
    f.step();
    expect(f.state()!.phase).toBe('dying');
    f.press('pause');
    f.frame();
    f.press('down');
    f.frame();
    f.press('confirm');
    f.frame();
    expect(f.ofType('core:delve_end')).toEqual([expect.objectContaining({ reason: 'died', lost: expect.objectContaining({ gold: 5 }) })]);
    f.frame(3);
    expect(f.stack.top()).toBe('core:summary'); // The delve's summary, over the town.
  });
});

describe('every room of the core dungeons resolves its packs', () => {
  it('each pack tag of a non-boss room names at least one enemy, and every enemy fights with loaded content', () => {
    const b = bootCore(1);
    const regs = b.world.registries;
    for (const id of regs.ids('rooms')) {
      const room = regs.get<{ kind: string; packs?: { enemies: Id }[] }>('rooms', id)!;
      for (const pack of room.packs ?? []) expect(regs.resolve('enemies', pack.enemies).length, `${id} ${pack.enemies}`).toBeGreaterThan(0);
    }
    expect(regs.resolve('enemies', '#core:enemies' as never).length).toBeGreaterThanOrEqual(10);
    for (const id of regs.ids('enemies')) {
      const e = regs.get<{ sprite: Id; ai: Id; palette?: string; attack: { projectile?: { sprite: Id } } }>('enemies', id)!;
      expect(regs.get('sprites', e.sprite), `${id} sprite`).toBeDefined();
      expect(regs.get('ai', e.ai), `${id} ai`).toBeDefined();
      if (e.palette?.includes(':')) expect(regs.get('palettes', e.palette as Id), `${id} palette`).toBeDefined();
      if (e.attack.projectile) expect(regs.get('sprites', e.attack.projectile.sprite), `${id} projectile`).toBeDefined();
    }
  });
});

describe('mod data is bounded', () => {
  it('a room has at most PACK_LIMITS.maxPacks packs of at most PACK_LIMITS.maxCount enemies', async () => {
    const { PACK_LIMITS, RoomDefSchema } = await import('../../src/mods/core/game/defs');
    const pack = { enemies: '#core:undead', count: [1, PACK_LIMITS.maxCount], at: [0, 1] };
    expect(RoomDefSchema.safeParse({ kind: 'fight', width: 100, packs: [pack] }).success).toBe(true);
    expect(RoomDefSchema.safeParse({ kind: 'fight', width: 100, packs: [{ ...pack, count: [1, PACK_LIMITS.maxCount + 1] }] }).success).toBe(false);
    expect(RoomDefSchema.safeParse({ kind: 'fight', width: 100, packs: Array.from({ length: PACK_LIMITS.maxPacks + 1 }, () => pack) }).success).toBe(false);
  });

  it('dungeon scaling coefficients are capped, so depth maths stays finite', async () => {
    const { DungeonDefSchema, SCALING_MAX } = await import('../../src/mods/core/game/defs');
    const base = { name: 'X', rooms: '#x:rooms', backdrop: 'x:walls' };
    expect(DungeonDefSchema.safeParse({ ...base, scaling: { life: SCALING_MAX } }).success).toBe(true);
    for (const key of ['life', 'damage', 'xp', 'ilvlPerDepth'])
      expect(DungeonDefSchema.safeParse({ ...base, scaling: { [key]: 1e308 } }).success, key).toBe(false);
  });

  it('an enemy whose wind-up is longer than its interval, or with both a projectile and a hazard, is refused', async () => {
    const { EnemyDefSchema } = await import('../../src/mods/core/game/defs');
    const ok: EnemyData = { ...grunt(), id: undefined, tags: undefined };
    expect(EnemyDefSchema.safeParse(ok).success).toBe(true);
    expect(EnemyDefSchema.safeParse({ ...ok, attack: { ...(ok.attack as object), windup: 2, interval: 1 } }).success).toBe(false);
    expect(EnemyDefSchema.safeParse({ ...ok, attack: { ...(ok.attack as object), projectile: { sprite: 'core:arrow', speed: 10 }, hazard: { warn: 1, width: 4 } } }).success).toBe(false);
    expect(EnemyDefSchema.safeParse({ ...ok, life: Infinity }).success).toBe(false);
  });
});

describe('pictures of a fight stay bounded', () => {
  it('damage numbers as text are cached up to NUMBER_TEXTS values, and read the same after the cache is renewed', async () => {
    const { NUMBER_TEXTS, cachedNumberTexts, numberText } = await import('../../src/mods/core/delve/fx');
    for (let n = 0; n < NUMBER_TEXTS * 3; n++) {
      expect(numberText(n, n % 2 === 0)).toBe(n % 2 === 0 ? `${n}!` : String(n));
      expect(cachedNumberTexts()).toBeLessThanOrEqual(NUMBER_TEXTS);
    }
    expect(numberText(7, false)).toBe('7');
  });
});

describe('third-party code that destroys units mid-fight', () => {
  /** A mod whose `entry` is `fn`. */
  const scripted = (fn: (api: ModApi) => void): LoadedMod => ({
    manifest: { id: 'killer', name: 'Killer', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
    data: {},
    builtIn: false,
    entry: fn,
  });

  it('a core:hit listener that destroys the struck enemy: combat stays, the room is cleared, the delve walks on', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const killer = scripted((api) => {
      const units = api.world.entities.component<Unit>(UNIT);
      api.events.on('core:hit', (p: { dst: number }) => {
        if (units.get(p.dst)?.team === 1) api.world.entities.destroy(p.dst);
      });
    });
    const f = fight(arena([grunt()], one(0.3, 3)), { extra: [killer] });
    f.until(() => f.ofType('core:room_cleared').length > 0);
    expect(f.sim.systemIds()).toContain('core:combat');
    expect(err).not.toHaveBeenCalled();
    expect(f.state()!.phase).not.toBe('ended');
  });

  it('an effect handler that destroys the hero ends the delve once as closed; combat stays for the next delve', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const killer = scripted((api) => {
      api.effects.register('zap', (w: World, t: number) => w.entities.destroy(t));
    });
    const zapper = grunt({ attack: { damage: 1, type: 'core:physical', interval: 1, range: 1, windup: 0.3, cast: [{ effect: 'killer:zap' }] } });
    const f = fight(arena([zapper], one(0.3)), { extra: [killer] });
    f.until(() => f.ofType('core:delve_end').length > 0);
    expect(f.ofType('core:delve_end')).toEqual([expect.objectContaining({ reason: 'closed' })]);
    expect(f.sim.systemIds()).toContain('core:combat');
    // Drawing and the next frames neither throw nor leave the delve screen over a delve still running.
    expect(() => f.screen()).not.toThrow();
    f.frame(3);
    expect(f.stack.top()).toBe('core:summary');
    expect(err).not.toHaveBeenCalled();
  });

  it('a hero destroyed by a system after combat: the delve screen draws, then the delve ends as closed', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = fight(arena([grunt()], one(0.3)));
    f.until(() => f.enemies().length > 0);
    let done = false;
    f.sim.addSystem({ id: 'tests:late' as Id, order: 16, owner: 'tests', tick: (w) => {
      if (done) return;
      done = true;
      w.entities.destroy(delveContext(f.core).hero);
    } });
    f.step();
    expect(() => f.screen()).not.toThrow();
    f.frame();
    f.step();
    expect(f.ofType('core:delve_end')).toEqual([expect.objectContaining({ reason: 'closed' })]);
    f.frame(3);
    expect(f.stack.top()).toBe('core:summary');
    expect(err).not.toHaveBeenCalled();
  });

  it('a built-in delve system that throws is kept: the delve ends as closed and the next delve fights', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failures: string[] = [];
    const f = fight(arena([grunt({ life: 3 })], one(0.3)));
    f.sim.onSystemError = (s) => {
      failures.push(s.id);
      return s.owner === 'core';
    };
    const ctx = delveContext(f.core);
    const real = ctx.config;
    let thrown = false;
    (ctx as { config: () => ReturnType<typeof real> }).config = () => {
      if (!thrown && f.sim.tickCount > 5) {
        thrown = true;
        throw new Error('broken');
      }
      return real();
    };
    f.until(() => f.ofType('core:delve_end').length > 0);
    expect(failures).toEqual(['core:walk']);
    expect(f.ofType('core:delve_end')).toEqual([expect.objectContaining({ reason: 'closed' })]);
    expect(f.sim.systemIds()).toEqual(expect.arrayContaining(['core:walk', 'core:combat', 'core:flow']));
    f.frame(3);
    f.stack.replace('core:hub' as Id);
    f.sim.events.emit('core:start_delve', { dungeon: 'arena:hall', depth: 1, seed: 12 });
    f.until(() => f.ofType('core:killed').length > 0);
    expect(err).toHaveBeenCalledTimes(0);
  });
});
