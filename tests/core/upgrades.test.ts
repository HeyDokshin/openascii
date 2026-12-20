import { describe, expect, it } from 'vitest';
import type { Id } from '../../src/sdk/index';
import { CoreConfigSchema } from '../../src/mods/core/run/config';
import { coreOf } from '../../src/mods/core/run/context';
import type { UpgradeDef, SynergyDef, WeaponDef } from '../../src/mods/core/run/defs';
import { spawnPickup } from '../../src/mods/core/run/pickups';
import { takeUpgrade } from '../../src/mods/core/run/upgrades';
import { arena, type Arena } from './arena';
import { bootCore, type CoreBoot } from './boot';

const stat = (s: string): Id => `core:${s}` as Id;
const statMod = (s: string, op: string, value: number) => ({ effect: 'core:stat_mod', params: { stat: `core:${s}`, op, value } });

/** Arena-namespace content that exercises every effect handler with fixed numbers. */
const EXTRA = {
  'data/weapons/blades.json': [
    {
      id: 'blade',
      cooldownTicks: 1000,
      damage: 10,
      projectile: { glyph: '/', speed: 30, pierce: 0 },
      targeting: 'lane',
      levels: [[statMod('damage', 'flat', 1)], [statMod('damage', 'flat', 2)]],
      evolvesTo: { id: 'arena:greatblade', requires: '#arena:steel' },
    },
    { id: 'greatblade', cooldownTicks: 1000, damage: 30, projectile: { glyph: '|', speed: 30, pierce: 0 }, targeting: 'lane', levels: [] },
  ],
  'data/tags/weapons.json': { '#blades': ['blade', 'greatblade'] },
  'data/upgrades/arena.json': [
    { id: 'might', name: 'Might', desc: '+10% damage', rarity: 'common', weight: 1, maxStacks: 5, tags: ['#arena:steel'], effects: [statMod('damage', 'add_pct', 0.1)] },
    { id: 'grit', name: 'Grit', desc: '+10 max hp', rarity: 'common', weight: 1, maxStacks: 5, tags: ['#arena:steel'], effects: [statMod('max_hp', 'flat', 10)] },
    { id: 'edge', name: 'Edge', desc: 'steel', rarity: 'rare', weight: 1, maxStacks: 1, tags: ['#arena:steel'], effects: [] },
    { id: 'hone', name: 'Hone', desc: 'blades +1', rarity: 'common', weight: 1, maxStacks: 9, tags: [], effects: [{ effect: 'core:weapon_level', params: { tag: '#arena:blades' } }] },
    { id: 'give_blade', name: 'Blade', desc: 'a blade', rarity: 'common', weight: 1, maxStacks: 2, tags: [], effects: [{ effect: 'core:grant_weapon', params: { id: 'arena:blade' } }] },
    { id: 'mend', name: 'Mend', desc: 'heal 30', rarity: 'common', weight: 1, maxStacks: 9, tags: [], effects: [{ effect: 'core:heal', params: { amount: 30 } }] },
    { id: 'mend_pct', name: 'Mend%', desc: 'heal half', rarity: 'common', weight: 1, maxStacks: 9, tags: [], effects: [{ effect: 'core:heal', params: { amount: { pct: 0.5 } } }] },
    { id: 'frail', name: 'Frail', desc: '-50% max hp', rarity: 'common', weight: 1, maxStacks: 1, tags: [], effects: [statMod('max_hp', 'add_pct', -0.5)] },
    {
      id: 'vamp',
      name: 'Vamp',
      desc: 'heal 5 per kill',
      rarity: 'rare',
      weight: 1,
      maxStacks: 2,
      tags: [],
      effects: [{ effect: 'core:on_event', params: { event: 'core:enemy_killed', effects: [{ effect: 'core:heal', params: { amount: 5 } }] } }],
    },
  ],
  'data/synergies/arena.json': [{ id: 'steel_wall', name: 'Steel Wall', tag: '#arena:steel', threshold: 3, effects: [statMod('max_hp', 'flat', 50)] }],
};

function setup(seed = 1): Arena {
  const a = arena(seed, EXTRA);
  a.arm();
  return a;
}

const take = (a: Arena, id: string): void => takeUpgrade(a.world, a.hero, id as Id);
const slots = (a: Arena) => a.c.arsenal.get(a.hero)!.slots.map((s) => [s.id, s.level]);

