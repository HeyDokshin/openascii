import { describe, expect, it } from 'vitest';
import type { Id, SlotSave, Tag } from '../../src/sdk/index';
import { createSlot } from '../../src/engine/save/schema';
import { CoreConfigSchema } from '../../src/mods/core/run/config';
import { coreOf, runEntity } from '../../src/mods/core/run/context';
import type { BiomeDef, BossDef, RunDef } from '../../src/mods/core/run/defs';
import { applyRunResult, metaReward, type RunResult } from '../../src/mods/core/run/summary';
import { arena, WANDERER, type Arena } from './arena';
import { bootCore, type CoreBoot } from './boot';

const rowText = (b: CoreBoot, y: number): string =>
  String.fromCodePoint(...b.sim.grid.glyph.subarray(y * b.sim.grid.cols, (y + 1) * b.sim.grid.cols));
const screenText = (b: CoreBoot): string => {
  b.stack.draw(b.sim.grid);
  const rows: string[] = [];
  for (let y = 0; y < b.sim.grid.rows; y++) rows.push(rowText(b, y));
  return rows.join('\n');
};

/** Two short arena biomes with bosses, joined in the run `arena:duo`. */
const FLOW = {
  'data/bosses/arena.json': [
    {
      id: 'ogre',
      name: 'Ogre',
      glyphs: ['/OO\\', '\\OO/'],
      hp: 100,
      lane: 1,
      lanes: [0, 1],
      xp: 4,
      summon: '#arena:minions',
      phases: [
        { below: 1, behavior: 'core:march' },
        { below: 0.5, behavior: 'core:lane_volley' },
        { below: 0.25, behavior: 'core:summon' },
      ],
    },
    { id: 'king', name: 'King', glyphs: ['K'], hp: 50, lane: 2, xp: 1, phases: [{ below: 1, behavior: 'core:march' }] },
  ],
  'data/biomes/flow.json': [
    { id: 'short', name: 'Short', scrollSpeed: 6, length: 30, segments: '#arena:flow', boss: 'arena:ogre', palette: {}, difficulty: [0, 0] },
    { id: 'second', name: 'Second', scrollSpeed: 6, length: 30, segments: '#arena:flow', boss: 'arena:king', palette: {}, difficulty: [0, 0] },
  ],
  // One 50-cell segment: its spawn at 40 lies past the 30-cell biome and must never appear.
  'data/segments/flow.json': {
    id: 'flow_seg',
    length: 50,
    spawns: [
      { at: 0, lane: 0, ref: 'arena:wall', kind: 'enemy' },
      { at: 40, lane: 4, ref: 'arena:dummy', kind: 'enemy' },
    ],
  },
  'data/tags/segments.json': { '#flow': ['flow_seg'] },
  'data/tags/enemies.json': { '#minions': ['chaser'] },
  'data/runs/duo.json': { id: 'duo', name: 'Duo', biomes: ['arena:short', 'arena:second'] },
};

const bossIds = (a: Arena): readonly number[] => a.world.entities.query('boss');

function untilBoss(a: Arena, max = 60 * 20): number {
  for (let i = 0; i < max && bossIds(a).length === 0; i++) a.step();
  expect(bossIds(a)).toHaveLength(1);
  return bossIds(a)[0]!;
}

/** A duo run (or one biome) in the arena with the hero unarmed and invulnerable. */
function flow(seed = 1, opts: { biome?: string } = {}): Arena {
  const a = arena(seed, FLOW, (opts.biome ?? 'arena:short') as Id);
  if (opts.biome === undefined) {
    a.sim.events.emit('core:start_run', { classId: WANDERER, seed, slot: 0, run: 'arena:duo' });
    const c = a.c;
    const hero = c.heroes.ids[0]!;
    const pos = c.pos.get(hero)!;
    Object.assign(a, {
      hero,
      run: c.run.get(runEntity(c))!,
      heroX: pos.x,
      heroLane: pos.lane,
      arm(...weapons: string[]) {
        const slots = c.arsenal.get(hero)!.slots;
        slots.length = 0;
        for (const id of weapons) slots.push({ id: id as Id, level: 1, cd: 0 });
      },
    });
  }
  a.arm();
  a.c.hero.get(a.hero)!.dashLeft = 1e9;
  return a;
}

