import { afterEach, describe, expect, it, vi } from 'vitest';
import { encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';
import { createGame } from '../../src/app/game';
import { gapBetween } from '../../src/mods/core/delve/ai';
import { newSnapshot, addPart } from '../../src/mods/core/delve/arena';
import { FIGHTER, POS, UNIT, type Fighter, type Pos, type Unit } from '../../src/mods/core/delve/components';
import { applySpeed, delveContext, type DelveContext } from '../../src/mods/core/delve/context';
import { chooseDoor } from '../../src/mods/core/delve/flow';
import { gainXp } from '../../src/mods/core/delve/progress';
import { PROJECTILE_REACH, placeHazard } from '../../src/mods/core/delve/projectiles';
import { HeroSaveDef, newHero, type HeroSave } from '../../src/mods/core/game/hero';
import { TICK_HZ, createModApi, type Id, type LoadedMod, type ModApi, type World } from '../../src/sdk/index';
import { bootCore, equipped, keysOnly, type CoreBoot } from './boot';
import type { Core } from '../../src/mods/core/core';

afterEach(() => vi.restoreAllMocks());

const ARCHER = 'core:lantern_archer' as Id;
const SHIELD = 'core:shieldbearer' as Id;
const secs = (s: number): number => Math.max(1, Math.round(s * TICK_HZ));

type Data = Record<string, unknown>;

const grunt = (o: Data = {}): Data => ({
  id: 'grunt',
  tags: ['#yard:foes'],
  name: 'Grunt',
  sprite: 'core:skeleton',
  life: 100000,
  ai: 'core:melee',
  attack: { damage: 10, type: 'core:physical', interval: 1, range: 1, windup: 0.3 },
  speed: 8,
  xp: 3,
  ...o,
});

const archer = (o: Data = {}): Data => ({
  id: 'archer',
  tags: ['#yard:foes'],
  name: 'Archer',
  sprite: 'core:skeleton_archer',
  life: 100000,
  ai: 'core:ranged',
  attack: { damage: 10, type: 'core:physical', interval: 1, range: 20, windup: 0.3, projectile: { sprite: 'core:arrow', speed: 40 } },
  speed: 8,
  xp: 3,
  ...o,
});

interface Pack {
  enemies: string;
  count: [number, number];
  at: [number, number];
}
const one = (at = 0.5, n = 1, tag = '#yard:foes'): Pack[] => [{ enemies: tag, count: [n, n], at: [at, at] }];

/** The targets `yard:probe` was applied to. */
const probed: number[] = [];

/** A mod with one dungeon `yard:hall`: two fight rooms with `packs`, then the stairs; an ai that stands still; an effect `yard:probe` that records its target. */
function yard(enemies: Data[], packs: Pack[], extra: Data = {}): LoadedMod {
  return {
    manifest: { id: 'yard', name: 'Yard', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
    data: {
      'data/dungeons/hall.json': [{ id: 'hall', name: 'Hall', rooms: '#yard:rooms', backdrop: 'core:crypt_walls', floorRooms: [3, 3], bossEvery: 0 }],
      'data/rooms/hall.json': [
        { id: 'pit', tags: ['#yard:rooms'], kind: 'fight', width: 220, packs },
        { id: 'down', tags: ['#yard:rooms'], kind: 'stairs', width: 100 },
      ],
      'data/enemies/foes.json': enemies,
      'data/loot_tables/yard.json': [{ id: 'none', entries: [{ type: 'gold', weight: 1, amount: [1, 1] }] }],
      ...extra,
    },
    builtIn: false,
    entry: (api: ModApi) => {
      api.registries.add('ai', 'stay', (w: World, e: number) => {
        const me = w.entities.component<Fighter>(FIGHTER).get(e)!;
        me.advance = false;
        me.strike = false;
      });
      api.effects.register('probe', (_w: World, target: number) => {
        probed.push(target);
      });
    },
  };
}

interface Delve extends CoreBoot {
  ctx: DelveContext;
  events: [string, unknown, number][];
  ofType(type: string): unknown[];
  hero(): number;
  heroFighter(): Fighter;
  mate(): number;
  mateFighter(): Fighter;
  enemies(): number[];
  fighter(e: number): Fighter;
  pos(e: number): Pos;
  unit(e: number): Unit;
  until(done: () => boolean, max?: number): void;
  /** Projectiles of `src` loosed on the last tick. */
  loosed(src: number): number;
}

const EVENTS = ['core:room_entered', 'core:room_cleared', 'core:hit', 'core:killed', 'core:hero_died', 'core:delve_end', 'core:companion_joined', 'core:companion_fell', 'core:companion_returned', 'core:level_up'];

const sworn = (id: Id | null, o: Partial<HeroSave['companion']> = {}, hero: Partial<HeroSave> = {}): HeroSave => ({ ...newHero(), ...hero, companion: { id, vigour: 0, arms: 0, ability: 0, ...o } });

function delve(mod: LoadedMod, hero: HeroSave, opts: { cls?: Id; seed?: number; immortal?: boolean; dungeon?: string; lang?: string } = {}): Delve {
  const acc: AccountSave = newAccount();
  createSlot(acc, 0, 'Ada', opts.cls ?? ('core:warden' as Id));
  acc.slots[0]!.hero = encode(HeroSaveDef, keysOnly(hero));
  const settings = opts.lang === undefined ? {} : { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: opts.lang } } };
  const b = bootCore(1, [mod], 'core:title' as Id, settings, {}, acc);
  const events: [string, unknown, number][] = [];
  for (const type of EVENTS) b.sim.events.on(type, (p) => events.push([type, structuredClone(p), b.sim.tickCount]), 'tests');
  b.stack.push('core:hub' as Id);
  b.sim.events.emit('core:start_delve', { dungeon: opts.dungeon ?? 'yard:hall', depth: 1, seed: opts.seed ?? 11 });
  const ctx = delveContext(b.core);
  const ent = b.world.entities;
  const fighters = ent.component<Fighter>(FIGHTER);
  const units = ent.component<Unit>(UNIT);
  const posOf = ent.component<Pos>(POS);
  const query = ent.defineQuery(FIGHTER, UNIT, POS);
  const d: Delve = {
    ...b,
    ctx,
    events,
    ofType: (type) => events.filter(([t]) => t === type).map(([, p]) => p),
    hero: () => ctx.hero,
    heroFighter: () => fighters.get(ctx.hero)!,
    mate: () => ctx.companion,
    mateFighter: () => fighters.get(ctx.companion)!,
    enemies: () => query.ids.filter((e) => units.get(e)!.team === 1).sort((a, c) => posOf.get(a)!.x - posOf.get(c)!.x),
    fighter: (e) => fighters.get(e)!,
    pos: (e) => posOf.get(e)!,
    unit: (e) => units.get(e)!,
    until(done, max = 60 * 60) {
      for (let i = 0; i < max; i++) {
        if (done()) return;
        // At a fork the hero takes the first door.
        if (ctx.delves.get(ctx.delveQuery.ids[0] ?? 0)?.phase === 'fork') chooseDoor(b.core, 0);
        b.step();
      }
      const st = ctx.delves.get(ctx.delveQuery.ids[0]!);
      throw new Error(`never happened: ${JSON.stringify({ phase: st?.phase, room: st?.room, hx: ctx.pos.get(ctx.hero)?.x, end: st?.roomEnd, stop: st?.stopAt, en: d.enemies().map((e) => [d.pos(e).x, d.fighter(e).life]) })}`);
    },
    loosed: (src) => ctx.arena.projectiles.filter((p) => p.active && p.src === src && p.left === PROJECTILE_REACH).length,
  };
  if (opts.immortal !== false) {
    const h = d.heroFighter();
    h.life = h.maxLife = 1e9;
  }
  return d;
}

