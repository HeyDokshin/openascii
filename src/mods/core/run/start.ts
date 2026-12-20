import { IdSchema, createRng, z, type Id, type SlotSave, type World } from '@openascii/sdk';
import { treeOf } from '../meta/tree';
import { coreOf, warnOnce, type Core } from './context';
import { beginBiome } from './biome';
import { applyFrom } from './effects';
import type { BiomeDef, ClassDef, RunDef, WeaponDef } from './defs';

export const DEFAULT_RUN = 'core:standard' as Id;
const NONE = 'core:none' as Id;
const HERO_FG = 0xffffff;

export const StartRunOptsSchema = z.object({
  classId: IdSchema,
  seed: z.number().int(),
  /** The character slot the run is played for: its tree nodes apply and the reward goes there. Absent: none. */
  slot: z.number().int().min(0).optional(),
  /** The `runs` entry to play (default `core:standard`). */
  run: IdSchema.optional(),
  /** Play only this biome instead (a one-biome run; `run` is then ignored). */
  biome: IdSchema.optional(),
});
export type StartRunOpts = z.infer<typeof StartRunOptsSchema>;

/** The run's biomes: `[biome]`, or the `runs` entry's list. Throws on an unknown run or biome. */
function runBiomes(w: World, opts: StartRunOpts): { runDef: Id; biomes: readonly Id[] } {
  let runDef = NONE;
  let biomes: readonly Id[];
  if (opts.biome !== undefined) biomes = [opts.biome];
  else {
    runDef = opts.run ?? DEFAULT_RUN;
    const def = w.registries.get<RunDef>('runs', runDef);
    if (def === undefined) throw new Error(`startRun: unknown run "${runDef}"`);
    biomes = def.biomes;
  }
  for (const b of biomes) if (w.registries.get<BiomeDef>('biomes', b) === undefined) throw new Error(`startRun: unknown biome "${b}"`);
  return { runDef, biomes };
}

/** Applies the effects of the slot's owned nodes of `treeId` to the hero, each sourced `tree:<node id>`. */
function applyTree(c: Core, w: World, hero: number, treeId: Id, slot: SlotSave): void {
  const tree = treeOf(w.registries, treeId);
  if (tree === undefined) {
    if (slot.treeNodes.length > 0) warnOnce(c, `tree:${treeId}`, `startRun: unknown tree "${treeId}"; its nodes are not applied`);
    return;
  }
  const prefix = `${treeId}/`;
  for (const key of slot.treeNodes) {
    if (!key.startsWith(prefix)) continue;
    const node = tree.nodes.find((n) => n.id === key.slice(prefix.length));
    if (node === undefined) warnOnce(c, `node:${key}`, `startRun: unknown tree node "${key}" skipped`);
    else applyFrom(c, `tree:${key}`, hero, node.effects, 1);
  }
}

/**
 * Ends any current run (destroys the run entity and everything positioned in the field)
 * and starts a new one: a run singleton and the hero, built from the class's data, armed with
 * its starting weapons, then given the effects of the tree nodes its slot owns (at full health
 * afterwards); the run's Rng is seeded from `seed`. Emits `core:run_started` with the
 * run's fields, then begins its first biome (`core:biome_started`).
 */
export function startRun(w: World, opts: StartRunOpts): void {
  const c = coreOf(w);
  const cls = w.registries.get<ClassDef>('classes', opts.classId);
  if (cls === undefined) throw new Error(`startRun: unknown class "${opts.classId}"`);
  const { runDef, biomes } = runBiomes(w, opts);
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
  const slot = opts.slot === undefined ? null : (c.api.account.slots()[opts.slot] ?? null);
  if (slot !== null) {
    applyTree(c, w, hero, cls.tree, slot);
    c.health.get(hero)!.hp = stats.get('core:max_hp' as Id);
  }

  const runE = entities.create();
  const run = c.run.add(runE);
  run.runDef = runDef;
  for (const b of biomes) run.biomes.push(b);
  run.biome = biomes[0]!;
  run.classId = opts.classId;
  run.seed = opts.seed;
  run.slot = opts.slot ?? -1;
  run.distance = 0;
  run.hero = hero;
  c.runRng = createRng(opts.seed);
  c.offersRng = c.runRng.fork('offers');
  c.levelUpBlocked = false;
  c.pauseClosedTick = -1;

  w.events.emit('core:run_started', { classId: opts.classId, seed: opts.seed, slot: run.slot, run: runDef, biome: run.biome, hero });
  beginBiome(c, w, run, 0);
}