describe('takeUpgrade and core effect handlers', () => {
  it('core:stat_mod stacks: each take adds one more modifier, sourced upgrade:<id>', () => {
    const a = setup();
    const s = a.world.stats(a.hero);
    expect(s.get(stat('damage'))).toBe(10);
    take(a, 'arena:might');
    expect(s.get(stat('damage'))).toBeCloseTo(11);
    take(a, 'arena:might');
    expect(s.get(stat('damage'))).toBeCloseTo(12);
    expect(a.c.upgrades.get(a.hero)).toMatchObject({ ids: ['arena:might'], stacks: [2] });
    s.removeSource('upgrade:arena:might');
    expect(s.get(stat('damage'))).toBe(10);
  });

  it('a synergy applies once when threshold distinct upgrades share its tag, not again on a further pick', () => {
    const a = setup();
    const seen: unknown[] = [];
    a.sim.events.on('core:synergy_activated', (p) => seen.push(p));
    const maxHp = () => a.world.stats(a.hero).get(stat('max_hp'));
    take(a, 'arena:might');
    take(a, 'arena:might');
    take(a, 'arena:grit');
    expect(maxHp()).toBe(110);
    expect(seen).toEqual([]);
    take(a, 'arena:edge');
    expect(maxHp()).toBe(160);
    take(a, 'arena:might');
    take(a, 'arena:grit');
    expect(maxHp()).toBe(170);
    expect(seen).toEqual([{ id: 'arena:steel_wall' }]);
    expect(a.c.upgrades.get(a.hero)!.synergies).toEqual(['arena:steel_wall']);
  });

  it('core:grant_weapon adds the weapon at level 1 once; core:weapon_level raises tagged weapons up to levels.length + 1, applying levels[n]', () => {
    const a = setup();
    take(a, 'arena:give_blade');
    take(a, 'arena:give_blade');
    expect(slots(a)).toEqual([['arena:blade', 1]]);
    take(a, 'arena:hone');
    expect(slots(a)).toEqual([['arena:blade', 2]]);
    expect(a.world.stats(a.hero).get(stat('damage'))).toBe(11);
    take(a, 'arena:hone');
    take(a, 'arena:hone');
    expect(slots(a)).toEqual([['arena:blade', 3]]);
    expect(a.world.stats(a.hero).get(stat('damage'))).toBe(13);
  });

  it('a max-level weapon evolves once its requires is owned: old weapon removed, new one at level 1, event emitted', () => {
    const a = setup();
    const evolved: unknown[] = [];
    a.sim.events.on('core:weapon_evolved', (p) => evolved.push(p));
    take(a, 'arena:give_blade');
    take(a, 'arena:hone');
    take(a, 'arena:hone');
    expect(slots(a)).toEqual([['arena:blade', 3]]);
    expect(evolved).toEqual([]);
    take(a, 'arena:edge'); // carries #arena:steel
    expect(slots(a)).toEqual([['arena:greatblade', 1]]);
    expect(evolved).toEqual([{ from: 'arena:blade', to: 'arena:greatblade' }]);
  });

  it('evolution is also checked when a weapon levels up with its requires already owned', () => {
    const a = setup();
    take(a, 'arena:edge');
    take(a, 'arena:give_blade');
    take(a, 'arena:hone');
    expect(slots(a)).toEqual([['arena:blade', 2]]);
    take(a, 'arena:hone');
    expect(slots(a)).toEqual([['arena:greatblade', 1]]);
  });

  it('core:heal heals a flat amount or a fraction of max hp, capped at max hp', () => {
    const a = setup();
    const health = a.c.health.get(a.hero)!;
    health.hp = 40;
    take(a, 'arena:mend');
    expect(health.hp).toBe(70);
    take(a, 'arena:mend_pct');
    expect(health.hp).toBe(100);
    health.hp = 10;
    take(a, 'arena:mend_pct');
    expect(health.hp).toBe(60);
  });

  it('hp is capped at the new max hp when an upgrade lowers it', () => {
    const a = setup();
    take(a, 'arena:frail');
    expect(a.c.health.get(a.hero)!.hp).toBe(50);
  });

  it('core:on_event applies its effects on every matching event for the rest of the run, per stack, and is dropped on restart', () => {
    const a = setup();
    const health = a.c.health.get(a.hero)!;
    health.hp = 50;
    take(a, 'arena:vamp');
    a.sim.events.emit('core:enemy_killed', { enemy: 0, id: 'x' });
    expect(health.hp).toBe(55);
    take(a, 'arena:vamp');
    a.sim.events.emit('core:enemy_killed', { enemy: 0, id: 'x' });
    expect(health.hp).toBe(65);
    a.sim.events.emit('core:start_run', { classId: 'core:wanderer', seed: 2, slot: 0, biome: 'arena:arena' });
    const hero = a.c.heroes.ids[0]!;
    const h2 = a.c.health.get(hero)!;
    h2.hp = 50;
    a.sim.events.emit('core:enemy_killed', { enemy: 0, id: 'x' });
    expect(h2.hp).toBe(50);
    expect(a.c.upgrades.get(hero)).toMatchObject({ ids: [], stacks: [], synergies: [], triggers: [] });
  });

  it('an unknown upgrade id is ignored with a warning', () => {
    const a = setup();
    const warns: unknown[] = [];
    a.host.log = (_m, level, args) => level === 'warn' && warns.push(args);
    take(a, 'arena:nope');
    expect(a.c.upgrades.get(a.hero)!.ids).toEqual([]);
    expect(warns).toHaveLength(1);
  });
});

