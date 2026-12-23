import { describe, expect, it, vi } from 'vitest';
import { GridBuffer } from '../../../src/engine/grid';
import { play } from '../../../src/engine/sprites/animator';
import { drawInstance } from '../../../src/engine/sprites/draw';
import { BUILTIN_EFFECTS, SILHOUETTE_GLYPH, recolorParam, type SpriteEffectDef } from '../../../src/engine/sprites/effects';
import {
  POOL_GROWTH_FACTOR,
  POOL_MAX_CAPACITY,
  SPRITE_INSTANCE_LIMITS,
  SpritePool,
  TWEEN_SLOT,
  addEffect,
  attach,
  createInstance,
  detach,
  removeEffect,
  setModel,
  stepInstance,
  tween,
  type SpriteInstance,
} from '../../../src/engine/sprites/instance';
import type { SpriteModel } from '../../../src/engine/sprites/model';
import { fallbackModel, parseSprite } from '../../../src/engine/sprites/parse';
import { DEFAULT_TWEENS } from '../../../src/engine/sprites/tween';

const HZ = 60;
const BODY = 0x112233;
const EYE = 0x445566;
const STEEL = 0x8899aa;
const BG = 0x010203;
const FILL = 46; // '.'
const FILL_CH = '.';

function parse(text: string): SpriteModel {
  const { model, problems } = parseSprite(text, 't.sprite');
  expect(problems).toEqual([]);
  return model!;
}

/**
 * 4×3, anchor at column 1 of the bottom row, a model-level `hand` at (3,1) and `head` at (1,0).
 * `attack` moves the hand per frame (up, then down on the `hit` frame).
 */
const HERO = parse(
  [
    'sprite hero', 'size 4 3', 'anchor 1 2', 'attach hand 3 1', 'attach head 1 0',
    'palette p', '  a body #112233', '  e eye #445566',
    'action idle fps 10 loop',
    '--- art', ' o', '/|>', '/ \\',
    '--- colour', ' e', 'aaa', 'a a',
    'action attack fps 10',
    '--- art', ' o', '/|=', '/ \\', 'attach hand 3 0',
    '--- art', ' o', '/|-', '/ \\', 'attach hand 3 2', 'event hit',
  ].join('\n'),
);

const SWORD = parse(['sprite sword', 'size 1 2', 'anchor 0 1', 'palette p', '  s steel #8899aa', 'action idle', '--- art', '!', '+'].join('\n'));

/** A sword whose idle frame 1 fires `glint`. */
const GLINT_SWORD = parse(
  ['sprite gsword', 'size 1 2', 'anchor 0 1', 'palette p', '  s steel #8899aa', 'action idle fps 10 loop', '--- art', '!', '+', '--- art', '!', '+', 'event glint'].join('\n'),
);

const pal = (m: SpriteModel): Uint32Array => m.palettes[0]!.colors.slice();

function grid(): GridBuffer {
  const g = new GridBuffer(30, 16);
  g.clear(FILL, 0x777777, BG);
  return g;
}

const ALL = { x0: 0, y0: 0, x1: 30, y1: 16 };

/** Rows y0..y1-1, columns x0..x1-1 as text. */
function rows(g: GridBuffer, x0: number, y0: number, x1: number, y1: number): string[] {
  const out: string[] = [];
  for (let y = y0; y < y1; y++) {
    let s = '';
    for (let x = x0; x < x1; x++) s += String.fromCodePoint(g.glyph[y * g.cols + x]!);
    out.push(s);
  }
  return out;
}

const at = (g: GridBuffer, x: number, y: number): string => String.fromCodePoint(g.glyph[y * g.cols + x]!);
const fgAt = (g: GridBuffer, x: number, y: number): number => g.fg[y * g.cols + x]!;
const noEvent = (): void => {};
const still = (): number => 0.5;

function hero(x = 10, y = 10): SpriteInstance {
  const i = createInstance(HERO, pal(HERO));
  i.x = x;
  i.y = y;
  return i;
}

function steps(i: SpriteInstance, n: number, on: (i: SpriteInstance, name: string) => void = noEvent): void {
  for (let k = 0; k < n; k++) stepInstance(i, HZ, on, still);
}

