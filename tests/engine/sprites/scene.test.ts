import { describe, expect, it, vi } from 'vitest';
import { GridBuffer } from '../../../src/engine/grid';
import { Rng } from '../../../src/engine/rng';
import {
  BUILTIN_EFFECTS,
  CAMERA_LEAD,
  CULL_MARGIN,
  DEFAULT_TWEENS,
  EmitterDefSchema,
  SpriteScene,
  TWEEN_SLOT,
  addEffect,
  attach,
  createInstance,
  parseSprite,
  play,
  removeEffect,
  tween,
  type Backdrop,
  type ClipRect,
  type SpriteInstance,
  type SpriteModel,
} from '../../../src/engine/sprites';

const HZ = 60;
const FILL = 46; // '.'

function parse(text: string): SpriteModel {
  const { model, problems } = parseSprite(text, 't.sprite');
  expect(problems).toEqual([]);
  return model!;
}

/** A solid w×h block of `ch`, anchored at its bottom-left cell. */
function block(name: string, ch: string, w = 1, h = 1): SpriteModel {
  const lines = [`sprite ${name}`, `size ${w} ${h}`, `anchor 0 ${h - 1}`, 'palette p', '  a body #aabbcc', 'action idle', '--- art'];
  for (let r = 0; r < h; r++) lines.push(ch.repeat(w));
  return parse(lines.join('\n'));
}

/** 3×1 base with a `hand` point on its right end; its idle frame 1 fires `step`. */
const BASE = parse(
  ['sprite base', 'size 3 1', 'anchor 0 0', 'attach hand 2 0', 'palette p', '  a body #aabbcc', 'action idle fps 10 loop', '--- art', 'BBB', '--- art', 'BBB', 'event step'].join('\n'),
);
const KNIFE = block('knife', 'k');
/** Fires `hit` on frame 1 of attack. */
const STRIKER = parse(
  ['sprite striker', 'size 1 1', 'anchor 0 0', 'palette p', '  a body #aabbcc', 'action idle', '--- art', 's', 'action attack fps 60', '--- art', 's', '--- art', 's', 'event hit'].join('\n'),
);

const pal = (m: SpriteModel): Uint32Array => m.palettes[0]!.colors.slice();
const noEvent = (): void => {};

function grid(cols = 40, rows = 12): GridBuffer {
  const g = new GridBuffer(cols, rows);
  g.clear(FILL);
  return g;
}

const at = (g: GridBuffer, x: number, y: number): string => String.fromCodePoint(g.glyph[y * g.cols + x]!);

function row(g: GridBuffer, y: number): string {
  let s = '';
  for (let x = 0; x < g.cols; x++) s += at(g, x, y);
  return s;
}

function scene(instances = 8, particles = 16, warn: (m: string) => void = () => {}): SpriteScene {
  const s = new SpriteScene({ instances, particles, tickHz: HZ, warn });
  s.clip = { x0: 0, y0: 0, x1: 40, y1: 12 };
  return s;
}

function place(s: SpriteScene, m: SpriteModel, x: number, y: number, layer = 0): SpriteInstance {
  const i = s.add(m, pal(m));
  i.x = x;
  i.y = y;
  i.layer = layer;
  return i;
}

