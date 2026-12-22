/**
 * What core's enemy behaviours do besides walking and striking. An `ai` (`ai.ts`) only sets `advance` and `strike`; the
 * rest is here, keyed on the enemy's `ai` id with its data's `behaviour` numbers (`BEHAVIOUR_DEFAULTS` where it gives
 * none), so a mod's enemy may use these ids like core's. Combat calls it at three places of its tick (`attack.ts`):
 *
 * - `observe`, after the ais and before the line moves. A **bomber** (`core:bomber`) that has noticed the hero and has it
 *   within its attack's range winds up its attack and, when a blow would land, has no life left; a stun stops the wind-up.
 *   A **lurker** (`core:lurker`) comes `hidden`; it rises when the hero is within `lurk.reach`, when no other enemy is in
 *   the fight and the hero stands still, or when the stall guard trips. Then its model plays its `cast`, if it has one;
 *   it is in the line, at its column or the first free one to its right, and its first blow has `lurk.windup` and
 *   `lurk.damage`. A **charger** (`core:charger`) within
 *   `charge.from` of the hero, nobody of its side between, winds up (`charge.windup`), then rushes at `charge.speed`,
 *   then recovers (`charge.recover`); a stun, or someone between, ends the rush in recovery with no blow. A **warder**
 *   (`core:warder`) closed up behind another of its side changes places with it: neither overlaps anyone, and it stands
 *   for as long as walking there would have taken. A **mender** (`core:mender`) looks every `mend.every` for the ally
 *   worst off (never another mender: two would keep each other alive for ever), casts for its attack's wind-up and heals it (`core:heal`); a stun loses that heal.
 * - `moved`, once the line has moved: a charger that has the hero within its attack's range lands its blow on this tick.
 * - `landed`, as a blow of its attack is loosed: a lurker's next ones take their own wind-up.
 * - `damage`, inside a blow: what it takes after resistances and before the shield. A blow from the hero's side on an
 *   enemy behind a warder loses the warder's `guard.share` (of several, the largest) but still does 1; a warder and a boss take all of it.
 * - `dying`, once for each enemy that dies, before it is destroyed and `core:killed` is sent. A bomber, whatever it died
 *   of, leaves one hazard at its column that strikes the hero's side with `burst.damage` times its blow. A **splitter**
 *   (`core:splitter`) leaves `split.count` smaller ones in the fight (those past `maxEnemiesOnScreen` wait to enter),
 *   unless it falls with the boss that summoned it.
 *
 * A boss does none of this, whatever ai its phase names (nor is it guarded, healed or passed). Only the cosmetic
 * random stream is drawn from, and nothing is allocated but what a split brings into play and a slide not drawn before.
 */

import { TICK_HZ, TWEEN_LIMITS, TWEEN_SLOT, play, tween, type EffectSpec, type Id, type TweenPreset, type World } from '@openascii/sdk';
import type { Core } from '../core';
import { BEHAVIOUR_AI, BEHAVIOUR_DEFAULTS, type EnemyDef } from '../game/defs';
import { CLOSE_EPSILON, gapBetween, leftOf, sortLine } from './ai';
import { newSnapshot } from './arena';
import type { Combat } from './attack';
import { SCENE_ROWS } from './backdrop';
import type { DelveState, Fighter, Pos } from './components';
import { delveContext } from './context';
import { playWindup } from './fx';
import { placeHazard } from './projectiles';
import { freeColumn, queueChild, spawnChild, summonerFell } from './spawn';

export interface Behaviours {
  /** After the ais, before the line moves: steps are counted, lurkers rise. */
  observe(w: World): void;
  /** After the line moved and was observed again: a rush that arrived lands. */
  moved(): void;
  /** The blow of enemy `f`'s attack is loosed. */
  landed(f: Fighter): void;
  /** Inside a blow of `src` on `dst` pushed toward `dir`: what is left of `amount`, after resistances and before the shield. */
  damage(src: number, dst: number, amount: number, dir: 1 | -1): number;
  /** Enemy `e` dies (it is still in play): what its death does. */
  dying(s: DelveState, e: number): void;
}