/** The hero stands (stunned) and the enemy `e` stands `gap` columns from its front. */
function standAt(d: Delve, e: number, gap: number): void {
  d.heroFighter().stunTicks = 1e9;
  const hp = d.pos(d.hero());
  const ep = d.pos(e);
  ep.x += gap - gapBetween(hp, ep);
  expect(gapBetween(hp, ep)).toBe(gap);
}

describe('the companion joins the delve', () => {
  it('a sworn hero has one companion, gap columns behind it, on the hero side and out of the line', () => {
    const d = delve(yard([grunt()], one(0.95)), sworn(SHIELD));
    expect(d.ofType('core:companion_joined')).toEqual([{ e: d.mate(), def: SHIELD }]);
    expect(d.mate()).not.toBe(0);
    expect(d.unit(d.mate()).team).toBe(0);
    const x0 = d.pos(d.hero()).x;
    d.until(() => d.pos(d.hero()).x >= x0 + 30);
    const gap = (d.core.api.settings.get('core') as { companion: { gap: number } }).companion.gap;
    expect(gap).toBe(1);
    expect(gapBetween(d.pos(d.mate()), d.pos(d.hero()))).toBe(gap);
    expect(d.ctx.arena.order).not.toContain(d.mate());
    expect(d.unit(d.mate()).sprite!.x).toBe(d.pos(d.mate()).x);
  });

  it('its life comes from its data at the hero level and ranks', () => {
    const d = delve(yard([grunt()], one(0.95)), sworn(SHIELD, { vigour: 2 }, { level: 3 }));
    // 60 × (1 + 0.15 × 2) × (1 + 0.12 × 2)
    expect(d.mateFighter().maxLife).toBeCloseTo(60 * 1.3 * 1.24);
    expect(d.mateFighter().life).toBe(d.mateFighter().maxLife);
    expect(d.mateFighter().role).toBe('melee');
    expect(d.world.stats(d.mate()).get('core:armour' as Id)).toBe(40);
  });

  it('a hero without one has none; one whose companion is not loaded has none, warned once', () => {
    const none = delve(yard([grunt()], one(0.95)), sworn(null));
    expect(none.ofType('core:companion_joined')).toEqual([]);
    expect(none.mate()).toBe(0);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const gone = delve(yard([grunt()], one(0.95)), sworn('lost:hound' as Id));
    gone.step(60);
    expect(gone.ofType('core:companion_joined')).toEqual([]);
    expect(gone.mate()).toBe(0);
    expect(warn.mock.calls.filter((c) => String(c.join(' ')).includes('lost:hound'))).toHaveLength(1);
  });

  it('a summoned ally stands behind the companion', () => {
    const d = delve(yard([grunt()], one(0.95)), sworn(SHIELD));
    d.core.api.effects.apply(d.hero(), [{ effect: 'core:summon' as Id, params: { enemy: 'core:barrow_shade', count: 1, seconds: 30 } }]);
    d.step(30);
    const ally = d.world.entities.defineQuery(UNIT, POS).ids.find((e) => d.unit(e).team === 0 && e !== d.hero() && e !== d.mate())!;
    expect(ally).toBeDefined();
    expect(gapBetween(d.pos(ally), d.pos(d.mate()))).toBe(1);
  });
});

