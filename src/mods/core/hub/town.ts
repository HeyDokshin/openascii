/**
 * The hub's town as a scene: where its posts stand (`layoutPosts`, pure) and the backdrop behind them
 * (`TownBackdrop`): a night sky with a few stars, a row of houses with gabled roofs and lit windows — one behind
 * each post — and the street the hero walks. Farther off, a skyline of roofs and towers shows between the houses; in
 * front of everything a low fence and grass stand, under the street and around the posts' names (`TOWN_LAYERS`: both
 * move slower or faster than the houses as the view follows the hero). The houses are drawn once into a cell layer
 * when the posts are laid out; drawing a frame copies cells and allocates nothing.
 */

import type { Backdrop, ClipRect, GridBuffer, Id } from '@openascii/sdk';
import { createLayer } from '../delve/layers';
import { FarLayerSchema, NearLayerSchema, type Layer } from '../game/defs';
import { BACKDROP, LOOK } from '../look';

/**
 * Rows of the town on the grid: the sky's top, the roofs' tops, the post's feet, the street (the row under the posts'
 * feet), the hero's feet, the end (exclusive). A model is four rows tall by default, so the posts stand on rows 14–17
 * and the hero on 18–21: the hero never shares a row with a post it stands by.
 */
export const TOWN_ROWS = Object.freeze({ top: 6, roof: 9, posts: 17, street: 18, hero: 21, bottom: 22 });

/** Rows of the fence and grass before the street: the posts' names stand on the first (`TOWN_ROWS.bottom`). */
const FRONT_ROWS = 2;
/** Rows of the town's scene, its front included (`bottom` exclusive). */
export const TOWN_CLIP = Object.freeze({ top: TOWN_ROWS.top, bottom: TOWN_ROWS.bottom + FRONT_ROWS });

/** The town's layers: the skyline behind the houses (seen over and between their roofs), the fence and grass before the street. */
export const TOWN_LAYERS: Readonly<{ far: Layer; near: Layer }> = Object.freeze({
  far: FarLayerSchema.parse({
    glyphs: [
      ['    ▲', '   ▐█▌', '   ▐▪▌ ▗▄▖', '▗▄▄▐█▌▟███▙▖', '███▐█▌██████', '████████████'].join('\n'),
      ['', '      ▗▖', '  ▗▖ ▗██▖', '▗▟██▙▟████▙▖', '████████████', '████████████'].join('\n'),
      ['', ' ▌       ▗▖', '▟█▙ ▗▄▖ ▟██▙', '███▟███▙████', '████████████', '████████████'].join('\n'),
    ],
    density: 1,
    color: '#1a1c24',
    rows: [[TOWN_ROWS.top, TOWN_ROWS.roof + 2]],
    scroll: 0.5,
  }),
  near: NearLayerSchema.parse({
    glyphs: ['╷  ╷  ╷  ╷\n╪══╪══╪══╪', '  \\ | /\n,\\|\\|/|/,', ' | \\ /\n\\|/\\|//', '\n ,\\|/,'],
    density: 0.8,
    color: '#2c2822',
    rows: [[TOWN_ROWS.bottom, TOWN_ROWS.bottom + FRONT_ROWS - 1]],
    scroll: 1.5,
  }),
});
/** Seeds of the town's layers: the town looks the same for everyone. */
const LAYER_SEED = Object.freeze({ far: 3, near: 5 });

/** Where posts stand: the first post's column, the columns between posts, and the town's margin past the last one. */
export const TOWN_LAYOUT = Object.freeze({ first: 9, spacing: 13, margin: 7, houseHalf: 5, torchRise: 3 });

/** A post as laid out: its vendor id and the world column of its model's anchor. */
export interface PostSpot {
  id: Id;
  x: number;
}

/**
 * Columns of the posts given in their order (`x`: a column the vendor asks for; absent: `spacing` after the one before,
 * the first at `first`), and the town's width (from 0 to past the last post, at least `minWidth`).
 */
export function layoutPosts(posts: readonly { id: Id; x?: number | undefined }[], minWidth: number): { spots: PostSpot[]; width: number } {
  const spots: PostSpot[] = [];
  let next = TOWN_LAYOUT.first;
  for (const p of posts) {
    const x = p.x ?? next;
    spots.push({ id: p.id, x });
    next = x + TOWN_LAYOUT.spacing;
  }
  const last = spots.reduce((m, s) => Math.max(m, s.x), 0);
  return { spots, width: Math.max(minWidth, last + TOWN_LAYOUT.margin + 1) };
}

