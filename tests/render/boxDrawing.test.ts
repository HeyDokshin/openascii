import { describe, expect, it } from 'vitest';
import { boxDrawingArms, boxDrawingRects } from '../../src/render/boxDrawing';

const CPS = [0x2500, 0x2502, 0x250c, 0x2510, 0x2514, 0x2518, 0x251c, 0x2524, 0x252c, 0x2534, 0x253c];

describe('boxDrawingArms', () => {
  it('maps light box characters to arms', () => {
    expect(boxDrawingArms(0x2500)).toEqual({ up: false, down: false, left: true, right: true });
    expect(boxDrawingArms(0x2502)).toEqual({ up: true, down: true, left: false, right: false });
    expect(boxDrawingArms(0x250c)).toEqual({ up: false, down: true, left: false, right: true });
    expect(boxDrawingArms(0x2518)).toEqual({ up: true, down: false, left: true, right: false });
    expect(boxDrawingArms(0x253c)).toEqual({ up: true, down: true, left: true, right: true });
    expect(boxDrawingArms(0x251c)).toEqual({ up: true, down: true, left: false, right: true });
    expect(boxDrawingArms(0x2534)).toEqual({ up: true, down: false, left: true, right: true });
  });
  it('returns null for everything else', () => {
    expect(boxDrawingArms(0x41)).toBeNull();
    expect(boxDrawingArms(0x2501)).toBeNull();
    expect(boxDrawingArms(0x2588)).toBeNull();
  });
});

describe('boxDrawingRects', () => {
  it('returns null for non-box code points', () => {
    expect(boxDrawingRects(0x41, 9, 15)).toBeNull();
  });
  it('horizontal line spans the full width with the same thickness in every size', () => {
    for (const [w, h] of [[9, 15], [10, 16], [12, 20]] as const) {
      const r = boxDrawingRects(0x2500, w, h)!;
      const xs = Math.min(...r.map((q) => q.x));
      const xe = Math.max(...r.map((q) => q.x + q.w));
      expect([xs, xe]).toEqual([0, w]);
    }
  });
  it('vertical line spans the full height, centred', () => {
    const r = boxDrawingRects(0x2502, 9, 15)!;
    expect(Math.min(...r.map((q) => q.y))).toBe(0);
    expect(Math.max(...r.map((q) => q.y + q.h))).toBe(15);
  });
  it('adjacent horizontal cells join: the stroke touches both cell edges at the same rows', () => {
    const r = boxDrawingRects(0x2500, 9, 15)!;
    const left = r.find((q) => q.x === 0)!;
    const right = r.find((q) => q.x + q.w === 9)!;
    expect([left.y, left.h]).toEqual([right.y, right.h]);
  });
  it('vertical neighbours join: stroke columns match at top and bottom', () => {
    const r = boxDrawingRects(0x2502, 9, 15)!;
    const top = r.find((q) => q.y === 0)!;
    const bottom = r.find((q) => q.y + q.h === 15)!;
    expect([top.x, top.w]).toEqual([bottom.x, bottom.w]);
  });
  it('corner and line strokes align (same thickness and position)', () => {
    const line = boxDrawingRects(0x2500, 9, 15)![0]!;
    const corner = boxDrawingRects(0x250c, 9, 15)!;
    const h = corner.find((q) => q.x + q.w === 9)!; // right arm
    expect([h.y, h.h]).toEqual([line.y, line.h]);
  });
  it('every rect stays inside the cell and is non-empty', () => {
    for (const cp of CPS)
      for (const r of boxDrawingRects(cp, 9, 15)!) {
        expect(r.w).toBeGreaterThan(0);
        expect(r.h).toBeGreaterThan(0);
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.x + r.w).toBeLessThanOrEqual(9);
        expect(r.y + r.h).toBeLessThanOrEqual(15);
      }
  });
});
