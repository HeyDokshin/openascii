/** Bosses: spawning one at the end of a biome, its phases, its death, and the boss-only behaviours. */

import type { Id, World } from '@openascii/sdk';
import type { Run } from './components';
import { XP_DROPS, dropFrom, spawnProjectile } from './combat';
import { activeRun, paletteColor, warnOnce, type Core } from './context';
import type { Behavior, BiomeDef, BossDef } from './defs';
import { spawnEnemy } from './spawn';

const SHOT_GLYPH = '•'.codePointAt(0)!;
const DEFAULT_SHOT_FG = 0xff7040;
const NO_PALETTE: Readonly<Record<string, number>> = Object.freeze({});

/** Columns of the widest art row. */
export function artWidth(def: BossDef): number {
  let w = 0;
  for (const row of def.glyphs) w = Math.max(w, [...row].length);
  return w;
}

/**
 * Starts the boss fight: creates `bosses` entry `id` with its art's right edge `bossRightMargin`
 * cells from the grid's right edge, on its `lane`; the run's scroll stops while it lives.
 * Emits `core:boss_spawned`. Unknown id → 0 (nothing changes).
 */
export function spawnBoss(c: Core, w: World, run: Run, id: Id): number {
  const def = w.registries.get<BossDef>('bosses', id);
  if (def === undefined) return 0;
  const cfg = c.cfg();
  const e = w.entities.create();
  const pos = c.pos.add(e);
  pos.x = w.grid.cols - cfg.bossRightMargin - artWidth(def);
  pos.lane = Math.min(def.lane, cfg.lanes - 1);
  c.health.add(e).hp = def.hp;
  c.body.add(e).lastX = pos.x;
  const b = c.boss.add(e);
  b.def = id;
  b.maxHp = def.hp;
  b.phase = 0;
  b.sweep = 0;
  const en = c.enemy.add(e);
  en.def = id;
  en.speed = 0;
  en.contactDamage = 0;
  en.xp = 0;
  en.coin = 0;
  en.behavior = def.phases[0]!.behavior;
  en.timer = 0;
  run.boss = e;
  run.stage = 'boss';
  run.scrollScale = 0;
  w.events.emit('core:boss_spawned', { boss: e, id, biome: run.biome });
  return e;
}

/** The biome's boss is down (or it had none): the world scrolls again and the next biome starts after `biomeTransitionTicks`. */
export function clearBiome(c: Core, run: Run): void {
  run.stage = 'cleared';
  run.boss = 0;
  run.scrollScale = 1;
  run.transitionLeft = c.cfg().biomeTransitionTicks;
}

/** Emits `core:boss_killed`, drops an xp shard of the def's `xp` in every lane, counts the kill, destroys it, clears the biome. */
function defeatBoss(c: Core, w: World, run: Run, e: number): void {
  const b = c.boss.get(e)!;
  const pos = c.pos.get(e)!;
  const def = w.registries.get<BossDef>('bosses', b.def);
  w.events.emit('core:boss_killed', { boss: b.def, biome: run.biome });
  if (def !== undefined && def.xp > 0) {
    const lanes = c.cfg().lanes;
    for (let lane = 0; lane < lanes; lane++) dropFrom(c, w, XP_DROPS, pos.x, lane, def.xp);
  }
  run.kills++;
  w.entities.destroy(e);
  clearBiome(c, run);
}

/**
 * `core:boss`: runs after `core:collide`. A boss at hp ≤ 0 is defeated; otherwise its phase is the
 * deepest one whose `below` its hp fraction is under (the first before any is). A phase change sets
 * its behaviour, restarts its timers and emits `core:boss_phase`.
 */
export function bossSystem(c: Core): (w: World) => void {
  return (w) => {
    const run = activeRun(c);
    if (run === undefined || run.boss === 0) return;
    const e = run.boss;
    if (!w.entities.alive(e)) {
      clearBiome(c, run);
      return;
    }
    const b = c.boss.get(e)!;
    const hp = c.health.get(e)!.hp;
    if (hp <= 0) {
      defeatBoss(c, w, run, e);
      return;
    }
    const def = w.registries.get<BossDef>('bosses', b.def);
    if (def === undefined) return;
    const frac = hp / b.maxHp;
    const phases = def.phases;
    let phase = 0;
    for (let i = 1; i < phases.length; i++) if (frac < phases[i]!.below) phase = i;
    if (phase === b.phase) return;
    b.phase = phase;
    b.sweep = 0;
    const en = c.enemy.get(e)!;
    en.behavior = phases[phase]!.behavior;
    en.timer = 0;
    w.events.emit('core:boss_phase', { boss: e, id: b.def, phase, behavior: en.behavior });
  };
}

/** Counts the enemy's timer down; true when it is due (and restarts it at `interval` ticks). */
function due(c: Core, e: number, interval: number): boolean {
  const en = c.enemy.get(e)!;
  if (en.timer > 0) {
    en.timer--;
    return false;
  }
  en.timer = interval - 1;
  return true;
}

/**
 * `core:lane_volley` (bosses): every `bossVolleyIntervalTicks` fires a hostile shot down the next lane
 * of a sweep that goes top to bottom and back.
 */
export function laneVolley(c: Core): Behavior {
  return (w, e) => {
    const run = activeRun(c);
    const b = c.boss.get(e);
    if (run === undefined) return;
    if (b === undefined) {
      warnOnce(c, 'behavior:lane_volley', 'core:lane_volley only works on bosses; ignored');
      return;
    }
    const cfg = c.cfg();
    if (!due(c, e, cfg.bossVolleyIntervalTicks)) return;
    const n = cfg.lanes;
    const period = 2 * (n - 1);
    const k = period === 0 ? 0 : b.sweep % period;
    b.sweep = period === 0 ? 0 : (b.sweep + 1) % period;
    const lane = k < n ? k : period - k;
    const biome = w.registries.get<BiomeDef>('biomes', run.biome);
    const fg = paletteColor(biome?.palette ?? NO_PALETTE, 'hostile_projectile', DEFAULT_SHOT_FG);
    spawnProjectile(c, w, c.pos.get(e)!.x - 1, lane, SHOT_GLYPH, fg, -cfg.bossProjectileSpeed, cfg.bossProjectileDamage, 0, true);
  };
}

/**
 * `core:summon` (bosses): every `bossSummonIntervalTicks`, unless `bossSummonMax` other enemies are alive,
 * calls one enemy from the boss's `summon` ref into a random lane just left of it.
 */
export function summon(c: Core): Behavior {
  return (w, e) => {
    const run = activeRun(c);
    const b = c.boss.get(e);
    if (run === undefined) return;
    const def = b === undefined ? undefined : w.registries.get<BossDef>('bosses', b.def);
    if (def?.summon === undefined) {
      warnOnce(c, `summon:${b?.def ?? 'enemy'}`, `core:summon needs a boss with a "summon" ref (${b?.def ?? 'not a boss'}); ignored`);
      return;
    }
    const cfg = c.cfg();
    if (!due(c, e, cfg.bossSummonIntervalTicks)) return;
    if (c.enemies.ids.length - 1 >= cfg.bossSummonMax) return;
    const ids = w.registries.resolve('enemies', def.summon);
    if (ids.length === 0) {
      warnOnce(c, `summon:${def.summon}`, `boss "${b!.def}": summon "${def.summon}" resolves to nothing`);
      return;
    }
    const id = ids.length === 1 ? ids[0]! : ids[c.runRng.int(ids.length)]!;
    spawnEnemy(c, w, id, c.pos.get(e)!.x - 1, c.runRng.int(cfg.lanes));
  };
}
