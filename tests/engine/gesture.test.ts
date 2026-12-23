import { describe, expect, it } from 'vitest';
import { GESTURE, classifyGesture } from '../../src/engine/gesture';

describe('classifyGesture', () => {
  it.each([
    [0, 0, 100, 'tap'],
    [5, 5, 500, 'long'],
    [40, 10, 120, 'right'],
    [-40, 10, 120, 'left'],
    [-10, -60, 120, 'up'],
    [10, 60, 120, 'down'],
    [20, 0, 120, 'tap'],
    [20, 0, 900, 'tap'],
    [40, 40, 120, 'right'],
  ] as const)('(%d, %d, %d ms) is %s', (dx, dy, ms, g) => {
    expect(classifyGesture(dx, dy, ms)).toBe(g);
  });

  it('a long press is never also a tap, and a press that moved is never long', () => {
    expect(classifyGesture(0, 0, GESTURE.longMs)).toBe('long');
    expect(classifyGesture(0, 0, GESTURE.longMs - 1)).toBe('tap');
    expect(classifyGesture(GESTURE.swipePx, 0, GESTURE.longMs * 2)).toBe('right');
    expect(classifyGesture(GESTURE.tapPx + 1, 0, GESTURE.longMs * 2)).toBe('tap');
    expect(classifyGesture(GESTURE.swipePx - 1, 0, 100)).toBe('tap');
  });

  it('takes other thresholds', () => {
    expect(classifyGesture(20, 0, 100, { tapPx: 4, swipePx: 10, longMs: 300 })).toBe('right');
  });

  it('a non-finite movement or time is none', () => {
    expect(classifyGesture(Number.NaN, 0, 100)).toBe('none');
    expect(classifyGesture(0, 0, Number.NaN)).toBe('none');
  });
});
