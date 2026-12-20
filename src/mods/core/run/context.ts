/**
 * Everything core's run code shares for one simulation: its config getter, component
 * stores, cached queries and the current run's Rng. Created once by core's entry; found again from a World.
 */

import { createRng, type ComponentStore, type ModApi, type Query, type Rng, type World } from '@openascii/sdk';
import {
  makeArsenal,
  makeBody,
  makeEnemy,
  makeGlyph,
  makeHazard,
  makeHealth,
  makeHero,
  makePickup,
  makePos,
  makeProjectile,
  makeRun,
  makeScrolls,
  resetArsenal,
  resetBody,
  resetEnemy,
  resetGlyph,
  resetHazard,
  resetHealth,
  resetHero,
  resetPickup,
  resetPos,
  resetProjectile,
  resetRun,
  resetScrolls,
  type Arsenal,
  type Body,
  type Enemy,
  type Glyph,
  type Hazard,
  type Health,
  type Hero,
  type Pickup,
  type Pos,
  type Projectile,
  type Run,
  type Scrolls,
} from './components';
import { CoreConfigSchema, type CoreConfig } from './config';
import {
  BehaviorSchema,
  BiomeDefSchema,
  ClassDefSchema,
  EnemyDefSchema,
  HazardDefSchema,
  PickupDefSchema,
  SegmentDefSchema,
  WeaponDefSchema,
} from './defs';

export interface Core {
  readonly api: ModApi;
  readonly cfg: () => CoreConfig;
  readonly pos: ComponentStore<Pos>;
  readonly hero: ComponentStore<Hero>;
  readonly glyph: ComponentStore<Glyph>;
  readonly health: ComponentStore<Health>;
  readonly scrolls: ComponentStore<Scrolls>;
  readonly run: ComponentStore<Run>;
  readonly enemy: ComponentStore<Enemy>;
  readonly body: ComponentStore<Body>;
  readonly projectile: ComponentStore<Projectile>;
  readonly pickup: ComponentStore<Pickup>;
  readonly hazard: ComponentStore<Hazard>;
  readonly arsenal: ComponentStore<Arsenal>;
  /** Entities with `hero` + `pos`. */
  readonly heroes: Query;
  /** The run singleton (0 or 1 entity). */
  readonly runs: Query;
  readonly scrolling: Query;
  /** Entities with `pos` + `glyph`. */
  readonly drawn: Query;
  readonly positioned: Query;
  /** `enemy` + `pos` + `health` + `body`. */
  readonly enemies: Query;
  /** `projectile` + `pos` + `body`. */
  readonly projectiles: Query;
  /** `pickup` + `pos`. */
  readonly pickups: Query;
  /** `hazard` + `pos` + `body`. */
  readonly hazards: Query;
  readonly bodies: Query;
  /** The current run's Rng (from its seed); replaced by `startRun`. */
  runRng: Rng;
  /** Refs and behaviours already warned about, so each is logged once. */
  readonly warned: Set<string>;
}

/** Keyed by World so two simulations never share anything. */
const cores = new WeakMap<World, Core>();

/** Defines core's config, registries and components on the api's simulation. */
export function createCore(api: ModApi): Core {
  const entities = api.world.entities;
  const cfg = api.config.define(CoreConfigSchema);
  api.registries.define('classes', ClassDefSchema);
  api.registries.define('biomes', BiomeDefSchema);
  api.registries.define('enemies', EnemyDefSchema);
  api.registries.define('behaviors', BehaviorSchema);
  api.registries.define('weapons', WeaponDefSchema);
  api.registries.define('segments', SegmentDefSchema);
  api.registries.define('pickups', PickupDefSchema);
  api.registries.define('hazards', HazardDefSchema);
  const core: Core = {
    api,
    cfg,
    pos: entities.defineComponent('pos', makePos, resetPos),
    hero: entities.defineComponent('hero', makeHero, resetHero),
    glyph: entities.defineComponent('glyph', makeGlyph, resetGlyph),
    health: entities.defineComponent('health', makeHealth, resetHealth),
    scrolls: entities.defineComponent('scrolls', makeScrolls, resetScrolls),
    run: entities.defineComponent('run', makeRun, resetRun),
    enemy: entities.defineComponent('enemy', makeEnemy, resetEnemy),
    body: entities.defineComponent('body', makeBody, resetBody),
    projectile: entities.defineComponent('projectile', makeProjectile, resetProjectile),
    pickup: entities.defineComponent('pickup', makePickup, resetPickup),
    hazard: entities.defineComponent('hazard', makeHazard, resetHazard),
    arsenal: entities.defineComponent('arsenal', makeArsenal, resetArsenal),
    heroes: entities.defineQuery('hero', 'pos'),
    runs: entities.defineQuery('run'),
    scrolling: entities.defineQuery('scrolls', 'pos'),
    drawn: entities.defineQuery('pos', 'glyph'),
    positioned: entities.defineQuery('pos'),
    enemies: entities.defineQuery('enemy', 'pos', 'health', 'body'),
    projectiles: entities.defineQuery('projectile', 'pos', 'body'),
    pickups: entities.defineQuery('pickup', 'pos'),
    hazards: entities.defineQuery('hazard', 'pos', 'body'),
    bodies: entities.defineQuery('body', 'pos'),
    runRng: createRng(0),
    warned: new Set(),
  };
  cores.set(api.world, core);
  return core;
}

export function coreOf(w: World): Core {
  const c = cores.get(w);
  if (c === undefined) throw new Error('core is not loaded in this simulation');
  return c;
}

/** The current run's entity, or 0 when no run has started. */
export function runEntity(c: Core): number {
  const ids = c.runs.ids;
  return ids.length > 0 ? ids[0]! : 0;
}

/** The current run while it is being played (started and not ended), else undefined. */
export function activeRun(c: Core): Run | undefined {
  const e = runEntity(c);
  if (e === 0) return undefined;
  const run = c.run.get(e)!;
  return run.ended ? undefined : run;
}

/** Logs `message` once per `key` for this simulation. */
export function warnOnce(c: Core, key: string, message: string): void {
  if (c.warned.has(key)) return;
  c.warned.add(key);
  c.api.log.warn(message);
}

/** The biome palette's colour for `role`, else `fallback`. */
export function paletteColor(palette: Readonly<Record<string, number>>, role: string, fallback: number): number {
  const v = palette[role];
  return v === undefined ? fallback : v;
}
