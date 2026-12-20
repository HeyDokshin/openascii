import { describe, expect, it } from 'vitest';
import type { Id, LoadedMod, Tag, World } from '../../src/sdk/index';
import { coreOf } from '../../src/mods/core/run/context';
import { spawnEnemy } from '../../src/mods/core/run/spawn';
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

describe('third-party mods against core', () => {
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
