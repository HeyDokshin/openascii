/**
 * Enemy behaviours: the `ai` registry kind (`(world, entity) => void`, an extension point a script mod adds to), core's
 * own (`core:melee`, `core:ranged`, `core:caster`, and `core:bomber`, `core:splitter`, `core:lurker`, `core:charger`,
 * `core:warder`, `core:mender`, whose other half is in `behaviours.ts`), and how combat runs them.
 *
 * Each tick combat sorts the room's enemies by distance (the line toward the hero, nearest first), writes what each
 * sees into its `core:fighter` (`gapAhead`, `heroGap`, `queue`, `standOff`, `inLine`), then runs each one's `ai`,
 * which sets `advance` and `strike`. Combat then moves them and starts their attacks by its own rules, whatever an ai
 * decided: units never overlap and never walk past one another (a warder changes places, see `behaviours.ts`), only the
 * first `meleeSlots` of the line strike up close, and no enemy stands where the hero can never reach it.
 *
 * Third-party code: each call is isolated. An `ai` that throws is warned about once, its mod is reported with
 * `host:mod_failed` (the app unloads it), and every enemy running it switches to core's default for how it attacks
 * (`DEFAULT_AI`). An `ai` that is not loaded is warned about once and replaced the same way.
 */

import { MOD_FAILED_EVENT, TICK_HZ, z, type ModFailedEvent, type World } from '@openascii/sdk';
import type { Core } from '../core';
import { BEHAVIOUR_AI, BEHAVIOUR_DEFAULTS, COMBAT_LIMITS, DEFAULT_AI, type EnemyDef } from '../game/defs';
import { t } from '../strings';
import { FIGHTER, type Fighter, type Pos } from './components';
import type { DelveContext } from './context';
import { warnOnce } from './flow';

export type AiHandler = (w: World, e: number) => void;

export const AiHandlerSchema = z.custom<AiHandler>((v) => typeof v === 'function', 'an ai must be a function (world, entity) => void');

/** A gap counts as closed within this much of the stand-off (movement stops exactly on it; this absorbs rounding). */
export const CLOSE_EPSILON = 1e-6;

/** Left edge of a unit: its anchor column less half its width. */
export const leftOf = (p: Pos): number => p.x - (p.w >> 1);
/** Columns between unit `a` and unit `b` standing to its right (negative when they overlap). */
export const gapBetween = (a: Pos, b: Pos): number => leftOf(b) - (leftOf(a) + a.w);

