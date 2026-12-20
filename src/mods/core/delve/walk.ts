/**
 * The hero's walk: each tick while the delve is walked (`walk`, or `fight` within the room), the hero moves right at
 * `walkSpeed` columns per second unless a unit of the other team stands within `engageRange` columns (then it is
 * `engaged` and stands), and never past where it must stop (`stopAt`). Its sprite walks or idles accordingly, and the
 * camera keeps it on screen column `heroScreenX`. Also steps the scene once per tick with the delve's cosmetic Rng.
 */

import { TICK_HZ, play, type SpriteInstance, type World } from '@openascii/sdk';
import type { Core } from '../core';
import { activeDelve, currentDelve, delveContext } from './context';

const FORCE = Object.freeze({ force: true });

export function walkSystem(c: Core): (w: World) => void {
  const ctx = delveContext(c);
  return () => {
    const s = activeDelve(ctx);
    if (s === undefined) return;
    const pos = ctx.pos.get(ctx.hero);
    const unit = ctx.units.get(ctx.hero);
    if (pos === undefined || unit === undefined) return;
    const cfg = ctx.config();
    let engaged = false;
    const ids = ctx.unitQuery.ids;
    for (let k = 0; k < ids.length && !engaged; k++) {
      const e = ids[k]!;
      if (ctx.units.get(e)!.team !== unit.team && Math.abs(ctx.pos.get(e)!.x - pos.x) <= cfg.engageRange) engaged = true;
    }
    unit.engaged = engaged;
    const limit = s.phase === 'fight' ? Math.min(s.stopAt, s.roomEnd - cfg.doorLead) : s.stopAt;
    const moving = (s.phase === 'walk' || s.phase === 'fight') && !engaged && pos.x < limit;
    if (moving) pos.x = Math.min(pos.x + cfg.walkSpeed / TICK_HZ, limit);
    const sprite: SpriteInstance | null = unit.sprite;
    if (sprite !== null) {
      sprite.x = pos.x;
      if (moving) play(sprite.anim, sprite.model, 'walk');
      else if (sprite.anim.action === 'walk') play(sprite.anim, sprite.model, 'idle', FORCE);
    }
    ctx.scene.camX = Math.round(pos.x) - cfg.heroScreenX;
  };
}

/** Frame events of the delve's sprites; combat listens for `hit` and `swing` once it exists. */
const NO_EVENTS = (): void => {};

/** Advances the delve's sprites, tweens and particles by one tick. */
export function sceneSystem(c: Core): (w: World) => void {
  const ctx = delveContext(c);
  return () => {
    if (currentDelve(ctx) === undefined) return;
    ctx.scene.step(ctx.fx, NO_EVENTS);
  };
}
