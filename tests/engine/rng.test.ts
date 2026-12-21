import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/engine/rng';

const take = (r: Rng, n: number) => Array.from({ length: n }, () => r.next());

describe('Rng', () => {
  it('is deterministic per seed', () => {
    expect(take(new Rng(42), 100)).toEqual(take(new Rng(42), 100));
  });
  it('differs between seeds', () => {
    expect(take(new Rng(42), 100)).not.toEqual(take(new Rng(43), 100));
  });
  it('next() stays in [0,1)', () => {
    for (const v of take(new Rng(1), 1000)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
  it('int() stays in range', () => {
    const r = new Rng(7);
    for (let i = 0; i < 1000; i++) {
      const v = r.int(5);
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(5);
    }
  });
  it('fork is deterministic and label-dependent', () => {
    expect(take(new Rng(42).fork('a'), 50)).toEqual(take(new Rng(42).fork('a'), 50));
    expect(take(new Rng(42).fork('a'), 50)).not.toEqual(take(new Rng(42).fork('b'), 50));
  });
  it('fork does not depend on the parent stream position', () => {
    const p = new Rng(42);
    const before = take(p.fork('a'), 20);
    take(p, 37);
    expect(take(p.fork('a'), 20)).toEqual(before);
  });
  it('fork does not consume the parent stream', () => {
    const a = new Rng(42);
    const b = new Rng(42);
    a.fork('x');
    expect(take(a, 20)).toEqual(take(b, 20));
  });
  describe('pickWeighted', () => {
    it('returns undefined for empty input', () => {
      expect(new Rng(1).pickWeighted([], () => 1)).toBeUndefined();
    });
    it('never picks zero-weight items', () => {
      const r = new Rng(3);
      for (let i = 0; i < 1000; i++) {
        expect(r.pickWeighted(['a', 'b', 'c'], (t) => (t === 'b' ? 1 : 0))).toBe('b');
      }
    });
    it('returns undefined when all weights are zero', () => {
      expect(new Rng(1).pickWeighted([1, 2], () => 0)).toBeUndefined();
    });
    it('roughly follows weights', () => {
      const r = new Rng(9);
      let heavy = 0;
      for (let i = 0; i < 2000; i++) if (r.pickWeighted(['h', 'l'], (t) => (t === 'h' ? 9 : 1)) === 'h') heavy++;
      expect(heavy).toBeGreaterThan(1650);
    });
  });
});
