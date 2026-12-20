/**
 * A room's monsters. On `core:room_entered` the room's packs are rolled from the room's own seed: for each pack, how
 * many (within `PACK_LIMITS`) and which enemies of its tag, each at a column within the pack's span of the room, kept
 * at least a unit and `queueGap` apart. They wait in the arena; up to `maxEnemiesOnScreen` are in play at once, the
 * rest enter as others fall (from just past the right edge of the view when their own spot is already in sight).
 * A pack whose tag names no enemy adds nobody (warned once); a room's boss arrives with bosses (not yet).
 *
 * An enemy's numbers are its data at depth 1 grown by the dungeon's `scaling` (`depthScale`): life, damage, xp.
 */

import { TICK_HZ, createRng, type Id, type SpriteModel } from '@openascii/sdk';
import type { Core } from '../core';
import { depthScale } from '../game/damage';
import { DEFAULT_AI, PACK_LIMITS, type DungeonDef, type EnemyDef } from '../game/defs';
import { STATS, resistStat } from '../game/stats';
import { ARENA_LIMITS } from './arena';
import { SCENE_ROWS } from './backdrop';
import type { DelveState, FighterRole } from './components';
import type { DelveContext } from './context';
import { LAYER, roomDefOf, warnOnce } from './flow';

/** Columns past the right edge of the view where a late enemy enters. */
const ENTER_MARGIN = 4;
/** Columns from the room's start before which no enemy is placed (the hero stands there on entering). */
const ROOM_ENTRY_CLEAR = 16;

const roleOf = (def: EnemyDef): FighterRole => (def.attack.projectile !== undefined ? 'ranged' : def.attack.hazard !== undefined ? 'caster' : 'melee');

/** Fills the arena's waiting list from the packs of the room the hero just entered. */
export function queueRoom(c: Core, ctx: DelveContext, s: DelveState): void {
  const api = c.api;
  const arena = ctx.arena;
  arena.waitingCount = 0;
  arena.waitingNext = 0;
  arena.stallTicks = 0;
  arena.stalled = false;
  const plan = s.floor.rooms[s.room]!;
  const room = roomDefOf(c, plan);
  const packs = room.packs;
  if (packs === undefined || packs.length === 0) return;
  const rng = createRng(plan.seed).fork('enemies');
  const width = s.roomEnd - s.roomStart;
  for (let i = 0; i < packs.length && i < PACK_LIMITS.maxPacks; i++) {
    const pack = packs[i]!;
    const ids = api.registries.resolve('enemies', pack.enemies);
    if (ids.length === 0) {
      warnOnce(c, ctx, `pack:${pack.enemies}`, `room ${plan.def}: no enemy is ${pack.enemies}; that pack is empty`);
      continue;
    }
    const lo = Math.max(1, Math.min(PACK_LIMITS.maxCount, pack.count[0]));
    const hi = Math.max(lo, Math.min(PACK_LIMITS.maxCount, pack.count[1]));
    const n = lo + rng.int(hi - lo + 1);
    for (let k = 0; k < n && arena.waitingCount < ARENA_LIMITS.waiting; k++) {
      const w = arena.waiting[arena.waitingCount++]!;
      w.def = ids[rng.int(ids.length)]!;
      w.x = s.roomStart + Math.max(ROOM_ENTRY_CLEAR, width * (pack.at[0] + (pack.at[1] - pack.at[0]) * rng.next()));
    }
  }
  // Nearest first, then spread so none overlaps the one before it.
  const list = arena.waiting;
  for (let k = 1; k < arena.waitingCount; k++) {
    const w = list[k]!;
    let j = k - 1;
    while (j >= 0 && list[j]!.x > w.x) {
      list[j + 1] = list[j]!;
      j--;
    }
    list[j + 1] = w;
  }
  const gap = ctx.config().queueGap;
  for (let k = 1; k < arena.waitingCount; k++) {
    const prev = list[k - 1]!;
    const cur = list[k]!;
    const a = modelOf(c, prev.def);
    const b = modelOf(c, cur.def);
    const least = prev.x - (a.w >> 1) + a.w + gap + (b.w >> 1);
    if (cur.x < least) cur.x = least;
  }
}

