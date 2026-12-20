/**
 * Enemy behaviours: the `ai` registry kind (`(world, entity) => void`, an extension point a script mod adds to), core's
 * three (`core:melee`, `core:ranged`, `core:caster`), and how combat runs them.
 *
 * Each tick combat sorts the room's enemies by distance (the line toward the hero, nearest first), writes what each
 * sees into its `core:fighter` (`gapAhead`, `heroGap`, `queue`, `standOff`, `inLine`), then runs each one's `ai`,
 * which sets `advance` and `strike`. Combat then moves them and starts their attacks by its own rules, whatever an ai
 * decided: units never pass or overlap one another, only the first `meleeSlots` of the line strike up close, and no
 * enemy stands where the hero can never reach it.
 *
 * Third-party code: each call is isolated. An `ai` that throws is warned about once, its mod is reported with
 * `host:mod_failed` (the app unloads it), and every enemy running it switches to core's default for how it attacks
 * (`DEFAULT_AI`). An `ai` that is not loaded is warned about once and replaced the same way.
 */

import { MOD_FAILED_EVENT, z, type ModFailedEvent, type World } from '@openascii/sdk';
import type { Core } from '../core';
import { DEFAULT_AI } from '../game/defs';
import { t } from '../strings';
import { FIGHTER, type Fighter, type Pos } from './components';
import type { DelveContext } from './context';
import { warnOnce } from './flow';

export type AiHandler = (w: World, e: number) => void;

export const AiHandlerSchema = z.custom<AiHandler>((v) => typeof v === 'function', 'an ai must be a function (world, entity) => void');

/** A gap counts as closed within this much of the stand-off (movement stops exactly on it; this absorbs rounding). */
const CLOSE_EPSILON = 1e-6;

/** Left edge of a unit: its anchor column less half its width. */
export const leftOf = (p: Pos): number => p.x - (p.w >> 1);
/** Columns between unit `a` and unit `b` standing to its right (negative when they overlap). */
export const gapBetween = (a: Pos, b: Pos): number => leftOf(b) - (leftOf(a) + a.w);

/** Core's ai entries. Each reads the facts combat wrote and sets `advance` and `strike`. */
export function coreAis(): Record<string, AiHandler> {
  const of = (w: World, e: number): Fighter | undefined => w.entities.component<Fighter>(FIGHTER).get(e);
  /** Comes until the hero is within its range, then stands and attacks from there. */
  const standOff: AiHandler = (w, e) => {
    const f = of(w, e);
    if (f === undefined) return;
    f.advance = f.heroGap > f.range && f.gapAhead > f.standOff + CLOSE_EPSILON;
    f.strike = f.heroGap <= f.range;
  };
  return {
    /** Closes up to the one in front (to its reach when it is the hero) and strikes when allowed. */
    melee: (w, e) => {
      const f = of(w, e);
      if (f === undefined) return;
      f.advance = f.gapAhead > f.standOff + CLOSE_EPSILON;
      f.strike = true;
    },
    /** Shoots from its range. */
    ranged: standOff,
    /** Casts from its range. */
    caster: standOff,
  };
}

/** Sorts `order` (entity ids) by the units' columns, nearest the hero first; insertion sort, allocation-free. */
export function sortLine(ctx: DelveContext, order: number[]): void {
  for (let k = 1; k < order.length; k++) {
    const e = order[k]!;
    const x = ctx.pos.get(e)!.x;
    let j = k - 1;
    while (j >= 0 && ctx.pos.get(order[j]!)!.x > x) {
      order[j + 1] = order[j]!;
      j--;
    }
    order[j + 1] = e;
  }
}

/**
 * Writes the line's facts into each fighter of `order` (sorted), the hero at `hero`; `fresh` (before the ais run)
 * also clears their intents, which the ais then set.
 */
