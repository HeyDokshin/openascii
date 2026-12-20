/**
 * A room's monsters. On `core:room_entered` the room's packs are rolled from the room's own seed: for each pack, how
 * many (within `PACK_LIMITS`) and which enemies of its tag, each at a column within the pack's span of the room, kept
 * at least a unit and `queueGap` apart. They wait in the arena; up to `maxEnemiesOnScreen` are in play at once, the
 * rest enter as others fall (from just past the right edge of the view when their own spot is already in sight).
 * A pack whose tag names no enemy adds nobody (warned once); a boss room's boss is placed by `boss.ts`.
 *
 * An elite pack (a pack's `elite`, or any pack of an `elite` room) draws its modifiers once, from a fork of the room's
 * seed of its own (so the plain enemies of a room come the same whether or not modifiers are loaded), and every enemy
 * of it is an elite with them (`elites.ts`). A cursed chest's guardians come the same way (`releaseGuardians`).
 *
 * An enemy's numbers are its data at depth 1 grown by the dungeon's `scaling` (`scaleEnemy`): life, damage, xp.
 */

import { TICK_HZ, createRng, type EmitterDef, type Id, type Rng, type SpriteModel } from '@openascii/sdk';
import type { Core } from '../core';
import { scaleEnemy, type ScaledEnemy } from '../game/progression';
import { DEFAULT_AI, DEFAULT_ELITE_MODIFIERS, PACK_LIMITS, type DungeonDef, type EnemyAttack, type EnemyDef, type RoomPack } from '../game/defs';
import { ELITE_LIMITS, pickModifiers, type EnemyModifierDef } from '../game/elites';
import { FEATURE_LIMITS } from '../game/features';
import { STATS, resistStat } from '../game/stats';
import { ARENA_LIMITS } from './arena';
import { SCENE_ROWS } from './backdrop';
import type { DelveState, FighterRole } from './components';
import type { DelveContext } from './context';
import { makeElite } from './elites';
import { LAYER, roomDefOf, warnOnce } from './flow';

/** Columns past the right edge of the view where a late enemy enters. */
const ENTER_MARGIN = 4;
/** Columns from the room's start before which no enemy or feature is placed (the hero stands there on entering). */
export const ROOM_ENTRY_CLEAR = 16;

/** How an attack is made: loosing a projectile, placing a hazard, or up close. */
export const roleOfAttack = (a: EnemyAttack): FighterRole => (a.projectile !== undefined ? 'ranged' : a.hazard !== undefined ? 'caster' : 'melee');
const roleOf = (def: EnemyDef): FighterRole => roleOfAttack(def.attack);

/** Fills the arena's waiting list from the packs of the room the hero just entered. */
export function queueRoom(c: Core, ctx: DelveContext, s: DelveState): void {
  const arena = ctx.arena;
  arena.waitingCount = 0;
  arena.waitingNext = 0;
  arena.stallTicks = 0;
  arena.stalled = false;
  const plan = s.floor.rooms[s.room]!;
  const room = roomDefOf(c, plan);
  const packs = room.packs;
  if (packs === undefined || packs.length === 0) return;
  const seed = createRng(plan.seed);
  queuePacks(c, ctx, plan.def, packs, s.roomStart, s.roomEnd - s.roomStart, ROOM_ENTRY_CLEAR, seed.fork('enemies'), seed.fork('elite'), room.kind === 'elite', ARENA_LIMITS.waiting);
  spread(c, ctx, 0);
}

/**
 * Lets loose `packs` as a room feature's guardians (a cursed chest's): each enemy within its pack's span of the room's
 * width from column `x` on, an elite with `modifiers` `[min, max]` modifiers (a pack's own `elite` when it has one),
 * at most `FEATURE_LIMITS.maxGuardians` of them; they come in at once, each with a burst of `emitter`.
 */
export function releaseGuardians(c: Core, ctx: DelveContext, s: DelveState, packs: readonly RoomPack[], x: number, modifiers: readonly [number, number], rng: Rng, emitter: Id): void {
  const arena = ctx.arena;
  const from = arena.waitingCount;
  const plan = s.floor.rooms[s.room]!;
  const cap = Math.min(ARENA_LIMITS.waiting, from + FEATURE_LIMITS.maxGuardians);
  queuePacks(c, ctx, plan.def, packs, x, s.roomEnd - s.roomStart, 0, rng.fork('guardians'), rng.fork('elite'), true, cap, modifiers);
  spread(c, ctx, from);
  admit(c, ctx, s, false);
  const def = c.api.registries.get<EmitterDef>('emitters', emitter);
  if (def !== undefined) for (let k = from; k < arena.waitingNext; k++) ctx.scene.particles.emit(def, arena.waiting[k]!.x, SCENE_ROWS.floor - 2, ctx.fx);
}

/**
 * Appends `packs` to the waiting list (up to `cap` entries): per pack, how many and which enemies (from `rng`), each at
 * its spot of the pack's span from `start` (never nearer than `clear`). An elite pack (its `elite`, else `eliteDefault`
 * when `elite` is asked for) draws its modifiers once from `eliteRng`, for all its enemies.
 */