describe('biomes and bosses', () => {
  it('a run walks the biomes listed by its `runs` entry; a `biome` option makes a one-biome run', () => {
    const a = flow();
    expect(a.run).toMatchObject({ runDef: 'arena:duo', biomes: ['arena:short', 'arena:second'], biomeIndex: 0, biome: 'arena:short' });
    const one = flow(1, { biome: 'arena:second' });
    expect(one.run).toMatchObject({ biomes: ['arena:second'], biomeIndex: 0, biome: 'arena:second' });
    const b = bootCore(1);
    b.sim.events.emit('core:start_run', { classId: WANDERER, seed: 1, slot: 0 });
    const c = coreOf(b.world);
    expect(c.run.get(runEntity(c))).toMatchObject({ runDef: 'core:standard', biome: 'core:mire', biomeIndex: 0 });
  });

  it('reaching biome.length drops the rest of the plan, spawns the boss at the right side and stops the scroll', () => {
    const a = flow();
    const seen: unknown[] = [];
    a.sim.events.on('core:boss_spawned', (p) => seen.push(p));
    const boss = untilBoss(a);
    expect(a.run.biomeDistance).toBeGreaterThanOrEqual(30);
    expect(a.run.biomeDistance).toBeLessThan(30 + 6 / 60 + 1e-9);
    expect(a.run).toMatchObject({ stage: 'boss', boss, scrollScale: 0 });
    expect(seen).toEqual([{ boss, id: 'arena:ogre', biome: 'arena:short' }]);
    const pos = a.c.pos.get(boss)!;
    expect(pos.lane).toBe(1);
    expect(pos.x).toBe(a.world.grid.cols - a.c.cfg().bossRightMargin - 4);
    expect(a.c.health.get(boss)!.hp).toBe(100);

    const d = a.run.distance;
    const enemyX = a.c.enemies.ids.filter((e) => e !== boss).map((e) => a.c.pos.get(e)!.x);
    a.step(120);
    expect(a.run.distance).toBe(d);
    // Marching enemies (speed 0) stand still: nothing scrolls while the boss lives.
    expect(a.c.enemies.ids.filter((e) => e !== boss).map((e) => a.c.pos.get(e)!.x)).toEqual(enemyX);
    // The planned spawn at 40 (past the biome's 30 cells) never appeared.
    expect(a.c.enemies.ids.some((e) => a.c.enemy.get(e)!.def === 'arena:dummy')).toBe(false);
  });

  it('draws the boss art from its lane row and its name and hp bar on row 2', () => {
    const a = flow();
    const boss = untilBoss(a);
    a.c.health.get(boss)!.hp = 50;
    const text = screenText(a).split('\n');
    const cfg = a.c.cfg();
    const row = cfg.fieldTop + 1 * cfg.laneHeight + Math.floor(cfg.laneHeight / 2);
    const x = a.c.pos.get(boss)!.x;
    expect(text[row]!.slice(x, x + 4)).toBe('/OO\\');
    expect(text[row + 1]!.slice(x, x + 4)).toBe('\\OO/');
    expect(text[2]).toContain('Ogre');
    expect(text[2]).toMatch(/█+░+/);
    const full = (text[2]!.match(/█/g) ?? []).length;
    const empty = (text[2]!.match(/░/g) ?? []).length;
    expect(full).toBe(empty);
  });

  it('hero projectiles hit the boss in every lane it occupies, not in others', () => {
    const a = flow();
    const boss = untilBoss(a);
    a.arm('arena:lance');
    const hp = a.c.health.get(boss)!;
    a.c.pos.get(a.hero)!.lane = 2; // the boss's second lane (anchor 1 + offset 1)
    a.step(180); // 61 cells at 30 cells/s
    expect(hp.hp).toBe(90);
    a.arm('arena:lance');
    a.c.pos.get(a.hero)!.lane = 4;
    a.step(180);
    expect(hp.hp).toBe(90);
  });

  it('the boss phase switches when its hp fraction drops below a phase`s `below`', () => {
    const a = flow();
    const boss = untilBoss(a);
    const phases: unknown[] = [];
    a.sim.events.on('core:boss_phase', (p) => phases.push(p));
    const hp = a.c.health.get(boss)!;
    const en = a.c.enemy.get(boss)!;
    expect(en.behavior).toBe('core:march');
    hp.hp = 50;
    a.step();
    expect(en.behavior).toBe('core:march');
    hp.hp = 49;
    a.step();
    expect(en.behavior).toBe('core:lane_volley');
    expect(a.world.entities.component<{ phase: number }>('boss').get(boss)!.phase).toBe(1);
    hp.hp = 20;
    a.step();
    expect(en.behavior).toBe('core:summon');
    expect(phases).toEqual([
      { boss, id: 'arena:ogre', phase: 1, behavior: 'core:lane_volley' },
      { boss, id: 'arena:ogre', phase: 2, behavior: 'core:summon' },
    ]);
  });

  it('core:lane_volley sweeps hostile shots across every lane; core:summon calls enemies from the boss`s tag', () => {
    const a = flow();
    const boss = untilBoss(a);
    const hp = a.c.health.get(boss)!;
    hp.hp = 49;
    const lanes = new Set<number>();
    const cfg = a.c.cfg();
    for (let i = 0; i < cfg.bossVolleyIntervalTicks * 10; i++) {
      a.step();
      for (const e of a.c.projectiles.ids) if (a.c.projectile.get(e)!.hostile) lanes.add(a.c.pos.get(e)!.lane);
    }
    expect([...lanes].sort()).toEqual([0, 1, 2, 3, 4]);

    hp.hp = 20;
    const chasers = () => a.c.enemies.ids.filter((e) => a.c.enemy.get(e)!.def === 'arena:chaser').length;
    expect(chasers()).toBe(0);
    a.step(cfg.bossSummonIntervalTicks * (cfg.bossSummonMax + 3));
    expect(chasers()).toBeGreaterThan(0);
    expect(a.c.enemies.ids.length - 1).toBeLessThanOrEqual(cfg.bossSummonMax);
  });

  it('a killed boss emits core:boss_killed, drops an xp burst, and after biomeTransitionTicks the next biome starts', () => {
    const a = flow();
    const boss = untilBoss(a);
    const killed: unknown[] = [];
    const started: unknown[] = [];
    a.sim.events.on('core:boss_killed', (p) => killed.push(p));
    a.sim.events.on('core:biome_started', (p) => started.push(p));
    a.c.health.get(boss)!.hp = 0;
    a.step();
    expect(killed).toEqual([{ boss: 'arena:ogre', biome: 'arena:short' }]);
    expect(a.world.entities.alive(boss)).toBe(false);
    expect(a.run).toMatchObject({ stage: 'cleared', boss: 0 });
    const shards = a.c.pickups.ids.filter((e) => a.c.pickup.get(e)!.kind === 'xp');
    expect(shards.length).toBe(5);
    expect(shards.every((e) => a.c.pickup.get(e)!.amount === 4)).toBe(true);

    const ticks = CoreConfigSchema.parse({}).biomeTransitionTicks;
    expect(a.c.cfg().biomeTransitionTicks).toBe(ticks);
    a.step(ticks - 1);
    expect(a.run.biome).toBe('arena:short');
    a.step();
    expect(started).toEqual([{ biome: 'arena:second', index: 1 }]);
    expect(a.run).toMatchObject({ biome: 'arena:second', biomeIndex: 1, stage: 'travel', scrollScale: 1 });
    // Its distance restarted at 0 this tick, then one tick of scrolling.
    expect(a.run.biomeDistance).toBeCloseTo(6 / 60, 9);
    expect(a.run.plan.length).toBeGreaterThan(0);
    const start = a.run.distance - a.run.biomeDistance;
    a.step(10);
    expect(a.run.biomeDistance).toBeCloseTo(a.run.distance - start, 9);
    expect(a.run.biomeDistance).toBeCloseTo(11 * (6 / 60), 9);
  });

  it('killing the last boss ends the run with won: true', () => {
    const a = flow();
    const ended: unknown[] = [];
    a.sim.events.on('core:run_ended', (p) => ended.push(p));
    const ticks = a.c.cfg().biomeTransitionTicks;
    a.c.health.get(untilBoss(a))!.hp = 0;
    a.step(ticks + 1);
    expect(a.run.biome).toBe('arena:second');
    a.c.health.get(untilBoss(a))!.hp = 0;
    a.step(ticks);
    expect(ended).toEqual([]);
    a.step();
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({ won: true, biome: 'arena:second', biomeIndex: 1 });
    expect(a.run.ended).toBe(true);
  });

  it('an unknown boss id is warned about once and the biome counts as cleared', () => {
    const warns: unknown[] = [];
    const a = arena(1, { ...FLOW, 'data/biomes/ghost.json': { ...FLOW['data/biomes/flow.json'][0], id: 'ghost', boss: 'arena:nobody' } }, 'arena:ghost' as Id);
    a.host.log = (_m, level, args) => level === 'warn' && warns.push(args);
    const ended: unknown[] = [];
    a.sim.events.on('core:run_ended', (p) => ended.push(p));
    a.c.hero.get(a.hero)!.dashLeft = 1e9;
    a.step(60 * 6 + a.c.cfg().biomeTransitionTicks + 1);
    expect(warns).toHaveLength(1);
    expect(String(warns[0])).toMatch(/arena:nobody/);
    expect(ended).toMatchObject([{ won: true }]);
  });
});