describe('drawInstance — placement', () => {
  it('writes glyph and palette colour of non-blank cells only, keeping every background', () => {
    const g = grid();
    drawInstance(g, hero(), 0, ALL);
    // Anchor (1,2) sits at (10,10): the model's top-left is (9,8).
    expect(rows(g, 9, 8, 13, 11)).toEqual(['.o..', '/|>.', '/.\\.']);
    expect(fgAt(g, 10, 8)).toBe(EYE);
    expect(fgAt(g, 9, 9)).toBe(BODY);
    expect(fgAt(g, 9, 8)).toBe(0x777777); // blank cell: untouched
    expect(g.bg.every((c) => c === BG)).toBe(true);
  });

  it('a block of the backdrop under a glyph stays behind it as the cell\'s background; blank cells leave the block', () => {
    const g = new GridBuffer(30, 16);
    const WALL = 0x204060;
    for (let x = 9; x < 13; x++) for (let y = 8; y < 11; y++) g.set(x, y, '█', WALL);
    g.set(10, 8, '▒', WALL);
    drawInstance(g, hero(), 0, ALL);
    const bgAt = (x: number, y: number): number => g.bg[y * g.cols + x]!;
    expect(rows(g, 9, 8, 13, 11)).toEqual(['█o██', '/|>█', '/█\\█']);
    expect([bgAt(9, 9), bgAt(10, 9), bgAt(11, 9), bgAt(9, 10)]).toEqual([WALL, WALL, WALL, WALL]);
    // Over a half shade: half its colour.
    expect(bgAt(10, 8)).toBe(0x102030);
    expect([fgAt(g, 9, 8), bgAt(9, 8)]).toEqual([WALL, 0]);
  });

  it('rounds the position, subtracts the camera and adds the tween offset', () => {
    const g = grid();
    const i = hero(12.4, 9.6);
    drawInstance(g, i, 3, ALL);
    expect(rows(g, 8, 8, 12, 11)).toEqual(['.o..', '/|>.', '/.\\.']);

    const g2 = grid();
    const j = hero();
    tween(j, TWEEN_SLOT.motion, DEFAULT_TWEENS['lunge']!);
    steps(j, 4); // lunge reaches its far point, +2 cells
    expect(j.dx).toBe(2);
    drawInstance(g2, j, 0, ALL);
    expect(rows(g2, 11, 8, 15, 11)).toEqual(['.o..', '/|>.', '/.\\.']);
  });

  it('draws nothing when invisible', () => {
    const g = grid();
    const i = hero();
    i.visible = false;
    drawInstance(g, i, 0, ALL);
    expect(g.glyph.every((c) => c === FILL)).toBe(true);
  });

  it('clips at all four edges of the clip rectangle and the grid without throwing', () => {
    const clip = { x0: 5, y0: 4, x1: 12, y1: 9 };
    const positions = [
      [5, 6], [4, 6], [3, 6], // left edge
      [12, 6], [11, 6], [10, 6], // right edge
      [8, 4], [8, 5], [8, 3], // top edge
      [8, 9], [8, 10], [8, 8], // bottom edge
      [0, 0], [-2, 1], [29, 15], [31, 17], [-50, -50],
    ];
    for (const [x, y] of positions) {
      const full = grid();
      const clipped = grid();
      for (const facing of [1, -1] as const) {
        const i = hero(x, y);
        i.facing = facing;
        drawInstance(full, i, 0, ALL);
        drawInstance(clipped, i, 0, clip);
      }
      for (let cy = 0; cy < 16; cy++) {
        for (let cx = 0; cx < 30; cx++) {
          const inside = cx >= clip.x0 && cx < clip.x1 && cy >= clip.y0 && cy < clip.y1;
          expect(at(clipped, cx, cy), `${x},${y} at ${cx},${cy}`).toBe(inside ? at(full, cx, cy) : '.');
        }
      }
    }
  });

  it('facing -1 draws the mirrored art with the anchor cell staying put', () => {
    const g = grid();
    const i = hero();
    i.facing = -1;
    drawInstance(g, i, 0, ALL);
    // Mirrored anchor is column 2, so the top-left is (8,8); `/`↔`\` and `<`↔`>` are swapped.
    expect(rows(g, 8, 8, 12, 11)).toEqual(['..o.', '.<|\\', './.\\']);
    expect(at(g, 10, 10)).toBe('.');
    expect(at(g, 9, 10)).toBe('/');
    expect(fgAt(g, 10, 8)).toBe(EYE);
  });
});

