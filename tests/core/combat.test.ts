import { describe, expect, it } from 'vitest';
import type { Id } from '../../src/sdk/index';
import { arena } from './arena';

const noCoins = { coinDropChance: 0 };

describe('core:weapons', () => {
  it("a 'lane' weapon fires only at enemies in the hero's lane", () => {
    const a = arena();
    a.arm('arena:lance');
    const off = a.enemy('arena:wall', 40, a.heroLane - 1);
    a.step(60);
    expect(a.c.projectiles.ids).toHaveLength(0);
    expect(a.c.health.get(off)!.hp).toBe(1000);

    const on = a.enemy('arena:wall', 40, a.heroLane);
    a.step();
    expect(a.c.projectiles.ids).toHaveLength(1);
    expect(a.c.pos.get(a.c.projectiles.ids[0]!)!.lane).toBe(a.heroLane);
    a.step(60);
    expect(a.c.health.get(on)!.hp).toBe(990);
    expect(a.c.health.get(off)!.hp).toBe(1000);
  });

  it("a 'nearest' weapon fires down the nearest enemy's lane", () => {
    const a = arena();
    a.arm('arena:seeker');
    const near = a.enemy('arena:wall', 30, 0);
    const far = a.enemy('arena:wall', 60, a.heroLane);
    a.step();
    expect(a.c.pos.get(a.c.projectiles.ids[0]!)!.lane).toBe(0);
    a.step(60);
    expect(a.c.health.get(near)!.hp).toBe(990);
    expect(a.c.health.get(far)!.hp).toBe(1000);
  });

  it('hero core:damage scales weapon damage and core:attack_rate scales its cooldown', () => {
    const a = arena();
    a.arm('arena:lance');
    a.world.stats(a.hero).add({ stat: 'core:damage' as Id, op: 'mul', value: 2, source: 't' });
    const wall = a.enemy('arena:wall', 30, a.heroLane);
    a.step(60);
    expect(a.c.health.get(wall)!.hp).toBe(980);

    const shots = (rate: number) => {
      const b = arena();
      b.world.stats(b.hero).add({ stat: 'core:attack_rate' as Id, op: 'mul', value: rate, source: 't' });
      b.enemy('arena:wall', 70, b.heroLane);
      let fired = 0;
      let last = new Set<number>();
      for (let i = 0; i < 240; i++) {
        b.step();
        for (const p of b.c.projectiles.ids) if (!last.has(p)) fired++;
        last = new Set(b.c.projectiles.ids);
      }
      return fired;
    };
    expect(shots(2)).toBeGreaterThanOrEqual(shots(1) * 2 - 1);
  });
});