describe('meta reward', () => {
  const cfg = CoreConfigSchema.parse({}).reward;

  it('defaults: perDistance 0.1, perKill 1, perCoin 0.5, winBonus 100, floored', () => {
    expect(cfg).toEqual({ perDistance: 0.1, perKill: 1, perCoin: 0.5, winBonus: 100 });
    expect(metaReward({ won: false, distance: 500, kills: 20, coins: 10 }, cfg)).toBe(75);
    expect(metaReward({ won: true, distance: 500, kills: 20, coins: 10 }, cfg)).toBe(175);
    expect(metaReward({ won: false, distance: 9.9, kills: 0, coins: 1 }, cfg)).toBe(1);
  });

  it('applyRunResult counts the run, wins and kills, adds the reward, and raises bestDistance only when larger', () => {
    const slot: SlotSave = { name: 'A', classId: WANDERER, metaCurrency: 5, treeNodes: [], parkedNodes: [], stats: { runs: 2, wins: 1, bestDistance: 800, kills: 30 } };
    const result = (won: boolean, distance: number): RunResult => ({ won, distance, kills: 20, coins: 10, level: 4, biome: 'core:mire' as Id, biomeIndex: 0 });
    applyRunResult(slot, result(false, 500), 75);
    expect(slot).toMatchObject({ metaCurrency: 80, stats: { runs: 3, wins: 1, bestDistance: 800, kills: 50 } });
    applyRunResult(slot, result(true, 912.7), 191);
    expect(slot).toMatchObject({ metaCurrency: 271, stats: { runs: 4, wins: 2, bestDistance: 912, kills: 70 } });
  });
});

