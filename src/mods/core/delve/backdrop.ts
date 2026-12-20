/**
 * The corridor behind the creatures, drawn from a `backdrops` entry: a ceiling row, faint masonry or upright beams,
 * sparse wall marks, the floor line on the creatures' anchor row and a little ground below it. Each cell is picked by
 * hashing its world column and row with the delve's seed, so the walls scroll with the camera and look the same on every frame. Drawing allocates
 * nothing; `use` splits the entry's glyphs into code points once.
 */

import type { Backdrop, ClipRect, GridBuffer, SpriteInstance } from '@openascii/sdk';
import { BackdropDefSchema, type BackdropDef } from '../game/defs';

/** Screen rows of the delve's scene: `top` (the ceiling) to `bottom` (exclusive), the floor line on `floor`. */
export const SCENE_ROWS = Object.freeze({ top: 1, bottom: 23, floor: 18 });

/**
 * The highest row a floating number may reach: the rows above it hold the ceiling's blessings and a boss's life bar
 * (`hud.ts`), which a number must not cover.
 */
export const NUMBER_TOP = SCENE_ROWS.top + 2;

/** The plain backdrop: every field at its default (for a dungeon whose backdrop is not loaded). */
export const PLAIN_BACKDROP: BackdropDef = BackdropDefSchema.parse({});

const cps = (s: string): Int32Array => Int32Array.from([...s].map((ch) => ch.codePointAt(0)!));

/** A hash of (x, y, seed) in [0, 1); `salt` picks an independent second value for the same cell. */
function cellHash(x: number, y: number, seed: number, salt: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y + salt * 0x3c6ef372, 0x165667b1) ^ seed;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const pick = (glyphs: Int32Array, r: number): number => glyphs[Math.floor(r * glyphs.length)]!;

/** Box-drawing glyphs of masonry and beams. */
const G = Object.freeze({
  mortar: '─'.codePointAt(0)!,
  joint: '│'.codePointAt(0)!,
  up: '┴'.codePointAt(0)!,
  down: '┬'.codePointAt(0)!,
  cross: '┼'.codePointAt(0)!,
  beam: '║'.codePointAt(0)!,
  beamTop: '╥'.codePointAt(0)!,
});

/** Whole-number modulo that is never negative. */
const mod = (a: number, n: number): number => ((a % n) + n) % n;

/** Whether course `k` has a joint at world column `wx`: every `brick` columns, odd courses shifted by half a brick. */
const isJoint = (wx: number, k: number, brick: number): boolean => mod(wx + (mod(k, 2) === 1 ? brick >> 1 : 0), brick) === 0;

export class DungeonBackdrop implements Backdrop {
  def: BackdropDef = PLAIN_BACKDROP;
  /** Drawn over the backdrop and behind every sprite (the loot lying on the floor). */
  overlay: Backdrop | null = null;
  /**
   * A big creature (a boss) whose footprint is kept clear of wall marks and beams: a creature's blank cells are see-through,
   * so a pillar or a mark behind it would show through its body.
   */
  shade: SpriteInstance | null = null;
  private seed = 0;
  private ceiling = cps(PLAIN_BACKDROP.ceiling);
  private wallMarks = cps(PLAIN_BACKDROP.wallMarks);
  private floor = cps(PLAIN_BACKDROP.floor);
  private floorMarks = cps(PLAIN_BACKDROP.floorMarks);
  private groundMarks = cps(PLAIN_BACKDROP.groundMarks);

  /** Draws `def` from now on, its marks placed by `seed`. */
  use(def: BackdropDef, seed: number): void {
    this.def = def;
    this.seed = seed | 0;
    this.ceiling = cps(def.ceiling);
    this.wallMarks = cps(def.wallMarks);
    this.floor = cps(def.floor);
    this.floorMarks = cps(def.floorMarks);
    this.groundMarks = cps(def.groundMarks);
  }

  draw(g: GridBuffer, camX: number, clip: ClipRect): void {
    const d = this.def;
    const c = d.colors;
    const seed = this.seed;
    const y0 = Math.max(clip.y0, SCENE_ROWS.top);
    const y1 = Math.min(clip.y1, SCENE_ROWS.bottom);
    const cover = this.shade;
    let cx0 = 0;
    let cx1 = 0;
    let cy0 = 0;
    let cy1 = 0;
    if (cover !== null && cover.visible) {
      const m = cover.facing < 0 ? cover.left : cover.model;
      cx0 = Math.round(cover.x + cover.dx) - camX - m.anchor.col;
      cx1 = cx0 + m.w;
      cy0 = Math.round(cover.y + cover.dy) - m.anchor.row;
      cy1 = cy0 + m.h;
    }
    for (let sx = clip.x0; sx < clip.x1; sx++) {
      const wx = camX + sx;
      for (let y = y0; y < y1; y++) {
        const r = cellHash(wx, y, seed, 0);
        const r2 = cellHash(wx, y, seed, 1);
        if (y === SCENE_ROWS.top) g.set(sx, y, pick(this.ceiling, r2), c.ceiling);
        else if (y < SCENE_ROWS.floor) {
          if (sx >= cx0 && sx < cx1 && y >= cy0 && y < cy1) continue;
          if (d.beamEvery > 0 && mod(wx, d.beamEvery) === 0) g.set(sx, y, y === SCENE_ROWS.top + 1 ? G.beamTop : G.beam, c.beam);
          else if (r < d.wallDensity) g.set(sx, y, pick(this.wallMarks, r2), c.wall);
          else if (d.masonry.course > 0) this.masonry(g, sx, wx, y, c.masonry);
        } else if (y === SCENE_ROWS.floor) {
          if (r < d.floorMarkDensity) g.set(sx, y, pick(this.floorMarks, r2), c.floorMark);
          else g.set(sx, y, pick(this.floor, r2), c.floor);
        } else if (r < d.groundDensity) g.set(sx, y, pick(this.groundMarks, r2), c.ground);
      }
    }
    this.overlay?.draw(g, camX, clip);
  }

  /** A mortar line, a joint between bricks, or nothing, at world column `wx` and row `y` of the wall. */
  private masonry(g: GridBuffer, sx: number, wx: number, y: number, fg: number): void {
    const { course, brick } = this.def.masonry;
    const row = y - SCENE_ROWS.top - 1;
    const k = Math.floor(row / course);
    if (mod(row, course) !== course - 1) {
      if (isJoint(wx, k, brick)) g.set(sx, y, G.joint, fg);
      return;
    }
    // The last row of a course is its mortar line: joints of this course end on it, those of the next start from it.
    const above = isJoint(wx, k, brick);
    const below = y + 1 < SCENE_ROWS.floor && isJoint(wx, k + 1, brick);
    g.set(sx, y, above && below ? G.cross : above ? G.up : below ? G.down : G.mortar, fg);
  }
}