describe('the companion fights', () => {
  it('the archer looses at an enemy within 30 columns of the hero front, and not at 31', () => {
    for (const [gap, loosed] of [
      [30, true],
      [31, false],
    ] as const) {
      const d = delve(yard([grunt({ ai: 'yard:stay' })], one(0.5)), sworn(ARCHER));
      const e = d.enemies()[0]!;
      standAt(d, e, gap);
      let n = 0;
      for (let t = 0; t < 120; t++) {
        d.step();
        standAt(d, e, gap);
        n += d.loosed(d.mate());
      }
      expect(n > 0, `gap ${gap}`).toBe(loosed);
    }
  });

  it('its ability: none at rank 0; at rank 1 three arrows after the wind-up, again only after its cooldown', () => {
    const volleys = (rank: number): number[] => {
      const d = delve(yard([grunt({ ai: 'yard:stay' })], one(0.5)), sworn(ARCHER, { ability: rank }));
      const e = d.enemies()[0]!;
      standAt(d, e, 10);
      const at: number[] = [];
      let started = -1;
      for (let t = 0; t < 60 * 15; t++) {
        d.step();
        standAt(d, e, 10);
        if (started < 0 && d.unit(d.mate()).sprite!.anim.action === 'cast') started = d.sim.tickCount;
        const n = d.loosed(d.mate());
        if (n >= 3) at.push(d.sim.tickCount);
        if (at.length === 1 && started >= 0) expect(at[0]! - started).toBe(secs(0.35) - 1);
      }
      return at;
    };
    expect(volleys(0)).toEqual([]);
    const at = volleys(1);
    expect(at.length).toBe(2);
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(10 * TICK_HZ);
    // It waits for a blow in its wind-up to land first.
    expect(at[1]! - at[0]!).toBeLessThanOrEqual(10 * TICK_HZ + 2 * secs(0.35));
  });

  it("its melee blows hurt the enemy in front of the hero; its kills give the hero xp, not the hero's on-kill effects", () => {
    const d = delve(yard([grunt({ life: 40, ai: 'yard:stay', xp: 5 })], one(0.5)), sworn(SHIELD));
    const e = d.enemies()[0]!;
    standAt(d, e, 2);
    // The hero has an on-kill effect (as a skill node gives one).
    d.ctx.heroOnKill = [{ effect: 'yard:probe' as Id, params: {} }];
    probed.length = 0;
    d.until(() => d.ofType('core:killed').length > 0, 60 * 30);
    expect(d.ofType('core:killed')[0]).toMatchObject({ e, by: d.mate() });
    const s = d.world.entities.component<{ found: { xp: number } }>('core:delve').get(d.ctx.delveQuery.ids[0]!)!;
    expect(s.found.xp).toBe(5);
    expect(probed).toEqual([]);
  });

  it('the shieldbearer taunts: for its seconds, blows aimed at the hero (a melee blow and a projectile) land on the companion', () => {
    const d = delve(yard([grunt({ ai: 'core:melee' }), archer({ id: 'archer', tags: ['#yard:shots'] })], [...one(0.3), ...one(0.32, 1, '#yard:shots')]), sworn(SHIELD, { ability: 1 }));
    const m = d.mate();
    d.until(() => d.ctx.guard.ticks > 0, 60 * 30);
    expect(d.ctx.guard.e).toBe(m);
    const lifeBefore = d.mateFighter().life + d.mateFighter().shield;
    const heroHits: unknown[] = [];
    const mateHits: { src: number; dst: number }[] = [];
    const seen = d.events.length;
    while (d.ctx.guard.ticks > 0) d.step();
    for (const [type, p] of d.events.slice(seen)) {
      if (type !== 'core:hit') continue;
      const h = p as { src: number; dst: number };
      if (h.dst === d.hero()) heroHits.push(h);
      if (h.dst === m) mateHits.push(h);
    }
    expect(heroHits).toEqual([]);
    const enemies = d.enemies();
    const shooter = enemies.find((e) => d.fighter(e).role === 'ranged')!;
    const brawler = enemies.find((e) => d.fighter(e).role === 'melee')!;
    expect(mateHits.some((h) => h.src === brawler)).toBe(true);
    expect(mateHits.some((h) => h.src === shooter)).toBe(true);
    expect(d.mateFighter().life + d.mateFighter().shield).toBeLessThan(lifeBefore);
    // Once it runs out, blows land on the hero again.
    d.until(() => d.ofType('core:hit').some((p) => (p as { dst: number }).dst === d.hero()), 60 * 5);
  });

  it("core:taunt cast by anyone but the companion does nothing", () => {
    const d = delve(yard([grunt()], one(0.95)), sworn(SHIELD));
    d.core.api.effects.apply(d.hero(), [{ effect: 'core:taunt' as Id, params: { seconds: 3 } }]);
    expect(d.ctx.guard.ticks).toBe(0);
    d.core.api.effects.apply(d.mate(), [{ effect: 'core:taunt' as Id, params: { seconds: 3 } }]);
    expect(d.ctx.guard).toEqual({ e: d.mate(), ticks: secs(3) });
  });

  it("a boss's move aimed at the hero lands on the taunting companion", () => {
    const d = delve(bossYard(), sworn(SHIELD), { dungeon: 'yard:lair' });
    d.until(() => d.ctx.bossQuery.ids.length > 0 && d.ctx.arena.hazards.some((h) => h.active && h.team === 1), 60 * 60);
    d.core.api.effects.apply(d.mate(), [{ effect: 'core:taunt' as Id, params: { seconds: 30 } }]);
    d.mateFighter().life = d.mateFighter().maxLife = 1e6;
    const seen = d.events.length;
    d.until(() => !d.ctx.arena.hazards.some((h) => h.active && h.team === 1), 60 * 5);
    const hits = d.events.slice(seen).filter(([t]) => t === 'core:hit').map(([, p]) => p as { src: number; dst: number });
    const boss = d.ctx.bossQuery.ids[0]!;
    expect(hits.filter((h) => h.src === boss).map((h) => h.dst)).toEqual([d.mate()]);
    expect(d.mateFighter().life).toBeLessThan(1e6);
  });

  it('a hazard of the monsters over the companion hurts it', () => {
    const d = delve(yard([grunt()], one(0.95)), sworn(SHIELD));
    d.step();
    const blow = newSnapshot();
    addPart(blow, 'core:physical' as Id, 20);
    const before = d.mateFighter().life;
    placeHazard(d.core, d.ctx, d.enemies()[0]!, 1, d.pos(d.mate()).x, 3, 1, blow);
    d.step(2);
    expect(d.mateFighter().life).toBeLessThan(before);
    expect(d.heroFighter().life).toBe(1e9);
  });

  it('a hazard over both, with the taunt up, strikes the companion once (the hero share it takes, not a second blow)', () => {
    const d = delve(yard([grunt()], one(0.95)), sworn(SHIELD));
    d.step();
    d.core.api.effects.apply(d.mate(), [{ effect: 'core:taunt' as Id, params: { seconds: 30 } }]);
    const m = d.mate();
    d.mateFighter().life = d.mateFighter().maxLife = 1e6;
    const blow = newSnapshot();
    addPart(blow, 'core:physical' as Id, 20);
    const src = d.enemies()[0]!;
    const hx = d.pos(d.hero()).x;
    const mx = d.pos(m).x;
    placeHazard(d.core, d.ctx, src, 1, (hx + mx) / 2, Math.abs(hx - mx) + 20, 1, blow);
    const seen = d.events.length;
    d.step(2);
    const hits = d.events.slice(seen).filter(([t, p]) => t === 'core:hit' && (p as { src: number }).src === src).map(([, p]) => (p as { dst: number }).dst);
    expect(hits).toEqual([m]);
    expect(d.heroFighter().life).toBe(1e9);
  });

  it('a hazard over a fallen companion (its fall not yet checked) does not strike it', () => {
    const d = delve(yard([grunt()], one(0.95)), sworn(SHIELD));
    d.step();
    const m = d.mate();
    d.mateFighter().life = 0;
    const blow = newSnapshot();
    addPart(blow, 'core:physical' as Id, 20);
    const src = d.enemies()[0]!;
    // Warn 1: it strikes on the next tick, before the fall is checked.
    placeHazard(d.core, d.ctx, src, 1, d.pos(m).x, 3, 1, blow);
    const seen = d.events.length;
    d.step();
    expect(d.events.slice(seen).filter(([t, p]) => t === 'core:hit' && (p as { dst: number }).dst === m)).toEqual([]);
  });
});

