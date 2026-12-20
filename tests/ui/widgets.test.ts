import { describe, expect, it } from 'vitest';
import { GridBuffer } from '../../src/engine/grid';
import { MenuList, bar, box } from '../../src/ui/widgets';

const row = (g: GridBuffer, y: number): string =>
  Array.from(g.glyph.subarray(y * g.cols, (y + 1) * g.cols), (c) => String.fromCodePoint(c)).join('');

describe('bar', () => {
  const draw = (frac: number): string => {
    const g = new GridBuffer(10, 1);
    bar(g, 0, 0, 10, frac);
    return row(g, 0);
  };
  it('draws 0, 0.5 and 1', () => {
    expect(draw(0)).toBe('░'.repeat(10));
    expect(draw(0.5)).toBe('█████░░░░░');
    expect(draw(1)).toBe('█'.repeat(10));
  });
  it('clamps out-of-range and NaN fractions', () => {
    expect(draw(-3)).toBe('░'.repeat(10));
    expect(draw(7)).toBe('█'.repeat(10));
    expect(draw(NaN)).toBe('░'.repeat(10));
  });
  it('uses the given colour for filled cells', () => {
    const g = new GridBuffer(4, 1);
    bar(g, 0, 0, 4, 0.5, 0xff0000);
    expect(g.fg[0]).toBe(0xff0000);
  });
});

describe('box', () => {
  it('draws light box-drawing borders', () => {
    const g = new GridBuffer(6, 4);
    box(g, 0, 0, 6, 4);
    expect(row(g, 0)).toBe('┌────┐');
    expect(row(g, 1)).toBe('│    │');
    expect(row(g, 3)).toBe('└────┘');
  });
  it('insets a title in the top edge', () => {
    const g = new GridBuffer(10, 3);
    box(g, 0, 0, 10, 3, 'Hi');
    expect(row(g, 0)).toBe('┌─ Hi ───┐');
  });
  it('truncates a title that is too long', () => {
    const g = new GridBuffer(8, 3);
    box(g, 0, 0, 8, 3, 'Very long title');
    expect(row(g, 0)[0]).toBe('┌');
    expect(row(g, 0)[7]).toBe('┐');
  });
  it('ignores boxes smaller than 2x2', () => {
    const g = new GridBuffer(4, 4);
    box(g, 0, 0, 1, 1);
    expect(row(g, 0)).toBe('    ');
  });
});

describe('MenuList', () => {
  const items = [
    { label: 'One', id: 'one' },
    { label: 'Two', id: 'two', disabled: true },
    { label: 'Three', id: 'three' },
  ];
  it('starts on the first enabled item', () => {
    const m = new MenuList([{ label: 'X', id: 'x', disabled: true }, ...items.slice(0, 1)]);
    expect(m.selected()).toBe('one');
  });
  it('move skips disabled items and wraps', () => {
    const m = new MenuList(items);
    expect(m.selected()).toBe('one');
    m.move(1);
    expect(m.selected()).toBe('three');
    m.move(1);
    expect(m.selected()).toBe('one');
    m.move(-1);
    expect(m.selected()).toBe('three');
  });
  it('all disabled: selected is empty and move is a no-op', () => {
    const m = new MenuList([{ label: 'A', id: 'a', disabled: true }]);
    expect(m.selected()).toBe('');
    m.move(1);
    expect(m.selected()).toBe('');
  });
  it('empty list behaves the same', () => {
    const m = new MenuList([]);
    expect(m.selected()).toBe('');
    m.move(-1);
    expect(m.selected()).toBe('');
  });
  it('draws a > prefix on the selected row and dims disabled rows', () => {
    const g = new GridBuffer(12, 3);
    const m = new MenuList(items);
    m.draw(g, 0, 0, 12);
    expect(row(g, 0).trimEnd()).toBe('> One');
    expect(row(g, 1).trimEnd()).toBe('  Two');
    expect(row(g, 2).trimEnd()).toBe('  Three');
    expect(g.fg[1 * 12 + 2]).not.toBe(g.fg[2 * 12 + 2]);
  });
});
