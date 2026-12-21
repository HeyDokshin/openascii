/**
 * How a fight looks: the wind-up played to the blow, the lunge, the flash, knockback, particles and the floating
 * number on the victim, the fall and dissolve of the dead. Cosmetic only: it reads the simulation and never changes
 * it; its randomness (particles, shakes) is the delve's cosmetic Rng (`ctx.fx`).
 *
 * Strike frame and simulation tick: the simulation owns the attack's timeline (`Fighter.windup`, see
 * `attack.ts`); the blow lands on the tick its wind-up runs out, whether or not anything is drawn and at any speed.
 * `playWindup` starts the model's `attack` (or `cast`) action with its playback speed scaled so the frame tagged
 * `hit` comes up on that same tick (the scene steps once per tick, after combat). A sprite's own `hit` event is
 * therefore only a picture of the blow and is ignored, and so is the `swing` of held items. A model without the
 * action, or without a `hit` frame, plays it at normal speed; the blow lands on time all the same.
 */

import { TICK_HZ, TWEEN_SLOT, addEffect, play, tween, type EmitterDef, type Id, type SpriteEffectDef, type SpriteInstance, type SpriteModel, type TweenPreset } from '@openascii/sdk';
import type { Core } from '../core';
import type { DamageTypeDef } from '../game/defs';
import { LOOK } from '../look';
import { t, localized } from '../strings';
import { NUMBER_TOP } from './backdrop';
import type { DelveContext } from './context';

/** Cosmetic timings and sizes, in ticks and cells. */
const FX = Object.freeze({
  /** How long a damage number floats. */
  numberTicks: 45,
  /** Ticks a floating number takes to rise one row (the sprite engine's `DEFAULT_TEXT_RISE_TICKS`; `tests/core/boss.test.ts` watches it). */
  riseTicks: 4,
  /** Screen shake of a critical hit, and of a blow that takes this share of the hero's life or more. */
  shake: { amplitude: 1, ticks: 8, heroShare: 0.15 },
  /** Most ticks a dead creature's fall may take before it dissolves anyway. */
  fallTicks: 90,
  /** A boss's fall: played this much slower, for up to this many ticks, under this shake. */
  heavyFall: { speed: 0.6, ticks: 240, amplitude: 2, shakeTicks: 45 },
  /** Fastest and slowest a wind-up may be played, as a multiple of the model's own speed. */
  windupSpeed: { min: 0.25, max: 6 },
  /** A hit flash's colour on monsters and on the hero. */
  flash: 0xf0e6d0,
  heroFlash: 0xd04030,
  /** The colour of damage a shield takes. */
  ward: 0x9ab0c0,
});

const EMITTER = Object.freeze({ ward: 'core:ward' as Id });
const TWEEN = Object.freeze({ lunge: 'core:lunge' as Id, knockback: 'core:knockback' as Id });
const EFFECT = Object.freeze({ flash: 'core:flash' as Id, dissolve: 'core:dissolve' as Id, fade: 'core:fade' as Id });
const FORCE = Object.freeze({ force: true });
const HIT_EVENT = 'hit';

/** Frame index of the `hit` frame of each action of a model (-1: none), found once per model. */
const hitFrames = new WeakMap<SpriteModel, Map<string, number>>();

function hitFrameOf(model: SpriteModel, action: string): number {
  let byAction = hitFrames.get(model);
  if (byAction === undefined) hitFrames.set(model, (byAction = new Map()));
  let f = byAction.get(action);
  if (f === undefined) {
    f = model.actions.get(action)?.frames.findIndex((fr) => fr.events.includes(HIT_EVENT)) ?? -1;
    byAction.set(action, f);
  }
  return f;
}

