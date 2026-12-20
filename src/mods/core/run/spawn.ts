import type { Id, Tag, World } from '@openascii/sdk';
import type { Run } from './components';
import { activeRun, paletteColor, runEntity, warnOnce, type Core } from './context';
import type { BiomeDef, EnemyDef, HazardDef, SegmentDef, SpawnKind } from './defs';
import { spawnPickup } from './pickups';
import { planSegments, type SegmentSource } from './segments';

const DEFAULT_ENEMY_FG = 0xd05050;
const DEFAULT_HAZARD_FG = 0x8a6a3a;
const NO_PALETTE: Readonly<Record<string, number>> = Object.freeze({});

/** Registry kind each spawn kind resolves its ref in. */
const KIND_REGISTRY: Readonly<Record<SpawnKind, string>> = { enemy: 'enemies', hazard: 'hazards', pickup: 'pickups' };

function palette(c: Core, w: World): Readonly<Record<string, number>> {
  const runE = runEntity(c);
  if (runE === 0) return NO_PALETTE;
  return w.registries.get<BiomeDef>('biomes', c.run.get(runE)!.biome)?.palette ?? NO_PALETTE;
}

function place(c: Core, e: number, x: number, lane: number, glyph: string, fg: number): void {
  const pos = c.pos.add(e);
  pos.x = x;
  pos.lane = lane;
  const g = c.glyph.add(e);
  g.ch = glyph.codePointAt(0)!;
  g.fg = fg;
  c.scrolls.add(e);
  c.body.add(e).lastX = x;
}

/** Creates the `enemies` entry `id` at screen x / lane. Unknown id → one warning, returns 0. */
export function spawnEnemy(c: Core, w: World, id: Id, x: number, lane: number): number {
  const def = w.registries.get<EnemyDef>('enemies', id);
  if (def === undefined) {
    warnOnce(c, `enemy:${id}`, `unknown enemy "${id}" skipped`);
    return 0;
  }
  const e = w.entities.create();
  place(c, e, x, lane, def.glyph, def.fg ?? paletteColor(palette(c, w), 'enemy', DEFAULT_ENEMY_FG));
  c.health.add(e).hp = def.hp;
  const en = c.enemy.add(e);
  en.def = id;
  en.speed = def.speed;
  en.contactDamage = def.contactDamage;
  en.xp = def.xp;
  en.coin = def.coin;
  en.behavior = def.behavior;
  en.timer = 0;
  return e;
}

/** Creates the `hazards` entry `id` at screen x / lane. Unknown id → one warning, returns 0. */
export function spawnHazard(c: Core, w: World, id: Id, x: number, lane: number): number {
  const def = w.registries.get<HazardDef>('hazards', id);
  if (def === undefined) {
    warnOnce(c, `hazard:${id}`, `unknown hazard "${id}" skipped`);
    return 0;
  }
  const e = w.entities.create();
  place(c, e, x, lane, def.glyph, def.fg ?? paletteColor(palette(c, w), 'hazard', DEFAULT_HAZARD_FG));
  const h = c.hazard.add(e);
  h.damage = def.contactDamage;
  h.spent = false;
  return e;
}

/** `segments` registry access for `planSegments`, through the World. */
export function segmentSource(w: World): SegmentSource {
  return {
    resolve: (ref: Id | Tag) => w.registries.resolve('segments', ref),
    get: (id: Id) => w.registries.get<SegmentDef>('segments', id),
  };
}

/**
 * Replaces the run's plan with a fresh one for its biome starting at world x `from`
 * (a fork of the run Rng per plan, so plans are deterministic per seed).
 * An empty plan ends planning (`planEnd` = ∞).
 */
export function planRun(c: Core, w: World, run: Run, from: number): void {
  const biome = w.registries.get<BiomeDef>('biomes', run.biome);
  const plan = biome === undefined ? [] : planSegments(biome, segmentSource(w), c.runRng.fork(`segments@${from}`));
  run.plan.length = 0;
  run.planIndex = 0;
  run.spawnIndex = 0;
  let end = from;
  for (const p of plan) {
    run.plan.push({ id: p.id, startX: from + p.startX });
    end = from + p.startX + w.registries.get<SegmentDef>('segments', p.id)!.length;
  }
  run.planEnd = plan.length === 0 ? Number.POSITIVE_INFINITY : end;
}

/**
 * `core:spawn`: creates each planned spawn once its world x (segment start + `at`) is within
 * `spawnLead` cells past the grid's right edge, at screen x = cols + (world x − distance).
 * Tag refs pick one id uniformly with the run Rng, `lane: 'any'` a lane. When the plan is used
 * up the biome is planned again from where it ended (an endless run until bosses exist).
 */
export function spawnSystem(c: Core): (w: World) => void {
  return (w) => {
    const run = activeRun(c);
    if (run === undefined) return;
    const cfg = c.cfg();
    const lead = cfg.spawnLead;
    const cols = w.grid.cols;
    for (;;) {
      if (run.planIndex >= run.plan.length) {
        if (run.planEnd - run.distance > lead) return;
        planRun(c, w, run, run.planEnd);
        if (run.plan.length === 0) return;
      }
      const planned = run.plan[run.planIndex]!;
      const seg = w.registries.get<SegmentDef>('segments', planned.id);
      if (seg === undefined || run.spawnIndex >= seg.spawns.length) {
        run.planIndex++;
        run.spawnIndex = 0;
        continue;
      }
      const sp = seg.spawns[run.spawnIndex]!;
      const ahead = planned.startX + sp.at - run.distance;
      if (ahead > lead) return;
      run.spawnIndex++;

      const ids = w.registries.resolve(KIND_REGISTRY[sp.kind], sp.ref);
      if (ids.length === 0) {
        warnOnce(c, `ref:${sp.kind}:${sp.ref}`, `segment "${planned.id}": ${sp.kind} "${sp.ref}" resolves to nothing; skipped`);
        continue;
      }
      const id = ids.length === 1 ? ids[0]! : ids[c.runRng.int(ids.length)]!;
      const lane = sp.lane === 'any' ? c.runRng.int(cfg.lanes) : Math.min(sp.lane, cfg.lanes - 1);
      const x = cols + ahead;
      if (sp.kind === 'enemy') spawnEnemy(c, w, id, x, lane);
      else if (sp.kind === 'hazard') spawnHazard(c, w, id, x, lane);
      else spawnPickup(c, w, id, x, lane);
    }
  };
}