/** Ends the arena run by letting a wall hit the hero hard enough. */
function die(a: Arena): void {
  a.c.hero.get(a.hero)!.dashLeft = 0;
  a.c.health.get(a.hero)!.hp = 1;
  a.enemy('arena:wall', a.heroX, a.c.pos.get(a.hero)!.lane);
  a.frame();
  expect(a.run.ended).toBe(true);
}

describe('run end and summary', () => {
  it('a loss pays the reward into the run\'s slot, requests a save and opens the summary', () => {
    const a = arena(1);
    createSlot(a.account, 0, 'Ash', WANDERER);
    const saves: unknown[] = [];
    a.sim.events.on('host:save_requested', () => saves.push(1));
    a.run.distance = 500;
    a.run.kills = 20;
    a.run.coins = 10;
    die(a);
    expect(a.account.slots[0]).toMatchObject({ metaCurrency: 75, stats: { runs: 1, wins: 0, bestDistance: 500, kills: 20 } });
    expect(saves).toHaveLength(1);
    expect(a.stack.top()).toBe('core:summary');
    expect(a.run.summaryOpen).toBe(true);
    const text = screenText(a);
    expect(text).toContain('YOU FELL');
    expect(text).not.toContain('@'); // opaque: the run is not drawn beneath
    for (const line of [/Biome\s+Arena/, /Distance\s+500/, /Kills\s+20/, /Coins\s+10/, /Level\s+1/, /\+75 ✦/]) expect(text).toMatch(line);
  });

  it('the reward goes to the slot the run was started from, not the slot active when it ends', () => {
    const a = arena(1);
    createSlot(a.account, 0, 'Ash', WANDERER);
    createSlot(a.account, 3, 'Bo', WANDERER); // now active
    a.run.distance = 500;
    die(a);
    expect(a.account.activeSlot).toBe(3);
    expect(a.account.slots[0]!.metaCurrency).toBe(50);
    expect(a.account.slots[3]!.metaCurrency).toBe(0);
  });

  it('a malformed core:run_ended payload is refused with a warning: nothing is paid and no summary opens', () => {
    const a = arena(1);
    createSlot(a.account, 0, 'Ash', WANDERER);
    const warnings: unknown[][] = [];
    a.host.log = (id, level, args) => {
      if (level === 'warn') warnings.push([id, ...args]);
    };
    a.sim.events.emit('core:run_ended', { won: true, distance: 'far', kills: 3 });
    expect(a.account.slots[0]!.metaCurrency).toBe(0);
    expect(a.stack.top()).toBe('core:run');
    expect(warnings.some((w) => w[0] === 'core' && /run_ended/.test(String(w[1])))).toBe(true);
  });

  it('core:start_run failures (e.g. a class from a removed mod) are shown to the player as a notice', () => {
    const b = bootCore(1);
    b.host.log = () => {};
    const notices: unknown[] = [];
    b.sim.events.on('host:notice', (p) => notices.push(p), 'tests');
    b.sim.events.emit('core:start_run', { classId: 'gone:knight', seed: 1, slot: 0 });
    expect(notices).toEqual([{ by: 'core', text: expect.stringMatching(/could not start.*gone:knight/i) }]);
    b.sim.events.emit('core:start_run', { classId: 42 });
    expect(notices).toHaveLength(2);
  });

  it('with no active slot the reward is shown but not applied', () => {
    const a = arena(1);
    const saves: unknown[] = [];
    a.sim.events.on('host:save_requested', () => saves.push(1));
    a.run.distance = 500;
    die(a);
    expect(saves).toEqual([]);
    expect(a.account.slots.every((s) => s === null)).toBe(true);
    expect(screenText(a)).toMatch(/\+50 ✦/);
  });

  it('confirm emits core:run_closed and leaves; with nothing beneath the run screen a new run starts', () => {
    const a = arena(1);
    die(a);
    const closed: unknown[] = [];
    const started: unknown[] = [];
    a.sim.events.on('core:run_closed', (p) => closed.push(p));
    a.sim.events.on('core:run_started', (p) => started.push(p));
    a.frame(5);
    expect(a.stack.top()).toBe('core:summary');
    a.press('confirm');
    a.frame();
    expect(closed).toHaveLength(1);
    expect(started).toHaveLength(1);
    expect(a.stack.top()).toBe('core:run');
    const c = a.c;
    expect(c.run.get(runEntity(c))!.ended).toBe(false);
  });

  it('confirm pops to the screen beneath the run screen when there is one', () => {
    const b = bootCore(1);
    b.host.screens.add('menu:main' as Id, { id: 'menu:main' as Id, update() {}, draw() {} }, 'tests');
    // A menu beneath the run screen, as the main menu will be.
    b.stack.replace('menu:main' as Id);
    b.stack.push('core:run' as Id);
    b.sim.events.emit('core:start_run', { classId: WANDERER, seed: 1, slot: 0 });
    for (const action of ['pause', 'down', 'confirm']) {
      b.press(action);
      b.frame();
    }
    expect(b.stack.top()).toBe('core:summary');
    b.press('confirm');
    b.frame();
    expect(b.stack.top()).toBe('menu:main');
  });
});

