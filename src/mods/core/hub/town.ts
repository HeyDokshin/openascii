/**
 * The hub's town as a scene: where its posts stand (`layoutPosts`, pure) and the backdrop behind them
 * (`TownBackdrop`): a night sky with a few stars, which stand still as the moon does, a row of timbered houses with tiled roofs, chimneys
 * and lit windows — one behind each post — and the street the hero walks. Beyond the houses the hills lie
 * and, before them, a skyline of roofs and towers; in front of everything a low fence and grass stand, on the row under
 * the posts' names (`TOWN_LAYERS`: what is farther off moves slower as the view follows the hero, the fence and grass
 * move with the street). The houses are drawn once into a cell layer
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

/** The row of the fence and grass before the street: under the posts' names, which stand on row `TOWN_ROWS.bottom`. */
const FRONT_ROW = TOWN_ROWS.bottom + 1;
/** Rows of the town's scene, its front included (`bottom` exclusive). */
export const TOWN_CLIP = Object.freeze({ top: TOWN_ROWS.top, bottom: FRONT_ROW + 1 });

/** A scene's layers, either of which may be missing. */
type Layers = Readonly<{ sky?: Layer; deep?: Layer; far?: Layer; near?: Layer }>;

/** The town's layers: the moon, the hills under it, the skyline behind the houses (seen over and between their roofs), the fence and grass before the street. */
export const TOWN_LAYERS: Readonly<{ sky: Layer; deep: Layer; far: Layer; near: Layer }> = Object.freeze({
  sky: FarLayerSchema.parse({
    glyphs: [' ▄▄▄\n▟███▙\n▜█▓█▛\n ▀▀▀'],
    density: 1,
    gap: 75,
    color: '#5a5a52',
    tints: { '▓': '#4a4a44' },
    rows: [[TOWN_ROWS.top, TOWN_ROWS.roof]],
    scroll: 0,
  }),
  deep: FarLayerSchema.parse({
    glyphs: [
      ['', '', '     ▗▖', '   ▗▟██▙▄          ▗▄▖', '▄▄▟███████▙▄▖  ▗▄▟█████▄', '████████████████████████'].join('\n'),
      ['', '', '           ▗▄▖', ' ▗▄▖     ▗▟████▙▖', '▟████▙▄▟███████████▙▄▄▄▟', '████████████████████████'].join('\n'),
      ['', '        ▗▖', '      ▗▟██▖', '    ▗▟██████▙▖     ▗▄▖', '▄▄▟████████████▙▄▟█████▄', '████████████████████████'].join('\n'),
    ],
    density: 1,
    gap: 0,
    color: '#15171f',
    rows: [[TOWN_ROWS.top, TOWN_ROWS.roof + 2]],
    scroll: 0.2,
  }),
  far: FarLayerSchema.parse({
    glyphs: [
      ['      ▲', '     ▟█▙', '     █▪█      ▗▖', ' ▗▄▖ ███  ▗▄▖▟██▙ ▗▄▄▖', '▟███▙███▟▄███████▟████▙▄', '███▪████████▪███████▪███'].join('\n'),
      ['', '            ▗▖', '    ▗▄▖    ▗██▖', ' ▖▗▟███▙▖ ▗████▖▐▌ ▗▄▄▖', '██████▪███████████▟████▙', '███████████▪████████▪███'].join('\n'),
      ['', '  ▲            ▐', ' ▟█▙        ▗▖ ▟▙', ' █▪█ ▗▄▄▄▖ ▟██▙██ ▗▄▖', '▄███▟█████▟██████▟███▙▄▄', '███████▪███████▪██████▪█'].join('\n'),
    ],
    density: 1,
    gap: 0,
    color: '#20232e',
    tints: { '▪': '#6a4a28' },
    rows: [[TOWN_ROWS.top, TOWN_ROWS.roof + 2]],
    scroll: 0.5,
  }),
  near: NearLayerSchema.parse({
    glyphs: ['╪══╪══╪══╪', ',\\|\\|/|/,', '\\|/\\|//', ',\\|/,'],
    density: 0.8,
    color: '#2c2822',
    rows: [[FRONT_ROW, FRONT_ROW]],
    scroll: 1,
  }),
});
/** Seeds of the town's layers: the town looks the same for everyone. */
const LAYER_SEED = Object.freeze({ sky: 29, deep: 1, far: 3, near: 5 });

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
  roofL: [cp('▗'), cp('▟')] as const,
  roofR: [cp('▙'), cp('▖')] as const,
  tile: cp('▒'),
  tileDark: cp('▓'),
  eave: cp('▀'),
  postL: cp('▐'),
  postR: cp('▌'),
  plank: cp('│'),
  brace: [cp('╱'), cp('╲')] as const,
  window: cp('▪'),
  chimney: cp('█'),
  cap: cp('▄'),
  street: cp('▁'),
  cobbles: [cp('.'), cp(','), cp('·'), cp("'")] as const,
});
/** How often a cell of the sky has a star, and a street cell a cobble mark. */
const DENSITY = Object.freeze({ stars: 0.035, bright: 0.15, cobbles: 0.12 });
/** Colours of the town: all below the creatures standing in front of it. */
const FG = Object.freeze({ star: BACKDROP.wall, roof: 0x4a2c20, tile: 0x38251c, wall: 0x40352a, plank: 0x241f1a, chimney: 0x34302c, window: 0xa87434, street: BACKDROP.floor, cobble: BACKDROP.floorMark, bright: LOOK.stone });

