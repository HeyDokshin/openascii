/**
 * Everything core's run code shares for one simulation: its config getter, component
 * stores and cached queries. Created once by core's entry; found again from a World.
 */

import { IdSchema, z, type ComponentStore, type ModApi, type Query, type World } from '@openascii/sdk';
import {
  makeGlyph,
  makeHealth,
  makeHero,
  makePos,
  makeRun,
  makeScrolls,
  resetGlyph,
  resetHealth,
  resetHero,
  resetPos,
  resetRun,
  resetScrolls,
  type Glyph,
  type Health,
  type Hero,
  type Pos,
  type Run,
  type Scrolls,
} from './components';
import { CoreConfigSchema, type CoreConfig } from './config';

export const ClassDefSchema = z.object({
  name: z.string().min(1),
  /** One character drawn for the hero. */
  glyph: z.string().refine((s) => [...s].length === 1, 'must be a single character'),
  /** Stat id → base value, applied with `setBase`. */
  baseStats: z.record(z.string(), z.number().finite()).refine(
    (r) => Object.keys(r).every((k) => IdSchema.safeParse(k).success),
    'stat keys must be qualified ids like "core:max_hp"',
  ),
  startingWeapons: z.array(IdSchema),
  abilities: z.array(IdSchema),
  tree: IdSchema,
});
export type ClassDef = z.infer<typeof ClassDefSchema>;

export const BiomeDefSchema = z.object({
  name: z.string().min(1),
  /** Cells per second everything that scrolls moves left. */
  scrollSpeed: z.number().finite().positive(),
});
export type BiomeDef = z.infer<typeof BiomeDefSchema>;

export interface Core {
  readonly api: ModApi;
  readonly cfg: () => CoreConfig;
  readonly pos: ComponentStore<Pos>;
  readonly hero: ComponentStore<Hero>;
  readonly glyph: ComponentStore<Glyph>;
  readonly health: ComponentStore<Health>;
  readonly scrolls: ComponentStore<Scrolls>;
  readonly run: ComponentStore<Run>;
  /** Entities with `hero` + `pos`. */
  readonly heroes: Query;
  /** The run singleton (0 or 1 entity). */
  readonly runs: Query;
  readonly scrolling: Query;
  /** Entities with `pos` + `glyph`. */
  readonly drawn: Query;
  readonly positioned: Query;
}

/** Keyed by World so two simulations never share anything. */
const cores = new WeakMap<World, Core>();

/** Defines core's config, registries and components on the api's simulation. */
export function createCore(api: ModApi): Core {
  const entities = api.world.entities;
  const cfg = api.config.define(CoreConfigSchema);
  api.registries.define('classes', ClassDefSchema);
  api.registries.define('biomes', BiomeDefSchema);
  const core: Core = {
    api,
    cfg,
    pos: entities.defineComponent('pos', makePos, resetPos),
    hero: entities.defineComponent('hero', makeHero, resetHero),
    glyph: entities.defineComponent('glyph', makeGlyph, resetGlyph),
    health: entities.defineComponent('health', makeHealth, resetHealth),
    scrolls: entities.defineComponent('scrolls', makeScrolls, resetScrolls),
    run: entities.defineComponent('run', makeRun, resetRun),
    heroes: entities.defineQuery('hero', 'pos'),
    runs: entities.defineQuery('run'),
    scrolling: entities.defineQuery('scrolls', 'pos'),
    drawn: entities.defineQuery('pos', 'glyph'),
    positioned: entities.defineQuery('pos'),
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
