import { describe, expect, it } from 'vitest';
import type { Id } from '../../src/sdk/index';
import { coreOf, type Core } from '../../src/mods/core/run/context';
import { startRun } from '../../src/mods/core/run/start';
import { arena } from './arena';
import { bootCore, type CoreBoot } from './boot';

const WANDERER = 'core:wanderer' as Id;

function started(seed = 1): CoreBoot & { c: Core; hero: number } {
  const b = bootCore(seed);
  b.sim.events.emit('core:start_run', { classId: WANDERER, seed, slot: 0 });
  const c = coreOf(b.world);
  const hero = c.heroes.ids[0]!;
  return { ...b, c, hero };
}

describe('core run: start', () => {
  it('hero starts in the middle lane at heroColumn with class stats and full hp', () => {
    const { c, hero, world } = started();
    const cfg = c.cfg();
    expect(c.heroes.ids).toHaveLength(1);
    expect(c.pos.get(hero)).toEqual({ x: cfg.heroColumn, lane: Math.floor(cfg.lanes / 2) });
    expect(c.pos.get(hero)!.lane).toBe(2);
    expect(c.glyph.get(hero)!.ch).toBe('@'.codePointAt(0));
    expect(world.stats(hero).get('core:max_hp' as Id)).toBe(100);
    expect(c.health.get(hero)!.hp).toBe(100);
    expect(c.hero.get(hero)).toMatchObject({ dashCharges: cfg.dashCharges, dashLeft: 0, invulnerable: false });
  });

  it('defines exactly the six stats core reads', () => {
    const { world } = started();
    expect(world.registries.ids('stats').filter((id) => id.startsWith('core:')).sort()).toEqual(
      ['attack_rate', 'damage', 'luck', 'max_hp', 'pickup_range', 'xp_gain'].map((s) => `core:${s}`),
    );
  });

  it('records the run in a singleton run entity and emits core:run_started', () => {
    const b = bootCore(7);
    const seen: unknown[] = [];
    b.sim.events.on('core:run_started', (p) => seen.push(p));
    startRun(b.world, { classId: WANDERER, seed: 7, slot: 3 });
    const c = coreOf(b.world);
    expect(c.runs.ids).toHaveLength(1);
    expect(c.run.get(c.runs.ids[0]!)).toMatchObject({ biome: 'core:mire', classId: WANDERER, seed: 7, slot: 3, distance: 0 });
    expect(seen).toEqual([expect.objectContaining({ classId: WANDERER, seed: 7, slot: 3, hero: c.heroes.ids[0] })]);
  });

  it('starting again destroys the previous run entities', () => {
    const { sim, c, hero, world } = started();
    const junk = world.entities.create();
    c.pos.add(junk).x = 30;
    sim.events.emit('core:start_run', { classId: WANDERER, seed: 2, slot: 0 });
    expect(world.entities.alive(hero)).toBe(false);
    expect(world.entities.alive(junk)).toBe(false);
    expect(c.heroes.ids).toHaveLength(1);
    expect(c.runs.ids).toHaveLength(1);
  });

  it('an unknown class is a clear error', () => {
    const b = bootCore(1);
    expect(() => startRun(b.world, { classId: 'core:nobody' as Id, seed: 1, slot: 0 })).toThrow(/unknown class "core:nobody"/);
  });

  it('two simulations do not share run state', () => {
    const a = started(1);
    const b = bootCore(2);
    expect(coreOf(b.world).runs.ids).toHaveLength(0);
    a.press('down');
    a.step();
    expect(a.c.pos.get(a.hero)!.lane).toBe(3);
  });
});

describe('core run: lanes', () => {
  it('up at lane 0 stays at 0', () => {
    const { c, hero, press, step } = started();
    c.pos.get(hero)!.lane = 0;
    press('up');
    step();
    expect(c.pos.get(hero)!.lane).toBe(0);
  });

  it('a press moves one lane immediately; holding down repeats every laneSwitchTicks', () => {
    const { c, hero, input, step } = started();
    const every = c.cfg().laneSwitchTicks;
    input.keyDown('ArrowDown');
    step();
    expect(c.pos.get(hero)!.lane).toBe(3);
    step(every - 1);
    expect(c.pos.get(hero)!.lane).toBe(3);
    step();
    expect(c.pos.get(hero)!.lane).toBe(4);
    step(every * 3);
    expect(c.pos.get(hero)!.lane).toBe(4);
    input.keyUp('ArrowDown');
  });

  it('a single press without holding moves exactly one lane', () => {
    const { c, hero, press, step } = started();
    press('up');
    step(c.cfg().laneSwitchTicks * 3);
    expect(c.pos.get(hero)!.lane).toBe(1);
  });
});