/** A bomber's `mode` while its wind-up runs (`Fighter.windup` counts it, so it stands and a stun stops it like an attack). */
const FUSE = 1;
/** A charger's `mode`: it winds up (`Fighter.windup` counts), rushes, recovers (`modeTicks`). */
const WIND_UP = 1;
const RUSH = 2;
const RECOVER = 3;
/** A warder's `mode` while it stands after changing places (`modeTicks`). */
const PASSED = 1;
/** A mender's `mode` while it casts (`Fighter.windup` counts, `Fighter.target` is the ally); its `modeTicks` count to the next look. */
const CAST = 1;
/** The burst on one a warder guards. */
const WARD_EMITTER = 'core:ward' as Id;
const FORCE = Object.freeze({ force: true });
/** How one that changed places is drawn: it slides over from where it stood, for this many ticks. */
const SLIDE_TICKS = 24;
/** The slides by whole columns moved, each made once. */
const slides = new Map<number, TweenPreset>();
function slideOf(columns: number): TweenPreset {
  const dx = Math.min(TWEEN_LIMITS.maxDx, Math.round(columns));
  let slide = slides.get(dx);
  if (slide === undefined) slides.set(dx, (slide = Object.freeze({ dx, dy: 0, ticks: 1, ease: 'inout', returnTicks: SLIDE_TICKS })));
  return slide;
}
/** The burst where a lurker rises. */
const RISE_EMITTER = 'core:dust' as Id;
const ticks = (seconds: number): number => Math.max(1, Math.round(seconds * TICK_HZ));

