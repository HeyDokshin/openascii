/**
 * The corridor around the creatures, drawn from a `backdrops` entry, in three planes. Behind: faint masonry and the
 * entry's `far` layer, which scrolls slower than the corridor. Where the fight is: a ceiling row, upright beams,
 * sparse wall marks, the floor line on the creatures' anchor row and a little ground below it. In front (`drawFront`,
 * after the creatures and particles): the entry's `near` layer, which scrolls faster and gives way to every cell they
 * drew, to a boss's footprint and to the rows the HUD writes over the scene. With `still` (reduced motion) all three
 * planes scroll as one. Each cell is picked by
 * hashing its world column and row with the delve's seed, so the walls scroll with the camera and look the same on every frame. Drawing allocates
 * nothing; `use` splits the entry's glyphs into code points once.
 */

import type { Backdrop, ClipRect, GridBuffer, SpriteInstance } from '@openascii/sdk';
import { BackdropDefSchema, type BackdropDef } from '../game/defs';
import { cellHash, createLayer } from './layers';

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

const pick = (glyphs: Int32Array, r: number): number => glyphs[Math.floor(r * glyphs.length)]!;

/** Mixed into the delve's seed for the near layer, so its motifs do not line up with the far one's. */
const NEAR_SEED = 0x5bd1e995;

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
  /** Reduced motion: the far and near layers scroll with the corridor. */
  still = false;
  /** Whether the HUD writes over scene row `row` now (blessings, a boss's bar): the near layer leaves that row alone. */
  hudRow: (row: number) => boolean = () => false;
  private seed = 0;
  private readonly far = createLayer();
  private readonly near = createLayer();
  /** The cells of `shade` on the screen, as of the last `draw` (x1, y1 exclusive; empty when there is none). */
  private readonly shadow = { x0: 0, y0: 0, x1: 0, y1: 0 };
  private readonly inShadow = (col: number, row: number): boolean => {
    const s = this.shadow;
    return col >= s.x0 && col < s.x1 && row >= s.y0 && row < s.y1;
  };
  /** What the scene says is taken, during `drawFront`, and the scene's top two rows while the HUD writes over them. */
  private taken: ((col: number, row: number) => boolean) | null = null;
  private hudCeiling = false;
  private hudBar = false;
  private readonly covered = (col: number, row: number): boolean =>
    (this.hudCeiling && row === SCENE_ROWS.top) || (this.hudBar && row === SCENE_ROWS.top + 1) || this.inShadow(col, row) || this.taken!(col, row);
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
    this.far.use(def.far, this.seed);
    this.near.use(def.near, this.seed ^ NEAR_SEED);
  }

  draw(g: GridBuffer, camX: number, clip: ClipRect): void {
    const d = this.def;
    const c = d.colors;
    const seed = this.seed;
    const y0 = Math.max(clip.y0, SCENE_ROWS.top);
    const y1 = Math.min(clip.y1, SCENE_ROWS.bottom);
    this.castShadow(camX);
    if (d.masonry.course > 0) this.masonry(g, camX, clip, y0, Math.min(y1, SCENE_ROWS.floor));
    this.far.draw(g, camX, clip, this.still, this.inShadow);
    for (let sx = clip.x0; sx < clip.x1; sx++) {
      const wx = camX + sx;
      for (let y = y0; y < y1; y++) {
        const r = cellHash(wx, y, seed, 0);
        const r2 = cellHash(wx, y, seed, 1);
        if (y === SCENE_ROWS.top) g.set(sx, y, pick(this.ceiling, r2), c.ceiling);
        else if (y < SCENE_ROWS.floor) {
          if (this.inShadow(sx, y)) continue;
          if (d.beamEvery > 0 && mod(wx, d.beamEvery) === 0) g.set(sx, y, y === SCENE_ROWS.top + 1 ? G.beamTop : G.beam, c.beam);
          else if (r < d.wallDensity) g.set(sx, y, pick(this.wallMarks, r2), c.wall);
        } else if (y === SCENE_ROWS.floor) {
          if (r < d.floorMarkDensity) g.set(sx, y, pick(this.floorMarks, r2), c.floorMark);
          else g.set(sx, y, pick(this.floor, r2), c.floor);
        } else if (r < d.groundDensity) g.set(sx, y, pick(this.groundMarks, r2), c.ground);
      }
    }
    this.overlay?.draw(g, camX, clip);
  }

  drawFront(g: GridBuffer, camX: number, clip: ClipRect, taken: (col: number, row: number) => boolean): void {
    this.taken = taken;
    this.hudCeiling = this.hudRow(SCENE_ROWS.top);
    this.hudBar = this.hudRow(SCENE_ROWS.top + 1);
    this.near.draw(g, camX, clip, this.still, this.covered);
    this.taken = null;
  }

  /** Works out the cells of `shade` on the screen. */
  private castShadow(camX: number): void {
    const cover = this.shade;
    const s = this.shadow;
    s.x0 = s.x1 = 0;
    if (cover === null || !cover.visible) return;
    const m = cover.facing < 0 ? cover.left : cover.model;
    s.x0 = Math.round(cover.x + cover.dx) - camX - m.anchor.col;
    s.x1 = s.x0 + m.w;
    s.y0 = Math.round(cover.y + cover.dy) - m.anchor.row;
    s.y1 = s.y0 + m.h;
  }

  /** The wall's bricks on rows `y0`..`y1` (exclusive): mortar lines and the joints between bricks. */
  private masonry(g: GridBuffer, camX: number, clip: ClipRect, y0: number, y1: number): void {
    for (let y = Math.max(y0, SCENE_ROWS.top + 1); y < y1; y++)
      for (let sx = clip.x0; sx < clip.x1; sx++) if (!this.inShadow(sx, y)) this.brick(g, sx, camX + sx, y, this.def.colors.masonry);
  }

  /** A mortar line, a joint between bricks, or nothing, at world column `wx` and row `y` of the wall. */
  private brick(g: GridBuffer, sx: number, wx: number, y: number, fg: number): void {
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
