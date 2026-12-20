import { describe, expect, it } from 'vitest';
import { GridBuffer } from '../../../src/engine/grid';
import { Rng } from '../../../src/engine/rng';
import {
  DEFAULT_EMITTER,
  EMITTER_LIMITS,
  EmitterDefSchema,
  FLOAT_TEXT_CAPACITY,
  FLOAT_TEXT_MAX_LEN,
  ParticleSystem,
  type EmitterDef,
} from '../../../src/engine/sprites/particles';
import type { ClipRect } from '../../../src/engine/sprites/draw';

const CLIP: ClipRect = { x0: 0, y0: 0, x1: 80, y1: 30 };
const WHITE = 0xffffff;

function def(over: Record<string, unknown> = {}): EmitterDef {
  return EmitterDefSchema.parse({ glyphs: '*', colors: ['#ff0000'], ...over });
}

function cellsWith(g: GridBuffer, code: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < g.glyph.length; i++) if (g.glyph[i] === code) out.push(i);
  return out;
}

describe('EmitterDefSchema', () => {
  it('fills defaults from named constants', () => {
    const d = EmitterDefSchema.parse({});
    expect(d.gravity).toBe(DEFAULT_EMITTER.gravity);
    expect(d.life).toEqual([...DEFAULT_EMITTER.life]);
  });
  it('bounds what mod data can ask for: count, speed, life and ramp lengths (named limits)', () => {
    const L = EMITTER_LIMITS;
    expect(EmitterDefSchema.safeParse({ count: [1, L.maxCount] }).success).toBe(true);
    expect(EmitterDefSchema.safeParse({ count: [1, L.maxCount + 1] }).success).toBe(false);
    expect(EmitterDefSchema.safeParse({ count: [1, 1e12] }).success).toBe(false);
    expect(EmitterDefSchema.safeParse({ speed: [0, L.maxSpeed] }).success).toBe(true);
    expect(EmitterDefSchema.safeParse({ speed: [0, L.maxSpeed + 0.5] }).success).toBe(false);
    expect(EmitterDefSchema.safeParse({ life: [1, L.maxLife] }).success).toBe(true);
    expect(EmitterDefSchema.safeParse({ life: [1, L.maxLife + 1] }).success).toBe(false);
    expect(EmitterDefSchema.safeParse({ gravity: L.maxGravity + 1 }).success).toBe(false);
    expect(EmitterDefSchema.safeParse({ gravity: -L.maxGravity - 1 }).success).toBe(false);
    expect(EmitterDefSchema.safeParse({ glyphs: '*'.repeat(L.maxRamp) }).success).toBe(true);
    expect(EmitterDefSchema.safeParse({ glyphs: '*'.repeat(L.maxRamp + 1) }).success).toBe(false);
    expect(EmitterDefSchema.safeParse({ colors: Array(L.maxRamp + 1).fill('#ffffff') }).success).toBe(false);
  });

  it('particle glyphs follow the character rules of sprite art (no blanks, control or invalid characters)', () => {
    expect(EmitterDefSchema.safeParse({ glyphs: '*.·✦' }).success).toBe(true);
    for (const bad of ['a\tb', 'a\u0007', '\u0085', 'x\ud800', '\ufeff', ' ', 'a\u00a0', '\uffff'])
      expect(EmitterDefSchema.safeParse({ glyphs: bad }).success, JSON.stringify(bad)).toBe(false);
  });

  it('rejects bad colours and inverted ranges', () => {
    expect(EmitterDefSchema.safeParse({ colors: ['red'] }).success).toBe(false);
    expect(EmitterDefSchema.safeParse({ count: [5, 2] }).success).toBe(false);
    expect(EmitterDefSchema.safeParse({ life: [0, 3] }).success).toBe(false);
    expect(EmitterDefSchema.safeParse({ glyphs: '' }).success).toBe(false);
  });
});