export function createBehaviours(c: Core, combat: Combat): Behaviours {
  const ctx = delveContext(c);
  const arena = ctx.arena;
  const blow = newSnapshot();
  /** A mender's heal: core's own effect, its params the enemy's `mend` numbers (of which it reads `share`). */
  const heal: EffectSpec[] = [{ effect: 'core:heal' as Id }];
  const numbers = (f: Fighter): EnemyDef['behaviour'] => c.api.registries.get<EnemyDef>('enemies', f.def)?.behaviour;

  const fuse = (e: number, f: Fighter): void => {
    if (f.mode === FUSE && (f.windup < 0 || f.stunTicks > 0)) {
      f.mode = 0;
      f.windup = -1;
    }
    if (f.mode !== FUSE) {
      if (!f.aggro || f.stunTicks > 0 || f.heroGap > f.range + CLOSE_EPSILON) return;
      f.mode = FUSE;
      f.windup = Math.max(1, f.windupTicks);
      const sprite = ctx.units.get(e)?.sprite;
      if (sprite !== null && sprite !== undefined) playWindup(sprite, 'attack', f.windup);
    }
    if (f.windup > 1) return;
    // The tick its blow would land on.
    f.windup = -1;
    f.life = 0;
    f.lastHitBy = e;
  };

  const rise = (e: number, f: Fighter, p: Pos): void => {
    const lurk = numbers(f)?.lurk ?? BEHAVIOUR_DEFAULTS.lurk;
    f.hidden = false;
    f.aggro = true;
    f.windupTicks = ticks(lurk.windup);
    f.firstBlow = lurk.damage;
    p.x = freeColumn(ctx, p.x, p.w, e, Infinity);
    arena.order.push(e);
    sortLine(ctx, arena.order);
    const sprite = ctx.units.get(e)?.sprite;
    if (sprite === null || sprite === undefined) return;
    sprite.x = p.x;
    sprite.visible = true;
    if (sprite.model.actions.has('cast')) play(sprite.anim, sprite.model, 'cast', FORCE);
    combat.fx.burst(RISE_EMITTER, p.x, SCENE_ROWS.floor);
  };

  const recover = (f: Fighter): void => {
    f.mode = RECOVER;
    f.modeTicks = ticks((numbers(f)?.charge ?? BEHAVIOUR_DEFAULTS.charge).recover);
    f.rush = 0;
    f.windup = -1;
  };

  const charge = (e: number, f: Fighter): void => {
    if (f.mode === RECOVER) {
      if (--f.modeTicks <= 0) f.mode = 0;
      return;
    }
    const n = numbers(f)?.charge ?? BEHAVIOUR_DEFAULTS.charge;
    if (f.mode === 0) {
      if (!f.aggro || f.stunTicks > 0 || f.windup >= 0 || f.queue > 0 || f.heroGap > n.from + CLOSE_EPSILON || f.heroGap <= f.range + CLOSE_EPSILON) return;
      f.mode = WIND_UP;
      // One more than it stands for: the rush takes over before combat would land a blow.
      f.windup = ticks(n.windup) + 1;
      const sprite = ctx.units.get(e)?.sprite;
      if (sprite !== null && sprite !== undefined) playWindup(sprite, 'cast', f.windup);
      return;
    }
    if (f.stunTicks > 0 || (f.mode === WIND_UP && f.windup < 0)) return recover(f);
    if (f.mode === WIND_UP) {
      if (f.windup > 1) return;
      f.mode = RUSH;
      f.windup = -1;
      f.rush = n.speed / TICK_HZ;
      const sprite = ctx.units.get(e)?.sprite;
      if (sprite !== null && sprite !== undefined) {
        play(sprite.anim, sprite.model, 'walk', FORCE);
        sprite.anim.speed = 1;
      }
    }
    if (f.queue > 0) recover(f);
    else f.advance = true;
  };

  /** Warder `e` takes the place of the one it has closed up behind, unless that one is in the middle of something. */
  const pass = (e: number, f: Fighter, p: Pos): void => {
    if (f.mode === PASSED) {
      if (--f.modeTicks <= 0) f.mode = 0;
      return;
    }
    if (!f.aggro || f.stunTicks > 0 || f.windup >= 0) return;
    const order = arena.order;
    const k = order.indexOf(e);
    if (k <= 0) return;
    const a = order[k - 1]!;
    const af = ctx.fighters.get(a)!;
    const ap = ctx.pos.get(a)!;
    const gap = gapBetween(ap, p);
    if (gap > ctx.config().queueGap + CLOSE_EPSILON || af.life <= 0 || af.windup >= 0 || af.rush > 0 || af.ai === BEHAVIOUR_AI.warder || ctx.bosses.get(a) !== undefined) return;
    // The two and the gap between them fill the same columns the other way round.
    const left = leftOf(ap);
    const from = p.x;
    const otherFrom = ap.x;
    p.x = left + (p.w >> 1);
    ap.x = left + p.w + gap + (ap.w >> 1);
    order[k - 1] = e;
    order[k] = a;
    f.mode = PASSED;
    f.modeTicks = Math.max(1, Math.ceil((from - p.x) / (f.speed * (1 - f.chill))));
    f.advance = false;
    const sprite = ctx.units.get(e)?.sprite;
    if (sprite !== null && sprite !== undefined) tween(sprite, TWEEN_SLOT.motion, slideOf(from - p.x), 1);
    const other = ctx.units.get(a)?.sprite;
    if (other !== null && other !== undefined) tween(other, TWEEN_SLOT.motion, slideOf(ap.x - otherFrom), -1);
  };

  /** The ally of a mender at `p`, no mender itself, with the lowest share of life under `below` within `range` columns, the nearest the hero of equals; 0: none. */
  const worstOff = (p: Pos, below: number, range: number): number => {
    let found = 0;
    let least = below;
    const order = arena.order;
    for (let k = 0; k < order.length; k++) {
      const a = order[k]!;
      const f = ctx.fighters.get(a)!;
      const share = f.life / f.maxLife;
      if (f.ai === BEHAVIOUR_AI.mender || f.life <= 0 || share >= least || ctx.bosses.get(a) !== undefined) continue;
      const ap = ctx.pos.get(a)!;
      if (Math.max(gapBetween(ap, p), gapBetween(p, ap)) > range) continue;
      found = a;
      least = share;
    }
    return found;
  };

  const mend = (e: number, f: Fighter, p: Pos): void => {
    const n = numbers(f)?.mend ?? BEHAVIOUR_DEFAULTS.mend;
    if (f.mode !== CAST) {
      if (f.modeTicks > 0) f.modeTicks--;
      if (f.modeTicks > 0 || f.windup >= 0 || f.stunTicks > 0) return;
      const ally = worstOff(p, n.below, n.range);
      if (ally === 0) return;
      f.mode = CAST;
      f.target = ally;
      f.windup = Math.max(1, f.windupTicks);
      const sprite = ctx.units.get(e)?.sprite;
      if (sprite !== null && sprite !== undefined) playWindup(sprite, 'cast', f.windup);
    }
    const lost = f.windup < 0 || f.stunTicks > 0;
    if (!lost && f.windup > 1) return;
    // The tick its blow would land on, or the cast is lost.
    const ally = f.target;
    f.mode = 0;
    f.modeTicks = ticks(n.every);
    f.windup = -1;
    f.target = 0;
    if (lost || (ctx.fighters.get(ally)?.life ?? 0) <= 0) return;
    heal[0]!.params = n;
    c.api.effects.apply(ally, heal);
  };

  /** Bomber `e` leaves its burst at column `x`: a copy of its blow, so nothing needs it once it is gone. */
  const burst = (e: number, f: Fighter, x: number): void => {
    const b = numbers(f)?.burst ?? BEHAVIOUR_DEFAULTS.burst;
    combat.blowOf(e, blow);
    for (let i = 0; i < blow.parts.length; i++) blow.parts[i]!.amount *= b.damage;
    placeHazard(c, ctx, e, 1, x, b.width, ticks(b.warn), blow);
  };

  const split = (s: DelveState, f: Fighter, x: number): void => {
    if (summonerFell(ctx, f.summoner)) return;
    const n = numbers(f)?.split ?? BEHAVIOUR_DEFAULTS.split;
    const life = Math.max(1, Math.round(f.maxLife * n.life));
    const damage = f.damage * n.damage;
    let room = ctx.config().maxEnemiesOnScreen;
    const ids = ctx.fighterQuery.ids;
    for (let k = 0; k < ids.length; k++) if (ctx.units.get(ids[k]!)!.team === 1 && ctx.fighters.get(ids[k]!)!.life > 0) room--;
    for (let i = 0; i < n.count; i++) {
      if (i < room) spawnChild(c, ctx, s, f.def, x, s.roomEnd, life, damage, f.summoner);
      else queueChild(ctx, f.def, x, life, damage, f.summoner);
    }
  };

  return {
    observe() {
      const hero = ctx.pos.get(ctx.hero);
      if (hero === undefined) return;
      const alone = arena.order.length === 0 && hero.x === arena.heroX;
      const ids = ctx.fighterQuery.ids;
      for (let k = 0; k < ids.length; k++) {
        const e = ids[k]!;
        const f = ctx.fighters.get(e)!;
        if (f.life <= 0) continue;
        const p = ctx.pos.get(e)!;
        if (f.hidden) {
          if (arena.stalled || alone || gapBetween(hero, p) <= (numbers(f)?.lurk ?? BEHAVIOUR_DEFAULTS.lurk).reach) rise(e, f, p);
        } else if (ctx.bosses.get(e) !== undefined) continue;
        else if (f.ai === BEHAVIOUR_AI.bomber) fuse(e, f);
        else if (f.ai === BEHAVIOUR_AI.charger) charge(e, f);
        else if (f.ai === BEHAVIOUR_AI.warder) pass(e, f, p);
        else if (f.ai === BEHAVIOUR_AI.mender) mend(e, f, p);
      }
    },
    moved() {
      const order = arena.order;
      for (let k = 0; k < order.length; k++) {
        const e = order[k]!;
        const f = ctx.fighters.get(e)!;
        if (f.rush <= 0) continue;
        if (f.queue > 0) recover(f);
        else if (f.heroGap <= f.range + CLOSE_EPSILON) {
          recover(f);
          combat.startAttack(e, f, ctx.hero, f.interval, 'attack');
          // It wound up before the rush: the blow lands on this tick.
          f.windup = 1;
          const sprite = ctx.units.get(e)?.sprite;
          if (sprite !== null && sprite !== undefined) playWindup(sprite, 'attack', f.windup);
        }
      }
    },
    landed(f) {
      // A lurker's wind-up as it rose was its first blow's only.
      if (f.ai === BEHAVIOUR_AI.lurker && f.attack !== null) f.windupTicks = ticks(f.attack.windup);
    },
    damage(_src, dst, amount, dir) {
      if (dir !== 1 || amount <= 0) return amount;
      const f = ctx.fighters.get(dst);
      const p = ctx.pos.get(dst);
      if (f === undefined || p === undefined || f.ai === BEHAVIOUR_AI.warder || ctx.units.get(dst)?.team !== 1 || ctx.bosses.get(dst) !== undefined) return amount;
      let share = 0;
      const order = arena.order;
      for (let k = 0; k < order.length; k++) {
        const e = order[k]!;
        const g = ctx.fighters.get(e);
        // One a blow's listeners destroyed is gone.
        if (g === undefined || g.ai !== BEHAVIOUR_AI.warder || g.life <= 0 || ctx.bosses.get(e) !== undefined || ctx.pos.get(e)!.x >= p.x) continue;
        share = Math.max(share, (numbers(g)?.guard ?? BEHAVIOUR_DEFAULTS.guard).share);
      }
      if (share === 0) return amount;
      const sprite = ctx.units.get(dst)?.sprite;
      if (sprite !== null && sprite !== undefined) combat.fx.burst(WARD_EMITTER, sprite.x, sprite.y - (sprite.model.h >> 1));
      // At least 1, like any blow that lands (`resolveHit`), also at a share of 1.
      return Math.max(1, Math.round(amount * (1 - share)));
    },
    dying(s, e) {
      const f = ctx.fighters.get(e);
      const p = ctx.pos.get(e);
      if (f === undefined || p === undefined || ctx.bosses.get(e) !== undefined) return;
      if (f.ai === BEHAVIOUR_AI.bomber) burst(e, f, p.x);
      else if (f.ai === BEHAVIOUR_AI.splitter && f.canSplit) split(s, f, p.x);
    },
  };
}