describe('the companion falls and returns', () => {
  it('at 0 life it falls (no xp, no kill), stays down in that room, and returns at full life on entering the next', () => {
    const d = delve(yard([grunt({ life: 30 })], one(0.4)), sworn(SHIELD));
    const m = d.mate();
    d.step();
    d.mateFighter().life = 0;
    d.mateFighter().lastHitBy = d.enemies()[0]!;
    const by = d.enemies()[0]!;
    d.step();
    expect(d.ofType('core:companion_fell')).toEqual([{ e: m, by }]);
    expect(d.ofType('core:killed')).toEqual([]);
    expect(d.mate()).toBe(0);
    expect(d.world.entities.alive(m)).toBe(false);
    const rooms = d.ofType('core:room_entered').length;
    d.until(() => d.ofType('core:room_entered').length > rooms || d.ofType('core:companion_returned').length > 0, 60 * 60);
    expect(d.ofType('core:room_entered').length).toBe(rooms + 1);
    expect(d.ofType('core:companion_returned')).toHaveLength(1);
    expect(d.mate()).not.toBe(0);
    expect(d.mateFighter().life).toBe(d.mateFighter().maxLife);
    expect(gapBetween(d.pos(d.mate()), d.pos(d.hero()))).toBe(1);
  });

  it('a level-up mid-delve raises its max life, keeping its share', () => {
    const d = delve(yard([grunt()], one(0.95)), sworn(SHIELD));
    const f = d.mateFighter();
    const max = f.maxLife;
    f.life = max / 2;
    gainXp(d.core, 1e4);
    expect(d.ofType('core:level_up').length).toBeGreaterThan(0);
    expect(f.maxLife).toBeGreaterThan(max);
    expect(f.life / f.maxLife).toBeCloseTo(0.5);
  });
});

