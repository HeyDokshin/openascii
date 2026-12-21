import { describe, expect, it } from 'vitest';
import { DEFAULT_PAIRS, mirrorModel } from '../../../src/engine/sprites/mirror';
import { PaletteDefSchema, resolvePalette } from '../../../src/engine/sprites/palette';
import { parseSprite } from '../../../src/engine/sprites/parse';
import type { SpriteModel } from '../../../src/engine/sprites/model';

const SRC = `sprite lop
size 6 4
anchor 1 3

palette default
  b bone   #d8d2c0
  e eyes   #ff5040
  w weapon #9aa0a8
palette ash
  b bone   #808080
  e eyes   #404040
  w weapon #202020

attach hand 0 2

action idle  loop
--- art
/-d[ 
(o o>
q|=|{
  / \\
--- colour
bbbbb
beeeb
bbbww
  b b
attach hand 1 1
event step
`;

function load(extra = ''): SpriteModel {
  const { model, problems } = parseSprite(SRC.replace('size 6 4', `size 6 4${extra}`), 'lop.sprite');
  expect(problems).toEqual([]);
  return model!;
}

const text = (m: SpriteModel): string[] => {
  const f = m.actions.get('idle')!.frames[0]!;
  const rows: string[] = [];
  for (let r = 0; r < m.h; r++) {
    let s = '';
    for (let c = 0; c < m.w; c++) {
      const cp = f.codes[r * m.w + c]!;
      s += cp === 0 ? ' ' : String.fromCodePoint(cp);
    }
    rows.push(s);
  }
  return rows;
};

describe('mirrorModel', () => {
  it('reverses columns and swaps paired characters', () => {
    const m = mirrorModel(load());
    expect(text(m)).toEqual(['  ]b-\\', ' <o o)', ' }|=|p', ' / \\  ']);
  });

  it('exports the default pairs', () => {
    expect(DEFAULT_PAIRS).toContainEqual(['/', '\\']);
    expect(DEFAULT_PAIRS).toHaveLength(7);
  });

  it('mirror twice is the original', () => {
    const m = load();
    const twice = mirrorModel(mirrorModel(m));
    const a = m.actions.get('idle')!.frames[0]!;
    const b = twice.actions.get('idle')!.frames[0]!;
    expect(Array.from(b.codes)).toEqual(Array.from(a.codes));
    expect(Array.from(b.roles)).toEqual(Array.from(a.roles));
    expect(twice.anchor).toEqual(m.anchor);
    expect(twice.attach).toEqual(m.attach);
    expect(b.attach).toEqual(a.attach);
  });

  it('swaps / and \\', () => {
    const m = mirrorModel(load());
    const f = m.actions.get('idle')!.frames[0]!;
    // row 3 was "  / \\": '/' at col 2, '\\' at col 4
    expect(f.codes[3 * 6 + 1]).toBe('/'.codePointAt(0));
    expect(f.codes[3 * 6 + 3]).toBe('\\'.codePointAt(0));
  });

  it('applies model-declared pairs', () => {
    const base = parseSprite(SRC.replace('size 6 4', 'size 6 4\npair o 0'), 'lop.sprite').model!;
    const f = mirrorModel(base).actions.get('idle')!.frames[0]!;
    expect(f.codes[1 * 6 + 2]).toBe('0'.codePointAt(0));
    expect(f.codes[1 * 6 + 4]).toBe('0'.codePointAt(0));
  });

  it('is the identity for nomirror models', () => {
    const m = load('\nnomirror');
    expect(m.mirror).toBe(false);
    expect(mirrorModel(m)).toBe(m);
  });

  it('mirrors anchor, model attach points and frame attach points', () => {
    const m = mirrorModel(load());
    expect(m.anchor).toEqual({ col: 6 - 1 - 1, row: 3 });
    expect(m.attach.get('hand')).toEqual({ col: 5, row: 2 });
    expect(m.actions.get('idle')!.frames[0]!.attach.get('hand')).toEqual({ col: 4, row: 1 });
  });

  it('reverses roles with the columns and keeps events, fps and loop', () => {
    const src = load();
    const m = mirrorModel(src);
    const a = src.actions.get('idle')!.frames[0]!;
    const f = m.actions.get('idle')!.frames[0]!;
    for (let r = 0; r < 4; r++) for (let c = 0; c < 6; c++) expect(f.roles[r * 6 + c]).toBe(a.roles[r * 6 + 5 - c]);
    expect(f.events).toEqual(['step']);
    expect(m.actions.get('idle')!.loop).toBe(true);
    expect(m.palettes).toBe(src.palettes);
  });

  it('does not change the source model', () => {
    const src = load();
    const before = Array.from(src.actions.get('idle')!.frames[0]!.codes);
    mirrorModel(src);
    expect(Array.from(src.actions.get('idle')!.frames[0]!.codes)).toEqual(before);
  });
});

describe('palettes', () => {
  it('validates palette definitions', () => {
    expect(PaletteDefSchema.safeParse({ roles: { bone: '#aabbcc' } }).success).toBe(true);
    expect(PaletteDefSchema.safeParse({ roles: { bone: 'red' } }).success).toBe(false);
    expect(PaletteDefSchema.safeParse({ roles: { bone: '#abc' } }).success).toBe(false);
    expect(PaletteDefSchema.safeParse({}).success).toBe(false);
  });

  it('uses the first palette by default', () => {
    const m = load();
    expect(Array.from(resolvePalette(m, undefined, undefined))).toEqual([0xd8d2c0, 0xff5040, 0x9aa0a8]);
  });

  it('picks a named model palette, falling back to the first for unknown names', () => {
    const m = load();
    expect(Array.from(resolvePalette(m, 'ash', undefined))).toEqual([0x808080, 0x404040, 0x202020]);
    expect(Array.from(resolvePalette(m, 'nope', undefined))).toEqual([0xd8d2c0, 0xff5040, 0x9aa0a8]);
  });

  it('overrides by role name; missing and unknown roles keep the base colour', () => {
    const m = load();
    const def = PaletteDefSchema.parse({ roles: { eyes: '#00ff00', ghost: '#123456' } });
    expect(Array.from(resolvePalette(m, undefined, def))).toEqual([0xd8d2c0, 0x00ff00, 0x9aa0a8]);
    expect(Array.from(resolvePalette(m, 'ash', def))).toEqual([0x808080, 0x00ff00, 0x202020]);
  });

  it('returns a fresh array, never the model palette itself', () => {
    const m = load();
    const p = resolvePalette(m, undefined, undefined);
    expect(p).not.toBe(m.palettes[0]!.colors);
    p[0] = 1;
    expect(m.palettes[0]!.colors[0]).toBe(0xd8d2c0);
  });
});