describe('pause', () => {
  it('the pause action opens core:pause over the frozen run; ticks stop; back resumes without reopening it', () => {
    const a = arena(1);
    a.frame(3);
    a.press('pause');
    a.frame();
    expect(a.stack.top()).toBe('core:pause');
    expect(a.run).toMatchObject({ pauseOpen: true, paused: 1 });
    const t = a.sim.tickCount;
    const d = a.run.distance;
    a.frame(30);
    expect(a.sim.tickCount).toBe(t);
    const text = screenText(a);
    expect(text).toMatch(/Paused/);
    expect(text).toMatch(/Resume/);
    expect(text).toMatch(/Abandon run/);
    expect(text).toContain('@'); // non-opaque: the frozen run shows beneath
    a.press('back'); // Escape is both `back` and `pause`
    a.frame();
    expect(a.stack.top()).toBe('core:run');
    expect(a.run).toMatchObject({ pauseOpen: false, paused: 0 });
    a.frame(5);
    expect(a.stack.top()).toBe('core:run');
    expect(a.run.distance).toBeGreaterThan(d);
  });

  it('Resume (confirm on the first entry) resumes', () => {
    const a = arena(1);
    a.press('pause');
    a.frame();
    a.press('confirm');
    a.frame();
    expect(a.stack.top()).toBe('core:run');
    expect(a.run.paused).toBe(0);
  });

  it('Abandon run counts as a loss and still pays the reward', () => {
    const a = arena(1);
    createSlot(a.account, 0, 'Ash', WANDERER);
    const ended: unknown[] = [];
    a.sim.events.on('core:run_ended', (p) => ended.push(p));
    a.run.distance = 500;
    a.run.kills = 20;
    a.run.coins = 10;
    a.press('pause');
    a.frame();
    a.press('down');
    a.frame();
    a.press('confirm');
    a.frame();
    expect(ended).toMatchObject([{ won: false }]);
    expect(a.account.slots[0]).toMatchObject({ metaCurrency: 75, stats: { runs: 1 } });
    expect(a.stack.top()).toBe('core:summary');
    expect(a.run.pauseOpen).toBe(false);
  });

  it('is not opened while the level-up or summary screen is open (explicit flags, not the pause depth)', () => {
    const a = arena(1);
    a.run.levelUpOpen = true;
    a.press('pause');
    a.frame();
    expect(a.stack.top()).toBe('core:run');
    a.run.levelUpOpen = false;
    a.run.summaryOpen = true;
    a.press('pause');
    a.frame();
    expect(a.stack.top()).toBe('core:run');
  });

  it('the level-up screen flags itself open in run state while it is shown', () => {
    const a = arena(1);
    a.run.xp = 100;
    a.frame();
    expect(a.stack.top()).toBe('core:level_up');
    expect(a.run.levelUpOpen).toBe(true);
    a.press('confirm');
    a.frame();
    while (a.stack.top() === 'core:level_up') {
      a.press('confirm');
      a.frame();
    }
    expect(a.run.levelUpOpen).toBe(false);
  });

  it('the public run component tells hosts whether the run is paused or ended', () => {
    const a = arena(1);
    const runs = a.world.entities.component<{ paused: number; ended: boolean }>('run');
    const e = a.world.entities.query('run')[0]!;
    a.press('pause');
    a.frame();
    expect(runs.get(e)!.paused).toBeGreaterThan(0);
    a.press('back');
    a.frame();
    expect(runs.get(e)!.paused).toBe(0);
    die(a);
    expect(runs.get(e)!.ended).toBe(true);
  });
});

