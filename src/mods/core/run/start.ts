import { IdSchema, createRng, z, type Id, type World } from '@openascii/sdk';
import { coreOf } from './context';
import type { BiomeDef, ClassDef, WeaponDef } from './defs';
import { planRun } from './spawn';

export const DEFAULT_BIOME = 'core:mire' as Id;
const HERO_FG = 0xffffff;

export const StartRunOptsSchema = z.object({
  classId: IdSchema,
  seed: z.number().int(),
  slot: z.number().int().min(0),
  biome: IdSchema.optional(),
});
export type StartRunOpts = z.infer<typeof StartRunOptsSchema>;

/**
 * Ends any current run (destroys the run entity and everything positioned in the field)
 * and starts a new one: a run singleton and the hero, built from the class's data, armed with
 * its starting weapons; the run's Rng is seeded from `seed` and its segments are planned.
 * Emits `core:run_started` with the run's fields.
 */
export function startRun(w: World, opts: StartRunOpts): void {
  const c = coreOf(w);
  const biome = opts.biome ?? DEFAULT_BIOME;
  const cls = w.registries.get<ClassDef>('classes', opts.classId);
  if (cls === undefined) throw new Error(`startRun: unknown class "${opts.classId}"`);
  if (w.registries.get<BiomeDef>('biomes', biome) === undefined) throw new Error(`startRun: unknown biome "${biome}"`);
  const cfg = c.cfg();
  const entities = w.entities;

  // `ids` is replaced (not mutated) when membership changes, so destroying while iterating is safe.
  for (const e of c.runs.ids) entities.destroy(e);
  for (const e of c.positioned.ids) entities.destroy(e);

  const hero = entities.create();
  const pos = c.pos.add(hero);
  pos.x = cfg.heroColumn;
  pos.lane = Math.floor(cfg.lanes / 2);
  const h = c.hero.add(hero);
  h.dashCharges = cfg.dashCharges;
  const g = c.glyph.add(hero);
  g.ch = cls.glyph.codePointAt(0)!;
  g.fg = HERO_FG;
  const stats = w.stats(hero);
  for (const [stat, value] of Object.entries(cls.baseStats)) stats.setBase(stat as Id, value);
  c.health.add(hero).hp = stats.get('core:max_hp' as Id);
  const slots = c.arsenal.add(hero).slots;
  c.upgrades.add(hero);
  for (const id of cls.startingWeapons) {
    if (w.registries.get<WeaponDef>('weapons', id) === undefined) c.api.log.warn(`class "${opts.classId}": unknown starting weapon "${id}" skipped`);
    else slots.push({ id, level: 1, cd: 0 });
  }

  const runE = entities.create();
  const run = c.run.add(runE);
  run.biome = biome;
  run.classId = opts.classId;
  run.seed = opts.seed;
  run.slot = opts.slot;
  run.distance = 0;
  run.hero = hero;
  c.runRng = createRng(opts.seed);
  c.offersRng = c.runRng.fork('offers');
  c.levelUpBlocked = false;
  planRun(c, w, run, 0);

  w.events.emit('core:run_started', { classId: opts.classId, seed: opts.seed, slot: opts.slot, biome, hero });
}