describe('SpriteScene — drawing order', () => {
  it('draws by layer, then by anchor row, equal keys in the order added', () => {
    const s = scene();
    // Tall blocks overlapping at column 5: whatever is drawn last shows.
    place(s, block('a', 'A', 1, 4), 5, 6, 1); // layer 1: above everything on layer 0
    place(s, block('b', 'B', 1, 4), 5, 8); // lower row: in front of C
    place(s, block('c', 'C', 1, 4), 5, 7);
    place(s, block('d', 'D', 1, 2), 9, 7);
    place(s, block('e', 'E', 1, 2), 9, 7); // same key as D, added later: in front of it
    const g = grid();
    s.draw(g);
    const col = [3, 4, 5, 6, 7, 8].map((y) => at(g, 5, y)).join('');
    expect(col).toBe('AAAABB');
    expect(at(g, 9, 7)).toBe('E');
  });

  it('re-sorts when a depth changes, and only then', () => {
    const s = scene();
    const a = place(s, block('a', 'A', 1, 2), 5, 5);
    const b = place(s, block('b', 'B', 1, 2), 5, 6);
    const g = grid();
    s.draw(g);
    expect(at(g, 5, 5)).toBe('B');
    const sorts = s.sortCount;
    s.draw(grid());
    s.step(new Rng(1), noEvent);
    s.draw(grid());
    expect(s.sortCount).toBe(sorts);
    a.y = 7; // now in front of b
    const g2 = grid();
    s.draw(g2);
    expect(s.sortCount).toBe(sorts + 1);
    expect(at(g2, 5, 6)).toBe('A');
    b.layer = 2;
    const g3 = grid();
    s.draw(g3);
    expect(at(g3, 5, 6)).toBe('B');
    expect(s.sortCount).toBe(sorts + 2);
  });

  it('draws the backdrop first, with the camera and clip, then sprites, then particles on top', () => {
    const s = scene();
    const calls: [number, ClipRect][] = [];
    const backdrop: Backdrop = {
      draw(g, camX, clip) {
        calls.push([camX, clip]);
        for (let x = 0; x < g.cols; x++) g.put(x, 4, 0x3d /* = */, 0);
      },
    };
    s.backdrop = backdrop;
    s.camX = 3;
    place(s, block('a', 'A'), 8, 4);
    s.particles.text('7', 9, 4, 0xffffff, 10);
    const g = grid();
    s.draw(g);
    expect(calls).toEqual([[3, s.clip]]);
    expect(row(g, 4).slice(0, 8)).toBe('=====A7=');
  });
});

