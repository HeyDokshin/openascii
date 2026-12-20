import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TWEENS,
  TweenPresetSchema,
  startTween,
  stepTween,
  type TweenPreset,
  type TweenSlot,
} from '../../../src/engine/sprites/tween';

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
});
