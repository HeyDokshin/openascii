/** The text helpers of core's screens: cut text always shows a visible "…". */

import { describe, expect, it } from 'vitest';
import { cut, ellipsize, wrap, wrapRows } from '../../src/mods/core/screens/text';

describe('cut text shows a visible ellipsis', () => {
  it('cut: a string that fits is kept; a longer one ends in "…" within max cells', () => {
    expect(cut('abc', 3)).toBe('abc');
    expect(cut('abcd', 3)).toBe('ab…');
    expect(cut('abcd', 1)).toBe('…');
    expect(cut('abcd', 0)).toBe('');
    expect([...cut('Привет, мир', 6)]).toHaveLength(6);
  });

  it('ellipsize gives the same as code points', () => {
    expect(String.fromCodePoint(...ellipsize('abcdef', 4))).toBe('abc…');
  });

  it('wrap: a word longer than the width is cut with "…" in the last cell', () => {
    expect(wrap('ab verylongword cd', 6)).toEqual(['ab', 'veryl…', 'cd']);
    expect(wrap('fits fine', 9)).toEqual(['fits fine']);
  });

  it('wrapRows: rows past the limit are dropped and the last kept row ends in "…"', () => {
    expect(wrapRows('one two three four five six', 9, 2)).toEqual(['one two', 'three…']);
    expect(wrapRows('one two', 9, 2)).toEqual(['one two']);
    expect(wrapRows('', 9, 2)).toEqual([]);
  });
});