describe('animation through instances', () => {
  it('a missing model action shows idle, and a swapped-in fallback model draws its block', () => {
    const g = grid();
    const i = hero();
    expect(play(i.anim, i.model, 'cast')).toBe(true); // HERO has no `cast`
    drawInstance(g, i, 0, ALL);
    expect(rows(g, 9, 8, 13, 11)).toEqual(['.o..', '/|>.', '/.\\.']);
    steps(i, 3);
    expect(i.anim.action).toBe('idle');

    play(i.anim, i.model, 'attack');
    steps(i, 7);
    setModel(i, fallbackModel('gone'));
    const g2 = grid();
    drawInstance(g2, i, 0, ALL);
    // The fallback is 6×4 with the anchor at (3,3): top-left (7,7).
    expect(rows(g2, 7, 7, 13, 11)).toEqual(['??????', '??????', '??????', '??????']);
    steps(i, 1);
    expect(i.anim.action).toBe('idle');
  });

  it('draws with an empty palette using the default colour', () => {
    const g = grid();
    const i = createInstance(HERO, new Uint32Array(0));
    i.x = 10;
    i.y = 10;
    drawInstance(g, i, 0, ALL);
    expect(at(g, 9, 9)).toBe('/');
  });

  it('frame events reach the callback with the instance, attachments included', () => {
    const i = hero();
    const sword = createInstance(GLINT_SWORD, pal(GLINT_SWORD));
    expect(attach(i, 'hand', sword)).toBe(true);
    play(i.anim, i.model, 'attack');
    const seen: string[] = [];
    const on = (who: SpriteInstance, name: string): void => {
      seen.push(`${who === i ? 'hero' : who === sword ? 'sword' : '?'}:${name}`);
    };
    steps(i, 8, on);
    // Both fire on tick 7; the base steps before its attachments.
    expect(seen).toEqual(['hero:hit', 'sword:glint']);
  });
});