describe('a crowded tick (Review Focus 4)', () => {
  it('companion and hero at 0 on the same tick: one delve_end (died), one companion_fell', () => {
    const d = delve(yard([grunt()], one(0.4)), sworn(SHIELD), { immortal: false });
    d.step();
    d.mateFighter().life = 0;
    d.heroFighter().life = 0;
    d.step();
    d.until(() => d.ofType('core:delve_end').length > 0, 60 * 10);
    d.step(30);
    expect(d.ofType('core:delve_end')).toEqual([expect.objectContaining({ reason: 'died' })]);
    expect(d.ofType('core:companion_fell')).toHaveLength(1);
    expect(d.ofType('core:hero_died')).toHaveLength(1);
    expect(d.mate()).toBe(0);
  });

  it('the companion falls on the tick the last enemy falls: the room is cleared once and it returns in the next room', () => {
    const d = delve(yard([grunt()], one(0.4)), sworn(SHIELD));
    d.until(() => d.enemies().length > 0);
    d.step();
    d.fighter(d.enemies()[0]!).life = 0;
    d.mateFighter().life = 0;
    d.step();
    expect(d.ofType('core:killed')).toHaveLength(1);
    expect(d.ofType('core:companion_fell')).toHaveLength(1);
    expect(d.events.find(([t]) => t === 'core:killed')![2]).toBe(d.events.find(([t]) => t === 'core:companion_fell')![2]);
    const rooms = d.ofType('core:room_entered').length;
    d.until(() => d.ofType('core:room_entered').length > rooms, 60 * 60);
    expect(d.ofType('core:room_cleared')).toHaveLength(1);
    expect(d.ofType('core:companion_returned')).toHaveLength(1);
  });

  it('a taunt with ticks left after the companion fell: the next blow aimed at the hero, on the same tick, lands on the hero', () => {
    const d = delve(yard([grunt()], one(0.95)), sworn(SHIELD));
    d.step();
    const m = d.mate();
    d.core.api.effects.apply(m, [{ effect: 'core:taunt' as Id, params: { seconds: 30 } }]);
    d.mateFighter().life = 1;
    d.mateFighter().shield = 0;
    const blow = newSnapshot();
    addPart(blow, 'core:physical' as Id, 50);
    const src = d.enemies()[0]!;
    // Two blows aimed at the hero alone (one column at its centre, clear of the companion behind it) on one tick: the
    // first falls on the taunting companion and fells it, the second finds it without life and lands on the hero.
    const hx = d.pos(d.hero()).x;
    placeHazard(d.core, d.ctx, src, 1, hx, 1, 1, blow);
    placeHazard(d.core, d.ctx, src, 1, hx, 1, 1, blow);
    const seen = d.events.length;
    const tick = d.sim.tickCount;
    d.step();
    const hits = d.events.slice(seen).filter(([t]) => t === 'core:hit').map(([, p, at]) => [(p as { dst: number }).dst, at]);
    expect(hits).toEqual([[m, tick], [d.hero(), tick]]);
    d.step();
    expect(d.ofType('core:companion_fell')).toHaveLength(1);
    expect(d.ctx.guard.ticks).toBe(0);
  });
});

