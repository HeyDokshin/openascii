import type { Id, LoadedMod } from '../../src/sdk/index';
import { coreOf, runEntity, type Core } from '../../src/mods/core/run/context';
import type { Run } from '../../src/mods/core/run/components';
import { spawnEnemy } from '../../src/mods/core/run/spawn';
import { bootCore, type CoreBoot } from './boot';

/**
 * A test mod `arena`: a biome whose segment tag is empty (so nothing spawns on its own),
 * plain enemies with fixed numbers, and a piercing lane weapon. Extra data files are merged in.
 */
export function arenaMod(extra: Record<string, unknown> = {}): LoadedMod {
  return {
    manifest: { id: 'arena', name: 'Arena', version: '0.1.0', sdk: '^0.1.0', dependencies: { core: '^0.1.0' } },
    builtIn: false,
    data: {
      'data/biomes/arena.json': {
        id: 'arena',
        name: 'Arena',
        scrollSpeed: 6,
        length: 100,
        segments: '#arena:none',
        boss: 'arena:none',
        palette: {},
        difficulty: [0, 0],
      },
      'data/enemies/arena.json': [
        { id: 'dummy', glyph: 'd', hp: 10, speed: 0, contactDamage: 7, xp: 3, coin: 2, behavior: 'core:march' },
        { id: 'wall', glyph: 'W', hp: 1000, speed: 0, contactDamage: 7, xp: 1, coin: 1, behavior: 'core:march' },
        { id: 'chaser', glyph: 'c', hp: 1000, speed: 2, contactDamage: 1, xp: 1, coin: 1, behavior: 'core:lane_chaser' },
        { id: 'gunner', glyph: 'g', hp: 1000, speed: 0, contactDamage: 1, xp: 1, coin: 1, behavior: 'core:shooter' },
      ],
      'data/weapons/arena.json': [
        {
          id: 'lance',
          cooldownTicks: 1000,
          damage: 10,
          projectile: { glyph: '-', speed: 30, pierce: 1 },
          targeting: 'lane',
          levels: [],
        },
        {
          id: 'seeker',
          cooldownTicks: 1000,
          damage: 10,
          projectile: { glyph: '*', speed: 30, pierce: 0 },
          targeting: 'nearest',
          levels: [],
        },
      ],
      ...extra,
    },
  };
}

export const WANDERER = 'core:wanderer' as Id;
export const ARENA = 'arena:arena' as Id;

export interface Arena extends CoreBoot {
  c: Core;
  hero: number;
  run: Run;
  heroX: number;
  heroLane: number;
  /** Creates an enemy of `def` at screen x / lane through core's own spawn helper. */
  enemy(def: string, x: number, lane: number): number;
  /** Replaces the hero's weapons. */
  arm(...weapons: string[]): void;
}

/** Boots core + arena and starts a wanderer run in the arena (or `biome`). */
export function arena(seed = 1, extra: Record<string, unknown> = {}, biome: Id = ARENA): Arena {
  const b = bootCore(seed, [arenaMod(extra)]);
  b.sim.events.emit('core:start_run', { classId: WANDERER, seed, slot: 0, biome });
  const c = coreOf(b.world);
  const hero = c.heroes.ids[0]!;
  const run = c.run.get(runEntity(c))!;
  const pos = c.pos.get(hero)!;
  return {
    ...b,
    c,
    hero,
    run,
    heroX: pos.x,
    heroLane: pos.lane,
    enemy: (def, x, lane) => spawnEnemy(c, b.world, def as Id, x, lane),
    arm(...weapons) {
      const slots = c.arsenal.get(hero)!.slots;
      slots.length = 0;
      for (const id of weapons) slots.push({ id: id as Id, level: 1, cd: 0 });
    },
  };
}