describe('attachments', () => {
  it('follows the per-frame hand point through attack, and mirrors with the base', () => {
    const i = hero();
    const sword = createInstance(SWORD, pal(SWORD));
    attach(i, 'hand', sword);
    const g = grid();
    drawInstance(g, i, 0, ALL); // idle: model-level hand (3,1) → (12,9)
    expect([at(g, 12, 8), at(g, 12, 9)]).toEqual(['!', '+']);
    expect(fgAt(g, 12, 8)).toBe(STEEL);

    play(i.anim, i.model, 'attack');
    steps(i, 1); // frame 0: hand (3,0) → (12,8)
    const g0 = grid();
    drawInstance(g0, i, 0, ALL);
    expect([at(g0, 12, 7), at(g0, 12, 8), at(g0, 12, 9), at(g0, 11, 9)]).toEqual(['!', '+', '.', '=']);

    steps(i, 6); // frame 1: hand (3,2) → (12,10)
    const g1 = grid();
    drawInstance(g1, i, 0, ALL);
    expect([at(g1, 12, 8), at(g1, 12, 9), at(g1, 12, 10)]).toEqual(['.', '!', '+']);

    i.facing = -1; // mirrored: top-left (8,8), hand column 0 → (8,10)
    const g2 = grid();
    drawInstance(g2, i, 0, ALL);
    expect([at(g2, 8, 9), at(g2, 8, 10)]).toEqual(['!', '+']);
    expect(at(g2, 12, 10)).toBe('.');
  });

  it('a behind attachment is overdrawn by the base, a front one is not', () => {
    const back = hero();
    attach(back, 'head', createInstance(SWORD, pal(SWORD)), true);
    const g = grid();
    drawInstance(g, back, 0, ALL);
    expect([at(g, 10, 7), at(g, 10, 8)]).toEqual(['!', 'o']);

    const front = hero();
    attach(front, 'head', createInstance(SWORD, pal(SWORD)));
    const g2 = grid();
    drawInstance(g2, front, 0, ALL);
    expect([at(g2, 10, 7), at(g2, 10, 8)]).toEqual(['!', '+']);
  });

  it('a missing point is not drawn; invisible attachments are skipped; detach removes', () => {
    const i = hero();
    const sword = createInstance(SWORD, pal(SWORD));
    expect(attach(i, 'tail', sword)).toBe(true);
    const g = grid();
    drawInstance(g, i, 0, ALL);
    expect(rows(g, 0, 0, 30, 16).join('').replace(/\./g, '')).toBe('o/|>/\\');

    const j = hero();
    const s2 = createInstance(SWORD, pal(SWORD));
    attach(j, 'hand', s2);
    s2.visible = false;
    const g2 = grid();
    drawInstance(g2, j, 0, ALL);
    expect(at(g2, 12, 9)).toBe('.');
    expect(detach(j, s2)).toBe(true);
    expect(detach(j, s2)).toBe(false);
    expect(j.attachmentCount).toBe(0);
  });

  it('refuses self-attachment and more than the slot limit', () => {
    const i = hero();
    expect(attach(i, 'hand', i)).toBe(false);
    for (let k = 0; k < SPRITE_INSTANCE_LIMITS.maxAttachments; k++) expect(attach(i, 'hand', createInstance(SWORD, pal(SWORD)))).toBe(true);
    expect(attach(i, 'hand', createInstance(SWORD, pal(SWORD)))).toBe(false);
  });

  it("the base's effects also apply to its attachments", () => {
    const i = hero();
    attach(i, 'hand', createInstance(SWORD, pal(SWORD)));
    addEffect(i, BUILTIN_EFFECTS['flash']!, 0xffffff);
    const g = grid();
    drawInstance(g, i, 0, ALL);
    expect(fgAt(g, 12, 8)).toBe(0xffffff);
    expect(fgAt(g, 9, 9)).toBe(0xffffff);
  });
});

