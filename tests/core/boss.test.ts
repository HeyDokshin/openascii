import { afterEach, describe, expect, it, vi } from 'vitest';
import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { createRng, MOD_FAILED_EVENT, type Id, type LoadedMod, type ModApi, type World } from '../../src/sdk/index';
import { BOSS_LIMITS, BossDefSchema, bossOfFloor, phaseAfter, pickBoss, type BossDef } from '../../src/mods/core/game/bosses';
import type { BossMoveCall } from '../../src/mods/core/delve/boss';
import { BOSS, DELVE, FIGHTER, POS, UNIT, type Boss, type DelveState, type Fighter, type Pos, type Unit } from '../../src/mods/core/delve/components';
import { delveContext, type DelveContext } from '../../src/mods/core/delve/context';
import { HeroSaveDef, type HeroSave } from '../../src/mods/core/game/hero';
import { bootCore, keysOnly, type CoreBoot } from './boot';

afterEach(() => vi.restoreAllMocks());

/** Columns between the right edge of the unit at `a` and the left edge of the unit at `b` (b to the right). */
const gapOf = (a: Pos, b: Pos): number => b.x - (b.w >> 1) - (a.x - (a.w >> 1) + a.w);
import { bankBossKills } from '../../src/mods/core/game/checkpoint';
import { BAG_SIZE, newHero, type ItemInstance } from '../../src/mods/core/game/hero';

/** A boss as data: two phases, a sweep and a summon. */
const bossData = (o: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: 'Warden of Bones',
  sprite: 'core:gravelord',
  life: 500,
  speed: 4,
  xp: 100,
  attack: { damage: 8, type: 'core:physical', interval: 2, range: 1, windup: 0.6 },
  loot: 'core:boss_gravelord',
  phases: [
    { below: 1, moves: [{ move: 'core:sweep', every: 5, windup: 1, params: { damage: 2, width: 8 } }] },
    { below: 0.5, summon: { enemies: '#core:undead', count: 2, every: 8 }, enrage: [{ stat: 'core:attack_speed', op: 'mul', value: 1.5 }] },
  ],
  ...o,
});