describe('core:take_upgrade', () => {
  it('grants an upgrade to the active run`s hero; without a run or with an unknown id, one warning', () => {
    const b = bootCore(1);
    const warns: unknown[] = [];
    b.host.log = (_m, level, args) => level === 'warn' && warns.push(args);
    b.sim.events.emit('core:take_upgrade', { id: 'core:fleet_fingers' });
    expect(warns).toHaveLength(1);
    b.sim.events.emit('core:start_run', { classId: WANDERER, seed: 1, slot: 0 });
    const c = coreOf(b.world);
    const hero = c.heroes.ids[0]!;
    b.sim.events.emit('core:take_upgrade', { id: 'core:fleet_fingers' });
    expect(c.upgrades.get(hero)!.ids).toEqual(['core:fleet_fingers']);
    b.sim.events.emit('core:take_upgrade', { id: 'core:nope' });
    expect(warns).toHaveLength(2);
  });
});

describe('config', () => {
  it('offerCount is clamped to 1..5', () => {
    expect(CoreConfigSchema.safeParse({ offerCount: 5 }).success).toBe(true);
    expect(CoreConfigSchema.safeParse({ offerCount: 6 }).success).toBe(false);
    expect(CoreConfigSchema.safeParse({ offerCount: 0 }).success).toBe(false);
  });
});

