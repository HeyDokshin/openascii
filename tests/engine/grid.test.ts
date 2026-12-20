import { describe, expect, it } from 'vitest';
import { DEFAULT_BG, DEFAULT_FG, GridBuffer } from '../../src/engine/grid';

const drained = (g: GridBuffer): number[] => {
  const out = new Uint32Array(g.cols * g.rows);
  const n = g.consumeDirty(out);
  return Array.from(out.subarray(0, n));
};

const fresh = (cols = 80, rows = 30): GridBuffer => {
  const g = new GridBuffer(cols, rows);
  drained(g);
  return g;
};

describe('GridBuffer', () => {
  it('defaults to 80x30 with blank default-coloured cells', () => {
    const g = new GridBuffer();
    expect([g.cols, g.rows]).toEqual([80, 30]);
    expect(g.glyph.length).toBe(2400);
    expect(g.glyph[0]).toBe(32);
    expect(g.fg[0]).toBe(DEFAULT_FG);
    expect(g.bg[0]).toBe(DEFAULT_BG);
  });

  it('starts fully dirty so the first draw paints everything', () => {
    const g = new GridBuffer(4, 3);
    expect(drained(g)).toEqual(Array.from({ length: 12 }, (_, i) => i));
    expect(drained(g)).toEqual([]);
  });

  it('writes a cell with explicit and default colours', () => {
    const g = fresh();
    g.set(2, 1, '@', 0xff0000, 0x00ff00);
    g.set(3, 1, 65);
    const i = 1 * 80 + 2;
    expect([g.glyph[i], g.fg[i], g.bg[i]]).toEqual([64, 0xff0000, 0x00ff00]);
    expect([g.glyph[i + 1], g.fg[i + 1], g.bg[i + 1]]).toEqual([65, DEFAULT_FG, DEFAULT_BG]);
  });

  it('ignores out-of-bounds writes', () => {
    const g = fresh();
    g.set(-1, 0, 'x');
    g.set(80, 0, 'x');
    g.set(0, -1, 'x');
    g.set(0, 30, 'x');
    expect(drained(g)).toEqual([]);
    expect(g.glyph.every((c) => c === 32)).toBe(true);
  });

  it('clips text at the right edge', () => {
    const g = fresh();
    g.text(78, 0, 'abcd');
    expect(g.glyph[78]).toBe(97);
    expect(g.glyph[79]).toBe(98);
    expect(g.glyph[80]).toBe(32);
    expect(drained(g)).toEqual([78, 79]);
  });

  it('skips text cells left of the grid', () => {
    const g = fresh();
    g.text(-2, 0, 'abcd');
    expect(g.glyph[0]).toBe(99);
    expect(g.glyph[1]).toBe(100);
  });

  it('advances text one cell per code point', () => {
    const g = fresh();
    g.text(0, 0, '𝄞a');
    expect(g.glyph[0]).toBe(0x1d11e);
    expect(g.glyph[1]).toBe(97);
  });

  it('stores an astral code point in one cell', () => {
    const g = fresh();
    g.set(5, 5, '𝄞');
    expect(g.glyph[5 * 80 + 5]).toBe(0x1d11e);
    expect(drained(g)).toEqual([5 * 80 + 5]);
  });

  it('does not mark a cell dirty when set to its current value', () => {
    const g = fresh();
    g.set(0, 0, ' ');
    g.set(1, 0, 'x');
    drained(g);
    g.set(1, 0, 'x');
    expect(drained(g)).toEqual([]);
    g.set(1, 0, 'x', 0x123456);
    expect(drained(g)).toEqual([1]);
  });

  it('reports each changed index once, then zero', () => {
    const g = fresh();
    g.set(3, 0, 'a');
    g.set(3, 0, 'b');
    g.set(1, 0, 'c');
    expect(drained(g)).toEqual([3, 1]);
    expect(drained(g)).toEqual([]);
    g.set(3, 0, 'z');
    expect(drained(g)).toEqual([3]);
  });

  it('clear marks only cells whose content changes', () => {
    const g = fresh(4, 2);
    g.set(1, 0, 'x');
    g.set(2, 1, 'y', 0xff0000);
    drained(g);
    g.clear();
    expect(drained(g)).toEqual([1, 6]);
    g.clear();
    expect(drained(g)).toEqual([]);
    g.clear(46, 0x111111, 0x222222);
    expect(drained(g)).toHaveLength(8);
    expect([g.glyph[0], g.fg[0], g.bg[0]]).toEqual([46, 0x111111, 0x222222]);
  });

  it('put writes glyph and foreground, keeps the background, ignores out-of-bounds', () => {
    const g = fresh(4, 2);
    g.set(1, 1, 'x', 0x111111, 0x222222);
    drained(g);
    g.put(1, 1, 65, 0x333333);
    expect([g.glyph[5], g.fg[5], g.bg[5]]).toEqual([65, 0x333333, 0x222222]);
    expect(drained(g)).toEqual([5]);
    g.put(1, 1, 65, 0x333333);
    g.put(-1, 0, 65, 0);
    g.put(4, 0, 65, 0);
    g.put(0, -1, 65, 0);
    g.put(0, 2, 65, 0);
    expect(drained(g)).toEqual([]);
  });

  it('requires an output buffer big enough for every cell', () => {
    const g = new GridBuffer(4, 3);
    expect(() => g.consumeDirty(new Uint32Array(11))).toThrow(RangeError);
    expect(drained(g)).toHaveLength(12);
  });
});