describe('pause', () => {
  it('core:pause halts gameplay systems (drawing continues); core:resume undoes one level, floored at 0', () => {
    const a = setup();
    a.step(2);
    const d = a.run.distance;
    a.sim.events.emit('core:pause');
    a.sim.events.emit('core:pause');
    a.step(5);
    expect(a.run.distance).toBe(d);
    a.sim.events.emit('core:resume');
    a.step(5);
    expect(a.run.distance).toBe(d);
    a.sim.events.emit('core:resume');
    a.sim.events.emit('core:resume');
    expect(a.run.paused).toBe(0);
    a.step(1);
    expect(a.run.distance).toBeGreaterThan(d);
  });
});

const rowText = (b: CoreBoot, y: number): string =>
  String.fromCodePoint(...b.sim.grid.glyph.subarray(y * b.sim.grid.cols, (y + 1) * b.sim.grid.cols));
const screenText = (b: CoreBoot): string[] => {
  b.stack.draw(b.sim.grid);
  const rows: string[] = [];
  for (let y = 0; y < b.sim.grid.rows; y++) rows.push(rowText(b, y));
  return rows;
};
const nameOf = (b: CoreBoot, id: Id): string => b.world.registries.get<UpgradeDef>('upgrades', id)!.name;

describe('level-up screen', () => {
  it('queued level-ups open the screen one after another; the run is paused while it is open and resumes after a pick', () => {
    const a = setup(3);
    spawnPickup(a.c, a.world, 'core:xp_shard' as Id, a.heroX + 1, a.heroLane, 5 + 6);
    a.frame();
    expect(a.run.level).toBe(3);
    expect(a.stack.top()).toBe('core:level_up');
    expect(a.run.pendingLevelUps).toBe(2);
    expect(a.run.paused).toBe(1);

    const d = a.run.distance;
    const t = a.sim.tickCount;
    a.press('back');
    a.frame(10);
    expect(a.stack.top()).toBe('core:level_up');
    expect(a.run.distance).toBe(d);
    expect(a.sim.tickCount).toBe(t);

    // The run stays visible behind the box; three offers are listed, the first highlighted.
    const text = screenText(a);
    expect(text.join('\n')).toMatch(/Level up/);
    expect(text.join('\n')).toContain('@');
    const marked = () => text.filter((r) => /│ > /.test(r));
    expect(marked()).toHaveLength(1);

    a.press('down');
    a.frame();
    const after = screenText(a).find((r) => /│ > /.test(r))!;
    a.press('confirm');
    a.frame();
    const u = a.c.upgrades.get(a.hero)!;
    expect(u.ids).toHaveLength(1);
    expect(after).toContain(nameOf(a, u.ids[0]!));
    // The pick resumed the run; the same frame's tick opened the queued level-up.
    expect(a.run.pendingLevelUps).toBe(1);
    expect(a.stack.top()).toBe('core:level_up');
    expect(a.run.paused).toBe(1);
    a.press('confirm');
    a.frame();
    expect(a.stack.top()).toBe('core:run');
    expect(a.run.pendingLevelUps).toBe(0);
    expect(u.stacks.reduce((x, y) => x + y, 0)).toBe(2);
    const d2 = a.run.distance;
    a.frame(3);
    expect(a.run.distance).toBeGreaterThan(d2);
  });

  it('offers are rolled from the run Rng: the same seed gives the same offers', () => {
    const firstOffers = (): string => {
      const a = setup(5);
      spawnPickup(a.c, a.world, 'core:xp_shard' as Id, a.heroX + 1, a.heroLane, 5);
      a.frame();
      return screenText(a).filter((r) => /│ [> ] \S/.test(r)).join('\n');
    };
    const one = firstOffers();
    expect(one.split('\n')).toHaveLength(3);
    expect(firstOffers()).toBe(one);
  });

  it('with no eligible offer the screen is skipped and the hero healed by emptyOfferHealPct of max hp', () => {
    expect(CoreConfigSchema.parse({}).emptyOfferHealPct).toBe(0.2);
    const a = setup();
    const u = a.c.upgrades.get(a.hero)!;
    for (const id of a.world.registries.ids('upgrades')) {
      u.ids.push(id);
      u.stacks.push(a.world.registries.get<UpgradeDef>('upgrades', id)!.maxStacks);
    }
    a.c.health.get(a.hero)!.hp = 50;
    spawnPickup(a.c, a.world, 'core:xp_shard' as Id, a.heroX + 1, a.heroLane, 5);
    a.frame(2);
    expect(a.stack.top()).toBe('core:run');
    expect(a.run.pendingLevelUps).toBe(0);
    expect(a.c.health.get(a.hero)!.hp).toBe(70);
  });
});