export class TownBackdrop implements Backdrop {
  private width = 0;
  private rows = TOWN_ROWS.bottom - TOWN_ROWS.top;
  private glyph = new Int32Array(0);
  private fg = new Uint32Array(0);
  /** Reduced motion: the skyline and the fence move with the houses. */
  still = false;
  private readonly sky = createLayer();
  private readonly deep = createLayer();
  private readonly far = createLayer();
  private readonly near = createLayer();

  constructor() {
    this.useLayers(TOWN_LAYERS);
  }

  /** Draws `layers` around the houses from now on; one that is missing is not drawn. */
  useLayers(layers: Layers): void {
    this.sky.use(layers.sky, LAYER_SEED.sky);
    this.deep.use(layers.deep, LAYER_SEED.deep);
    this.far.use(layers.far, LAYER_SEED.far);
    this.near.use(layers.near, LAYER_SEED.near);
  }

  /** Builds the town for posts at `spots` in a world `width` columns wide. */
  layout(spots: readonly PostSpot[], width: number): void {
    this.width = width;
    this.glyph = new Int32Array(width * this.rows);
    this.fg = new Uint32Array(width * this.rows);
    const set = (x: number, y: number, glyph: number, fg: number): void => {
      if (x < 0 || x >= width || y < TOWN_ROWS.top || y >= TOWN_ROWS.bottom) return;
      const k = (y - TOWN_ROWS.top) * width + x;
      this.glyph[k] = glyph;
      this.fg[k] = fg;
    };
    const half = TOWN_LAYOUT.houseHalf;
    for (const s of spots) {
      const cx = s.x;
      // A chimney on one slope or the other.
      const flue = cx + (hash(cx, 1) < 0.5 ? -3 : 3);
      set(flue, TOWN_ROWS.roof - 1, G.cap, FG.chimney);
      set(flue, TOWN_ROWS.roof, G.chimney, FG.chimney);
      // A gable: three rows of slope down to the eaves, tiles between, every other course darker.
      for (let k = 0; k <= 2; k++) {
        const y = TOWN_ROWS.roof + k;
        for (let i = 0; i < 2; i++) {
          set(cx - 2 - 2 * k + i, y, G.roofL[i as 0 | 1], FG.roof);
          set(cx + 1 + 2 * k + i, y, G.roofR[i as 0 | 1], FG.roof);
        }
        for (let x = cx - 2 * k; x <= cx + 2 * k; x++) set(x, y, k === 1 ? G.tileDark : G.tile, FG.tile);
      }
      const eaves = TOWN_ROWS.roof + 3;
      for (let x = cx - half - 1; x <= cx + half + 1; x++) set(x, eaves, G.eave, FG.roof);
      for (let y = eaves + 1; y <= TOWN_ROWS.posts; y++) {
        for (let x = cx - half + 2; x < cx + half; x += 2) set(x, y, G.plank, FG.plank);
        set(cx - half, y, G.postL, FG.wall);
        set(cx + half, y, G.postR, FG.wall);
      }
      set(cx - half + 1, eaves + 1, G.brace[0], FG.wall);
      set(cx + half - 1, eaves + 1, G.brace[1], FG.wall);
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
    this.stars(g, this.still ? camX : 0, clip);
    this.sky.draw(g, camX, clip, this.still);
    this.deep.draw(g, camX, clip, this.still);
    this.far.draw(g, camX, clip, this.still);
    this.cells(g, camX, clip, TOWN_ROWS.top, TOWN_ROWS.bottom);
  }

  drawFront(g: GridBuffer, camX: number, clip: ClipRect, taken: (col: number, row: number) => boolean): void {
    this.near.draw(g, camX, clip, this.still, taken);
  }

  /** The stars over the town: they stand still in the sky, or move with it all in reduced motion. */
  private stars(g: GridBuffer, camX: number, clip: ClipRect): void {
    for (let y = Math.max(clip.y0, TOWN_ROWS.top); y < Math.min(clip.y1, TOWN_ROWS.roof); y++)
      for (let x = clip.x0; x < clip.x1; x++) {
        const r = hash(x + camX, y);
        if (r >= DENSITY.stars) continue;
        const bright = r < DENSITY.stars * DENSITY.bright;
        g.set(x, y, bright ? G.bright : G.star, bright ? FG.bright : FG.star);
      }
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
