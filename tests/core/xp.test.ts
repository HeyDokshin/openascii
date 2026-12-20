import { describe, expect, it } from 'vitest';
import type { Id } from '../../src/sdk/index';
import { CoreConfigSchema } from '../../src/mods/core/run/config';
import { spawnPickup } from '../../src/mods/core/run/pickups';
import { xpForLevel } from '../../src/mods/core/run/xp';
import { arena, type Arena } from './arena';

const cfg = CoreConfigSchema.parse({});

describe('xpForLevel', () => {
  it('uses the config defaults: base 5, growth 1.25, rounded', () => {
    expect(cfg.xpBase).toBe(5);
    expect(cfg.xpGrowth).toBe(1.25);
    expect(xpForLevel(1, cfg)).toBe(5);
    expect(xpForLevel(2, cfg)).toBe(6);
    expect(xpForLevel(3, cfg)).toBe(8);
    expect(xpForLevel(1, { xpBase: 10, xpGrowth: 2 })).toBe(10);
    expect(xpForLevel(4, { xpBase: 10, xpGrowth: 2 })).toBe(80);
  });
});

function drop(a: Arena, id: string, amount?: number, lane = a.heroLane): number {
  return spawnPickup(a.c, a.world, id as Id, a.heroX + 1, lane, amount);
}

describe('core:pickups and core:xp', () => {
  it('collecting xp past the threshold emits core:level_up and carries the remainder', () => {
    const a = arena();
    a.arm();
    const ups: unknown[] = [];
    a.sim.events.on('core:level_up', (p) => ups.push(p));
    expect(a.run).toMatchObject({ level: 1, xp: 0 });
    drop(a, 'core:xp_shard', 8);
    a.step();
    expect(a.c.pickups.ids).toHaveLength(0);
    expect(ups).toEqual([{ level: 2 }]);
    expect(a.run).toMatchObject({ level: 2, xp: 3 });
  });

  it('a big collection can level up more than once', () => {
    const a = arena();
    a.arm();
    const ups: unknown[] = [];
    a.sim.events.on('core:level_up', (p) => ups.push(p));
    drop(a, 'core:xp_shard', 5 + 6 + 2);
    a.step();
    expect(ups).toEqual([{ level: 2 }, { level: 3 }]);
    expect(a.run).toMatchObject({ level: 3, xp: 2 });
  });

  it('core:xp_gain multiplies collected xp', () => {
    const a = arena();
    a.arm();
    a.world.stats(a.hero).add({ stat: 'core:xp_gain' as Id, op: 'mul', value: 2, source: 't' });
    drop(a, 'core:xp_shard', 2);
    a.step();
    expect(a.run.xp).toBe(4);
  });

  it('coins add to the run; heals restore hp up to max_hp', () => {
    const a = arena();
    a.arm();
    drop(a, 'core:coin', 3);
    a.c.health.get(a.hero)!.hp = 90;
    drop(a, 'core:heal_herb', 25);
    a.step();
    expect(a.run.coins).toBe(3);
    expect(a.c.health.get(a.hero)!.hp).toBe(100);
  });

  it('only pickups in the hero lane within core:pickup_range are collected', () => {
    const a = arena();
    a.arm();
    const other = drop(a, 'core:coin', 1, a.heroLane + 1);
    const far = spawnPickup(a.c, a.world, 'core:coin' as Id, a.heroX + 10, a.heroLane, 1);
    a.step();
    expect(a.world.entities.alive(other)).toBe(true);
    expect(a.world.entities.alive(far)).toBe(true);
    a.world.stats(a.hero).add({ stat: 'core:pickup_range' as Id, op: 'flat', value: 10, source: 't' });
    a.step();
    expect(a.world.entities.alive(far)).toBe(false);
    expect(a.world.entities.alive(other)).toBe(true);
    expect(a.run.coins).toBe(1);
  });

  it('a pickup without an amount uses its data amount', () => {
    const a = arena();
    a.arm();
    const p = drop(a, 'core:coin');
    expect(a.c.pickup.get(p)!.amount).toBeGreaterThan(0);
  });
});