describe('SpriteScene — the front of the backdrop', () => {
  /** 3×2, its middle cells see-through; and a floating text beside it. */
  const RING = parse(['sprite ring', 'size 3 2', 'anchor 0 1', 'palette p', '  a body #aabbcc', 'action idle', '--- art', 'R R', 'R R'].join('\n'));
  const CLIP: ClipRect = { x0: 2, y0: 1, x1: 30, y1: 11 };

  it('drawFront comes last and knows what is taken', () => {
    const s = scene();
    s.clip = CLIP;
    s.camX = 3;
    const g = grid();
    const seen: string[] = [];
    let taken: ((col: number, row: number) => boolean) | null = null;
    s.backdrop = {
      draw: (b) => void seen.push(`draw ${at(b, 5, 5)}${at(b, 10, 4)}`),
      drawFront(b, camX, clip, isTaken) {
        seen.push(`front ${at(b, 5, 5)}${at(b, 10, 4)}`);
        expect([camX, clip]).toEqual([3, CLIP]);
        taken = isTaken;
      },
    };
    place(s, RING, 8, 5);
    s.particles.text('7!', 13, 4, 0xffffff, 10);
    s.draw(g);
    // The sprite and the number are there by the time the front is drawn, not when the back is.
    expect(seen).toEqual(['draw ..', 'front R7']);
    const cells: string[] = [];
    for (let y = -2; y < 14; y++) for (let x = -2; x < 44; x++) if (taken!(x, y)) cells.push(`${x},${y}`);
    expect(cells).toEqual(['5,4', '7,4', '10,4', '11,4', '5,5', '7,5']);
  });

  it('knows attachments and particles as taken too, and forgets them on the next draw', () => {
    const s = scene();
    s.clip = CLIP;
    const taken: boolean[] = [];
    s.backdrop = { draw() {}, drawFront: (_g, _c, _clip, isTaken) => void taken.push(isTaken(7, 5), isTaken(20, 6)) };
    const base = place(s, BASE, 5, 5);
    attach(base, 'hand', s.add(KNIFE, pal(KNIFE)));
    const dust = EmitterDefSchema.parse({ glyphs: '*', speed: [0, 0], life: [2, 2] });
    s.particles.emit(dust, 20, 6, new Rng(1));
    s.draw(grid());
    base.visible = false;
    s.particles.clear();
    s.draw(grid());
    expect(taken).toEqual([true, true, false, false]);
  });

  it('a backdrop without it draws the same grid as before: the hook changes no cell by itself', () => {
    const picture = (backdrop: Backdrop): GridBuffer => {
      const s = scene();
      s.clip = CLIP;
      s.backdrop = backdrop;
      place(s, RING, 8, 5);
      s.particles.text('42', 13, 4, 0xffffff, 10);
      const g = grid();
      s.draw(g);
      return g;
    };
    const draw = (g: GridBuffer): void => g.text(2, 5, '=========', 0x303030);
    const without = picture({ draw });
    const withHook = picture({ draw, drawFront() {} });
    expect(row(without, 5).slice(0, 14)).toBe('..======R=R...');
    expect([...withHook.glyph]).toEqual([...without.glyph]);
    expect([...withHook.fg]).toEqual([...without.fg]);
  });

  it('a thousand draws hand over one and the same callback, on one mask; a larger viewport gets a larger one', () => {
    const s = scene();
    s.clip = CLIP;
    const callbacks = new Set<unknown>();
    let corner = false;
    s.backdrop = {
      draw() {},
      drawFront(_g, _camX, _clip, taken) {
        callbacks.add(taken);
        corner = taken(39, 11);
      },
    };
    place(s, RING, 8, 5);
    const g = grid();
    const made = vi.fn();
    const Real = Uint8Array;
    vi.stubGlobal('Uint8Array', class extends Real { constructor(n: number) { super(n); made(); } });
    try {
      for (let i = 0; i < 1000; i++) s.draw(g);
      expect(made).toHaveBeenCalledTimes(1);
      s.clip = { x0: 0, y0: 0, x1: 40, y1: 12 };
      place(s, block('z', 'Z'), 39, 11);
      s.draw(g);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(corner).toBe(true);
    expect(callbacks.size).toBe(1);
  });
});

describe('SpriteScene — camera', () => {
  it('subtracts camX from every position and clips to the viewport', () => {
    const s = scene();
    s.clip = { x0: 2, y0: 0, x1: 10, y1: 12 };
    place(s, block('w', 'W', 4, 1), 10, 3);
    s.camX = 9;
    const g = grid();
    s.draw(g);
    expect(row(g, 3).slice(0, 8)).toBe('..WWW...'); // anchor at 1, clipped at x0 = 2
  });

  it('still draws a sprite whose anchor is left of the view but whose art reaches into it', () => {
    const s = scene();
    place(s, block('w', 'W', 4, 1), -3, 3);
    const g = grid();
    s.draw(g);
    expect(row(g, 3).slice(0, 3)).toBe('W..');
    expect(CULL_MARGIN).toBeGreaterThanOrEqual(16);
  });

  it('follow keeps the target CAMERA_LEAD of the view from its left edge, within the world bounds', () => {
    const s = scene();
    s.clip = { x0: 0, y0: 0, x1: 30, y1: 12 };
    const lead = Math.floor(30 * CAMERA_LEAD);
    s.follow(100.4);
    expect(s.camX).toBe(100 - lead);
    s.worldMin = 0;
    s.worldMax = 120;
    s.follow(2);
    expect(s.camX).toBe(0);
    s.follow(119);
    expect(s.camX).toBe(90);
    s.worldMax = 20; // narrower than the view: pinned to the left edge
    s.follow(15);
    expect(s.camX).toBe(0);
  });
});

describe('SpriteScene — screen shake', () => {
  it('jitters the drawn camera within the amplitude, leaves camX alone and settles after its ticks', () => {
    const s = scene();
    s.camX = 4;
    const seen = new Set<number>();
    const backdrop: Backdrop = { draw: (_g, camX) => void seen.add(camX) };
    s.backdrop = backdrop;
    s.shake(2, 10);
    const rng = new Rng(7);
    for (let k = 0; k < 10; k++) {
      s.step(rng, noEvent);
      s.draw(grid());
      expect(s.camX).toBe(4);
    }
    for (const c of seen) expect(Math.abs(c - 4)).toBeLessThanOrEqual(2);
    expect(seen.size).toBeGreaterThan(1);
    seen.clear();
    s.step(rng, noEvent);
    s.draw(grid());
    expect([...seen]).toEqual([4]);
  });

  it('a weaker shake does not cut a stronger one short; a stronger one replaces a weaker one', () => {
    const offsets = (...shakes: [number, number][]): number[] => {
      const s = scene();
      for (const [amp, ticks] of shakes) s.shake(amp, ticks);
      const rng = new Rng(3);
      const out: number[] = [];
      for (let k = 0; k < 12; k++) {
        s.step(rng, noEvent);
        out.push(s.shakeX);
      }
      return out;
    };
    const strong = offsets([3, 10]);
    expect(strong.slice(10)).toEqual([0, 0]);
    expect(strong.some((o) => o !== 0)).toBe(true);
    expect(offsets([3, 10], [1, 2])).toEqual(strong);
    expect(offsets([1, 2], [3, 10])).toEqual(strong);
  });
});

describe('SpriteScene — lifecycle', () => {
  it('a removed instance is not drawn and goes back to the pool', () => {
    const s = scene();
    const a = place(s, block('a', 'A'), 5, 5);
    expect(s.live).toBe(1);
    s.remove(a);
    s.remove(a);
    expect(s.live).toBe(0);
    const g = grid();
    s.draw(g);
    expect(at(g, 5, 5)).toBe('.');
    expect(s.add(KNIFE, pal(KNIFE))).toBe(a);
  });

  it('attachments added through the scene are drawn and stepped only through their base', () => {
    const s = scene();
    const base = place(s, BASE, 4, 2);
    const knife = place(s, KNIFE, 30, 9);
    attach(base, 'hand', knife);
    const events: [SpriteInstance, string][] = [];
    for (let k = 0; k < 8; k++) s.step(new Rng(1), (i, n) => events.push([i, n]));
    const g = grid();
    s.draw(g);
    expect(row(g, 2).slice(4, 8)).toBe('BBk.');
    expect(at(g, 30, 9)).toBe('.');
    expect(events).toEqual([[base, 'step']]); // stepped once per tick, not twice
  });

  it('removing a base removes its attachments; removing an attachment detaches it', () => {
    const s = scene();
    const base = place(s, BASE, 4, 2);
    const k1 = place(s, KNIFE, 0, 0);
    attach(base, 'hand', k1);
    s.remove(k1);
    expect(base.attachmentCount).toBe(0);
    expect(s.live).toBe(1);
    const k2 = place(s, KNIFE, 0, 0);
    attach(base, 'hand', k2);
    expect(s.live).toBe(2);
    s.remove(base);
    expect(s.live).toBe(0);
    const g = grid();
    s.draw(g);
    expect(row(g, 2)).toBe('.'.repeat(40));
  });

  it('removeWith draws the effect to its end, then releases the instance on the next step', () => {
    const s = scene();
    const a = place(s, block('a', 'A', 2, 1), 5, 5);
    const dissolve = BUILTIN_EFFECTS['dissolve']!;
    s.removeWith(a, dissolve, 9);
    let shown = 0;
    for (let k = 0; k < dissolve.ticks + 5; k++) {
      s.step(new Rng(1), noEvent);
      const g = grid();
      s.draw(g);
      const visible = row(g, 5).includes('A');
      if (visible) shown = k;
      if (k >= dissolve.ticks) {
        expect(visible).toBe(false);
        expect(s.live).toBe(0);
      }
    }
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(dissolve.ticks);
  });

  it('removeWith a fade never pops back to full colour', () => {
    const s = scene();
    const a = place(s, block('a', 'A'), 5, 5);
    const fade = BUILTIN_EFFECTS['fade']!;
    s.removeWith(a, fade, 0x000000);
    for (let k = 0; k < fade.ticks + 3; k++) {
      s.step(new Rng(1), noEvent);
      const g = grid();
      s.draw(g);
      if (at(g, 5, 5) === 'A') expect(g.fg[5 * g.cols + 5]).not.toBe(0xaabbcc);
    }
    expect(s.live).toBe(0);
  });

  it('removeWith an untimed effect releases when the effect is removed', () => {
    const s = scene();
    const a = place(s, block('a', 'A'), 5, 5);
    const tint = BUILTIN_EFFECTS['tint']!;
    s.removeWith(a, tint, 0x000000);
    s.step(new Rng(1), noEvent);
    expect(s.live).toBe(1);
    removeEffect(a, tint);
    s.step(new Rng(1), noEvent);
    expect(s.live).toBe(0);
  });

  it('clear releases everything, empties particles and stops the shake', () => {
    const s = scene();
    const base = place(s, BASE, 4, 2);
    attach(base, 'hand', place(s, KNIFE, 0, 0));
    s.removeWith(place(s, block('a', 'A'), 9, 9), BUILTIN_EFFECTS['fade']!, 0);
    s.particles.text('hi', 1, 1, 0xffffff, 30);
    s.shake(2, 30);
    s.step(new Rng(2), noEvent);
    s.clear();
    expect(s.live).toBe(0);
    expect(s.particles.live).toBe(0);
    expect(s.shakeX).toBe(0);
    const g = grid();
    s.draw(g);
    expect(g.glyph.every((c) => c === FILL)).toBe(true);
    // Still usable afterwards.
    place(s, block('z', 'Z'), 1, 1);
    s.step(new Rng(2), noEvent);
    s.draw(g);
    expect(at(g, 1, 1)).toBe('Z');
  });

  it('drops spawns past the pool maximum with one warning; the dropped instance is never drawn', () => {
    const warn = vi.fn();
    const s = new SpriteScene({ instances: 2, particles: 4, tickHz: HZ, warn, maxInstances: 2 });
    s.clip = { x0: 0, y0: 0, x1: 40, y1: 12 };
    place(s, block('a', 'A'), 1, 1);
    place(s, block('a', 'A'), 2, 1);
    const dropped = place(s, block('x', 'X'), 3, 1);
    place(s, block('x', 'X'), 4, 1);
    expect(s.live).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1);
    s.remove(dropped);
    s.step(new Rng(1), noEvent);
    const g = grid();
    s.draw(g);
    expect(row(g, 1).slice(0, 6)).toBe('.AA...');
  });

  it('the overflow stand-in is inert: it cannot be attached either way, is never stepped or drawn', () => {
    const s = new SpriteScene({ instances: 2, particles: 4, tickHz: HZ, warn: () => {}, maxInstances: 2 });
    s.clip = { x0: 0, y0: 0, x1: 40, y1: 12 };
    const real = place(s, BASE, 1, 1);
    const real2 = place(s, STRIKER, 8, 1);
    const dropped = s.add(STRIKER, pal(STRIKER));
    const dropped2 = s.add(KNIFE, pal(KNIFE));
    expect(attach(real, 'hand', dropped)).toBe(false); // as a child
    expect(attach(dropped, 'hand', real2)).toBe(false); // as a base
    expect(dropped.parent).toBeNull();
    expect(real.attachmentCount).toBe(0);
    expect(real2.parent).toBeNull();
    dropped.visible = true;
    dropped.x = 20;
    dropped.y = 1;
    play(dropped.anim, dropped.model, 'attack');
    const events: string[] = [];
    for (let k = 0; k < 4; k++) s.step(new Rng(1), (i, n) => events.push(`${i === dropped ? 'dropped' : '?'}:${n}`));
    expect(events).toEqual([]);
    const g = grid();
    s.draw(g);
    expect(at(g, 20, 1)).toBe('.');
    s.remove(dropped2); // ignored
    expect(s.live).toBe(2);
  });
});