/** Starts `action` on `sprite`, played so its `hit` frame shows `ticks` ticks from now. */
export function playWindup(sprite: SpriteInstance, action: string, ticks: number): void {
  play(sprite.anim, sprite.model, action, FORCE);
  const a = sprite.model.actions.get(action);
  const frame = hitFrameOf(sprite.model, action);
  let speed = 1;
  if (a !== undefined && frame > 0 && ticks > 0 && a.fps > 0) speed = (frame * TICK_HZ) / (a.fps * ticks);
  sprite.anim.speed = Math.min(FX.windupSpeed.max, Math.max(FX.windupSpeed.min, speed));
}

/**
 * Most damage numbers kept as text, plain and critical together. Damage grows with depth without bound, so once this
 * many values are cached the cache starts over (the numbers of the moment are made again once each).
 */
export const NUMBER_TEXTS = 512;
const numbers = new Map<number, string>();
const crits = new Map<number, string>();

/** `n` as a damage number (`n!` when `crit`), made once per value while it stays cached. */
export function numberText(n: number, crit: boolean): string {
  const cache = crit ? crits : numbers;
  let s = cache.get(n);
  if (s === undefined) {
    if (numbers.size + crits.size >= NUMBER_TEXTS) {
      numbers.clear();
      crits.clear();
    }
    cache.set(n, (s = crit ? `${n}!` : String(n)));
  }
  return s;
}

/** How many damage numbers are cached as text now. */
export const cachedNumberTexts = (): number => numbers.size + crits.size;

export interface Fx {
  /** The attacker's blow: a lunge toward `dir`. */
  lunge(sprite: SpriteInstance | null, dir: 1 | -1): void;
  /**
   * A blow taken by `sprite` from direction `dir` (+1: pushed right): flash, knockback, hurt (unless it is winding up
   * an attack, which the hurt would hide), particles and the number. `hero`: the victim is the hero. `heavy` (a boss):
   * no knockback and no hurt, only the flash, the particles and the number.
   */
  hit(sprite: SpriteInstance | null, dir: 1 | -1, amount: number, crit: boolean, blocked: boolean, type: Id, emitter: Id, hero: boolean, winding: boolean, share: number, heavy?: boolean): void;
  /** A shield on `sprite` took `amount` of a blow: its ward flares, and the number shows in the ward's colour. */
  warded(sprite: SpriteInstance | null, amount: number): void;
  /** `sprite` falls (its `die` action); it dissolves once the fall ends. `heavy` (a boss): slower, under a long shake. */
  fall(sprite: SpriteInstance | null, heavy?: boolean): void;
  /** Advances the falls of the dead: each dissolves when its `die` ends. */
  step(): void;
  /** A burst of `emitter` at world column `x`, row `y`. */
  burst(emitter: Id, x: number, y: number): void;
  /** Plays `sprite`'s `die` action: the hero falling, an arrow stuck and quivering, a bolt bursting. */
  die(sprite: SpriteInstance): void;
  /** Walking and standing pictures (a wind-up's speed is put back to normal). */
  walk(sprite: SpriteInstance): void;
  idle(sprite: SpriteInstance): void;
}

