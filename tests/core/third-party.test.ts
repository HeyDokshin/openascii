import { describe, expect, it } from 'vitest';
import type { Id, LoadedMod, Tag, World } from '../../src/sdk/index';
import { coreOf } from '../../src/mods/core/run/context';
import { spawnEnemy } from '../../src/mods/core/run/spawn';
import { takeUpgrade } from '../../src/mods/core/run/upgrades';
import type { Enemy, Pos } from '../../src/mods/core/run/components';
import { bootCore } from './boot';

/**
 * A mod written only against the public surface: it reaches core's components by name through
 * `api.world.entities.component(...)`, never through core's internals.
 */
function zigzagMod(): LoadedMod {
  return {
    manifest: { id: 'testmod', name: 'Test', version: '0.1.0', sdk: '^0.1.0', dependencies: { core: '^0.1.0' } },
    builtIn: false,
    data: {
      'data/enemies/zig.json': {
        id: 'zig',
        glyph: 'z',
        hp: 5,
        speed: 0,
        contactDamage: 1,
        xp: 1,
        coin: 0,
        behavior: 'testmod:zigzag',
      },
    },
    entry(api) {
      const pos = api.world.entities.component<Pos>('pos');
      const enemy = api.world.entities.component<Enemy>('enemy');
      api.registries.add('behaviors', 'zigzag', (_w: World, e: number) => {
        const en = enemy.get(e)!;
        if (en.timer-- > 0) return;
        en.timer = 10;
        const p = pos.get(e)!;
        p.lane = p.lane === 0 ? 1 : 0;
      });
    },
  };
}

/** Upgrades added purely through data (core's handlers, its own tag and synergy) plus one script effect handler. */
function upgradeMod(bursts: [number, number, number][]): LoadedMod {
  const statMod = (stat: string, value: number) => ({ effect: 'core:stat_mod', params: { stat, op: 'flat', value } });
  return {
    manifest: { id: 'testmod', name: 'Test', version: '0.1.0', sdk: '^0.1.0', dependencies: { core: '^0.1.0' } },
    builtIn: false,
    data: {
      'data/upgrades/kin.json': [
        { id: 'tough', name: 'Tough', desc: '+5 max hp', rarity: 'common', weight: 1, maxStacks: 3, tags: ['#testmod:kin'], effects: [statMod('core:max_hp', 5)] },
        { id: 'kin', name: 'Kin', desc: 'kin', rarity: 'common', weight: 1, maxStacks: 1, tags: ['#testmod:kin'], effects: [] },
        { id: 'boom', name: 'Boom', desc: 'burst', rarity: 'rare', weight: 1, maxStacks: 3, tags: [], effects: [{ effect: 'testmod:burst', params: { power: 4 } }] },
      ],
      'data/synergies/kin.json': { id: 'kinship', name: 'Kinship', tag: '#testmod:kin', threshold: 2, effects: [statMod('core:luck', 1)] },
    },
    entry(api) {
      api.effects.register('burst', (_w, target, params, stacks) => bursts.push([target, (params as { power: number }).power, stacks]));
    },
  };
}

describe('third-party mods against core', () => {
  it('a data-only upgrade and synergy on its own tag, and an upgrade using a script effect, all work through takeUpgrade', () => {
    const bursts: [number, number, number][] = [];
    const b = bootCore(1, [upgradeMod(bursts)]);
    b.sim.events.emit('core:start_run', { classId: 'core:wanderer', seed: 1, slot: 0 });
    const hero = coreOf(b.world).heroes.ids[0]!;
    const stats = b.world.stats(hero);
    takeUpgrade(b.world, hero, 'testmod:tough' as Id);
    takeUpgrade(b.world, hero, 'testmod:tough' as Id);
    expect(stats.get('core:max_hp' as Id)).toBe(110);
    expect(stats.get('core:luck' as Id)).toBe(0);
    takeUpgrade(b.world, hero, 'testmod:kin' as Id);
    expect(stats.get('core:luck' as Id)).toBe(1);
    takeUpgrade(b.world, hero, 'testmod:boom' as Id);
    takeUpgrade(b.world, hero, 'testmod:boom' as Id);
    expect(bursts).toEqual([[hero, 4, 1], [hero, 4, 2]]);
  });

  it("a behaviour registered by another mod can read and move core's enemies", () => {
    const b = bootCore(1, [zigzagMod()]);
    b.sim.events.emit('core:start_run', { classId: 'core:wanderer', seed: 1, slot: 0 });
    const c = coreOf(b.world);
    const e = spawnEnemy(c, b.world, 'testmod:zig' as Id, 40, 0);
    const lanes = new Set<number>();
    for (let i = 0; i < 40; i++) {
      b.step();
      lanes.add(c.pos.get(e)!.lane);
    }
    expect(lanes).toEqual(new Set([0, 1]));
  });

  it('an enemy declared with tags resolves through its tag', () => {
    const b = bootCore(1);
    const ids = b.world.registries.resolve('enemies', '#core:mire_enemies' as Tag);
    expect(ids).toContain('core:bog_imp');
    expect(ids).toHaveLength(4);
  });
});