describe('SpriteScene — determinism of the step order', () => {
  /** Strikers at rows 9 and 2 plus a same-row pair, all attacking; returns the event sequence. */
  function run(drawBetween: boolean, wobble: boolean): string[] {
    const s = scene();
    const names = new Map<SpriteInstance, string>();
    const add = (name: string, y: number): SpriteInstance => {
      const i = place(s, STRIKER, names.size, y);
      names.set(i, name);
      play(i.anim, i.model, 'attack');
      return i;
    };
    add('a', 9);
    add('b', 2);
    const c = add('c', 5);
    add('d', 5);
    const got: string[] = [];
    const g = grid();
    for (let k = 0; k < 4; k++) {
      if (wobble && k === 0) {
        c.y = 6; // an intermediate depth that is drawn, then restored before the step
        s.draw(g);
        c.y = 5;
      }
      if (drawBetween) s.draw(g);
      s.step(new Rng(1), (i, n) => got.push(`${names.get(i)}:${n}`));
    }
    return got;
  }

  it('delivers events in the same order whether or not draw ran between steps', () => {
    const plain = run(false, false);
    expect(plain).toEqual(['b:hit', 'c:hit', 'd:hit', 'a:hit']);
    expect(run(true, false)).toEqual(plain);
  });

  it('equal depth keys stay in the order added, whatever intermediate depths were drawn', () => {
    expect(run(false, true)).toEqual(run(false, false));
  });
});