function queuePacks(
  c: Core,
  ctx: DelveContext,
  where: Id,
  packs: readonly RoomPack[],
  start: number,
  width: number,
  clear: number,
  rng: Rng,
  eliteRng: Rng,
  elite: boolean,
  cap: number,
  eliteDefault: readonly [number, number] = DEFAULT_ELITE_MODIFIERS,
): void {
  const api = c.api;
  const arena = ctx.arena;
  const modifiers = api.world.registries.ids('enemy_modifiers');
  for (let i = 0; i < packs.length && i < PACK_LIMITS.maxPacks; i++) {
    const pack = packs[i]!;
    const ids = api.registries.resolve('enemies', pack.enemies);
    if (ids.length === 0) {
      warnOnce(c, ctx, `pack:${pack.enemies}`, `room ${where}: no enemy is ${pack.enemies}; that pack is empty`);
      continue;
    }
    const lo = Math.max(1, Math.min(PACK_LIMITS.maxCount, pack.count[0]));
    const hi = Math.max(lo, Math.min(PACK_LIMITS.maxCount, pack.count[1]));
    const n = lo + rng.int(hi - lo + 1);
    const range = pack.elite ?? (elite ? eliteDefault : undefined);
    let modCount = 0;
    if (range !== undefined) {
      const mlo = Math.max(1, Math.min(ELITE_LIMITS.maxModifiers, range[0]));
      const mhi = Math.max(mlo, Math.min(ELITE_LIMITS.maxModifiers, range[1]));
      modCount = pickModifiers(modifiers, (id) => api.registries.get<EnemyModifierDef>('enemy_modifiers', id)?.weight ?? 0, mlo + eliteRng.int(mhi - mlo + 1), eliteRng, packMods);
    }
    for (let k = 0; k < n && arena.waitingCount < cap; k++) {
      const w = arena.waiting[arena.waitingCount++]!;
      w.def = ids[rng.int(ids.length)]!;
      w.x = start + Math.max(clear, width * (pack.at[0] + (pack.at[1] - pack.at[0]) * rng.next()));
      w.modCount = modCount;
      for (let m = 0; m < modCount; m++) w.mods[m] = packMods[m]!;
    }
  }
}

/** Scratch: the modifiers drawn for one pack. */
const packMods: Id[] = [];

/** Sorts the waiting list from `from` on, nearest first, then spreads it so none overlaps the one before it. */
function spread(c: Core, ctx: DelveContext, from: number): void {
  const arena = ctx.arena;
  const list = arena.waiting;
  for (let k = from + 1; k < arena.waitingCount; k++) {
    const w = list[k]!;
    let j = k - 1;
    while (j >= from && list[j]!.x > w.x) {
      list[j + 1] = list[j]!;
      j--;
    }
    list[j + 1] = w;
  }
  const gap = ctx.config().queueGap;
  for (let k = from + 1; k < arena.waitingCount; k++) {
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
    if (spawnEnemy(c, ctx, s, w.def, late ? Math.max(w.x, edge) : w.x, w.mods, w.modCount) !== 0) live++;
  }
}

/** Puts enemy `id` into play at world column `x`, an elite with `mods[0..modCount)` (`elites.ts`); its entity, or 0 when it is not loaded. */
export function spawnEnemy(c: Core, ctx: DelveContext, s: DelveState, id: Id, x: number, mods: readonly Id[] = NO_MODS, modCount = 0): number {
  const api = c.api;
  const def = api.registries.get<EnemyDef>('enemies', id);
  if (def === undefined) {
    warnOnce(c, ctx, `enemy:${id}`, `enemy ${id} is not loaded; it does not appear`);
    return 0;
  }
  const scaled = scaleEnemy(def, api.registries.get<DungeonDef>('dungeons', s.dungeon), s.depth, SCALED);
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
  f.maxLife = f.life = scaled.life;
  f.attack = a;
  f.damage = scaled.damage;
  f.range = a.range;
  f.interval = Math.max(1, Math.round(a.interval * TICK_HZ));
  f.windupTicks = Math.max(1, Math.round(a.windup * TICK_HZ));
  f.speed = def.speed / TICK_HZ;
  f.xp = scaled.xp;
  f.hitEmitter = def.hitEmitter;
  const stats = api.world.stats(e);
  stats.setBase(STATS.life, f.maxLife);
  if (def.armour !== undefined) stats.setBase(STATS.armour, def.armour);
  if (def.resist !== undefined) for (const type of Object.keys(def.resist) as Id[]) stats.setBase(resistStat(type), def.resist[type]!);
  if (modCount > 0) makeElite(c, ctx, e, f, sprite, mods, modCount);
  return e;
}

const NO_MODS: readonly Id[] = Object.freeze([]);
/** An entering enemy's numbers at the depth, reused. */
const SCALED: ScaledEnemy = { life: 0, damage: 0, xp: 0, ilvl: 0 };