describe('the HUD', () => {
  const potionRow = (screen: string): string => screen.split('\n').find((r) => r.includes('Potion'))!;

  it('shows the companion on the potion row from column 18: its name and its life bar, or its name and "down" while it is out', () => {
    const d = delve(yard([grunt()], one(0.95)), sworn(SHIELD));
    d.step();
    let row = potionRow(d.screen());
    expect(row.slice(18, 32)).toBe('Sworn Shieldb…');
    expect(row.slice(33, 41)).toBe('████████');
    d.mateFighter().life = d.mateFighter().maxLife / 2;
    d.step();
    row = potionRow(d.screen());
    expect(row.slice(33, 41)).toBe('████░░░░');
    d.mateFighter().life = 0;
    d.step();
    row = potionRow(d.screen());
    expect(row.slice(18, 32)).toBe('Sworn Shieldb…');
    expect(row.slice(33, 41).trimEnd()).toBe('down');
  });

  it('in both languages the two companions are told apart within their name cells', () => {
    for (const lang of ['en', 'ru']) {
      const names = [SHIELD, ARCHER].map((id) => {
        const d = delve(yard([grunt()], one(0.95)), sworn(id), { lang });
        d.step();
        return d.screen().split('\n').find((r) => r.includes(lang === 'en' ? 'Potion' : 'Зелье'))!.slice(18, 32);
      });
      expect(names[0]!.trim().length, lang).toBeGreaterThan(0);
      expect(names[0], lang).not.toBe(names[1]);
    }
  });

  it('shows nothing of a companion when the hero has none, or its companion is not loaded', () => {
    for (const id of [null, 'lost:hound' as Id]) {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const d = delve(yard([grunt()], one(0.95)), sworn(id));
      d.step();
      const row = potionRow(d.screen());
      expect(row.slice(18, 42).trim()).toBe('');
    }
  });
});