describe('SpriteScene — events', () => {
  it('passes frame events with the instance; removing during the callback is deferred to the end of the step', () => {
    const s = scene();
    const a = place(s, STRIKER, 1, 1);
    const b = place(s, STRIKER, 2, 1);
    play(a.anim, a.model, 'attack');
    play(b.anim, b.model, 'attack');
    const got: string[] = [];
    let spawned: SpriteInstance | null = null;
    const onEvent = (i: SpriteInstance, name: string): void => {
      got.push(`${i === a ? 'a' : i === b ? 'b' : '?'}:${name}`);
      if (i === a) {
        s.remove(b); // b fires no event after this one
        s.remove(a);
        spawned = s.add(KNIFE, pal(KNIFE));
      }
    };
    for (let k = 0; k < 4; k++) s.step(new Rng(1), onEvent);
    expect(got).toEqual(['a:hit']);
    expect(spawned).not.toBeNull();
    expect(spawned).not.toBe(a);
    expect(spawned).not.toBe(b);
    expect(s.live).toBe(1);
    const g = grid();
    s.draw(g);
    expect(at(g, 0, 0)).toBe('k');
    expect(row(g, 1).slice(0, 3)).toBe('...');
  });
});

describe('SpriteScene — determinism and performance', () => {
  const SPARK = EmitterDefSchema.parse({ glyphs: '*+.', count: [4, 4], life: [80, 120], speed: [0, 0.01] });

  function build(seed: number): { s: SpriteScene; rng: Rng; bases: SpriteInstance[] } {
    const s = new SpriteScene({ instances: 120, particles: 200, tickHz: HZ, warn: () => {} });
    const rng = new Rng(seed);
    const bases: SpriteInstance[] = [];
    for (let k = 0; k < 40; k++) {
      const base = s.add(BASE, pal(BASE));
      bases.push(base);
      base.x = (k * 7) % 80;
      base.y = 3 + (k % 25);
      base.layer = k % 3;
      base.facing = k % 2 === 0 ? 1 : -1;
      attach(base, 'hand', s.add(KNIFE, pal(KNIFE)));
      attach(base, 'hand', s.add(KNIFE, pal(KNIFE)), true);
      tween(base, TWEEN_SLOT.shake, DEFAULT_TWEENS['shake']!);
      if (k % 5 === 0) addEffect(base, BUILTIN_EFFECTS['scramble']!, k);
    }
    return { s, rng, bases };
  }

  function run({ s, rng, bases }: { s: SpriteScene; rng: Rng; bases: SpriteInstance[] }, g: GridBuffer, ticks: number): void {
    for (let t = 0; t < ticks; t++) {
      s.particles.emit(SPARK, (t * 3) % 80, 10, rng);
      if (t % 50 === 0) s.shake(1, 20);
      if (t % 7 === 0) {
        const i = bases[t % bases.length]!;
        i.y = 3 + ((i.y + 5) % 25); // a few depth changes, as walking sprites make
      }
      s.step(rng, noEvent);
      s.camX = t % 5;
      g.clear(FILL);
      s.draw(g);
    }
  }

  it('the same seed draws the same frames', () => {
    const a = build(11);
    const b = build(11);
    const ga = new GridBuffer();
    const gb = new GridBuffer();
    run(a, ga, 120);
    run(b, gb, 120);
    expect(ga.glyph).toEqual(gb.glyph);
    expect(ga.fg).toEqual(gb.fg);
  });

  it('40 instances with 2 attachments each and 200 particles: 600 step+draw quickly, without growing', () => {
    const scene5 = build(5);
    const s = scene5.s;
    const g = new GridBuffer();
    run(scene5, g, 60); // warm up and fill the particle pool
    expect(s.particles.live).toBeGreaterThanOrEqual(200);
    const caps = [s.capacity, s.poolCapacity, s.particles.capacity];
    const t0 = performance.now();
    run(scene5, g, 600);
    const ms = performance.now() - t0;
    expect([s.capacity, s.poolCapacity, s.particles.capacity]).toEqual(caps);
    expect(caps).toEqual([120, 120, 200]);
    expect(s.live).toBe(120);
    expect(ms).toBeLessThan(3000);
  });
});

