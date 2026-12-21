/**
 * Projectiles and hazards in flight, from the arena's pools.
 *
 * - A projectile flies straight along the corridor at its speed and hits the first unit of the other side it reaches
 *   (the hero, for the monsters'; the nearest enemy, for the hero's). It aims at no one in particular: if the one it
 *   was loosed at falls first, it flies on to the next or falls harmlessly after `PROJECTILE_REACH` columns.
 * - A hazard is a telegraphed spot: it warns (its mark lies on the ground across its width, sparks rise from it) for its warn time,
 *   then strikes whoever of the other side stands within its width (for the monsters': the hero and its companion, if it
 *   has life — once, when its taunt already turned the hero's share onto it).
 * Both carry the blow as it was when loosed (`HitSnapshot`): the one who loosed it may be gone when it lands.
 * Allocation-free; a full pool drops the new one.
 */

import { TICK_HZ, type Id, type SpriteEffectDef } from '@openascii/sdk';
import type { Core } from '../core';
import { LOOK } from '../look';
import { HAZARD_MARKS, copySnapshot, type HitSnapshot } from './arena';
import { SCENE_ROWS } from './backdrop';
import type { DelveContext } from './context';
import { LAYER } from './flow';
import { leftOf } from './ai';
import type { Fx } from './fx';

/** Columns a projectile flies before it falls. */
export const PROJECTILE_REACH = 120;
/** Rows above the floor line a projectile flies at. */
const PROJECTILE_RISE = 2;
/** The model of a hazard's mark on the ground, and the rows below the floor line (where units stand) it lies on. */
const HAZARD_MARK = 'core:hazard_mark' as Id;
const HAZARD_MARK_DROP = 1;
/** A warning hazard raises a puff from the floor every this many ticks. */
const HAZARD_PUFF_TICKS = 12;
const EMITTER = Object.freeze({ warn: 'core:magic' as Id, strike: 'core:magic' as Id });
const FADE = 'core:fade' as Id;

/** Deals blow `hit` from `src` to `dst`, pushed toward `dir`. */
export type Deal = (src: number, dst: number, hit: HitSnapshot, dir: 1 | -1) => void;

/**
 * Looses a projectile of model `sprite` (in `palette`, else its first) from `src` (side `team`) at column `x`, flying
 * toward `dir` at `speed` columns/s, `rise` rows above the floor line (`PROJECTILE_RISE` unless given: a large model
 * looses from higher up).
 */
export function fireProjectile(c: Core, ctx: DelveContext, src: number, team: 0 | 1, x: number, dir: 1 | -1, sprite: Id, speed: number, hit: HitSnapshot, palette?: string, rise = PROJECTILE_RISE): void {
  const p = free(ctx.arena.projectiles);
  if (p === undefined) return;
  p.active = true;
  p.x = x;
  p.dir = dir;
  p.speed = speed / TICK_HZ;
  p.left = PROJECTILE_REACH;
  p.team = team;
  p.src = src;
  copySnapshot(p.hit, hit);
  const model = c.api.sprites.model(sprite);
  const inst = ctx.scene.add(model, c.api.sprites.palette(model, palette));
  inst.x = x;
  inst.y = SCENE_ROWS.floor - rise;
  inst.facing = dir;
  inst.layer = LAYER.unit;
  p.sprite = inst;
}

/**
 * Places a hazard of `width` columns centred on column `x` that strikes after `warn` ticks; its mark (`HAZARD_MARK`)
 * lies on the ground across that width until it strikes.
 */
export function placeHazard(c: Core, ctx: DelveContext, src: number, team: 0 | 1, x: number, width: number, warn: number, hit: HitSnapshot): void {
  const h = free(ctx.arena.hazards);
  if (h === undefined) return;
  h.active = true;
  h.x = x;
  h.width = width;
  h.warn = Math.max(1, warn);
  h.team = team;
  h.src = src;
  copySnapshot(h.hit, hit);
  const model = c.api.sprites.model(HAZARD_MARK);
  const palette = c.api.sprites.palette(model);
  const step = Math.max(1, model.w);
  const left = Math.round(x - width / 2);
  const n = Math.min(HAZARD_MARKS, Math.ceil(width / step));
  for (let i = 0; i < n; i++) {
    const inst = ctx.scene.add(model, palette);
    inst.x = left + i * step + model.anchor.col;
    inst.y = SCENE_ROWS.floor + HAZARD_MARK_DROP;
    inst.layer = LAYER.prop;
    h.marks[i] = inst;
  }
  h.markCount = n;
}

