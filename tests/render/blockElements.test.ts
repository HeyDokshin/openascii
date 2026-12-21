import { describe, expect, it } from 'vitest';
import { blockElementRects, type BlockRect } from '../../src/render/blockElements';

const FULL: BlockRect = { x: 0, y: 0, w: 1, h: 1 };

describe('blockElementRects', () => {
  it('draws the full block as one full-cell rect', () => {
    expect(blockElementRects(0x2588)).toEqual([FULL]);
  });

  it('draws half blocks', () => {
    expect(blockElementRects(0x2584)).toEqual([{ x: 0, y: 0.5, w: 1, h: 0.5 }]); // lower half
    expect(blockElementRects(0x2580)).toEqual([{ x: 0, y: 0, w: 1, h: 0.5 }]); // upper half
    expect(blockElementRects(0x258c)).toEqual([{ x: 0, y: 0, w: 0.5, h: 1 }]); // left half
    expect(blockElementRects(0x2590)).toEqual([{ x: 0.5, y: 0, w: 0.5, h: 1 }]); // right half
  });

  it('draws lower and left eighths', () => {
    expect(blockElementRects(0x2581)).toEqual([{ x: 0, y: 7 / 8, w: 1, h: 1 / 8 }]);
    expect(blockElementRects(0x2587)).toEqual([{ x: 0, y: 1 / 8, w: 1, h: 7 / 8 }]);
    expect(blockElementRects(0x258f)).toEqual([{ x: 0, y: 0, w: 1 / 8, h: 1 }]);
    expect(blockElementRects(0x2589)).toEqual([{ x: 0, y: 0, w: 7 / 8, h: 1 }]);
    expect(blockElementRects(0x2594)).toEqual([{ x: 0, y: 0, w: 1, h: 1 / 8 }]); // upper eighth
    expect(blockElementRects(0x2595)).toEqual([{ x: 7 / 8, y: 0, w: 1 / 8, h: 1 }]); // right eighth
  });

  it('draws quadrants', () => {
    expect(blockElementRects(0x2596)).toEqual([{ x: 0, y: 0.5, w: 0.5, h: 0.5 }]);
    expect(blockElementRects(0x259d)).toEqual([{ x: 0.5, y: 0, w: 0.5, h: 0.5 }]);
    expect(blockElementRects(0x259a)).toEqual([
      { x: 0, y: 0, w: 0.5, h: 0.5 },
      { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
    ]);
    expect(blockElementRects(0x259b)).toHaveLength(3);
  });

  it('returns shade patterns for the three shades', () => {
    expect(blockElementRects(0x2591)).toBe('light');
    expect(blockElementRects(0x2592)).toBe('medium');
    expect(blockElementRects(0x2593)).toBe('dark');
  });

  it('covers every code point in U+2580–U+259F and nothing outside', () => {
    for (let cp = 0x2580; cp <= 0x259f; cp++) expect(blockElementRects(cp)).not.toBeNull();
    for (const cp of [0x41, 0x20, 0x257f, 0x25a0, 0x2663, 0x2726, -1, 0x1f600]) {
      expect(blockElementRects(cp)).toBeNull();
    }
  });

  it('keeps every rect inside the cell', () => {
    for (let cp = 0x2580; cp <= 0x259f; cp++) {
      const r = blockElementRects(cp);
      if (r === null || typeof r === 'string') continue;
      for (const q of r) {
        expect(q.x).toBeGreaterThanOrEqual(0);
        expect(q.y).toBeGreaterThanOrEqual(0);
        expect(q.x + q.w).toBeLessThanOrEqual(1);
        expect(q.y + q.h).toBeLessThanOrEqual(1);
      }
    }
  });
});