function modelOf(c: Core, id: Id): SpriteModel {
  const def = c.api.registries.get<EnemyDef>('enemies', id);
  return c.api.sprites.model(def?.sprite ?? id);
}

/** Live monsters in play. */
export function liveEnemies(ctx: DelveContext): number {
  let n = 0;
  const ids = ctx.fighterQuery.ids;
  for (let k = 0; k < ids.length; k++) if (ctx.units.get(ids[k]!)!.team === 1) n++;
  return n;
}

/**
 * Lets waiting enemies into play up to `maxEnemiesOnScreen`. `late`: they enter now, mid-fight, so one whose spot is
 * already in sight comes in from just past the right edge of the view instead.
 */
export function admit(c: Core, ctx: DelveContext, s: DelveState, late: boolean): void {
  const arena = ctx.arena;
  if (arena.waitingLeft === 0) return;
  const cfg = ctx.config();
  let live = liveEnemies(ctx);
  const hero = ctx.pos.get(ctx.hero);
  const edge = hero === undefined ? -Infinity : hero.x - cfg.heroScreenX + c.api.world.grid.cols + ENTER_MARGIN;
  while (live < cfg.maxEnemiesOnScreen && arena.waitingNext < arena.waitingCount) {
    const w = arena.waiting[arena.waitingNext++]!;
    if (spawnEnemy(c, ctx, s, w.def, late ? Math.max(w.x, edge) : w.x) !== 0) live++;
  }
}

/** Puts enemy `id` into play at world column `x`; its entity, or 0 when it is not loaded. */
export function spawnEnemy(c: Core, ctx: DelveContext, s: DelveState, id: Id, x: number): number {
  const api = c.api;
  const def = api.registries.get<EnemyDef>('enemies', id);
  if (def === undefined) {
    warnOnce(c, ctx, `enemy:${id}`, `enemy ${id} is not loaded; it does not appear`);
    return 0;
  }
  const scaling = api.registries.get<DungeonDef>('dungeons', s.dungeon)?.scaling;
  const entities = api.world.entities;
  const e = entities.create();
  const model = api.sprites.model(def.sprite);
  const pos = ctx.pos.add(e);
  pos.x = x;
  pos.w = model.w;
  const sprite = ctx.scene.add(model, api.sprites.palette(model, def.palette));
  sprite.x = x;
  sprite.y = SCENE_ROWS.floor;
  sprite.facing = -1;
  sprite.layer = LAYER.unit;
  const unit = ctx.units.add(e);
  unit.team = 1;
  unit.sprite = sprite;
  const f = ctx.fighters.add(e);
  const a = def.attack;
  f.def = id;
  f.role = roleOf(def);
  f.ai = api.registries.get('ai', def.ai) !== undefined ? def.ai : DEFAULT_AI[f.role];
  if (f.ai !== def.ai) warnOnce(c, ctx, `ai:${def.ai}`, `enemy behaviour "${def.ai}" is not loaded; enemies with it use ${f.ai}`);
  f.maxLife = f.life = Math.max(1, Math.round(def.life * depthScale(scaling?.life ?? 0, s.depth)));
  f.attack = a;
  f.damage = a.damage * depthScale(scaling?.damage ?? 0, s.depth);
  f.range = a.range;
  f.interval = Math.max(1, Math.round(a.interval * TICK_HZ));
  f.windupTicks = Math.max(1, Math.round(a.windup * TICK_HZ));
  f.speed = def.speed / TICK_HZ;
  f.xp = def.xp * depthScale(scaling?.xp ?? 0, s.depth);
  f.hitEmitter = def.hitEmitter;
  const stats = api.world.stats(e);
  stats.setBase(STATS.life, f.maxLife);
  if (def.armour !== undefined) stats.setBase(STATS.armour, def.armour);
  if (def.resist !== undefined) for (const type of Object.keys(def.resist) as Id[]) stats.setBase(resistStat(type), def.resist[type]!);
  return e;
}