export function observeLine(ctx: DelveContext, order: readonly number[], hero: Pos, queueGap: number, aggroRange: number, fresh: boolean): void {
  let ahead = hero;
  let inLine = true;
  for (let k = 0; k < order.length; k++) {
    const e = order[k]!;
    const p = ctx.pos.get(e)!;
    const f = ctx.fighters.get(e)!;
    f.queue = k;
    f.gapAhead = gapBetween(ahead, p);
    f.heroGap = gapBetween(hero, p);
    f.standOff = k === 0 ? f.range : queueGap;
    inLine = inLine && (k === 0 ? f.heroGap <= f.range + CLOSE_EPSILON : f.gapAhead <= queueGap + CLOSE_EPSILON);
    f.inLine = inLine;
    if (f.heroGap <= aggroRange) f.aggro = true;
    if (fresh) {
      f.advance = false;
      f.strike = false;
    }
    ahead = p;
  }
}

/** Runs each fighter's `ai` (see the isolation rules above). */
export function runAis(c: Core, ctx: DelveContext, w: World, order: readonly number[]): void {
  const regs = w.registries;
  for (let k = 0; k < order.length; k++) {
    const e = order[k]!;
    const f = ctx.fighters.get(e);
    if (f === undefined) continue;
    let fn = regs.get<AiHandler>('ai', f.ai);
    if (fn === undefined) {
      const fallback = DEFAULT_AI[f.role];
      warnOnce(c, ctx, `ai:${f.ai}`, `enemy behaviour "${f.ai}" is not loaded; enemies with it use ${fallback}`);
      f.ai = fallback;
      fn = regs.get<AiHandler>('ai', fallback);
      if (fn === undefined) continue;
    }
    try {
      fn(w, e);
    } catch (err) {
      aiFailed(c, ctx, w, f, err);
    }
  }
}

/** Per simulation: behaviours already reported failed (once each, like the warning). */
const reported = new WeakMap<DelveContext, Set<string>>();

function aiFailed(c: Core, ctx: DelveContext, w: World, f: Fighter, err: unknown): void {
  const id = f.ai;
  const fallback = DEFAULT_AI[f.role];
  f.ai = fallback;
  f.advance = false;
  f.strike = false;
  const why = err instanceof Error ? err.message : String(err);
  const key = `ai_threw:${id}`;
  const mod = w.registries.sourceOf('ai', id);
  warnOnce(c, ctx, key, `enemy behaviour "${id}" threw (${why}); enemies with it use ${fallback}`);
  let done = reported.get(ctx);
  if (done === undefined) reported.set(ctx, (done = new Set()));
  if (mod === undefined || mod === c.api.modId || done.has(key)) return;
  done.add(key);
  const event: ModFailedEvent = { mod, reason: t(c, 'mods.failure_ai', { id, why }) };
  w.events.emit(MOD_FAILED_EVENT, event);
}

/**
 * Moves the line toward the hero, nearest first: each enemy that may (`advance`, noticed the hero, not in the middle of
 * an attack, not stunned) walks its speed, slowed by chill, but never closer than its stand-off to the unit in front. An enemy
 * whose left edge is past `reachEdge` (the farthest column the hero can strike from where it may stand in this room)
 * walks in whatever its ai says, until the hero can reach it, so the room always ends.
 */
export function moveLine(ctx: DelveContext, order: readonly number[], hero: Pos, queueGap: number, reachEdge: number): void {
  let ahead = hero;
  for (let k = 0; k < order.length; k++) {
    const e = order[k]!;
    const p = ctx.pos.get(e)!;
    const f = ctx.fighters.get(e)!;
    const pulled = !f.advance && leftOf(p) > reachEdge;
    if ((f.advance || pulled) && f.aggro && f.windup < 0 && f.stunTicks === 0 && f.speed > 0) {
      const stand = k > 0 ? queueGap : f.advance ? f.standOff : 0;
      let nearest = leftOf(ahead) + ahead.w + stand + (p.w >> 1);
      if (pulled) nearest = Math.max(nearest, reachEdge + (p.w >> 1));
      const step = f.speed * (1 - f.chill);
      if (p.x > nearest) p.x = Math.max(nearest, p.x - step);
    }
    ahead = p;
  }
}