/** The first unit of the side other than `team` that a point at column `x` has reached (it flies away from `team`); 0 if none. */
function reached(ctx: DelveContext, team: 0 | 1, x: number): number {
  if (team === 1) {
    const hero = ctx.pos.get(ctx.hero);
    const f = ctx.fighters.get(ctx.hero);
    return hero !== undefined && f !== undefined && x <= leftOf(hero) + hero.w ? ctx.hero : 0;
  }
  const order = ctx.arena.order;
  for (let k = 0; k < order.length; k++) {
    const e = order[k]!;
    const p = ctx.pos.get(e);
    if (p !== undefined && x >= leftOf(p)) return e;
  }
  return 0;
}

/** One tick of every projectile in flight. */
export function stepProjectiles(c: Core, ctx: DelveContext, fx: Fx, deal: Deal): void {
  const list = ctx.arena.projectiles;
  const fade = c.api.registries.get<SpriteEffectDef>('sprite_effects', FADE);
  for (let i = 0; i < list.length; i++) {
    const p = list[i]!;
    if (!p.active) continue;
    p.x += p.dir * p.speed;
    p.left -= p.speed;
    const sprite = p.sprite;
    if (sprite !== null) sprite.x = p.x;
    const target = reached(ctx, p.team, p.x);
    if (target !== 0) {
      deal(p.src, target, p.hit, p.dir);
      p.active = false;
      p.sprite = null;
      if (sprite !== null) {
        fx.die(sprite);
        if (fade !== undefined) ctx.scene.removeWith(sprite, fade, LOOK.shadow);
        else ctx.scene.remove(sprite);
      }
    } else if (p.left <= 0) {
      p.active = false;
      p.sprite = null;
      if (sprite !== null) ctx.scene.remove(sprite);
    }
  }
}

/** One tick of every hazard: it warns, then strikes. */
export function stepHazards(c: Core, ctx: DelveContext, fx: Fx, deal: Deal): void {
  const list = ctx.arena.hazards;
  for (let i = 0; i < list.length; i++) {
    const h = list[i]!;
    if (!h.active) continue;
    h.warn--;
    if (h.warn % HAZARD_PUFF_TICKS === 0) fx.burst(EMITTER.warn, h.x, SCENE_ROWS.floor);
    if (h.warn > 0) continue;
    h.active = false;
    const half = h.width / 2;
    if (h.team === 1) {
      const hero = ctx.pos.get(ctx.hero);
      // A taunting companion takes the hero's share (`deal` turns it); then it is not struck a second time.
      const taunting = ctx.companion !== 0 && ctx.guard.ticks > 0 && ctx.guard.e === ctx.companion;
      let heroStruck = false;
      if (hero !== undefined && ctx.fighters.get(ctx.hero) !== undefined && overlaps(leftOf(hero), hero.w, h.x - half, h.width)) {
        heroStruck = true;
        deal(h.src, ctx.hero, h.hit, 1);
      }
      // The companion is struck too when it stands within the hazard, while it has life.
      const mate = ctx.companion === 0 || (taunting && heroStruck) ? undefined : ctx.pos.get(ctx.companion);
      const mateFighter = mate === undefined ? undefined : ctx.fighters.get(ctx.companion);
      if (mate !== undefined && mateFighter !== undefined && mateFighter.life > 0 && overlaps(leftOf(mate), mate.w, h.x - half, h.width)) deal(h.src, ctx.companion, h.hit, 1);
    } else {
      const order = ctx.arena.order;
      for (let k = 0; k < order.length; k++) {
        // An earlier blow's listeners may have destroyed an enemy of the line.
        const p = ctx.pos.get(order[k]!);
        if (p !== undefined && overlaps(leftOf(p), p.w, h.x - half, h.width)) deal(h.src, order[k]!, h.hit, 1);
      }
    }
    fx.burst(EMITTER.strike, h.x, SCENE_ROWS.floor - 1);
    // The mark fades from the spot.
    const fade = c.api.registries.get<SpriteEffectDef>('sprite_effects', FADE);
    for (let m = 0; m < h.markCount; m++) {
      const mark = h.marks[m]!;
      h.marks[m] = null;
      if (fade !== undefined) ctx.scene.removeWith(mark, fade, LOOK.shadow);
      else ctx.scene.remove(mark);
    }
    h.markCount = 0;
  }
}

/** The first inactive entry of a pool, or undefined when all are in use. */
function free<T extends { active: boolean }>(list: readonly T[]): T | undefined {
  for (let i = 0; i < list.length; i++) if (!list[i]!.active) return list[i];
  return undefined;
}

const overlaps = (a: number, aw: number, b: number, bw: number): boolean => a < b + bw && b < a + aw;