export function createFx(c: Core, ctx: DelveContext): Fx {
  const api = c.api;
  const scene = ctx.scene;
  const text = localized(c, () => ({ block: t(c, 'delve.block') }));
  const effect = (id: Id): SpriteEffectDef | undefined => api.registries.get<SpriteEffectDef>('sprite_effects', id);
  const preset = (id: Id): TweenPreset | undefined => api.registries.get<TweenPreset>('tweens', id);
  const typeColor = (type: Id): number => api.registries.get<DamageTypeDef>('damage_types', type)?.color ?? LOOK.bone;

  const burst = (emitter: Id, x: number, y: number): void => {
    const def = api.registries.get<EmitterDef>('emitters', emitter);
    if (def !== undefined) scene.particles.emit(def, x, y, ctx.fx);
  };

  /** A floating number at (`x`, `top`): it rises no higher than `NUMBER_TOP` (it fades there instead of crossing the bar rows). */
  const float = (s: string, x: number, top: number, fg: number, ticks: number): void => {
    const y = Math.max(top, NUMBER_TOP);
    scene.particles.text(s, x, y, fg, Math.min(ticks, (y - NUMBER_TOP + 1) * FX.riseTicks));
  };

  return {
    lunge(sprite, dir) {
      const p = preset(TWEEN.lunge);
      if (sprite !== null && p !== undefined) tween(sprite, TWEEN_SLOT.motion, p, dir);
    },
    hit(sprite, dir, amount, crit, blocked, type, emitter, hero, winding, share, heavy = false) {
      if (sprite === null) return;
      const top = sprite.y - sprite.model.h;
      const mid = sprite.y - (sprite.model.h >> 1);
      if (blocked) {
        const s = text().block;
        float(s, Math.round(sprite.x) - (s.length >> 1), top, LOOK.bone, FX.numberTicks);
        burst('core:hit_spark' as Id, sprite.x, mid);
        return;
      }
      const flash = effect(EFFECT.flash);
      if (flash !== undefined) addEffect(sprite, flash, hero ? FX.heroFlash : FX.flash);
      const knock = heavy ? undefined : preset(TWEEN.knockback);
      if (knock !== undefined) tween(sprite, TWEEN_SLOT.motion, knock, dir);
      if (!winding && !heavy) play(sprite.anim, sprite.model, 'hurt');
      burst(emitter, sprite.x, mid);
      const s = numberText(amount, crit);
      float(s, Math.round(sprite.x) - (s.length >> 1), top, hero ? LOOK.blood : typeColor(type), FX.numberTicks);
      if (crit || (hero && share >= FX.shake.heroShare)) scene.shake(FX.shake.amplitude, FX.shake.ticks);
    },
    warded(sprite, amount) {
      if (sprite === null) return;
      burst(EMITTER.ward, sprite.x, sprite.y - (sprite.model.h >> 1));
      const s = numberText(Math.round(amount), false);
      float(s, Math.round(sprite.x) - (s.length >> 1), sprite.y - sprite.model.h - 1, FX.ward, FX.numberTicks);
    },
    fall(sprite, heavy = false) {
      if (sprite === null) return;
      play(sprite.anim, sprite.model, 'die', FORCE);
      sprite.anim.speed = heavy ? FX.heavyFall.speed : 1;
      if (heavy) {
        scene.shake(FX.heavyFall.amplitude, FX.heavyFall.shakeTicks);
        burst('core:dust' as Id, sprite.x, sprite.y);
        burst('core:blood' as Id, sprite.x, sprite.y - (sprite.model.h >> 1));
      }
      const corpses = ctx.arena.corpses;
      let slot: (typeof corpses)[number] | undefined;
      for (let i = 0; i < corpses.length && slot === undefined; i++) if (corpses[i]!.sprite === null) slot = corpses[i];
      if (slot === undefined) {
        const dissolve = effect(EFFECT.dissolve);
        if (dissolve !== undefined) scene.removeWith(sprite, dissolve, sprite.x | 0);
        else scene.remove(sprite);
        return;
      }
      slot.sprite = sprite;
      slot.ticks = heavy ? FX.heavyFall.ticks : FX.fallTicks;
    },
    step() {
      const corpses = ctx.arena.corpses;
      for (let i = 0; i < corpses.length; i++) {
        const k = corpses[i]!;
        const sprite = k.sprite;
        if (sprite === null) continue;
        if (!sprite.anim.done && --k.ticks > 0) continue;
        k.sprite = null;
        const dissolve = effect(EFFECT.dissolve);
        if (dissolve !== undefined) scene.removeWith(sprite, dissolve, sprite.x | 0);
        else scene.remove(sprite);
      }
    },
    burst,
    die(sprite) {
      play(sprite.anim, sprite.model, 'die', FORCE);
      sprite.anim.speed = 1;
    },
    walk(sprite) {
      sprite.anim.speed = 1;
      play(sprite.anim, sprite.model, 'walk');
    },
    idle(sprite) {
      sprite.anim.speed = 1;
      play(sprite.anim, sprite.model, 'idle', FORCE);
    },
  };
}
