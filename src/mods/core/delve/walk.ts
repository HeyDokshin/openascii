/**
 * The hero's walk: each tick while the delve is walked (`walk`, or `fight` within the room), the hero moves right at
 * `walkSpeed` columns per second, never past where it must stop (`stopAt`) nor into a unit of the other team. It
 * stands (`engaged`) while it attacks or is stunned, while an enemy is within its reach, while an enemy within `engageRange`
 * columns is still coming at it, or while a unit of the other team that does not fight stands within `engageRange`.
 * One lying in wait (`hidden`) neither stops it nor stands in its way. Otherwise it walks on, also toward enemies that stand off (an archer at its range), until they are within its reach.
 * Its sprite walks or idles accordingly, and the camera keeps it on screen column `heroScreenX`. Also steps the scene
 * once per tick with the delve's cosmetic Rng.
 */

import { TICK_HZ, play, type SpriteInstance, type World } from '@openascii/sdk';
import type { Core } from '../core';
import { gapBetween, leftOf } from './ai';
import { activeDelve, currentDelve, delveContext } from './context';
import { delveBroken } from './flow';
import { syncGear } from './gear';

const FORCE = Object.freeze({ force: true });

export function walkSystem(c: Core): (w: World) => void {
  const ctx = delveContext(c);
  return () => {
    const s = activeDelve(ctx);
    if (s === undefined || delveBroken(c, ctx)) return;
    const pos = ctx.pos.get(ctx.hero);
    const unit = ctx.units.get(ctx.hero);
    if (pos === undefined || unit === undefined) return;
    const cfg = ctx.config();
    const hf = ctx.fighters.get(ctx.hero);
    let engaged = hf !== undefined && (hf.windup >= 0 || hf.stunTicks > 0);
    let limit = s.phase === 'fight' ? Math.min(s.stopAt, s.roomEnd - cfg.doorLead) : s.stopAt;
    const ids = ctx.unitQuery.ids;
    for (let k = 0; k < ids.length; k++) {
      const e = ids[k]!;
      if (ctx.units.get(e)!.team === unit.team) continue;
      const f = ctx.fighters.get(e);
      if (f?.hidden === true) continue;
      const p = ctx.pos.get(e)!;
      const near = Math.abs(p.x - pos.x) <= cfg.engageRange;
      if (f === undefined) engaged ||= near;
      else if (f.life > 0) engaged ||= (hf !== undefined && gapBetween(pos, p) <= hf.range) || (near && f.advance && f.aggro);
      // Never into it: the hero's right edge stops at its left edge.
      if (p.x >= pos.x) limit = Math.min(limit, leftOf(p) - pos.w + (pos.w >> 1));
    }
    unit.engaged = engaged;
    const moving = (s.phase === 'walk' || s.phase === 'fight') && !engaged && pos.x < limit;
    if (moving) pos.x = Math.min(pos.x + cfg.walkSpeed / TICK_HZ, limit);
    const sprite: SpriteInstance | null = unit.sprite;
    if (sprite !== null) {
      sprite.x = pos.x;
      const action = sprite.anim.action;
      if (action !== 'attack' && action !== 'cast') sprite.anim.speed = 1;
      if (moving) play(sprite.anim, sprite.model, 'walk');
      else if (action === 'walk') play(sprite.anim, sprite.model, 'idle', FORCE);
    }
    ctx.scene.camX = Math.round(pos.x) - cfg.heroScreenX;
  };
}

/**
 * Frame events of the delve's sprites are pictures only: a blow lands on the tick the simulation's own wind-up runs
 * out (see `attack.ts` and `fx.ts`), so a sprite's `hit` (or a held item's `swing`) changes nothing.
 */
const NO_EVENTS = (): void => {};

/** Advances the delve's sprites, tweens and particles by one tick (the held gear first follows the hero). */
export function sceneSystem(c: Core): (w: World) => void {
  const ctx = delveContext(c);
  return () => {
    if (currentDelve(ctx) === undefined) return;
    syncGear(ctx);
    ctx.scene.step(ctx.fx, NO_EVENTS);
  };
}