describe('boss data (pure)', () => {
  it('reads a boss with phases, moves, a summon and enrage, filling defaults', () => {
    const r = BossDefSchema.safeParse(bossData());
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
    const d = r.data!;
    expect(d.phases[0]!.moves[0]).toMatchObject({ move: 'core:sweep', every: 5, windup: 1, action: 'attack' });
    expect(d.phases[1]!.damage).toBe(1);
    expect(d.phases[1]!.moves).toEqual([]);
  });

  it.each([
    ['no phases', { phases: [] }],
    ['a first phase that does not start at full life', { phases: [{ below: 0.9 }] }],
    ['thresholds that do not go down', { phases: [{ below: 1 }, { below: 0.5 }, { below: 0.5 }] }],
    ['a threshold of 0', { phases: [{ below: 1 }, { below: 0 }] }],
    ['too many phases', { phases: Array.from({ length: BOSS_LIMITS.maxPhases + 1 }, (_, i) => ({ below: 1 - i * 0.1 })) }],
    ['too many moves', { phases: [{ below: 1, moves: Array.from({ length: BOSS_LIMITS.maxMoves + 1 }, () => ({ move: 'core:slam', every: 3, params: { damage: 1, width: 4 } })) }] }],
    ['a summon of too many', { phases: [{ below: 1, summon: { enemies: '#core:undead', count: BOSS_LIMITS.maxSummon + 1, every: 5 } }] }],
    ['a move every 0 s', { phases: [{ below: 1, moves: [{ move: 'core:slam', every: 0, params: { damage: 1, width: 4 } }] }] }],
    ['a damage multiplier of Infinity', { phases: [{ below: 1, damage: Infinity }] }],
    ['a slam wider than any hazard', { phases: [{ below: 1, moves: [{ move: 'core:slam', every: 3, params: { damage: 1, width: 1000 } }] }] }],
    ['a barrage of too many', { phases: [{ below: 1, moves: [{ move: 'core:barrage', every: 3, params: { damage: 1, width: 3, count: 99 } }] }] }],
    ['a barrage whose last mark would strike after the longest warning (marks would land together)', { phases: [{ below: 1, moves: [{ move: 'core:barrage', every: 12, windup: 9, params: { damage: 1, width: 3, count: 4, stagger: 1 } }] }] }],
    ['a resist keyed by an unqualified stat', { resist: { cold: 0.5 } }],
    ['a resist of Infinity', { resist: { 'core:cold': Infinity } }],
    ['a spit with NaN damage', { phases: [{ below: 1, moves: [{ move: 'core:spit', every: 3, params: { damage: NaN, sprite: 'core:bolt', speed: 20 } }] }] }],
    ['too many enrage changes', { phases: [{ below: 1, enrage: Array.from({ length: BOSS_LIMITS.maxEnrage + 1 }, () => ({ stat: 'core:armour', op: 'flat', value: 1 })) }] }],
  ])('refuses %s', (_what, o) => {
    expect(BossDefSchema.safeParse(bossData(o)).success).toBe(false);
  });

  it('a barrage whose marks all fit in the longest warning is read', () => {
    const r = BossDefSchema.safeParse(bossData({ phases: [{ below: 1, moves: [{ move: 'core:barrage', every: 12, windup: 9, params: { damage: 1, width: 3, count: 4, stagger: 0.3 } }] }] }));
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
    const edge = BossDefSchema.safeParse(bossData({ phases: [{ below: 1, moves: [{ move: 'core:barrage', every: 12, windup: 10, params: { damage: 1, width: 3, count: 5, stagger: 0 } }] }] }));
    expect(edge.success).toBe(true);
  });

  it("leaves a mod's own move's params to its handler", () => {
    expect(BossDefSchema.safeParse(bossData({ phases: [{ below: 1, moves: [{ move: 'mymod:dance', every: 3, params: { anything: [1, 2] } }] }] })).success).toBe(true);
  });

  it('phaseAfter: each threshold passed once, in order, even on overkill; a boss at 0 life passes none', () => {
    const phases = [{ below: 1 }, { below: 0.66 }, { below: 0.33 }];
    expect(phaseAfter(phases, 0, 0.9)).toBe(0);
    expect(phaseAfter(phases, 0, 0.66)).toBe(1);
    expect(phaseAfter(phases, 0, 0.1)).toBe(2);
    expect(phaseAfter(phases, 2, 0.01)).toBe(2);
    expect(phaseAfter(phases, 1, 0.9)).toBe(1); // healed: never back
    expect(phaseAfter(phases, 0, 0)).toBe(0);
    expect(phaseAfter(phases, 0, -5)).toBe(0);
    expect(phaseAfter(phases, 0, NaN)).toBe(0);
  });

  it('bossOfFloor: the dungeon list in the order the boss floors come, round again past its end; none off boss floors', () => {
    const d = { bossEvery: 5, bosses: ['core:a', 'core:b'] as Id[] };
    expect(bossOfFloor(d, 5)).toBe('core:a');
    expect(bossOfFloor(d, 10)).toBe('core:b');
    expect(bossOfFloor(d, 15)).toBe('core:a');
    expect(bossOfFloor(d, 7)).toBeUndefined();
    expect(bossOfFloor({ bossEvery: 5, bosses: [] }, 5)).toBeUndefined();
    expect(bossOfFloor({ bossEvery: 0, bosses: ['core:a' as Id] }, 5)).toBeUndefined();
  });

  it('pickBoss: one of a tag by the room seed, the same for the same seed', () => {
    const ids = ['core:a', 'core:b', 'core:c'] as Id[];
    const a = pickBoss(ids, createRng(5));
    expect(ids).toContain(a);
    expect(pickBoss(ids, createRng(5))).toBe(a);
    expect(pickBoss([], createRng(5))).toBeUndefined();
  });

  it('bankBossKills: counts each boss slain and unlocks nothing (a depth opens only on arrival)', () => {
    const h = newHero();
    h.unlocked['core:crypt' as Id] = 5;
    expect(bankBossKills(h, [])).toBe(false);
    expect(bankBossKills(h, ['core:gravelord' as Id])).toBe(true);
    expect(h.bossKills).toEqual({ 'core:gravelord': 1 });
    expect(h.unlocked['core:crypt' as Id]).toBe(5);
    bankBossKills(h, ['core:gravelord' as Id, 'core:deep_maw' as Id]);
    expect(h.bossKills).toEqual({ 'core:gravelord': 2, 'core:deep_maw': 1 });
    expect(h.unlocked).toEqual({ 'core:crypt': 5 });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The fight, in a real simulation.

type Data = Record<string, unknown>;

/** A boss for the lair: phases at 60% (a summon of bones) and 30% (enrage), a slam from the start. */
const keeper = (o: Data = {}): Data => ({
  id: 'keeper',
  name: 'Keeper of the Lair',
  sprite: 'core:gravelord',
  life: 1000,
  speed: 6,
  xp: 50,
  attack: { damage: 5, type: 'core:physical', interval: 2, range: 1, windup: 0.5 },
  loot: 'lair:spoils',
  firstKill: 'lair:first',
  phases: [
    { below: 1, moves: [{ move: 'core:slam', every: 4, first: 2, windup: 1, params: { damage: 2, width: 6 } }] },
    { below: 0.6, summon: { enemies: '#lair:adds', count: 3, every: 3, first: 1 } },
    { below: 0.3, damage: 1.5, enrage: [{ stat: 'core:attack_speed', op: 'mul', value: 2 }] },
  ],
  ...o,
});

const bone = (o: Data = {}): Data => ({
  id: 'bone',
  tags: ['#lair:adds'],
  name: 'Bone',
  sprite: 'core:skeleton',
  life: 1e5,
  attack: { damage: 1, type: 'core:physical', interval: 1, range: 1, windup: 0.3 },
  speed: 8,
  xp: 7,
  loot: 'lair:spoils',
  ...o,
});

/** A mod with dungeon `lair:hall`: an empty first room, the boss room, the stairs; a boss on every floor. */
function lair(bosses: Data[] = [keeper()], extra: Partial<LoadedMod> = {}, dungeonBosses: string[] = ['lair:keeper']): LoadedMod {
  return {
    manifest: { id: 'lair', name: 'Lair', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
    data: {
      'data/dungeons/hall.json': [{ id: 'hall', name: 'Hall', rooms: '#lair:rooms', backdrop: 'core:crypt_walls', floorRooms: [2, 2], bossEvery: 1, bosses: dungeonBosses }],
      'data/rooms/hall.json': [
        { id: 'entry', tags: ['#lair:rooms'], kind: 'fight', width: 60 },
        { id: 'den', tags: ['#lair:rooms'], kind: 'boss', width: 200 },
        { id: 'down', tags: ['#lair:rooms'], kind: 'stairs', width: 100 },
      ],
      'data/enemies/adds.json': [bone()],
      'data/bosses/keeper.json': bosses,
      'data/loot_tables/lair.json': [
        { id: 'spoils', entries: [{ type: 'gold', weight: 1, amount: [10, 10] }] },
        { id: 'first', entries: [{ type: 'material', weight: 1, material: 'core:bone_dust', amount: [5, 5] }] },
      ],
    },
    builtIn: false,
    ...extra,
  };
}

interface BossFight extends CoreBoot {
  events: [string, unknown, number][];
  ctx: DelveContext;
  state(): DelveState | undefined;
  hero(): number;
  heroFighter(): Fighter;
  heroBag(): (ItemInstance | null)[];
  enemies(): number[];
  boss(): number;
  bossState(): Boss;
  fighter(e: number): Fighter;
  pos(e: number): Pos;
  saved(): HeroSave;
  until(done: () => boolean, max?: number): void;
  ofType(type: string): unknown[];
  /** Walks the hero to the boss room and on until the boss has entered. */
  toEntrance(): void;
}

const EVENTS = ['core:room_entered', 'core:room_cleared', 'core:hit', 'core:killed', 'core:hero_died', 'core:delve_end', 'core:floor_done', 'core:potion', 'core:loot_dropped', 'core:boss_spawned', 'core:boss_phase', 'core:boss_killed', 'host:notice', MOD_FAILED_EVENT];

function bossFight(mod: LoadedMod, opts: { hero?: HeroSave; immortal?: boolean; extra?: LoadedMod[]; settings?: Record<string, unknown>; language?: string; seed?: number } = {}): BossFight {
  const acc: AccountSave = newAccount();
  createSlot(acc, 0, 'Ada', 'core:warden' as Id);
  acc.slots[0]!.hero = encode(HeroSaveDef, keysOnly(opts.hero ?? newHero()));
  const b = bootCore(1, [mod, ...(opts.extra ?? [])], 'core:title' as Id, opts.language === undefined ? {} : { $display: { v: 1, data: { language: opts.language } } }, {}, acc);
  if (opts.settings !== undefined) b.core.api.settings.set('core', { ...(b.core.api.settings.get('core') as object), ...opts.settings });
  const events: [string, unknown, number][] = [];
  for (const type of EVENTS) b.sim.events.on(type, (p) => events.push([type, structuredClone(p), b.sim.tickCount]), 'tests');
  b.stack.push('core:hub' as Id);
  b.sim.events.emit('core:start_delve', { dungeon: 'lair:hall', depth: 1, seed: opts.seed ?? 11 });
  const ent = b.world.entities;
  const delves = ent.component<DelveState>(DELVE);
  const delveQuery = ent.defineQuery(DELVE);
  const fighters = ent.component<Fighter>(FIGHTER);
  const units = ent.component<Unit>(UNIT);
  const posOf = ent.component<Pos>(POS);
  const bosses = ent.component<Boss>(BOSS);
  const bossQuery = ent.defineQuery(BOSS);
  const unitQuery = ent.defineQuery(FIGHTER, UNIT, POS);
  const f: BossFight = {
    ...b,
    events,
    ctx: delveContext(b.core),
    state: () => {
      const e = delveQuery.ids[0];
      return e === undefined ? undefined : delves.get(e);
    },
    hero: () => unitQuery.ids.find((e) => units.get(e)!.team === 0)!,
    heroFighter: () => fighters.get(f.hero())!,
    heroBag: () => f.ctx.heroSave!.bag,
    enemies: () => unitQuery.ids.filter((e) => units.get(e)!.team === 1).sort((a, c) => posOf.get(a)!.x - posOf.get(c)!.x),
    boss: () => bossQuery.ids[0] ?? 0,
    bossState: () => bosses.get(f.boss())!,
    fighter: (e) => fighters.get(e)!,
    pos: (e) => posOf.get(e)!,
    saved: () => decode(HeroSaveDef, acc.slots[0]!.hero),
    until(done, max = 60 * 120) {
      for (let i = 0; i < max; i++) {
        if (done()) return;
        b.step();
      }
      throw new Error('never happened');
    },
    ofType: (type) => events.filter(([t]) => t === type).map(([, p]) => p),
    toEntrance() {
      f.until(() => f.ofType('core:boss_spawned').length > 0);
    },
  };
  if (opts.immortal !== false) {
    const h = f.heroFighter();
    h.life = h.maxLife = 1e9;
  }
  return f;
}

const kindOf = (f: BossFight): string => {
  const s = f.state();
  return s === undefined ? '' : s.floor.rooms[s.room]!.kind;
};

describe('a boss room', () => {
  it('the boss waits unseen in its room, then enters as the hero comes near: drop-in, core:boss_spawned, its name and life bar', () => {
    const f = bossFight(lair());
    f.until(() => kindOf(f) === 'boss');
    const e = f.boss();
    expect(e).not.toBe(0);
    const sprite = f.ctx.units.get(e)!.sprite!;
    expect(sprite.model.name).toBe('gravelord');
    expect(sprite.visible).toBe(false);
    expect(f.state()!.phase).toBe('fight');
    const x = f.pos(e).x;
    f.step(30);
    expect(f.pos(e).x).toBe(x);
    expect(f.screen().split('\n')[2]).not.toContain('Keeper');
    f.toEntrance();
    expect(f.ofType('core:boss_spawned')).toEqual([{ e, def: 'lair:keeper' }]);
    expect(sprite.visible).toBe(true);
    const cfg = f.core.api.settings.get('core') as { boss: { entrance: number } };
    expect(gapOf(f.pos(f.hero()), f.pos(e))).toBeLessThanOrEqual(cfg.boss.entrance);
    f.step();
    expect(sprite.dy).toBeLessThan(0); // dropping in from above
    const rows = f.screen().split('\n');
    expect(rows[2]).toContain('Keeper of the Lair');
    expect(rows[2]).toContain('█');
  });

  it("a slam is telegraphed: a mark under the hero for the move's wind-up, the boss winding up, then the blow", () => {
    const f = bossFight(lair());
    f.toEntrance();
    const e = f.boss();
    f.until(() => f.ctx.arena.hazards.some((h) => h.active));
    const placed = f.sim.tickCount - 1;
    const hz = f.ctx.arena.hazards.find((h) => h.active)!;
    expect(hz.src).toBe(e);
    expect(Math.abs(hz.x - f.pos(f.hero()).x)).toBeLessThan(1);
    expect(hz.markCount).toBe(6);
    expect(f.ctx.units.get(e)!.sprite!.anim.action).toBe('attack');
    f.state()!.stopAt = f.pos(f.hero()).x;
    f.until(() => !hz.active);
    const slam = f.events.filter(([t, p]) => t === 'core:hit' && (p as { src: number; dst: number }).src === e && (p as { dst: number }).dst === f.hero());
    expect(slam.some(([, , tick]) => tick - placed === 60)).toBe(true);
  });

  it('phase thresholds each fire once, in order, even on overkill', () => {
    const f = bossFight(lair());
    f.toEntrance();
    const b = f.fighter(f.boss());
    b.life = b.maxLife * 0.1;
    f.step();
    expect(f.ofType('core:boss_phase')).toEqual([
      { e: f.boss(), def: 'lair:keeper', index: 1 },
      { e: f.boss(), def: 'lair:keeper', index: 2 },
    ]);
    expect(f.bossState().phase).toBe(2);
    f.step(120);
    expect(f.ofType('core:boss_phase')).toHaveLength(2);
    // Its enrage holds: attacks come twice as fast.
    expect(f.world.stats(f.boss()).get('core:attack_speed' as Id)).toBeCloseTo(2);
  });

  it('a killing blow on a threshold changes no phase: the boss falls, once', () => {
    const f = bossFight(lair());
    f.toEntrance();
    f.fighter(f.boss()).life = 0;
    f.step();
    expect(f.ofType('core:boss_phase')).toEqual([]);
    expect(f.ofType('core:boss_killed')).toHaveLength(1);
    f.step(200);
    expect(f.ofType('core:boss_killed')).toHaveLength(1);
  });

  it('summons are ordinary enemies, capped by maxEnemiesOnScreen and BOSS_LIMITS.maxAdds; they fall with the boss, giving nothing', () => {
    const f = bossFight(lair(), { settings: { maxEnemiesOnScreen: 3 } });
    f.toEntrance();
    const e = f.boss();
    const b = f.fighter(e);
    b.life = b.maxLife * 0.5;
    let most = 0;
    for (let t = 0; t < 60 * 20; t++) {
      f.step();
      expect(f.enemies().length).toBeLessThanOrEqual(3);
      most = Math.max(most, f.enemies().length);
    }
    expect(most).toBe(3);
    const adds = f.enemies().filter((a) => a !== e);
    for (const a of adds) expect(f.fighter(a).summoner).toBe(e);
    const xp = f.state()!.found.xp;
    const dropped = f.ofType('core:loot_dropped').length;
    f.fighter(e).life = 0;
    f.step();
    const fell = f.events.filter(([t, , tick]) => t === 'core:killed' && tick === f.sim.tickCount - 1).map(([, p]) => (p as { e: number }).e);
    expect(fell.sort()).toEqual([e, ...adds].sort());
    expect(f.enemies()).toEqual([]);
    expect(f.state()!.found.xp).toBeCloseTo(xp + 50);
    // The boss's own drops only (core's guaranteed one, its table, its first-kill table, its Oath Marks): none from the bones.
    expect(f.ofType('core:loot_dropped').length - dropped).toBeLessThanOrEqual(4);
    // The first room and the boss room, each cleared once: nothing is counted twice, however long it goes on.
    f.until(() => f.ofType('core:room_cleared').length === 2);
    f.step(400);
    expect(f.ofType('core:room_cleared')).toHaveLength(2);
  });

  it("a boss's summons are reported as summoned, itself not; they fall with it", () => {
    const f = bossFight(lair());
    f.toEntrance();
    const e = f.boss();
    f.fighter(e).life = f.fighter(e).maxLife * 0.5;
    f.until(() => f.enemies().length > 1);
    const adds = f.enemies().filter((a) => a !== e);
    for (const a of adds) expect(f.fighter(a)).toMatchObject({ summoner: e, summoned: true });
    f.fighter(e).life = 0;
    f.step();
    const killed = f.ofType('core:killed') as { e: number; summoned: boolean }[];
    expect(killed.filter((k) => k.summoned).map((k) => k.e).sort()).toEqual([...adds].sort());
    expect(killed.filter((k) => !k.summoned).map((k) => k.e)).toEqual([e]);
  });

  it('with maxEnemiesOnScreen large, a boss has at most BOSS_LIMITS.maxAdds summoned enemies alive', () => {
    const f = bossFight(lair([keeper({ phases: [{ below: 1, summon: { enemies: '#lair:adds', count: 4, every: 1, first: 0 } }] })]), { settings: { maxEnemiesOnScreen: 16 } });
    f.toEntrance();
    for (let t = 0; t < 60 * 20; t++) {
      f.step();
      expect(f.enemies().length - 1).toBeLessThanOrEqual(BOSS_LIMITS.maxAdds);
    }
    expect(f.enemies().length - 1).toBe(BOSS_LIMITS.maxAdds);
  });

  it('a summon that lands on the tick the boss dies: its enemies fall with it and the room ends', () => {
    const f = bossFight(lair([keeper({ phases: [{ below: 1, summon: { enemies: '#lair:adds', count: 2, every: 5, first: 0 } }] })]));
    f.toEntrance();
    const e = f.boss();
    f.until(() => f.bossState().move >= 0 && f.bossState().moveTicks === 1);
    const before = f.enemies().length;
    f.fighter(e).life = 0;
    f.step();
    const tick = f.sim.tickCount - 1;
    const fell = f.events.filter(([t, , at]) => t === 'core:killed' && at === tick);
    expect(fell.length).toBe(before + 2);
    expect(f.enemies()).toEqual([]);
    // The first room and the boss room, each cleared once: nothing is counted twice, however long it goes on.
    f.until(() => f.ofType('core:room_cleared').length === 2);
    f.step(400);
    expect(f.ofType('core:room_cleared')).toHaveLength(2);
  });
});

describe('damage numbers over a tall boss', () => {
  it('never float into the ceiling row or the boss bar row; they still show under them', () => {
    const f = bossFight(lair([keeper({ life: 1e6 })]));
    f.toEntrance();
    let seen = 0;
    for (let t = 0; t < 60 * 12; t++) {
      f.step();
      f.frame();
      const rows = f.screen().split('\n');
      expect(rows[1]).not.toMatch(/\d/);
      expect(rows[2]).not.toMatch(/\d/);
      if (/\d/.test(rows[3]!)) seen++;
    }
    expect(seen).toBeGreaterThan(0);
  });
});

describe('scenery behind a boss', () => {
  /** The cells a sprite covers: columns and rows on the screen. */
  const boxOf = (f: BossFight, e: number): { x0: number; x1: number; y0: number; y1: number } => {
    const i = f.ctx.units.get(e)!.sprite!;
    const m = i.facing < 0 ? i.left : i.model;
    const x0 = Math.round(i.x + i.dx) - f.ctx.scene.camX - m.anchor.col;
    const y0 = Math.round(i.y + i.dy) - m.anchor.row;
    return { x0, x1: x0 + m.w, y0, y1: y0 + m.h };
  };
  const pillared = (): LoadedMod => {
    const m = lair();
    m.data['data/backdrops/pillars.json'] = [{ id: 'pillars', beamEvery: 3, torchEvery: 3, wallDensity: 0.5 }];
    (m.data['data/dungeons/hall.json'] as Data[])[0]!.backdrop = 'lair:pillars';
    return m;
  };

  it('no beam or torch shows through the gaps of a boss: the wall is cleared behind it,', () => {
    const f = bossFight(pillared());
    f.until(() => kindOf(f) === 'boss');
    const e = f.boss();
    f.toEntrance();
    f.step(30);
    f.frame();
    const box = boxOf(f, e);
    const rows = f.screen().split('\n');
    let beams = 0;
    for (let y = box.y0; y < box.y1; y++) for (let x = Math.max(0, box.x0); x < Math.min(80, box.x1); x++) if ('║╥'.includes(rows[y]![x]!)) beams++;
    expect(beams).toBe(0);
    const torches = f.ctx.props.filter((p) => p.model.name === 'torch');
    expect(torches.length).toBeGreaterThan(0);
    expect(torches.some((t) => !t.visible)).toBe(true);
    for (const t of torches) {
      const x0 = Math.round(t.x) - f.ctx.scene.camX - t.model.anchor.col;
      const y0 = Math.round(t.y) - t.model.anchor.row;
      const inside = x0 < box.x1 && box.x0 < x0 + t.model.w && y0 < box.y1 && box.y0 < y0 + t.model.h;
      expect(t.visible).toBe(!inside);
    }
    // Elsewhere the beams are still there.
    expect(rows.slice(2, 18).join('').includes('║')).toBe(true);
  });

  it('the same while it falls: its body lies on a cleared wall, and the wall comes back once the body is gone', () => {
    const f = bossFight(pillared());
    f.toEntrance();
    f.fighter(f.boss()).life = 0;
    f.step(20);
    f.frame();
    const corpse = f.ctx.arena.corpses.find((k) => k.sprite !== null && k.sprite.model.name === 'gravelord')!.sprite!;
    const m = corpse.facing < 0 ? corpse.left : corpse.model;
    const x0 = Math.round(corpse.x + corpse.dx) - f.ctx.scene.camX - m.anchor.col;
    const y0 = Math.round(corpse.y + corpse.dy) - m.anchor.row;
    const rows = f.screen().split('\n');
    let beams = 0;
    for (let y = y0; y < y0 + m.h; y++) for (let x = Math.max(0, x0); x < Math.min(80, x0 + m.w); x++) if ('║╥'.includes(rows[y]![x]!)) beams++;
    expect(beams).toBe(0);
    expect(f.ctx.backdrop.shade).toBe(corpse);
    f.until(() => f.ctx.arena.corpses.every((k) => k.sprite === null), 60 * 10);
    f.step();
    expect(f.ctx.backdrop.shade).toBeNull();
  });
});

describe('a slain boss', () => {
  it('drops its loot with a rare-or-better item, its first-kill spoils, opens the way to the stairs; the kill is banked there, the next depth opens on arrival', () => {
    const f = bossFight(lair());
    f.toEntrance();
    const e = f.boss();
    f.fighter(e).life = 0;
    f.step();
    expect(f.ofType('core:boss_killed')).toEqual([{ e, def: 'lair:keeper', x: expect.any(Number), first: true, won: true }]);
    const drops = f.ofType('core:loot_dropped') as { kind: string; id: string }[];
    expect(drops.some((d) => d.kind === 'item')).toBe(true);
    expect(drops.some((d) => d.kind === 'material' && d.id === 'core:bone_dust')).toBe(true);
    expect(drops.some((d) => d.kind === 'gold')).toBe(true);
    const door = f.ctx.doors[0]!;
    f.step();
    expect(door.anim.action).toBe('open');
    // Not yet banked: the stairs room is the checkpoint.
    expect(f.saved().bossKills).toEqual({});
    f.until(() => kindOf(f) === 'stairs' && f.state()!.phase === 'stairs');
    f.frame();
    const items = f.saved().bag.filter((i) => i !== null);
    expect(items.some((i) => i!.rarity === 'rare' || i!.rarity === 'unique')).toBe(true);
    expect(f.saved().bossKills).toEqual({ 'lair:keeper': 1 });
    // The kill opens no depth by itself: the next depth unlocks when the hero arrives on it.
    expect(f.saved().unlocked['lair:hall' as Id]).toBe(1);
    expect(f.state()!.bossKills).toEqual([]);
    f.press('confirm'); // descend
    f.frame();
    expect(f.state()!.depth).toBe(2);
    expect(f.saved().unlocked['lair:hall' as Id]).toBe(2);
    expect(f.saved().bossKills).toEqual({ 'lair:keeper': 1 });
  });

  it('the hero wins and falls before the stairs: the kill is kept (like xp), the next depth is not unlocked', () => {
    const f = bossFight(lair(), { immortal: false });
    f.toEntrance();
    f.fighter(f.boss()).life = 0;
    f.step();
    expect(f.ofType('core:boss_killed')).toMatchObject([{ won: true }]);
    f.heroFighter().life = 0; // a lingering blow after the fight was won
    f.step();
    f.until(() => f.ofType('core:delve_end').length > 0);
    expect(f.ofType('core:delve_end')).toMatchObject([{ reason: 'died' }]);
    expect(f.saved().bossKills).toEqual({ 'lair:keeper': 1 });
    expect(f.saved().unlocked['lair:hall' as Id]).toBe(1);
  });

  it('the hero wins and leaves from the stairs room without descending: the kill is kept, no depth unlocked', () => {
    const f = bossFight(lair());
    f.toEntrance();
    f.fighter(f.boss()).life = 0;
    f.until(() => kindOf(f) === 'stairs' && f.state()!.phase === 'stairs');
    f.frame();
    f.press('right');
    f.frame();
    f.press('confirm'); // return to the hub
    f.frame();
    expect(f.ofType('core:delve_end')).toMatchObject([{ reason: 'left' }]);
    expect(f.saved().bossKills).toEqual({ 'lair:keeper': 1 });
    expect(f.saved().unlocked['lair:hall' as Id]).toBe(1);
  });

  it("a boss that shares its id with an enemy drops its own loot only, not that enemy's table", () => {
    const mod = lair([keeper({ id: 'bone', name: 'Bone King', loot: 'lair:spoils' })], {}, ['lair:bone']);
    (mod.data['data/enemies/adds.json'] as Data[])[0]!.loot = 'lair:enemy_only';
    (mod.data['data/loot_tables/lair.json'] as Data[]).push({ id: 'enemy_only', entries: [{ type: 'gold', weight: 1, amount: [777, 777] }] });
    const f = bossFight(mod);
    f.toEntrance();
    f.fighter(f.boss()).life = 0;
    f.step();
    expect(f.ofType('core:boss_killed')).toMatchObject([{ def: 'lair:bone', won: true }]);
    const gold = (f.ofType('core:loot_dropped') as { kind: string; amount: number }[]).filter((d) => d.kind === 'gold').map((d) => d.amount);
    expect(gold).toContain(10);
    expect(gold).not.toContain(777);
  });

  it('the first-kill spoils come only once per hero', () => {
    const hero = newHero();
    hero.bossKills['lair:keeper' as Id] = 1;
    const f = bossFight(lair(), { hero });
    f.toEntrance();
    f.fighter(f.boss()).life = 0;
    f.step();
    expect(f.ofType('core:boss_killed')).toMatchObject([{ first: false, won: true }]);
    expect((f.ofType('core:loot_dropped') as { id: string }[]).some((d) => d.id === 'core:bone_dust')).toBe(false);
  });
});

describe("a boss's drops and a full bag", () => {
  const junk = (): ItemInstance => ({ base: 'core:pot_helm' as Id, ilvl: 1, rarity: 'common', affixes: [], upgrade: 0 });
  const fullHero = (): HeroSave => {
    const hero = newHero();
    hero.bag = Array.from({ length: BAG_SIZE }, junk);
    return hero;
  };
  /** A keeper whose first-kill spoils are a unique. */
  const withUnique = (): LoadedMod => {
    const m = lair();
    (m.data['data/loot_tables/lair.json'] as Data[])[1] = { id: 'first', entries: [{ type: 'item', weight: 1, minRarity: 'unique' }] };
    return m;
  };
  const floorItems = (f: BossFight): ItemInstance[] => f.ctx.loot.drops.filter((d) => d.active && d.item !== null).map((d) => d.item!);
  const told = (f: BossFight): string[] => (f.ofType('host:notice') as { text: string }[]).map((n) => n.text).filter((x) => x.startsWith('Bag full'));

  it('the guaranteed drop and the first-kill unique stay on the floor with a notice each; a cell freed in the room picks each up', () => {
    const f = bossFight(withUnique(), { hero: fullHero() });
    f.toEntrance();
    f.fighter(f.boss()).life = 0;
    f.step();
    f.until(() => told(f).length >= 2, 60 * 30);
    f.step(120);
    const items = floorItems(f);
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.rarity).sort()).toEqual([expect.stringMatching(/rare|unique/), 'unique'].sort());
    expect(told(f)).toHaveLength(2);
    expect(f.state()!.phase).not.toBe('ended');
    expect(f.ofType('core:loot_picked').filter((p) => (p as { kind: string }).kind === 'item')).toEqual([]);
    expect(kindOf(f)).toBe('boss');
    f.heroBag()[2] = null;
    f.step();
    expect(f.heroBag()[2]).toBe(items[0]);
    expect(floorItems(f)).toEqual([items[1]]);
    f.heroBag()[6] = null;
    f.step();
    expect(f.heroBag()[6]).toBe(items[1]);
    expect(floorItems(f)).toEqual([]);
    expect(told(f)).toHaveLength(2); // never told twice
  });

  it('walking on to the door (the boss room ends in a door, then the stairs room): a cell freed on the way still takes the drop; left unfreed, it is gone with the room, after being told', () => {
    const f = bossFight(lair(), { hero: fullHero() });
    f.toEntrance();
    f.fighter(f.boss()).life = 0;
    f.until(() => floorItems(f).length > 0 && told(f).length > 0);
    const item = floorItems(f)[0]!;
    expect(f.state()!.phase).toBe('walk');
    expect(kindOf(f)).toBe('boss');
    f.heroBag()[3] = null; // freed just before the door
    f.until(() => kindOf(f) === 'stairs');
    expect(f.heroBag()[3]).toBe(item);
    expect(floorItems(f)).toEqual([]);
    expect(told(f)).toHaveLength(1);
    // Without a free cell, the same walk ends with the item gone after the one notice.
    const g = bossFight(lair(), { hero: fullHero() });
    g.toEntrance();
    g.fighter(g.boss()).life = 0;
    g.until(() => kindOf(g) === 'stairs');
    expect(floorItems(g)).toEqual([]);
    expect(told(g)).toHaveLength(1);
    expect(g.heroBag().every((i) => i !== null && i.base === 'core:pot_helm')).toBe(true);
  });
});

describe('a boss and Oath Marks', () => {
  const marks = (f: BossFight) => (f.ofType('core:loot_dropped') as { id: string; amount: number }[]).filter((d) => d.id === 'core:oath_mark');

  it('a won boss always drops 3–5 Oath Marks, after its other drops (seeds 1..20)', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const f = bossFight(lair(), { seed });
      f.toEntrance();
      f.fighter(f.boss()).life = 0;
      f.step();
      expect(f.ofType('core:boss_killed')).toMatchObject([{ won: true }]);
      const all = f.ofType('core:loot_dropped') as { id: string }[];
      const m = marks(f);
      expect(m, `seed ${seed}`).toHaveLength(1);
      expect(m[0]!.amount).toBeGreaterThanOrEqual(3);
      expect(m[0]!.amount).toBeLessThanOrEqual(5);
      expect(all[all.length - 1]!.id).toBe('core:oath_mark');
    }
  });

  it('rolls marks_boss with marksRng: the loot Rng is drawn the same whatever the marks table does', () => {
    const draws = (chance: number) => {
      const f = bossFight(lair(), { seed: 5 });
      f.world.registries.get<{ chance: number }>('loot_tables', 'core:marks_boss')!.chance = chance;
      const spy = vi.spyOn(f.ctx.lootRng, 'next');
      f.toEntrance();
      f.fighter(f.boss()).life = 0;
      f.step();
      expect(f.ofType('core:boss_killed')).toMatchObject([{ won: true }]);
      expect(marks(f).length).toBe(chance === 0 ? 0 : 1);
      return spy.mock.calls.length;
    };
    const quiet = draws(0);
    expect(quiet).toBeGreaterThan(0);
    expect(draws(1)).toBe(quiet);
  });

  it('a hero who falls with the boss gets none', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const f = bossFight(lair(), { immortal: false, seed });
      f.toEntrance();
      f.fighter(f.boss()).life = 0;
      f.heroFighter().life = 0;
      f.step();
      expect(f.ofType('core:boss_killed')).toMatchObject([{ won: false }]);
      expect(marks(f)).toEqual([]);
    }
  });
});

