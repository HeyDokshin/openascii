/**
 * Tick-driven offset tweens for a sprite: lunge, knockback, bob, shake, drop-in, rise. Presets are
 * plain data (zod-validated) so a mod can add its own. Offsets are in grid cells, fractional; the
 * drawing code rounds. Imports nothing but `zod`.
 *
 * Timeline of a tween (all in simulation ticks, the offset being relative to the sprite's rest cell):
 *  - `startTween` only arms the slot (`t = 0`); it writes no offset, so on the tick it is started the
 *    sprite is still where it was. The first `stepTween` already shows progress `1 / ticks`.
 *  - Out phase, `ticks` steps: the offset travels from 0,0 to `dx,dy` by the ease (the last step is
 *    exactly the far point).
 *  - Return phase, `returnTicks` steps (0 by default): it travels back to 0,0 along the same ease
 *    mirrored (`far × (1 - ease(q))`), so a `bounce` ease bounces on the way back. The whole tween
 *    lasts `ticks + returnTicks` steps and its last step is 0,0.
 *  - Without a return phase the sprite holds the far point on the last step and is back at rest the
 *    step after; presets meant to hold a pose (`rise`) rely on
 *    the caller removing or restyling the sprite by then.
 *  - `startTween` on a busy slot replaces the running preset and restarts from `t = 0`; the offset
 *    jumps to the new tween's start (it does not blend).
 *  - Shake: after the travel is computed, a jitter of up to `±shake` cells per axis (never the
 *    mirrored axis logic: jitter is symmetric, so `dir` does not affect it) is added, fading
 *    linearly to 0 over the out and return phases. It draws exactly two numbers from `rngShake`
 *    per step, so a seeded source gives identical results.
 */
import { z } from 'zod';

export const TweenPresetSchema = z.object({
  dx: z.number().finite(),
  dy: z.number().finite(),
  ticks: z.number().int().positive(),
  ease: z.enum(['linear', 'out', 'in', 'inout', 'bounce']),
  returnTicks: z.number().int().nonnegative().optional(),
  shake: z.number().finite().nonnegative().optional(),
});
export type TweenPreset = z.infer<typeof TweenPresetSchema>;

/** 6×4-cell sprites on an 80×30 grid at 60 ticks per second. */
export const DEFAULT_TWEENS: Readonly<Record<string, TweenPreset>> = Object.freeze({
  /** Toward the target and back, ~2 cells. */
  lunge: { dx: 2, dy: 0, ticks: 4, ease: 'out', returnTicks: 8 },
  /** Pushed away from the blow (`dir` points away from the attacker), quick out, slow back. */
  knockback: { dx: 1.5, dy: 0, ticks: 3, ease: 'out', returnTicks: 9 },
  /** One step of a walk cycle; the caller restarts it while walking. */
  bob: { dx: 0, dy: -0.5, ticks: 8, ease: 'inout', returnTicks: 8 },
  /** Jitter in place, fading out. */
  shake: { dx: 0, dy: 0, ticks: 12, ease: 'linear', shake: 0.75 },
  /** Appears above its cell and falls back, bouncing. */
  dropIn: { dx: 0, dy: -6, ticks: 1, ease: 'linear', returnTicks: 14 },
  /** Floats up and holds (death / fade out). */
  rise: { dx: 0, dy: -3, ticks: 30, ease: 'out' },
});

export interface TweenSlot {
  preset: TweenPreset | null;
  /** Steps taken since `startTween`. */
  t: number;
  /** Horizontal direction: -1 mirrors `dx`. */
  dir: 1 | -1;
}

/** Arms the slot with `preset`, replacing any running tween. */
export function startTween(slot: TweenSlot, preset: TweenPreset, dir: 1 | -1): void {
  slot.preset = preset;
  slot.t = 0;
  slot.dir = dir;
}

function bounceOut(p: number): number {
  const n = 7.5625;
  const d = 2.75;
  if (p < 1 / d) return n * p * p;
  if (p < 2 / d) {
    const q = p - 1.5 / d;
    return n * q * q + 0.75;
  }
  if (p < 2.5 / d) {
    const q = p - 2.25 / d;
    return n * q * q + 0.9375;
  }
  const q = p - 2.625 / d;
  return n * q * q + 0.984375;
}

function ease(kind: TweenPreset['ease'], p: number): number {
  switch (kind) {
    case 'linear':
      return p;
    case 'out':
      return 1 - (1 - p) * (1 - p);
    case 'in':
      return p * p;
    case 'inout':
      return p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) * (1 - p);
    case 'bounce':
      return bounceOut(p);
  }
}

/**
 * Advances one tick and writes the offset into `out`. Allocation-free. Idle slot: 0,0. The slot is
 * cleared on the tween's last step (which still writes that step's offset); later steps write 0,0.
 */
export function stepTween(slot: TweenSlot, out: { dx: number; dy: number }, rngShake: () => number): void {
  const p = slot.preset;
  if (p === null) {
    out.dx = 0;
    out.dy = 0;
    return;
  }
  const back = p.returnTicks ?? 0;
  const total = p.ticks + back;
  slot.t++;
  const t = slot.t;
  if (t > total) {
    out.dx = 0;
    out.dy = 0;
    return;
  }
  const k = t <= p.ticks ? ease(p.ease, t / p.ticks) : 1 - ease(p.ease, (t - p.ticks) / back);
  let x = p.dx * k;
  let y = p.dy * k;
  const amp = p.shake ?? 0;
  if (amp > 0) {
    const fade = 1 - t / total;
    x += (rngShake() * 2 - 1) * amp * fade;
    y += (rngShake() * 2 - 1) * amp * fade;
  }
  // `+ 0` turns -0 into 0, so a mirrored zero compares equal to zero.
  out.dx = x * slot.dir + 0;
  out.dy = y + 0;
  if (t === total) slot.preset = null;
}