describe('core run: dash', () => {
  it('dash makes the hero invulnerable for dashTicks and consumes a charge', () => {
    const { c, hero, press, step } = started();
    const cfg = c.cfg();
    press('dash');
    step();
    expect(c.hero.get(hero)).toMatchObject({ invulnerable: true, dashCharges: cfg.dashCharges - 1 });
    step(cfg.dashTicks - 1);
    expect(c.hero.get(hero)!.invulnerable).toBe(true);
    step();
    expect(c.hero.get(hero)!.invulnerable).toBe(false);
  });

  it('a third dash with 0 charges does nothing', () => {
    const { c, hero, press, step } = started();
    const cfg = c.cfg();
    press('dash');
    step();
    press('dash');
    step(cfg.dashTicks + 1);
    expect(c.hero.get(hero)).toMatchObject({ dashCharges: 0, invulnerable: false });
    press('dash');
    step();
    expect(c.hero.get(hero)).toMatchObject({ dashCharges: 0, invulnerable: false });
  });

  it('a spent charge returns after dashCooldownTicks', () => {
    const { c, hero, press, step } = started();
    const cfg = c.cfg();
    press('dash');
    step(cfg.dashCooldownTicks - 1);
    expect(c.hero.get(hero)!.dashCharges).toBe(cfg.dashCharges - 1);
    step();
    expect(c.hero.get(hero)!.dashCharges).toBe(cfg.dashCharges);
    step(cfg.dashCooldownTicks * 2);
    expect(c.hero.get(hero)!.dashCharges).toBe(cfg.dashCharges);
  });

  it('dash does not move the hero', () => {
    const { c, hero, press, step } = started();
    const before = { ...c.pos.get(hero)! };
    press('dash');
    step(5);
    expect(c.pos.get(hero)).toEqual(before);
  });
});

describe('core run: scrolling', () => {
  it('a scrolls entity at x=40 with scrollSpeed 6 is at x=34 after 60 ticks and is destroyed once x < -2', () => {
    const { c, world, step } = started();
    expect(world.registries.get<{ scrollSpeed: number }>('biomes', 'core:mire' as Id)!.scrollSpeed).toBe(6);
    const e = world.entities.create();
    c.pos.add(e).x = 40;
    c.scrolls.add(e);
    step(60);
    expect(c.pos.get(e)!.x).toBeCloseTo(34, 9);
    step(340); // x ≈ 0
    expect(world.entities.alive(e)).toBe(true);
    step(19); // x ≈ -1.9
    expect(world.entities.alive(e)).toBe(true);
    step(2); // x ≈ -2.1
    expect(world.entities.alive(e)).toBe(false);
  });

  it('the hero does not scroll; the run tracks distance travelled', () => {
    const { c, hero, step } = started();
    step(60);
    expect(c.pos.get(hero)!.x).toBe(c.cfg().heroColumn);
    expect(c.run.get(c.runs.ids[0]!)!.distance).toBeCloseTo(6, 9);
  });
});

describe('core run: draw', () => {
  const row = (b: CoreBoot, y: number): string =>
    String.fromCodePoint(...b.sim.grid.glyph.subarray(y * b.sim.grid.cols, (y + 1) * b.sim.grid.cols));

  it('draws the hero on the middle row of its lane and a HUD on row 0', () => {
    const b = started();
    const cfg = b.c.cfg();
    b.step();
    const heroRow = cfg.fieldTop + 2 * cfg.laneHeight + Math.floor(cfg.laneHeight / 2);
    expect(heroRow).toBe(10);
    expect(row(b, heroRow)[cfg.heroColumn]).toBe('@');
    expect(row(b, 1)).toMatch(/●●/);
    b.press('down');
    b.press('dash');
    b.step();
    expect(row(b, heroRow)[cfg.heroColumn]).toBe(' ');
    expect(row(b, heroRow + cfg.laneHeight)[cfg.heroColumn]).toBe('@');
    expect(row(b, 1)).toMatch(/●○/);
  });

  it('HUD: row 0 has an hp bar, level, coins and the biome progress right-aligned; row 1 an xp bar', () => {
    const b = started();
    b.step();
    expect(row(b, 0)).toMatch(/^ HP █{10} 100 {2}LV 1 {2}✦ 0 +The Mire 0% $/);
    expect(row(b, 1)).toMatch(/^ XP ░{10} /);

    const a = arena(); // length 100, nothing spawns on its own
    a.arm();
    a.c.health.get(a.hero)!.hp = 50;
    a.run.coins = 12;
    a.run.level = 3;
    a.run.xp = 4; // of xpForLevel(3) = 8
    a.run.distance = 237; // the whole run's; the HUD shows the biome's own
    a.run.biomeDistance = 37;
    a.step();
    expect(row(a, 0)).toMatch(/^ HP █{5}░{5} 50 {2}LV 3 {2}✦ 12 +Arena 37% $/);
    expect(row(a, 1)).toMatch(/^ XP █{5}░{5} /);
  });

  it('draws scrolling entities at their rounded column', () => {
    const b = started();
    const e = b.world.entities.create();
    const p = b.c.pos.add(e);
    p.x = 40;
    p.lane = 0;
    b.c.scrolls.add(e);
    Object.assign(b.c.glyph.add(e), { ch: 'x'.codePointAt(0)!, fg: 0xffffff });
    b.step(10); // x = 39
    expect(row(b, 4)[39]).toBe('x');
    expect(row(b, 4)[40]).toBe(' ');
  });

  it('draws nothing before a run starts', () => {
    const b = bootCore(1);
    b.step();
    expect(row(b, 0).trim()).toBe('');
  });
});