describe('when things meet on one tick', () => {
  it('the hero and the boss fall on the same tick: died; its experience is kept, its spoils and the kill are lost, and the player is told', () => {
    const f = bossFight(lair(), { immortal: false });
    f.toEntrance();
    f.fighter(f.boss()).life = 0;
    f.heroFighter().life = 0;
    f.step();
    expect(f.ofType('core:boss_killed')).toMatchObject([{ won: false, first: true }]);
    expect(f.ofType('core:loot_dropped')).toEqual([]);
    expect((f.ofType('host:notice') as { text: string }[]).map((n) => n.text)).toContain('The hero and Keeper of the Lair fell together: experience kept, spoils lost.');
    f.until(() => f.ofType('core:delve_end').length > 0);
    const [end] = f.ofType('core:delve_end') as { reason: string; kept: { xp: number } }[];
    expect(end!.reason).toBe('died');
    expect(end!.kept.xp).toBeGreaterThanOrEqual(50);
    expect(f.saved().bossKills).toEqual({});
    expect(f.ofType('core:delve_end')).toHaveLength(1);
  });

  it('the potion drunk on the tick a slam strikes heals first, then the slam lands', () => {
    const f = bossFight(lair());
    f.toEntrance();
    f.state()!.stopAt = f.pos(f.hero()).x;
    f.until(() => f.ctx.arena.hazards.some((h) => h.active && h.warn === 1));
    const h = f.heroFighter();
    h.life = h.maxLife * 0.5;
    f.press('potion');
    f.step();
    const tick = f.sim.tickCount - 1;
    const order = f.events.filter(([t, p, at]) => at === tick && (t === 'core:potion' || (t === 'core:hit' && (p as { dst: number }).dst === f.hero()))).map(([t]) => t);
    expect(order[0]).toBe('core:potion');
    expect(order).toContain('core:hit');
    const slam = f.events.find(([t, p, at]) => at === tick && t === 'core:hit' && (p as { src: number }).src === f.boss())![1] as { amount: number };
    expect(h.life).toBeCloseTo(h.maxLife * (0.5 + 0.35) - slam.amount, 0);
  });

  it('abandoning while the boss falls ends the delve once, as closed: the kill since the last stairs is not kept', () => {
    const f = bossFight(lair());
    f.toEntrance();
    f.fighter(f.boss()).life = 0;
    f.step(10);
    expect(f.ctx.arena.corpses.some((k) => k.sprite !== null && k.sprite.model.name === 'gravelord')).toBe(true);
    f.stack.push('core:pause' as Id);
    f.press('down');
    f.frame();
    f.press('confirm');
    f.frame();
    expect(f.ofType('core:delve_end')).toMatchObject([{ reason: 'closed' }]);
    expect(f.saved().bossKills).toEqual({});
    expect(f.saved().unlocked['lair:hall' as Id] ?? 1).toBe(1);
  });

  it('the stall guard trips in the middle of a phase: the phase stays, the boss is drawn to the hero and the fight ends', () => {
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
    const f = bossFight(lair([keeper({ life: 60, phases: [{ below: 1 }, { below: 0.9, ai: 'lazy:stay' }] })]), { extra: [lazy] });
    f.toEntrance();
    const e = f.boss();
    f.fighter(e).life = 50;
    f.step();
    expect(f.bossState().phase).toBe(1);
    f.state()!.stopAt = f.pos(f.hero()).x;
    f.until(() => f.ctx.arena.stalled, 60 * 90);
    expect(f.bossState().phase).toBe(1);
    expect(warn.mock.calls.flat().join('\n')).toMatch(/drawn to the hero/);
    f.until(() => f.ofType('core:boss_killed').length > 0, 60 * 90);
    // The first room and the boss room, each cleared once: nothing is counted twice, however long it goes on.
    f.until(() => f.ofType('core:room_cleared').length === 2);
    f.step(400);
    expect(f.ofType('core:room_cleared')).toHaveLength(2);
  });
});