/** A hash of (x, y) in [0, 1). */
function hash(x: number, y: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const cp = (s: string): number => s.codePointAt(0)!;
/** Glyphs of the town. */
const G = Object.freeze({
  star: cp('·'),
  bright: cp('*'),
  roofL: cp('/'),
  roofR: cp('\\'),
  tile: cp('▒'),
  eave: cp('▔'),
  wall: cp('│'),
  window: cp('▪'),
  door: cp('▐'),
  street: cp('▁'),
  cobbles: [cp('.'), cp(','), cp('·'), cp("'")] as const,
});
/** How often a cell of the sky has a star, and a street cell a cobble mark. */
const DENSITY = Object.freeze({ stars: 0.035, bright: 0.15, cobbles: 0.12 });
/** Colours of the town: all below the creatures standing in front of it. */
const FG = Object.freeze({ star: BACKDROP.wall, roof: 0x4a2c20, tile: 0x2e211b, wall: BACKDROP.wall, window: 0x7a5228, street: BACKDROP.floor, cobble: BACKDROP.floorMark, bright: LOOK.stone });

export class TownBackdrop implements Backdrop {
  private width = 0;
  private rows = TOWN_ROWS.bottom - TOWN_ROWS.top;
  private glyph = new Int32Array(0);
  private fg = new Uint32Array(0);
  /** Reduced motion: the skyline and the fence move with the houses. */
  still = false;
  private readonly far = createLayer();
  private readonly near = createLayer();
  /** World columns of the names' row a name stands on, or beside: 1 where the fence and grass leave room for it. */
  private named = new Uint8Array(0);
  private camX = 0;
  private taken: ((col: number, row: number) => boolean) | null = null;
  private readonly covered = (col: number, row: number): boolean => (row === TOWN_ROWS.bottom && this.named[col + this.camX] === 1) || this.taken!(col, row);

  constructor() {
    this.far.use(TOWN_LAYERS.far, LAYER_SEED.far);
    this.near.use(TOWN_LAYERS.near, LAYER_SEED.near);
  }

  /** Forgets the names' places (`name` tells them again). */
  clearNames(): void {
    this.named.fill(0);
  }

  /** A name stands at world columns `x`..`x + length - 1` of its row: the fence and grass keep off it and a cell each side. */
  name(x: number, length: number): void {
    this.named.fill(1, Math.max(0, x - 1), Math.max(0, x + length + 1));
  }

  /** Builds the town for posts at `spots` in a world `width` columns wide. */
  layout(spots: readonly PostSpot[], width: number): void {
    this.width = width;
    this.glyph = new Int32Array(width * this.rows);
    this.fg = new Uint32Array(width * this.rows);
    this.named = new Uint8Array(width);
    const set = (x: number, y: number, glyph: number, fg: number): void => {
      if (x < 0 || x >= width || y < TOWN_ROWS.top || y >= TOWN_ROWS.bottom) return;
      const k = (y - TOWN_ROWS.top) * width + x;
      this.glyph[k] = glyph;
      this.fg[k] = fg;
    };
    for (let y = TOWN_ROWS.top; y < TOWN_ROWS.roof; y++)
      for (let x = 0; x < width; x++) {
        const r = hash(x, y);
        if (r < DENSITY.stars) set(x, y, r < DENSITY.stars * DENSITY.bright ? G.bright : G.star, r < DENSITY.stars * DENSITY.bright ? FG.bright : FG.star);
      }
    const half = TOWN_LAYOUT.houseHalf;
    for (const s of spots) {
      const cx = s.x;
      // A gable: two rows of slope down to the eaves, tiles between.
      for (let k = 0; k <= 2; k++) {
        const y = TOWN_ROWS.roof + k;
        set(cx - 1 - 2 * k, y, G.roofL, FG.roof);
        set(cx + 1 + 2 * k, y, G.roofR, FG.roof);
        for (let x = cx - 2 * k; x <= cx + 2 * k; x++) set(x, y, G.tile, FG.tile);
      }
      const eaves = TOWN_ROWS.roof + 3;
      for (let x = cx - half - 1; x <= cx + half + 1; x++) set(x, eaves, G.eave, FG.roof);
      for (let y = eaves + 1; y <= TOWN_ROWS.posts; y++) {
        set(cx - half, y, G.wall, FG.wall);
        set(cx + half, y, G.wall, FG.wall);
      }
      set(cx - half + 2, eaves + 2, G.window, FG.window);
      set(cx + half - 2, eaves + 2, G.window, FG.window);
    }
    for (let x = 0; x < width; x++) {
      set(x, TOWN_ROWS.street, G.street, FG.street);
      for (let y = TOWN_ROWS.street + 1; y < TOWN_ROWS.bottom; y++) {
        const r = hash(x, y);
        if (r < DENSITY.cobbles) set(x, y, G.cobbles[Math.floor((r / DENSITY.cobbles) * G.cobbles.length)]!, FG.cobble);
      }
    }
  }

  draw(g: GridBuffer, camX: number, clip: ClipRect): void {
    this.cells(g, camX, clip, TOWN_ROWS.top, TOWN_ROWS.roof); // the stars, behind the skyline
    this.far.draw(g, camX, clip, this.still);
    this.cells(g, camX, clip, TOWN_ROWS.roof, TOWN_ROWS.bottom);
  }

  drawFront(g: GridBuffer, camX: number, clip: ClipRect, taken: (col: number, row: number) => boolean): void {
    this.camX = camX;
    this.taken = taken;
    this.near.draw(g, camX, clip, this.still, this.covered);
    this.taken = null;
  }

  /** Copies rows `from`..`to` (exclusive) of the houses' layer. */
  private cells(g: GridBuffer, camX: number, clip: ClipRect, from: number, to: number): void {
    const y0 = Math.max(clip.y0, from);
    const y1 = Math.min(clip.y1, to);
    for (let y = y0; y < y1; y++) {
      const row = (y - TOWN_ROWS.top) * this.width;
      for (let x = clip.x0; x < clip.x1; x++) {
        const wx = x + camX;
        if (wx < 0 || wx >= this.width) continue;
        const glyph = this.glyph[row + wx]!;
        if (glyph !== 0) g.set(x, y, glyph, this.fg[row + wx]!);
      }
    }
  }
}

/** Columns of torches: one on the wall between each two posts. */
export function torchSpots(spots: readonly PostSpot[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < spots.length; i++) out.push(Math.round((spots[i - 1]!.x + spots[i]!.x) / 2));
  return out;
}
