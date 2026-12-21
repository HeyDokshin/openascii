import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TWEENS,
  TWEEN_LIMITS,
  TweenPresetSchema,
  clearTween,
  startTween,
  stepTween,
  type TweenPreset,
  type TweenSlot,
} from '../../../src/engine/sprites/tween';

/** Fewest ticks of a bob cycle in which the rounded offset must differ from rest. */
const MIN_BOB_VISIBLE_TICKS = 4;

const slot = (): TweenSlot => ({ preset: null, t: 0, dir: 1 });
const never = (): number => {
  throw new Error('rng must not be used without shake');
};

/** Seeded source in [0,1) (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function trace(p: TweenPreset, dir: 1 | -1, rng: () => number = never): Array<[number, number]> {
  const s = slot();
  const out = { dx: 0, dy: 0 };
  startTween(s, p, dir);
  const res: Array<[number, number]> = [];
  for (let i = 0; i < p.ticks + (p.returnTicks ?? 0) + 2; i++) {
    stepTween(s, out, rng);
    res.push([out.dx, out.dy]);
  }
  return res;
}

describe('presets', () => {
  it('ship valid default presets', () => {
    for (const name of ['lunge', 'knockback', 'bob', 'shake', 'dropIn', 'rise']) {
      expect(TweenPresetSchema.safeParse(DEFAULT_TWEENS[name]).success, name).toBe(true);
    }
  });
  it('schema rejects bad values', () => {
    expect(TweenPresetSchema.safeParse({ dx: 1, dy: 0, ticks: 0, ease: 'linear' }).success).toBe(false);
    expect(TweenPresetSchema.safeParse({ dx: 1, dy: 0, ticks: 3, ease: 'wobble' }).success).toBe(false);
    expect(TweenPresetSchema.safeParse({ dx: 1, dy: 0, ticks: 3, ease: 'in', returnTicks: -1 }).success).toBe(false);
  });
  it('bounds offsets, times and shake by TWEEN_LIMITS (a data file cannot fling a model off the grid or hold a slot for ever)', () => {
    const ok = { dx: 0, dy: 0, ticks: 3, ease: 'linear' as const };
    const L = TWEEN_LIMITS;
    expect(TweenPresetSchema.safeParse({ ...ok, dx: L.maxDx, dy: -L.maxDy, ticks: L.maxTicks, returnTicks: L.maxTicks, shake: L.maxShake }).success).toBe(true);
    for (const bad of [{ dx: L.maxDx + 1 }, { dx: -L.maxDx - 1 }, { dy: L.maxDy + 1 }, { dy: -L.maxDy - 1 }, { ticks: L.maxTicks + 1 }, { returnTicks: L.maxTicks + 1 }, { shake: L.maxShake + 0.5 }])
      expect(TweenPresetSchema.safeParse({ ...ok, ...bad }).success, JSON.stringify(bad)).toBe(false);
  });
});

describe('tween', () => {
  it('writes zero and does nothing for an idle slot', () => {
    const out = { dx: 5, dy: 5 };
    stepTween(slot(), out, never);
    expect(out).toEqual({ dx: 0, dy: 0 });
  });

  it('start itself changes no offset; the first step is already progress 1/ticks', () => {
    const p: TweenPreset = { dx: 4, dy: 0, ticks: 4, ease: 'linear' };
    const s = slot();
    startTween(s, p, 1);
    expect(s).toEqual({ preset: p, t: 0, dir: 1 });
    const out = { dx: 0, dy: 0 };
    stepTween(s, out, never);
    expect(out.dx).toBeCloseTo(1);
  });

  it('lunge goes out, peaks at the far point and returns to 0,0 in ticks + returnTicks', () => {
    const p = DEFAULT_TWEENS.lunge!;
    const tr = trace(p, 1);
    expect(tr[p.ticks - 1]![0]).toBeCloseTo(p.dx);
    expect(Math.max(...tr.map((v) => v[0]))).toBeCloseTo(p.dx);
    expect(tr[p.ticks + p.returnTicks! - 1]).toEqual([0, 0]);
    expect(tr[tr.length - 1]).toEqual([0, 0]);
    expect(tr[p.ticks]![0]).toBeLessThan(p.dx);
  });

  it('clears the slot when finished and then yields 0,0', () => {
    const p: TweenPreset = { dx: 2, dy: 1, ticks: 2, ease: 'linear', returnTicks: 1 };
    const s = slot();
    const out = { dx: 9, dy: 9 };
    startTween(s, p, 1);
    for (let i = 0; i < 3; i++) stepTween(s, out, never);
    expect(s.preset).toBeNull();
    expect(out).toEqual({ dx: 0, dy: 0 });
    stepTween(s, out, never);
    expect(out).toEqual({ dx: 0, dy: 0 });
  });

  it('without returnTicks lands on the far point on the last tick, then rests at 0,0', () => {
    const p: TweenPreset = { dx: 3, dy: -2, ticks: 3, ease: 'linear' };
    const tr = trace(p, 1);
    expect(tr[2]).toEqual([3, -2]);
    expect(tr[3]).toEqual([0, 0]);
  });

  it('dir -1 mirrors dx only', () => {
    const p: TweenPreset = { dx: 3, dy: -2, ticks: 4, ease: 'out', returnTicks: 2 };
    const a = trace(p, 1);
    const b = trace(p, -1);
    for (let i = 0; i < a.length; i++) {
      expect(b[i]![0] + 0).toBeCloseTo(-a[i]![0]);
      expect(b[i]![1]).toBe(a[i]![1]);
      expect(Object.is(b[i]![0], -0)).toBe(false);
    }
  });

  it('easings are monotonic 0..1 and in/out differ from linear', () => {
    const at = (ease: TweenPreset['ease'], t: number): number => {
      const s = slot();
      const out = { dx: 0, dy: 0 };
      startTween(s, { dx: 10, dy: 0, ticks: 10, ease }, 1);
      for (let i = 0; i < t; i++) stepTween(s, out, never);
      return out.dx;
    };
    expect(at('linear', 5)).toBeCloseTo(5);
    expect(at('out', 5)).toBeGreaterThan(5);
    expect(at('in', 5)).toBeLessThan(5);
    expect(at('inout', 5)).toBeCloseTo(5);
    for (const e of ['linear', 'out', 'in', 'inout', 'bounce'] as const) expect(at(e, 10)).toBeCloseTo(10);
  });

  it('starting on a busy slot replaces the running preset from t=0', () => {
    const s = slot();
    const out = { dx: 0, dy: 0 };
    startTween(s, { dx: 10, dy: 0, ticks: 10, ease: 'linear' }, 1);
    for (let i = 0; i < 5; i++) stepTween(s, out, never);
    const k: TweenPreset = { dx: 0, dy: 4, ticks: 2, ease: 'linear' };
    startTween(s, k, -1);
    expect(s).toEqual({ preset: k, t: 0, dir: -1 });
    stepTween(s, out, never);
    expect(out).toEqual({ dx: 0, dy: 2 });
  });

  it('shake stays within the amplitude, is deterministic for a seed and ends at rest', () => {
    const p = DEFAULT_TWEENS.shake!;
    const a = trace(p, 1, seeded(7));
    const b = trace(p, 1, seeded(7));
    const c = trace(p, 1, seeded(8));
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    for (const [x, y] of a) {
      expect(Math.abs(x)).toBeLessThanOrEqual(p.shake!);
      expect(Math.abs(y)).toBeLessThanOrEqual(p.shake!);
    }
    expect(a.some(([x, y]) => x !== 0 || y !== 0)).toBe(true);
    expect(a[a.length - 1]).toEqual([0, 0]);
  });

  it('shake adds to the travel and extremes of the source stay bounded', () => {
    const p: TweenPreset = { dx: 0, dy: 0, ticks: 3, ease: 'linear', shake: 1 };
    for (const v of [0, 0.999999]) {
      for (const [x, y] of trace(p, 1, () => v)) {
        expect(Math.abs(x)).toBeLessThanOrEqual(1);
        expect(Math.abs(y)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('dropIn falls from above to rest; rise goes up', () => {
    const d = trace(DEFAULT_TWEENS.dropIn!, 1);
    expect(Math.min(...d.map((v) => v[1]))).toBeLessThan(-1);
    expect(d[d.length - 1]).toEqual([0, 0]);
    const r = trace(DEFAULT_TWEENS.rise!, 1);
    expect(Math.min(...r.map((v) => v[1]))).toBeLessThan(-1);
  });

  it('bob visibly moves a sprite by a whole cell for several ticks of its cycle', () => {
    const p = DEFAULT_TWEENS.bob!;
    const tr = trace(p, 1);
    const shown = tr.filter(([, y]) => Math.round(y) !== 0).length;
    expect(shown).toBeGreaterThanOrEqual(MIN_BOB_VISIBLE_TICKS);
    expect(tr.filter(([, y]) => Math.abs(y) >= 0.5).length).toBeGreaterThanOrEqual(MIN_BOB_VISIBLE_TICKS);
    expect(Math.min(...tr.map((v) => v[1]))).toBe(-1);
  });

  it('dropIn bounces: its fall is non-monotonic and lands on exactly 0,0', () => {
    const p = DEFAULT_TWEENS.dropIn!;
    expect(p.ease).toBe('bounce');
    const ys = trace(p, 1).map((v) => v[1]);
    let rises = 0;
    for (let i = 1; i < ys.length; i++) if (ys[i]! < ys[i - 1]! - 1e-9) rises++;
    expect(rises).toBeGreaterThan(0);
    expect(ys[p.ticks + p.returnTicks! - 1]).toBe(0);
    expect(Object.is(ys[ys.length - 1], 0)).toBe(true);
  });

  it('freezes each preset, not just the table', () => {
    expect(Object.isFrozen(DEFAULT_TWEENS)).toBe(true);
    for (const [name, p] of Object.entries(DEFAULT_TWEENS)) expect(Object.isFrozen(p), name).toBe(true);
  });
});

describe('hold', () => {
  const rise = DEFAULT_TWEENS.rise!;

  it('rise holds its far offset after the out phase until replaced or cleared', () => {
    expect(rise.hold).toBe(true);
    const s = slot();
    const out = { dx: 9, dy: 9 };
    startTween(s, rise, 1);
    for (let i = 0; i < rise.ticks; i++) stepTween(s, out, never);
    expect(out).toEqual({ dx: 0, dy: rise.dy });
    for (let i = 0; i < 500; i++) {
      stepTween(s, out, never);
      expect(out).toEqual({ dx: 0, dy: rise.dy });
    }
    expect(s.preset).toBe(rise);
    expect(s.t).toBeLessThanOrEqual(rise.ticks);
  });

  it('a held far offset still mirrors dx by dir', () => {
    const p: TweenPreset = { dx: 3, dy: 0, ticks: 2, ease: 'linear', hold: true };
    const s = slot();
    const out = { dx: 0, dy: 0 };
    startTween(s, p, -1);
    for (let i = 0; i < 6; i++) stepTween(s, out, never);
    expect(out.dx).toBe(-3);
  });

  it('startTween of another preset replaces a held one', () => {
    const s = slot();
    const out = { dx: 0, dy: 0 };
    startTween(s, rise, 1);
    for (let i = 0; i < rise.ticks + 3; i++) stepTween(s, out, never);
    const k: TweenPreset = { dx: 0, dy: 4, ticks: 2, ease: 'linear' };
    startTween(s, k, 1);
    stepTween(s, out, never);
    expect(out).toEqual({ dx: 0, dy: 2 });
    stepTween(s, out, never);
    stepTween(s, out, never);
    expect(out).toEqual({ dx: 0, dy: 0 });
    expect(s.preset).toBeNull();
  });

  it('clearTween ends a held tween and an idle slot stays idle', () => {
    const s = slot();
    const out = { dx: 9, dy: 9 };
    startTween(s, rise, 1);
    for (let i = 0; i < rise.ticks + 3; i++) stepTween(s, out, never);
    clearTween(s);
    expect(s.preset).toBeNull();
    stepTween(s, out, never);
    expect(out).toEqual({ dx: 0, dy: 0 });
    clearTween(s);
    expect(s).toEqual({ preset: null, t: 0, dir: 1 });
  });

  it('schema accepts hold and rejects hold together with returnTicks', () => {
    expect(TweenPresetSchema.safeParse({ dx: 0, dy: -1, ticks: 3, ease: 'out', hold: true }).success).toBe(true);
    expect(TweenPresetSchema.safeParse({ dx: 0, dy: -1, ticks: 3, ease: 'out', hold: true, returnTicks: 2 }).success).toBe(false);
    expect(TweenPresetSchema.safeParse({ dx: 0, dy: -1, ticks: 3, ease: 'out', hold: false, returnTicks: 2 }).success).toBe(true);
  });
});