describe('boss content that is missing or broken', () => {
  it('a boss that is not loaded leaves its room crossable, with one warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = bossFight(lair([], {}, ['gone:boss']));
    f.until(() => kindOf(f) === 'stairs');
    expect(f.ofType('core:boss_spawned')).toEqual([]);
    expect(warn.mock.calls.flat().filter((m) => String(m).includes('gone:boss'))).toHaveLength(1);
  });

  it("a script move is bounded and isolated: its spawns are capped per call; one that throws is reported once and the boss fights on", () => {
    const moves: LoadedMod = {
      manifest: { id: 'moves', name: 'Moves', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
      data: {},
      builtIn: false,
      entry: (api: ModApi) => {
        api.registries.add('boss_moves', 'flood', (_w: World, m: BossMoveCall) => {
          if (m.stage !== 'land') return;
          for (let i = 0; i < 1000; i++) m.hazard(m.heroX + i, 1e9, Infinity, NaN);
        });
        api.registries.add('boss_moves', 'boom', (_w: World, m: BossMoveCall) => {
          if (m.stage === 'start') throw new Error('kaboom');
        });
      },
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const boss = keeper({ phases: [{ below: 1, moves: [{ move: 'moves:flood', every: 2, first: 0, windup: 0.5 }, { move: 'moves:boom', every: 2, first: 1, windup: 0.5 }] }] });
    const f = bossFight(lair([boss]), { extra: [moves] });
    f.toEntrance();
    f.until(() => f.ctx.arena.hazards.some((h) => h.active));
    const active = f.ctx.arena.hazards.filter((h) => h.active);
    expect(active.length).toBeLessThanOrEqual(BOSS_LIMITS.maxSpawnsPerCall);
    for (const h of active) {
      expect(Number.isFinite(h.warn)).toBe(true);
      expect(h.width).toBeLessThanOrEqual(30);
    }
    f.step(60 * 6);
    expect(f.ofType(MOD_FAILED_EVENT)).toEqual([{ mod: 'moves', reason: expect.stringContaining('kaboom') }]);
    expect(warn.mock.calls.flat().join('\n')).toMatch(/moves:boom/);
    const hits = f.ofType('core:hit').filter((p) => (p as { src: number }).src === f.boss()).length;
    f.step(60 * 4);
    expect(f.ofType('core:hit').filter((p) => (p as { src: number }).src === f.boss()).length).toBeGreaterThan(hits);
  });
});

describe('the life bar', () => {
  it.each(['en', 'ru'])('stands on its own row (%s), clear of the top line and the blessings row, within 80 columns; a long name is cut with an ellipsis', (language) => {
    const f = bossFight(lair([keeper({ name: 'Keeper of the Lair Who Has A Name Far Too Long For Any Bar At All' })]), { language });
    f.until(() => kindOf(f) === 'boss');
    const plain = f.screen().split('\n');
    f.toEntrance();
    f.step();
    const rows = f.screen().split('\n');
    expect(rows[0]).toBe(plain[0]);
    expect(rows[2]).toContain('…');
    expect(rows[2]).toContain('█');
    expect([...rows[2]!].length).toBe(80);
    expect(rows[2]!.startsWith(' ')).toBe(true);
  });
});

describe("core's bosses", () => {
  it('every boss of every dungeon resolves: the depth-10 ones reuse their models recoloured, are harder, and have a move their depth-5 one has not', () => {
    const b = bootCore(1);
    const regs = b.world.registries;
    for (const [dungeon, model] of [['core:crypt', 'core:gravelord'], ['core:sunken_mine', 'core:deep_maw'], ['core:thornwood_barrow', 'core:thorn_regent'], ['core:cinder_vault', 'core:crucible_tyrant']] as const) {
      const d = regs.get<{ bossEvery: number; bosses: Id[] }>('dungeons', dungeon)!;
      const five = regs.get<BossDef>('bosses', bossOfFloor(d, 5) as Id)!;
      const ten = regs.get<BossDef>('bosses', bossOfFloor(d, 10) as Id)!;
      expect(five.sprite).toBe(model);
      expect(ten.sprite).toBe(model);
      expect(ten.palette).toBeDefined();
      expect(ten.palette).not.toBe(five.palette);
      expect(ten.life).toBeGreaterThan(five.life);
      expect(ten.name).not.toBe(five.name);
      const moves = (def: BossDef) => new Set(def.phases.flatMap((p) => [...p.moves.map((m) => m.move), ...(p.summon !== undefined ? ['core:summon'] : [])]));
      expect([...moves(ten)].some((m) => !moves(five).has(m))).toBe(true);
    }
  });

  it("the Hollow King's body is clearly cold blue, not near white like the Gravelord's bone", () => {
    const b = bootCore(1);
    const model = b.core.api.sprites.model('core:gravelord' as Id);
    const body = model.roles.findIndex((r) => r.name === 'body');
    const channels = (c: number): [number, number, number] => [(c >> 16) & 0xff, (c >> 8) & 0xff, c & 0xff];
    const [r, g, bl] = channels(b.core.api.sprites.palette(model, 'core:glacial')[body]!);
    expect(bl - r).toBeGreaterThanOrEqual(0x40);
    expect(bl).toBeGreaterThan(g);
    expect(Math.max(r, g, bl)).toBeLessThan(0xd0);
    const hollow = b.world.registries.get<BossDef>('bosses', 'core:hollow_king' as Id)!;
    expect(hollow.palette).toBe('core:glacial');
  });

  it.each(['core:gravelord', 'core:deep_maw', 'core:thorn_regent', 'core:crucible_tyrant'])("%s: its feet point (at rest) is the anchor, where it stands", (id) => {
    const model = bootCore(1).core.api.sprites.model(id as Id);
    expect(model.attach.get('feet')).toEqual(model.anchor);
  });
});

describe("Thornwood Barrow's bosses", () => {
  it.each(['core:thorn_regent', 'core:barrow_mother'])('%s loads with no data errors, enters, and each phase fires once, in order, on overkill', (id) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const def = bootCore(1).world.registries.get<BossDef>('bosses', id as Id)!;
    expect(def.sprite).toBe('core:thorn_regent');
    const f = bossFight(lair([], {}, [id]));
    f.toEntrance();
    const e = f.boss();
    expect(f.ofType('core:boss_spawned')).toEqual([{ e, def: id }]);
    expect(f.ctx.units.get(e)!.sprite!.model.name).toBe('thorn_regent');
    // Its moves and summons run in its first phase, unharmed by the hero (immortal here).
    f.step(60 * 20);
    expect(f.ofType('core:boss_phase')).toEqual([]);
    const b = f.fighter(e);
    b.life = b.maxLife * 0.01;
    f.step();
    expect(f.ofType('core:boss_phase')).toEqual(def.phases.slice(1).map((_, i) => ({ e, def: id, index: i + 1 })));
    expect(f.bossState().phase).toBe(def.phases.length - 1);
    f.step(60 * 20);
    expect(f.ofType('core:boss_phase')).toHaveLength(def.phases.length - 1);
    expect(f.ofType(MOD_FAILED_EVENT)).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("Cinder Vault's bosses", () => {
  it.each(['core:crucible_tyrant', 'core:ashen_forgemaster'])('%s loads with no data errors, enters, and each phase fires once, in order, on overkill', (id) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const def = bootCore(1).world.registries.get<BossDef>('bosses', id as Id)!;
    expect(def.sprite).toBe('core:crucible_tyrant');
    const f = bossFight(lair([], {}, [id]));
    f.toEntrance();
    const e = f.boss();
    expect(f.ofType('core:boss_spawned')).toEqual([{ e, def: id }]);
    expect(f.ctx.units.get(e)!.sprite!.model.name).toBe('crucible_tyrant');
    // Its moves run in its first phase, unharmed by the hero (immortal here).
    f.step(60 * 20);
    expect(f.ofType('core:boss_phase')).toEqual([]);
    const b = f.fighter(e);
    b.life = b.maxLife * 0.01;
    f.step();
    expect(f.ofType('core:boss_phase')).toEqual(def.phases.slice(1).map((_, i) => ({ e, def: id, index: i + 1 })));
    expect(f.bossState().phase).toBe(def.phases.length - 1);
    f.step(60 * 20);
    expect(f.ofType('core:boss_phase')).toHaveLength(def.phases.length - 1);
    expect(f.ofType(MOD_FAILED_EVENT)).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
});