describe('core:projectiles and core:collide', () => {
  it('a projectile with pierce 1 hits two enemies, then is gone', () => {
    const a = arena();
    a.arm('arena:lance');
    const w = [30, 32, 34].map((x) => a.enemy('arena:wall', x, a.heroLane));
    a.step(90);
    expect(w.map((e) => a.c.health.get(e)!.hp)).toEqual([990, 990, 1000]);
    expect(a.c.projectiles.ids).toHaveLength(0);
  });

  it('a fast projectile does not tunnel through an enemy', () => {
    const a = arena(1, {
      'data/weapons/fast.json': {
        id: 'rail',
        cooldownTicks: 1000,
        damage: 10,
        projectile: { glyph: '=', speed: 600, pierce: 0 },
        targeting: 'lane',
        levels: [],
      },
    });
    a.arm('arena:rail');
    const wall = a.enemy('arena:wall', 40.3, a.heroLane);
    a.step(10);
    expect(a.c.health.get(wall)!.hp).toBe(990);
  });

  it('an enemy at 0 hp emits core:enemy_killed once, drops an xp shard there and counts a kill', () => {
    const a = arena();
    a.account.settings.core = noCoins;
    a.arm('arena:lance', 'core:dart');
    const kills: { enemy: number; id: Id }[] = [];
    a.sim.events.on('core:enemy_killed', (p) => kills.push(p as { enemy: number; id: Id }));
    const e = a.enemy('arena:dummy', 30, a.heroLane);
    let at = NaN;
    for (let i = 0; i < 120 && kills.length === 0; i++) {
      at = a.c.pos.get(e)!.x;
      a.step();
    }
    expect(kills).toEqual([{ enemy: e, id: 'arena:dummy' }]);
    expect(a.world.entities.alive(e)).toBe(false);
    expect(a.c.pickups.ids).toHaveLength(1);
    const shard = a.c.pickups.ids[0]!;
    expect(a.c.pickup.get(shard)).toEqual({ kind: 'xp', amount: 3 });
    expect(a.c.pos.get(shard)!.lane).toBe(a.heroLane);
    expect(Math.abs(a.c.pos.get(shard)!.x - at)).toBeLessThan(0.5);
    expect(a.run.kills).toBe(1);
    a.step(300);
    expect(kills).toHaveLength(1);
  });

  it('a kill drops a coin too when the coin roll succeeds', () => {
    const a = arena();
    a.account.settings.core = { coinDropChance: 1 };
    a.arm('arena:lance');
    a.enemy('arena:dummy', 30, a.heroLane);
    a.step(40);
    const kinds = a.c.pickups.ids.map((p) => ({ ...a.c.pickup.get(p)! }));
    expect(kinds).toEqual(expect.arrayContaining([{ kind: 'xp', amount: 3 }, { kind: 'coin', amount: 2 }]));
  });

  it('enemy contact damages the hero once and emits core:hero_damaged', () => {
    const a = arena();
    a.arm();
    const hits: unknown[] = [];
    a.sim.events.on('core:hero_damaged', (p) => hits.push(p as { amount: number }));
    const e = a.enemy('arena:wall', a.heroX + 3, a.heroLane);
    a.step(120);
    expect(hits).toEqual([{ amount: 7 }]);
    expect(a.c.health.get(a.hero)!.hp).toBe(93);
    expect(a.world.entities.alive(e)).toBe(false);
    expect(a.run.kills).toBe(0);
  });

  it('contact damage is skipped while the hero is invulnerable', () => {
    const a = arena();
    a.arm();
    a.c.hero.get(a.hero)!.dashLeft = 1000;
    a.enemy('arena:wall', a.heroX + 3, a.heroLane);
    a.step(120);
    expect(a.c.health.get(a.hero)!.hp).toBe(100);
  });

  it('a shooter fires down its lane; the hostile projectile damages the hero', () => {
    const a = arena();
    a.arm();
    const hits: { amount: number }[] = [];
    a.sim.events.on('core:hero_damaged', (p) => hits.push(p as { amount: number }));
    a.enemy('arena:gunner', 50, a.heroLane - 1);
    a.step(60);
    expect(a.c.projectiles.ids.length).toBeGreaterThan(0);
    expect(a.c.projectiles.ids.every((p) => a.c.pos.get(p)!.lane === a.heroLane - 1)).toBe(true);
    expect(hits).toEqual([]);

    const b = arena();
    b.arm();
    const got: { amount: number }[] = [];
    b.sim.events.on('core:hero_damaged', (p) => got.push(p as { amount: number }));
    b.enemy('arena:gunner', 50, b.heroLane);
    b.step(240);
    expect(got.length).toBeGreaterThan(0);
    expect(got[0]!.amount).toBe(b.c.cfg().shooterProjectileDamage);
  });

  it('a lane chaser moves toward the hero lane one lane at a time', () => {
    const a = arena();
    a.arm();
    const e = a.enemy('arena:chaser', 70, 0);
    const lanes: number[] = [];
    for (let i = 0; i < 300; i++) {
      a.step();
      lanes.push(a.c.pos.get(e)!.lane);
    }
    expect(lanes[lanes.length - 1]).toBe(a.heroLane);
    for (let i = 1; i < lanes.length; i++) expect(Math.abs(lanes[i]! - lanes[i - 1]!)).toBeLessThanOrEqual(1);
    expect(lanes).toContain(1);
  });

  it("an enemy's own speed is added to the biome scroll", () => {
    const a = arena(1, {
      'data/enemies/fast.json': { id: 'runner', glyph: 'r', hp: 5, speed: 4, contactDamage: 1, xp: 1, coin: 0, behavior: 'core:march' },
    });
    a.arm();
    const e = a.enemy('arena:runner', 70, 0);
    a.step(60);
    expect(a.c.pos.get(e)!.x).toBeCloseTo(60, 6);
  });
});

describe('core:run_ended', () => {
  it('hero hp ≤ 0 emits core:run_ended with won:false exactly once and stops gameplay', () => {
    const a = arena();
    a.arm();
    a.c.health.get(a.hero)!.hp = 5;
    const ended: unknown[] = [];
    a.sim.events.on('core:run_ended', (p) => ended.push(p));
    a.enemy('arena:wall', a.heroX + 2, a.heroLane);
    a.enemy('arena:wall', a.heroX + 4, a.heroLane);
    const late = a.enemy('arena:wall', 60, 0);
    a.step(120);
    expect(ended).toEqual([{ won: false, distance: a.run.distance, kills: 0, coins: 0, level: 1, biome: 'arena:arena', biomeIndex: 0 }]);
    expect(a.run.ended).toBe(true);
    const distance = a.run.distance;
    const x = a.c.pos.get(late)!.x;
    a.step(60);
    expect(a.run.distance).toBe(distance);
    expect(a.c.pos.get(late)!.x).toBe(x);
    expect(ended).toHaveLength(1);
  });
});