describe('determinism', () => {
  const run = (speed: number, ticks: number, companion: Id | null): string => {
    const input = new InputMap(DEFAULT_BINDINGS);
    const account = newAccount();
    createSlot(account, 0, 'Ada', 'core:hexwright' as Id);
    account.slots[0]!.hero = encode(HeroSaveDef, equipped(sworn(companion, { ability: 2 }, { level: 4 })));
    const game = createGame({ input, kv: null, account, seed: 1 });
    const core: Core = { api: createModApi(game.sim, game.host, 'core') };
    game.frame(1 / 60);
    game.sim.events.emit('core:start_delve', { dungeon: 'core:crypt', depth: 1, seed: 5 });
    const ctx = delveContext(core);
    ctx.speedIndex = ctx.config().speeds.indexOf(speed);
    applySpeed(core, ctx);
    expect(game.host.speed).toBe(speed);
    const ent = game.sim.entities;
    const fighters = ent.component<Fighter>(FIGHTER);
    const posOf = ent.component<Pos>(POS);
    const query = ent.defineQuery(FIGHTER, POS);
    const start = game.sim.tickCount;
    let snap = '';
    // Taken by a system on the tick itself: a frame at 3x may stop part-way (a choice holds the simulation).
    createModApi(game.sim, game.host, 'probe').systems.add('snap', 99, (w) => {
      if (w.tickCount - start === ticks) snap = JSON.stringify(query.ids.map((e) => [e, posOf.get(e)!.x, fighters.get(e)!.life, fighters.get(e)!.windup, fighters.get(e)!.cooldown]));
    });
    // A choice (a fork, the stairs) holds the simulation whatever the speed: it is taken while held, so at the same tick.
    for (let i = 0; i < 20 * ticks && snap === ''; i++) {
      if (game.screen() === 'core:fork') {
        input.keyDown('Enter');
        input.keyUp('Enter');
      }
      game.frame(1 / 60);
    }
    expect(snap).not.toBe('');
    expect(ctx.companion).not.toBe(0);
    return snap;
  };

  it('the same seed with the companion gives the same fight at 1x and at 3x', () => {
    const a = run(1, 60 * 30, SHIELD);
    expect(a).toBe(run(3, 60 * 30, SHIELD));
    expect(run(1, 60 * 30, ARCHER)).toBe(run(3, 60 * 30, ARCHER));
  });
});

/** A dungeon `yard:lair`: a short empty room, then a boss that slams where the hero stands. */
function bossYard(): LoadedMod {
  const base = yard([grunt()], []);
  return {
    ...base,
    data: {
      ...base.data,
      'data/dungeons/lair.json': [{ id: 'lair', name: 'Lair', rooms: '#yard:lair_rooms', backdrop: 'core:crypt_walls', floorRooms: [2, 2], bossEvery: 1, bosses: ['yard:keeper'] }],
      'data/rooms/lair.json': [
        { id: 'entry', tags: ['#yard:lair_rooms'], kind: 'fight', width: 60 },
        { id: 'den', tags: ['#yard:lair_rooms'], kind: 'boss', width: 200 },
        { id: 'way_down', tags: ['#yard:lair_rooms'], kind: 'stairs', width: 100 },
      ],
      'data/bosses/keeper.json': [
        {
          id: 'keeper',
          name: 'Keeper',
          sprite: 'core:gravelord',
          life: 1e6,
          speed: 6,
          xp: 50,
          attack: { damage: 1, type: 'core:physical', interval: 30, range: 1, windup: 0.5 },
          loot: 'yard:none',
          phases: [{ below: 1, moves: [{ move: 'core:slam', every: 4, first: 1, windup: 1, params: { damage: 2, width: 4 } }] }],
        },
      ],
    },
  };
}