describe('ParticleSystem', () => {
  it('emits a count within the range', () => {
    const d = def({ count: [3, 6] });
    const seen = new Set<number>();
    for (let s = 0; s < 60; s++) {
      const ps = new ParticleSystem(32);
      ps.emit(d, 10, 10, new Rng(s));
      expect(ps.live).toBeGreaterThanOrEqual(3);
      expect(ps.live).toBeLessThanOrEqual(6);
      seen.add(ps.live);
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it('gravity bends the trajectory downward', () => {
    const flat = def({ count: [1, 1], speed: [1, 1], angle: [0, 0], gravity: 0, life: [20, 20] });
    const heavy = def({ count: [1, 1], speed: [1, 1], angle: [0, 0], gravity: 0.1, life: [20, 20] });
    const rowAfter = (d: EmitterDef): number => {
      const ps = new ParticleSystem(4);
      ps.emit(d, 5, 5, new Rng(1));
      for (let i = 0; i < 10; i++) ps.step();
      const g = new GridBuffer(80, 30);
      ps.draw(g, 0, CLIP);
      const idx = cellsWith(g, 42);
      expect(idx).toHaveLength(1);
      return Math.floor(idx[0]! / 80);
    };
    expect(rowAfter(flat)).toBe(5);
    expect(rowAfter(heavy)).toBeGreaterThan(5);
  });

  it('angle 90 moves up the screen', () => {
    const d = def({ count: [1, 1], speed: [1, 1], angle: [90, 90], life: [10, 10] });
    const ps = new ParticleSystem(2);
    ps.emit(d, 10, 10, new Rng(1));
    for (let i = 0; i < 3; i++) ps.step();
    const g = new GridBuffer(80, 30);
    ps.draw(g, 0, CLIP);
    expect(Math.floor(cellsWith(g, 42)[0]! / 80)).toBe(7);
  });

  it('expires after its life', () => {
    const ps = new ParticleSystem(8);
    ps.emit(def({ count: [4, 4], life: [3, 3] }), 10, 10, new Rng(1));
    ps.step();
    ps.step();
    expect(ps.live).toBe(4);
    ps.step();
    expect(ps.live).toBe(0);
  });

  it('replaces the oldest when full and never throws', () => {
    const ps = new ParticleSystem(3);
    const g = new GridBuffer(80, 30);
    const at = (x: number, glyph: string): void =>
      ps.emit(def({ glyphs: glyph, count: [1, 1], speed: [0, 0], life: [50, 50] }), x, 5, new Rng(1));
    at(1, 'a');
    at(2, 'b');
    at(3, 'c');
    at(4, 'd');
    expect(ps.live).toBe(3);
    ps.draw(g, 0, CLIP);
    expect(cellsWith(g, 97)).toHaveLength(0);
    expect(cellsWith(g, 100)).toHaveLength(1);
    expect(cellsWith(g, 98)).toHaveLength(1);
  });

  it('is deterministic for a seed', () => {
    const d = def({ count: [5, 9], speed: [0.2, 1], angle: [0, 360], gravity: 0.05, life: [5, 15], glyphs: '.:*' });
    const run = (seed: number): string => {
      const ps = new ParticleSystem(32);
      const g = new GridBuffer(80, 30);
      const rng = new Rng(seed);
      ps.emit(d, 40, 15, rng);
      for (let i = 0; i < 6; i++) ps.step();
      ps.draw(g, 0, CLIP);
      return Array.from(g.glyph).join(',') + '|' + Array.from(g.fg).join(',');
    };
    expect(run(7)).toBe(run(7));
    expect(run(7)).not.toBe(run(8));
  });

  it('applies the camera offset and the clip', () => {
    const d = def({ count: [1, 1], speed: [0, 0], life: [9, 9] });
    const ps = new ParticleSystem(2);
    ps.emit(d, 30, 5, new Rng(1));
    const g = new GridBuffer(80, 30);
    ps.draw(g, 20, CLIP);
    expect(cellsWith(g, 42)).toEqual([5 * 80 + 10]);
    const g2 = new GridBuffer(80, 30);
    ps.draw(g2, 20, { x0: 0, y0: 0, x1: 10, y1: 30 });
    expect(cellsWith(g2, 42)).toHaveLength(0);
  });

  it('walks the colour ramp over the life', () => {
    const d = def({ colors: ['#ff0000', '#00ff00'], count: [1, 1], speed: [0, 0], life: [4, 4] });
    const ps = new ParticleSystem(2);
    ps.emit(d, 3, 3, new Rng(1));
    const g = new GridBuffer(80, 30);
    ps.draw(g, 0, CLIP);
    expect(g.fg[3 * 80 + 3]).toBe(0xff0000);
    ps.step();
    ps.step();
    ps.step();
    ps.draw(g, 0, CLIP);
    expect(g.fg[3 * 80 + 3]).toBe(0x00ff00);
  });

  it('floating text rises, fades and expires', () => {
    const ps = new ParticleSystem(4);
    ps.text('-12', 10, 10, WHITE, 8);
    expect(ps.live).toBe(1);
    const g = new GridBuffer(80, 30);
    ps.draw(g, 0, CLIP);
    expect(g.glyph[10 * 80 + 10]).toBe(45);
    expect(g.glyph[10 * 80 + 11]).toBe(49);
    expect(g.glyph[10 * 80 + 12]).toBe(50);
    expect(g.fg[10 * 80 + 10]).toBe(WHITE);
    for (let i = 0; i < 6; i++) ps.step();
    const g2 = new GridBuffer(80, 30);
    ps.draw(g2, 0, CLIP);
    const idx = cellsWith(g2, 45);
    expect(idx).toHaveLength(1);
    expect(Math.floor(idx[0]! / 80)).toBeLessThan(10);
    expect(g2.fg[idx[0]!]).not.toBe(WHITE);
    ps.step();
    ps.step();
    expect(ps.live).toBe(0);
  });

  it('truncates over-long text and recycles the oldest text slot', () => {
    const ps = new ParticleSystem(2);
    ps.text('x'.repeat(FLOAT_TEXT_MAX_LEN + 10), 0, 5, WHITE, 5);
    const g = new GridBuffer(80, 30);
    ps.draw(g, 0, CLIP);
    expect(cellsWith(g, 120)).toHaveLength(FLOAT_TEXT_MAX_LEN);
    for (let i = 0; i < 200; i++) ps.text('1', i % 70, 8, WHITE, 5);
    expect(ps.live).toBe(FLOAT_TEXT_CAPACITY);
  });

  it('clear empties the system', () => {
    const ps = new ParticleSystem(4);
    ps.emit(def(), 1, 1, new Rng(1));
    ps.text('a', 1, 1, WHITE, 5);
    ps.clear();
    expect(ps.live).toBe(0);
  });

  it('step and draw do not allocate', () => {
    const d = def({ count: [10, 10], life: [30, 30] });
    const ps = new ParticleSystem(64);
    ps.emit(d, 20, 10, new Rng(3));
    ps.text('-99', 20, 10, WHITE, 30);
    const g = new GridBuffer(80, 30);
    for (let i = 0; i < 2000; i++) { ps.step(); ps.draw(g, 0, CLIP); }
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 20000; i++) {
      if (i % 25 === 0) { ps.emit(d, 20, 10, new Rng(3)); }
      ps.step();
      ps.draw(g, 0, CLIP);
    }
    // Allocations from the test's own Rng/emit calls are tiny; a per-step allocation would be megabytes.
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(4_000_000);
  });
});
