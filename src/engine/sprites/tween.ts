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
 *    lasts `ticks + returnTicks` steps and its last step is exactly 0,0.
 *  - Without a return phase the sprite is on the far point on the last step and back at rest the
 *    step after.
 *  - `hold: true` (not allowed together with `returnTicks`) keeps the far point instead: after the
 *    out phase every further step writes it again, and the slot stays armed until `startTween`
 *    replaces the preset or `clearTween` ends it. Use it for poses that must stay (`rise`).
 *  - `startTween` on a busy slot replaces the running preset and restarts from `t = 0`; the offset
 *    jumps to the new tween's start (it does not blend).
 *  - Shake: after the travel is computed, a jitter of up to `±shake` cells per axis is added,
 *    fading linearly to 0 over the out and return phases. The jitter is symmetric, so `dir` does
 *    not change it (`dir` only mirrors the travel's `dx`). It draws exactly two numbers from
 *    `rngShake` per step, so a seeded source gives identical results.
 */
import { z } from 'zod';

/**
 * Bounds of a tween preset: offsets within the 80×30 grid (cells), at most 10 seconds out and back at 60 ticks a
 * second, and a shake of a few cells.
 */
export const TWEEN_LIMITS = { maxDx: 80, maxDy: 30, maxTicks: 600, maxShake: 4 } as const;

export const TweenPresetSchema = z.object({
  dx: z.number().finite().min(-TWEEN_LIMITS.maxDx).max(TWEEN_LIMITS.maxDx),
  dy: z.number().finite().min(-TWEEN_LIMITS.maxDy).max(TWEEN_LIMITS.maxDy),
  ticks: z.number().int().positive().max(TWEEN_LIMITS.maxTicks),
  ease: z.enum(['linear', 'out', 'in', 'inout', 'bounce']),
  returnTicks: z.number().int().nonnegative().max(TWEEN_LIMITS.maxTicks).optional(),
  shake: z.number().finite().nonnegative().max(TWEEN_LIMITS.maxShake).optional(),
  /** Keep the far offset after the out phase until replaced or cleared; excludes `returnTicks`. */
  hold: z.boolean().optional(),
}).refine((p) => !(p.hold === true && (p.returnTicks ?? 0) > 0), {
  message: 'hold cannot be combined with returnTicks',
  path: ['hold'],
});
export type TweenPreset = z.infer<typeof TweenPresetSchema>;

/** Freezes the table and every preset in it (presets are shared by all sprites). */
function freezeAll(table: Record<string, TweenPreset>): Readonly<Record<string, TweenPreset>> {
  for (const k of Object.keys(table)) Object.freeze(table[k]);
  return Object.freeze(table);
}

/** 6×4-cell sprites on an 80×30 grid at 60 ticks per second. */
export const DEFAULT_TWEENS: Readonly<Record<string, TweenPreset>> = freezeAll({
  /** Toward the target and back, ~2 cells. */
  lunge: { dx: 2, dy: 0, ticks: 4, ease: 'out', returnTicks: 8 },
  /** Pushed away from the blow (`dir` points away from the attacker), quick out, slow back. */
  knockback: { dx: 1.5, dy: 0, ticks: 3, ease: 'out', returnTicks: 9 },
  /** One step of a walk cycle, a full cell up (rounded, it shows for about half the cycle); the caller restarts it while walking. */
  bob: { dx: 0, dy: -1, ticks: 8, ease: 'inout', returnTicks: 8 },
  /** Jitter in place, fading out. */
  shake: { dx: 0, dy: 0, ticks: 12, ease: 'linear', shake: 0.75 },
  /** Appears above its cell and falls back, bouncing. */
  dropIn: { dx: 0, dy: -6, ticks: 1, ease: 'bounce', returnTicks: 14 },
  /** Floats up and holds (death / fade out). */
  rise: { dx: 0, dy: -3, ticks: 30, ease: 'out', hold: true },
});

export interface TweenSlot {
  preset: TweenPreset | null;
  /** Steps taken since `startTween`. */
  t: number;
  /** Horizontal direction: -1 mirrors `dx`. */
  dir: 1 | -1;
}

/** Ends any tween in the slot (also a held one); the offset is 0,0 from the next step. */
export function clearTween(slot: TweenSlot): void {
  slot.preset = null;
  slot.t = 0;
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

/** Ease with exact ends, so a travel never stops a rounding error short of its target. */
function easeAt(kind: TweenPreset['ease'], p: number): number {
  return p >= 1 ? 1 : ease(kind, p);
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
  const hold = p.hold === true;
  // A held tween stops counting at the end of the out phase.
  if (!hold || slot.t < p.ticks) slot.t++;
  const t = slot.t;
  const k = t <= p.ticks ? easeAt(p.ease, t / p.ticks) : 1 - easeAt(p.ease, (t - p.ticks) / back);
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
  if (t === total && !hold) slot.preset = null;
}