describe('core content: the standard run', () => {
  it('lists two biomes, each with its own real boss with art of at most 5 rows × 9 columns and registered phase behaviours', () => {
    const b = bootCore(1);
    const r = b.world.registries;
    const std = r.get<RunDef>('runs', 'core:standard' as Id)!;
    expect(std.biomes).toHaveLength(2);
    expect(std.biomes[0]).toBe('core:mire');
    const bosses = new Set<Id>();
    for (const id of std.biomes) {
      const biome = r.get<BiomeDef>('biomes', id)!;
      expect(r.resolve('segments', biome.segments).length, id).toBeGreaterThanOrEqual(4);
      const boss = r.get<BossDef>('bosses', biome.boss)!;
      expect(boss, `${id} boss ${biome.boss}`).toBeDefined();
      bosses.add(biome.boss);
      expect(boss.glyphs.length).toBeLessThanOrEqual(5);
      expect(boss.glyphs.length).toBeGreaterThan(1);
      for (const row of boss.glyphs) expect([...row].length).toBeLessThanOrEqual(9);
      expect(boss.phases.length).toBeGreaterThanOrEqual(2);
      for (const p of boss.phases) expect(r.get('behaviors', p.behavior), p.behavior).toBeDefined();
      if (boss.summon !== undefined) expect(r.resolve('enemies', boss.summon).length).toBeGreaterThan(0);
    }
    expect(bosses.size).toBe(2);
    const second = r.get<BiomeDef>('biomes', std.biomes[1]!)!;
    expect(second.name).not.toBe('The Mire');
    expect(second.segments).not.toBe('#core:mire_segments');
    const behaviours = new Set([...bosses].flatMap((id) => r.get<BossDef>('bosses', id)!.phases.map((p) => p.behavior)));
    expect(behaviours).toContain('core:lane_volley');
    expect(behaviours).toContain('core:summon');
    for (const id of r.resolve('segments', second.segments as Tag))
      expect(r.get('segments', id), id).toBeDefined();
  });

  it('a whole standard run with a strong invulnerable hero beats both bosses and wins', () => {
    const b = bootCore(7);
    const r = b.world.registries;
    for (const id of r.ids('biomes')) r.get<BiomeDef>('biomes', id)!.length = 60;
    const ended: unknown[] = [];
    const killed: unknown[] = [];
    b.sim.events.on('core:run_ended', (p) => ended.push(p));
    b.sim.events.on('core:boss_killed', (p) => killed.push(p));
    b.sim.events.emit('core:start_run', { classId: WANDERER, seed: 7, slot: 0 });
    const c = coreOf(b.world);
    const run = c.run.get(runEntity(c))!;
    const hero = run.hero;
    c.hero.get(hero)!.dashLeft = 1e9;
    b.world.stats(hero).add({ stat: 'core:damage' as Id, op: 'mul', value: 50, source: 'test' });
    const bossDef = b.world.entities.component<{ def: Id }>('boss');
    for (let i = 0; i < 60 * 120 && !run.ended; i++) {
      if (b.stack.top() === 'core:level_up') b.press('confirm');
      const e = b.world.entities.query('boss')[0];
      // Stand in the boss's first lane so the lane weapon fires at it.
      if (e !== undefined) c.pos.get(hero)!.lane = c.pos.get(e)!.lane + r.get<BossDef>('bosses', bossDef.get(e)!.def)!.lanes[0]!;
      b.frame();
    }
    expect(killed).toHaveLength(2);
    expect(ended).toEqual([expect.objectContaining({ won: true })]);
    expect(b.stack.top()).toBe('core:summary');
    expect(screenText(b)).toContain('RUN COMPLETE');
  });
});
