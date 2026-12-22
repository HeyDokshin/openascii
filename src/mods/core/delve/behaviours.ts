/**
 * What core's enemy behaviours do besides walking and striking. An `ai` (`ai.ts`) only sets `advance` and `strike`; the
 * rest is here, keyed on the enemy's `ai` id with its data's `behaviour` numbers (`BEHAVIOUR_DEFAULTS` where it gives
 * none), so a mod's enemy may use these ids like core's. Combat calls it at three places of its tick (`attack.ts`):
 *
 * - `observe`, after the ais and before the line moves. A **bomber** (`core:bomber`) that has noticed the hero and has it
 *   within its attack's range winds up its attack and, when a blow would land, has no life left; a stun stops the wind-up.
 *   A **lurker** (`core:lurker`) comes `hidden`; it rises when the hero is within `lurk.reach`, when no other enemy is in
 *   the fight and the hero stands still, or when the stall guard trips. Then it is in the line, at its column or the first
 *   free one to its right, and its first blow has `lurk.windup` and `lurk.damage`.
 * - `damage`, inside a blow: what it takes after resistances and before the shield.
 * - `dying`, once for each enemy that dies, before it is destroyed and `core:killed` is sent. A bomber, whatever it died
 *   of, leaves one hazard at its column that strikes the hero's side with `burst.damage` times its blow. A **splitter**
 *   (`core:splitter`) leaves `split.count` smaller ones in the fight (those past `maxEnemiesOnScreen` wait to enter),
 *   unless it falls with the boss that summoned it.
 *
 * A boss never bursts, splits or hides, whatever ai its phase names. Only the cosmetic
 * random stream is drawn from, and nothing is allocated but what a split brings into play.
 */

import { TICK_HZ, type Id, type World } from '@openascii/sdk';
import type { Core } from '../core';
import { BEHAVIOUR_AI, BEHAVIOUR_DEFAULTS, type EnemyDef } from '../game/defs';
import { CLOSE_EPSILON, gapBetween, sortLine } from './ai';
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
  /** Inside a blow of `src` on `dst` pushed toward `dir`: what is left of `amount`, after resistances and before the shield. */
  damage(src: number, dst: number, amount: number, dir: 1 | -1): number;
  /** Enemy `e` dies (it is still in play): what its death does. */
  dying(s: DelveState, e: number): void;
}

/** A bomber's `mode` while its wind-up runs (`Fighter.windup` counts it, so it stands and a stun stops it like an attack). */
const FUSE = 1;
/** The burst where a lurker rises. */
const RISE_EMITTER = 'core:dust' as Id;
const ticks = (seconds: number): number => Math.max(1, Math.round(seconds * TICK_HZ));

export function createBehaviours(c: Core, combat: Combat): Behaviours {
  const ctx = delveContext(c);
  const arena = ctx.arena;
  const blow = newSnapshot();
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
    combat.fx.burst(RISE_EMITTER, p.x, SCENE_ROWS.floor);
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
        if (f.hidden) {
          const p = ctx.pos.get(e)!;
          if (arena.stalled || alone || gapBetween(hero, p) <= (numbers(f)?.lurk ?? BEHAVIOUR_DEFAULTS.lurk).reach) rise(e, f, p);
        } else if (f.ai === BEHAVIOUR_AI.bomber && ctx.bosses.get(e) === undefined) fuse(e, f);
      }
    },
    damage: (_src, _dst, amount) => amount,
    dying(s, e) {
      const f = ctx.fighters.get(e);
      const p = ctx.pos.get(e);
      if (f === undefined || p === undefined || ctx.bosses.get(e) !== undefined) return;
      if (f.ai === BEHAVIOUR_AI.bomber) burst(e, f, p.x);
      else if (f.ai === BEHAVIOUR_AI.splitter && f.canSplit) split(s, f, p.x);
    },
  };
}
