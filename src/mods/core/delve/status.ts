/**
 * Core's on-hit effects, as entries of the SDK's `effects` registry (an attack's `cast` names them):
 *
 * - `core:poison` `{ dps, seconds }`: the victim takes `dps` poison damage per second (less its poison resistance)
 *   for `seconds`, in pulses every `POISON_PULSE_TICKS`; a new dose keeps the stronger damage and the longer time.
 * - `core:chill` `{ slow, seconds }`: the victim moves and attacks `slow` (0..`MAX_CHILL`) slower for `seconds`; a
 *   new chill keeps the stronger slow and the longer time.
 *
 * Both live on the victim's `core:fighter` (`poisonDps`/`poisonTicks`, `chill`/`chillTicks`), which combat counts
 * down each tick, as it does a skill's stun (`stunTicks`) and shield (`shield`/`shieldTicks`, see `skillEffects.ts`). Params are read defensively: anything that is not a finite positive number does nothing.
 */

import { TICK_HZ, type EffectHandler, type ModApi } from '@openascii/sdk';
import { FIGHTER, type Fighter } from './components';

/** Ticks between two pulses of poison. */
export const POISON_PULSE_TICKS = 30;
/** The strongest slow a chill can give. */
export const MAX_CHILL = 0.75;
/** The longest an effect lasts, in seconds. */
const MAX_SECONDS = 60;
/** The most poison damage per second. */
const MAX_DPS = 1e6;

const num = (o: unknown, key: string, max: number): number => {
  const v = typeof o === 'object' && o !== null ? (o as Record<string, unknown>)[key] : undefined;
  return typeof v === 'number' && v > 0 && v <= max ? v : 0;
};

/** Registers `core:poison` and `core:chill`. */
export function registerStatusEffects(api: ModApi): void {
  const poison: EffectHandler = (w, target, params, stacks) => {
    const f = w.entities.component<Fighter>(FIGHTER).get(target);
    const dps = num(params, 'dps', MAX_DPS) * Math.max(1, stacks);
    const ticks = Math.round(num(params, 'seconds', MAX_SECONDS) * TICK_HZ);
    if (f === undefined || dps === 0 || ticks === 0) return;
    f.poisonDps = Math.max(f.poisonDps, dps);
    f.poisonTicks = Math.max(f.poisonTicks, ticks);
  };
  const chill: EffectHandler = (w, target, params) => {
    const f = w.entities.component<Fighter>(FIGHTER).get(target);
    const slow = Math.min(MAX_CHILL, num(params, 'slow', 1));
    const ticks = Math.round(num(params, 'seconds', MAX_SECONDS) * TICK_HZ);
    if (f === undefined || slow === 0 || ticks === 0) return;
    f.chill = Math.max(f.chill, slow);
    f.chillTicks = Math.max(f.chillTicks, ticks);
  };
  api.effects.register('poison', poison);
  api.effects.register('chill', chill);
}

/**
 * Counts down `f`'s effects by one tick (chill, stun, shield, poison); returns the poison damage (before resistance)
 * due this tick, 0 if none.
 */
export function stepStatus(f: Fighter): number {
  if (f.chillTicks > 0 && --f.chillTicks === 0) f.chill = 0;
  if (f.stunTicks > 0) f.stunTicks--;
  if (f.shieldTicks > 0 && --f.shieldTicks === 0) f.shield = 0;
  if (f.poisonTicks <= 0) return 0;
  f.poisonTicks--;
  const due = f.poisonTicks % POISON_PULSE_TICKS === 0 ? (f.poisonDps * POISON_PULSE_TICKS) / TICK_HZ : 0;
  if (f.poisonTicks === 0) f.poisonDps = 0;
  return due;
}

/** Takes `amount` of damage off `f`'s shield first; returns what gets through to its life. */
export function absorb(f: Fighter, amount: number): number {
  if (f.shield <= 0 || amount <= 0) return amount;
  const held = Math.min(f.shield, amount);
  f.shield -= held;
  if (f.shield <= 0) {
    f.shield = 0;
    f.shieldTicks = 0;
  }
  return amount - held;
}