describe('effects', () => {
  it('flash changes the colour for its duration, then expires', () => {
    const flash = BUILTIN_EFFECTS['flash']!;
    const i = hero();
    addEffect(i, flash, 0xffffff);
    for (let k = 0; k <= flash.ticks; k++) {
      const g = grid();
      drawInstance(g, i, 0, ALL);
      expect(fgAt(g, 9, 9), `after ${k} steps`).toBe(0xffffff);
      steps(i, 1);
    }
    expect(i.effectCount).toBe(0);
    const g = grid();
    drawInstance(g, i, 0, ALL);
    expect(fgAt(g, 9, 9)).toBe(BODY);
  });

  it('dissolve hides cells deterministically, reaching fully hidden on its last tick', () => {
    const dissolve = BUILTIN_EFFECTS['dissolve']!;
    const visible = (i: SpriteInstance): string => {
      const g = grid();
      drawInstance(g, i, 0, ALL);
      return rows(g, 9, 8, 13, 11).join('');
    };
    const count = (s: string): number => s.replace(/\./g, '').length;
    const a = hero();
    const b = hero();
    addEffect(a, dissolve, 7);
    addEffect(b, dissolve, 7);
    let last = count(visible(a));
    expect(last).toBe(6);
    let partial = false;
    for (let k = 1; k <= dissolve.ticks; k++) {
      steps(a, 1);
      steps(b, 1);
      const v = visible(a);
      expect(v).toBe(visible(b));
      expect(count(v)).toBeLessThanOrEqual(last);
      if (count(v) > 0 && count(v) < 6) partial = true;
      last = count(v);
    }
    expect(last).toBe(0);
    expect(partial).toBe(true);
  });

  it('re-adding an active effect restarts it; a full stack drops the oldest; removeEffect removes', () => {
    const i = hero();
    const flash = BUILTIN_EFFECTS['flash']!;
    addEffect(i, flash, 0xffffff);
    steps(i, 2);
    addEffect(i, flash, 0xff0000);
    expect(i.effectCount).toBe(1);
    expect(i.effects[0]!.elapsed).toBe(0);
    expect(i.effects[0]!.param).toBe(0xff0000);

    const defs: SpriteEffectDef[] = [];
    for (let k = 0; k < SPRITE_INSTANCE_LIMITS.maxEffects; k++) defs.push({ ticks: 5, apply: (_c, fg) => fg });
    for (const d of defs) addEffect(i, d, 0);
    expect(i.effectCount).toBe(SPRITE_INSTANCE_LIMITS.maxEffects);
    expect(i.effects.slice(0, i.effectCount).map((e) => e.def)).toEqual(defs);
    expect(removeEffect(i, defs[1]!)).toBe(true);
    expect(removeEffect(i, defs[1]!)).toBe(false);
    expect(i.effects.slice(0, i.effectCount).map((e) => e.def)).toEqual([defs[0], defs[2], defs[3]]);
  });

  it("passes each cell's role index to apply", () => {
    const i = hero();
    const seen = new Map<number, number>();
    const probe: SpriteEffectDef = { ticks: 0, apply: (_c, fg, cell, _t, _p, role) => (seen.set(cell, role), fg) };
    addEffect(i, probe, 0);
    drawInstance(grid(), i, 0, ALL);
    // idle frame: row 0 " o" is the eye role (1), rows 1-2 the body role (0).
    expect(seen.get(1)).toBe(1);
    expect(seen.get(4)).toBe(0);
    expect(seen.get(8)).toBe(0);
  });

  it('recolor overrides the colour of one role only, by index, and lasts until removed', () => {
    const recolor = BUILTIN_EFFECTS['recolor']!;
    const i = hero();
    addEffect(i, recolor, recolorParam(1, 0xabcdef));
    steps(i, 100);
    const g = grid();
    drawInstance(g, i, 0, ALL);
    expect(fgAt(g, 10, 8)).toBe(0xabcdef);
    expect(fgAt(g, 9, 9)).toBe(BODY);
    expect(recolor.apply(65, 0x111111, 0, 0, recolorParam(0, 0x222222), 0)).toBe(0x222222);
    expect(recolor.apply(65, 0x111111, 0, 0, recolorParam(0, 0x222222), 3)).toBe(0x111111);
    expect(recolor.ticks).toBe(0);
  });

  it('a zero-tick effect lasts until removed', () => {
    const i = hero();
    addEffect(i, BUILTIN_EFFECTS['silhouette']!, 0x202020);
    steps(i, 500);
    expect(i.effectCount).toBe(1);
  });

  it('runs effects in order: a later effect sees the earlier one’s colour', () => {
    const i = hero();
    addEffect(i, BUILTIN_EFFECTS['flash']!, 0xff0000);
    addEffect(i, BUILTIN_EFFECTS['tint']!, 0x0000ff);
    const g = grid();
    drawInstance(g, i, 0, ALL);
    expect(fgAt(g, 9, 9)).toBe(BUILTIN_EFFECTS['tint']!.apply(47, 0xff0000, 0, 0, 0x0000ff, 0));
  });

  it('built-ins: tint mixes toward param, fade reaches param, silhouette is a flat block, scramble settles', () => {
    const { tint, fade, silhouette, scramble } = BUILTIN_EFFECTS as Record<string, SpriteEffectDef>;
    const mixed = tint!.apply(65, 0x000000, 0, 0, 0xff8040, 0);
    expect(mixed).not.toBe(0);
    expect(mixed).not.toBe(0xff8040);
    expect(fade!.apply(65, 0xffffff, 3, 0, 0x000000, 0)).toBe(0xffffff);
    expect(fade!.apply(65, 0xffffff, 3, 1, 0x000000, 0)).toBe(0x000000);
    expect(fade!.apply(65, 0xffffff, 3, 0.5, 0x000000, 0)).toBe(0x808080);
    expect(silhouette!.apply(65, 0x123456, 0, 0, 0x202020, 0)).toBe(0x202020);
    expect(silhouette!.glyph!(65, 0, 0, 0)).toBe(SILHOUETTE_GLYPH);
    expect(scramble!.apply(65, 0x123456, 0, 0.5, 0, 0)).toBe(0x123456);
    let changedAtStart = 0;
    for (let c = 0; c < 64; c++) {
      if (scramble!.glyph!(65, c, 0, 9) !== 65) changedAtStart++;
      expect(scramble!.glyph!(65, c, 1, 9)).toBe(65);
      expect(scramble!.glyph!(65, c, 0.3, 9)).toBe(scramble!.glyph!(65, c, 0.3, 9));
    }
    expect(changedAtStart).toBeGreaterThan(32);
  });

  it('a glyph effect changes the drawn character', () => {
    const i = hero();
    addEffect(i, BUILTIN_EFFECTS['silhouette']!, 0x202020);
    const g = grid();
    drawInstance(g, i, 0, ALL);
    expect(at(g, 9, 9)).toBe(String.fromCodePoint(SILHOUETTE_GLYPH));
    expect(fgAt(g, 9, 9)).toBe(0x202020);
    expect(at(g, 9, 8)).toBe('.');
  });
});