/** Core's ai entries. Each reads the facts combat wrote and sets `advance` and `strike`. */
export function coreAis(ctx: DelveContext): Record<string, AiHandler> {
  const of = (w: World, e: number): Fighter | undefined => w.entities.component<Fighter>(FIGHTER).get(e);
  const numbers = (w: World, f: Fighter): EnemyDef['behaviour'] => w.registries.get<EnemyDef>('enemies', f.def)?.behaviour;
  const isBoss = (e: number): boolean => ctx.bosses.get(e) !== undefined;
  /** Whether nobody but menders is left in the line (a boss is none, whatever its ai). */
  const onlyMenders = (): boolean => {
    const order = ctx.arena.order;
    for (let k = 0; k < order.length; k++) if (ctx.fighters.get(order[k]!)?.ai !== BEHAVIOUR_AI.mender || isBoss(order[k]!)) return false;
    return true;
  };
  /** Comes until the hero is within its range, then stands and attacks from there. */
  const standOff: AiHandler = (w, e) => {
    const f = of(w, e);
    if (f === undefined) return;
    f.advance = f.heroGap > f.range && f.gapAhead > f.standOff + CLOSE_EPSILON;
    f.strike = f.heroGap <= f.range;
  };
  /** Closes up to the one in front (to its reach when it is the hero) and strikes when allowed. */
  const melee: AiHandler = (w, e) => {
    const f = of(w, e);
    if (f === undefined) return;
    f.advance = f.gapAhead > f.standOff + CLOSE_EPSILON;
    f.strike = true;
  };
  return {
    melee,
    /** Shoots from its range. */
    ranged: standOff,
    /** Casts from its range. */
    caster: standOff,
    /** Closes up like `melee` and never strikes: it bursts (`behaviours.ts`). A boss does not burst: it fights like `melee`. */
    bomber: (w, e) => {
      melee(w, e);
      if (isBoss(e)) return;
      const f = of(w, e);
      if (f !== undefined) f.strike = false;
    },
    /** Fights like `melee`; its death leaves smaller ones. */
    splitter: melee,
    /** Fights like `melee` once it has risen (no ai runs while it is hidden). */
    lurker: melee,
    /**
     * Comes within `charge.from` and stands there; strikes only a hero within its range, and nothing while it winds up,
     * rushes or recovers (`behaviours.ts` runs those). A boss does not charge: it fights like `melee`.
     */
    charger: (w, e) => {
      if (isBoss(e)) return melee(w, e);
      const f = of(w, e);
      if (f === undefined || f.mode !== 0) return;
      f.advance = f.heroGap > (numbers(w, f)?.charge ?? BEHAVIOUR_DEFAULTS.charge).from && f.gapAhead > f.standOff + CLOSE_EPSILON;
      f.strike = f.heroGap <= f.range + CLOSE_EPSILON;
    },
    /** Fights like `melee`; it takes the front from those it comes up behind (`behaviours.ts`), and stands while they change places. */
    warder: (w, e) => {
      melee(w, e);
      const f = of(w, e);
      if (f !== undefined && f.mode !== 0) f.advance = false;
    },
    /** Comes within `mend.keep` and never strikes; with none but menders left in sight they, and a boss always, fight like `melee`. */
    mender: (w, e) => {
      if (isBoss(e) || onlyMenders()) return melee(w, e);
      const f = of(w, e);
      if (f === undefined) return;
      f.advance = f.heroGap > (numbers(w, f)?.mend ?? BEHAVIOUR_DEFAULTS.mend).keep && f.gapAhead > f.standOff + CLOSE_EPSILON;
      f.strike = false;
    },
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

/** The last resort against a room that never ends (see `moveLine`): hard limits, not balance. */
export const STALL = Object.freeze({
  /**
   * Seconds of a fight in which no blow lands, the hero does not move and no enemy comes closer; longer than the
   * slowest attack data may give (`COMBAT_LIMITS.maxInterval`), so a fight that is merely slow is left alone.
   */
  seconds: 2 * COMBAT_LIMITS.maxInterval,
  /** The least pace (columns per second) at which enemies then come at the hero, whatever slows or stops them. */
  pace: 6,
});

/**
 * Moves the line toward the hero, nearest first, and tells whether any enemy came closer: each enemy that may
 * (`advance`, noticed the hero, not in the middle of an attack, not stunned) walks its speed (a charger's
 * `rush` while it lasts), slowed by chill, but never closer than its stand-off to the unit in front. Two rules keep
 * every room finite whatever the data, the settings or an ai says:
 *
 * - An enemy whose left edge is past `reachEdge` (the farthest column the hero can strike from where it may stand in
 *   this room) and does not come by itself (its ai holds it back, or it has not noticed the hero) walks in until the
 *   hero can reach it (late enemies enter farther than `aggroRange`, and that setting may be small).
 * - `stalled` (combat saw `STALL.seconds` of nothing happening): every enemy comes up to the hero at no less than
 *   `STALL.pace`, whatever its ai, speed or chill.
 */
export function moveLine(ctx: DelveContext, order: readonly number[], hero: Pos, queueGap: number, reachEdge: number, stalled: boolean): boolean {
  let ahead = hero;
  let moved = false;
  const leastStep = stalled ? STALL.pace / TICK_HZ : 0;
  for (let k = 0; k < order.length; k++) {
    const e = order[k]!;
    const p = ctx.pos.get(e)!;
    const f = ctx.fighters.get(e)!;
    const coming = f.advance && f.aggro;
    const pulled = !stalled && !coming && leftOf(p) > reachEdge;
    const goes = stalled || pulled || coming;
    const step = Math.max(leastStep, (f.rush > 0 ? f.rush : f.speed) * (1 - f.chill));
    if (goes && f.windup < 0 && f.stunTicks === 0 && step > 0) {
      const stand = k > 0 ? queueGap : coming && !stalled ? f.standOff : 0;
      let nearest = leftOf(ahead) + ahead.w + stand + (p.w >> 1);
      if (pulled) nearest = Math.max(nearest, reachEdge + (p.w >> 1));
      if (p.x > nearest) {
        p.x = Math.max(nearest, p.x - step);
        moved = true;
      }
    }
    ahead = p;
  }
  return moved;
}