describe('core content', () => {
  it('ships at least 18 upgrades over at least 4 tags and 4 synergies, all using registered effects', () => {
    const b = bootCore(1);
    const w = b.world;
    const ups = w.registries.ids('upgrades').filter((id) => id.startsWith('core:'));
    expect(ups.length).toBeGreaterThanOrEqual(18);
    const tags = new Set<string>();
    const used = new Set<string>();
    const collect = (specs: readonly { effect: Id; params?: unknown }[]): void => {
      for (const s of specs) {
        used.add(s.effect);
        if (s.effect === 'core:on_event') collect((s.params as { effects: { effect: Id }[] }).effects);
      }
    };
    for (const id of ups) {
      const u = w.registries.get<UpgradeDef>('upgrades', id)!;
      for (const t of u.tags) tags.add(t);
      collect(u.effects);
      for (const r of [...(u.requires ?? []), ...(u.excludes ?? [])])
        expect(r.startsWith('#') || w.registries.get('upgrades', r as Id) !== undefined, `${id} → ${r}`).toBe(true);
    }
    expect(tags.size).toBeGreaterThanOrEqual(4);
    const syns = w.registries.ids('synergies');
    expect(syns.length).toBeGreaterThanOrEqual(4);
    for (const id of syns) {
      const s = w.registries.get<SynergyDef>('synergies', id)!;
      expect(tags.has(s.tag), `${id} tag ${s.tag}`).toBe(true);
      collect(s.effects);
    }
    for (const e of ['core:stat_mod', 'core:grant_weapon', 'core:weapon_level', 'core:heal', 'core:on_event']) expect(used, e).toContain(e);
    for (const e of used) expect(w.registries.get('effects', e as Id), e).toBeDefined();
  });

  it('both starting weapons have 3 levels; one evolves into a new weapon behind an existing requirement', () => {
    const b = bootCore(1);
    const w = b.world;
    for (const id of ['core:dart', 'core:wisp']) expect(w.registries.get<WeaponDef>('weapons', id as Id)!.levels).toHaveLength(3);
    const evolving = w.registries.ids('weapons').map((id) => w.registries.get<WeaponDef>('weapons', id)!).filter((d) => d.evolvesTo);
    expect(evolving.length).toBeGreaterThanOrEqual(1);
    for (const d of evolving) {
      expect(w.registries.get('weapons', d.evolvesTo!.id)).toBeDefined();
      expect(w.registries.resolve('upgrades', d.evolvesTo!.requires).length).toBeGreaterThan(0);
    }
  });

  it('the dart evolves in a real run once maxed with its requirement', () => {
    const b = bootCore(1);
    b.sim.events.emit('core:start_run', { classId: 'core:wanderer', seed: 1, slot: 0 });
    const c = coreOf(b.world);
    const hero = c.heroes.ids[0]!;
    const dart = b.world.registries.get<WeaponDef>('weapons', 'core:dart' as Id)!;
    const req = b.world.registries.resolve('upgrades', dart.evolvesTo!.requires)[0]!;
    for (let i = 0; i < dart.levels.length; i++) c.api.effects.apply(hero, [{ effect: 'core:weapon_level' as Id, params: { id: 'core:dart' } }]);
    expect(c.arsenal.get(hero)!.slots).toMatchObject([{ id: 'core:dart', level: dart.levels.length + 1 }]);
    expect(c.arsenal.get(hero)!.slots.map((s) => s.id)).toEqual(['core:dart']);
    takeUpgrade(b.world, hero, req);
    expect(c.arsenal.get(hero)!.slots.map((s) => s.id)).toEqual([dart.evolvesTo!.id]);
  });
});