describe('tweens on instances', () => {
  it('sums the slots; the direction defaults to facing at start and is kept when facing changes', () => {
    const i = hero();
    i.facing = -1;
    tween(i, TWEEN_SLOT.motion, DEFAULT_TWEENS['lunge']!);
    i.facing = 1;
    tween(i, TWEEN_SLOT.bob, DEFAULT_TWEENS['bob']!);
    steps(i, 4);
    expect(i.dx).toBe(-2);
    expect(i.dy).toBeLessThan(0);
    tween(i, TWEEN_SLOT.shake, DEFAULT_TWEENS['knockback']!, 1);
    steps(i, 1);
    expect(i.tweens[TWEEN_SLOT.shake]!.dir).toBe(1);
  });
});

describe('SpritePool', () => {
  it('reuses released instances, reset to a fresh state', () => {
    const pool = new SpritePool(2, () => {});
    const a = pool.acquire(HERO, pal(HERO))!;
    a.x = 5;
    a.facing = -1;
    a.layer = 3;
    a.visible = false;
    play(a.anim, a.model, 'attack');
    tween(a, TWEEN_SLOT.motion, DEFAULT_TWEENS['lunge']!);
    steps(a, 2);
    addEffect(a, BUILTIN_EFFECTS['flash']!, 0xffffff);
    attach(a, 'hand', createInstance(SWORD, pal(SWORD)));
    expect(pool.live).toBe(1);
    pool.release(a);
    pool.release(a);
    expect(pool.live).toBe(0);
    const palette = pal(SWORD);
    const b = pool.acquire(SWORD, palette)!;
    expect(b).toBe(a);
    expect(b.model).toBe(SWORD);
    expect(b.palette).toBe(palette);
    expect([b.x, b.y, b.dx, b.dy, b.facing, b.layer, b.visible]).toEqual([0, 0, 0, 0, 1, 0, true]);
    expect(b.anim).toEqual({ action: 'idle', frame: 0, ticksInFrame: -1, speed: 1, queued: null, fallback: 'idle', done: false });
    expect(b.tweens.every((t) => t.preset === null && t.t === 0)).toBe(true);
    expect([b.attachmentCount, b.effectCount]).toEqual([0, 0]);
    expect(pool.live).toBe(1);
  });

  it('releasing a base releases its pooled attachments too', () => {
    const pool = new SpritePool(4, () => {});
    const base = pool.acquire(HERO, pal(HERO))!;
    attach(base, 'hand', pool.acquire(SWORD, pal(SWORD))!);
    attach(base, 'head', createInstance(SWORD, pal(SWORD)));
    expect(pool.live).toBe(2);
    pool.release(base);
    expect(pool.live).toBe(0);
  });

  it('grows past capacity by POOL_GROWTH_FACTOR, warning once', () => {
    const warn = vi.fn();
    const pool = new SpritePool(2, warn);
    const got = new Set<SpriteInstance>();
    for (let k = 0; k < 9; k++) got.add(pool.acquire(HERO, pal(HERO))!);
    expect(got.size).toBe(9);
    expect(pool.live).toBe(9);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(pool.capacity).toBe(2 * POOL_GROWTH_FACTOR ** 3);
  });

  it('stops growing at its maximum: further acquires return null with one warning', () => {
    const warn = vi.fn();
    const pool = new SpritePool(2, warn, 5);
    const got: (SpriteInstance | null)[] = [];
    for (let k = 0; k < 8; k++) got.push(pool.acquire(HERO, pal(HERO)));
    expect(got.slice(0, 5).every((i) => i !== null)).toBe(true);
    expect(got.slice(5)).toEqual([null, null, null]);
    expect(pool.capacity).toBe(5);
    expect(pool.live).toBe(5);
    expect(warn).toHaveBeenCalledTimes(2); // one for growing, one for the first drop
    pool.release(got[0]!);
    expect(pool.acquire(HERO, pal(HERO))).toBe(got[0]);
  });

  it('the default maximum is POOL_MAX_CAPACITY, raised to the initial capacity when that is larger', () => {
    expect(new SpritePool(POOL_MAX_CAPACITY + 3, () => {}).capacity).toBe(POOL_MAX_CAPACITY + 3);
    const pool = new SpritePool(POOL_MAX_CAPACITY, () => {});
    for (let k = 0; k < POOL_MAX_CAPACITY; k++) pool.acquire(SWORD, pal(SWORD));
    expect(pool.acquire(SWORD, pal(SWORD))).toBeNull();
  });

  it('has() tells live instances of this pool', () => {
    const pool = new SpritePool(2, () => {});
    const a = pool.acquire(HERO, pal(HERO))!;
    expect(pool.has(a)).toBe(true);
    expect(pool.has(createInstance(HERO, pal(HERO)))).toBe(false);
    pool.release(a);
    expect(pool.has(a)).toBe(false);
  });

  it('releasing an attached instance detaches it, so its base never draws or releases it after reuse', () => {
    const pool = new SpritePool(4, () => {});
    const base = pool.acquire(HERO, pal(HERO))!;
    base.x = 10;
    base.y = 10;
    const sword = pool.acquire(SWORD, pal(SWORD))!;
    attach(base, 'hand', sword);
    expect(sword.parent).toBe(base);
    pool.release(sword);
    expect(base.attachmentCount).toBe(0);
    expect(sword.parent).toBeNull();
    // The pool hands the same object out for something else.
    const other = pool.acquire(SWORD, pal(SWORD))!;
    expect(other).toBe(sword);
    other.x = 20;
    other.y = 5;
    const g = grid();
    drawInstance(g, base, 0, ALL);
    expect(at(g, 12, 9)).toBe(FILL_CH); // the hand point stays empty
    pool.release(base);
    expect(pool.has(other)).toBe(true);
  });

  it('attach sets the parent, detach clears it, and attaching elsewhere moves the child', () => {
    const a = hero();
    const b = hero();
    const s = createInstance(SWORD, pal(SWORD));
    expect(s.parent).toBeNull();
    attach(a, 'hand', s);
    expect(s.parent).toBe(a);
    attach(b, 'hand', s);
    expect(s.parent).toBe(b);
    expect(a.attachmentCount).toBe(0);
    expect(b.attachmentCount).toBe(1);
    detach(b, s);
    expect(s.parent).toBeNull();
    attach(a, 'hand', s);
    expect(detach(b, s)).toBe(false);
    expect(s.parent).toBe(a);
  });

  it('releasing a base clears the parent of attachments it does not own', () => {
    const pool = new SpritePool(2, () => {});
    const base = pool.acquire(HERO, pal(HERO))!;
    const foreign = createInstance(SWORD, pal(SWORD));
    attach(base, 'hand', foreign);
    pool.release(base);
    expect(foreign.parent).toBeNull();
  });

  it('caches the mirrored model per model', () => {
    const pool = new SpritePool(2, () => {});
    const a = pool.acquire(HERO, pal(HERO))!;
    const b = pool.acquire(HERO, pal(HERO))!;
    expect(a.left).toBe(b.left);
    expect(a.left).not.toBe(HERO);
  });
});