describe('SpriteScene — robustness', () => {
  it('an attachment removed from an event callback does not make the next sibling skip its tick', () => {
    const s = scene();
    const base = place(s, BASE, 1, 1);
    const kids = [0, 1, 2].map(() => {
      const k = s.add(STRIKER, pal(STRIKER));
      attach(base, 'hand', k);
      play(k.anim, k.model, 'attack');
      return k;
    });
    const got: number[] = [];
    for (let k = 0; k < 4; k++) {
      s.step(new Rng(1), (i, n) => {
        if (n !== 'hit') return;
        got.push(kids.indexOf(i));
        if (i === kids[0]) s.remove(kids[0]!);
      });
    }
    expect(got).toEqual([0, 1, 2]);
  });

  it('a NaN row does not force a sort on every draw', () => {
    const s = scene();
    const a = place(s, block('a', 'A'), 1, 1);
    place(s, block('b', 'B'), 2, 1);
    a.y = NaN;
    s.draw(grid());
    const sorts = s.sortCount;
    for (let k = 0; k < 3; k++) s.draw(grid());
    expect(s.sortCount).toBe(sorts);
  });

  it('removeWith on an attachment whose base is not in the scene releases it at once', () => {
    const s = scene();
    const outsider = createInstance(BASE, pal(BASE));
    const child = place(s, KNIFE, 1, 1);
    attach(outsider, 'hand', child);
    s.removeWith(child, BUILTIN_EFFECTS.dissolve!, 9);
    expect(s.live).toBe(0);
    expect(outsider.attachmentCount).toBe(0);
  });
});
