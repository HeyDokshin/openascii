/** Glyph atlas: a canvas-2D texture of white glyphs on transparent cells. */

import { CanvasTexture, NearestFilter, NoColorSpace, type Texture } from 'three';
import { blockElementRects, type BlockRect, type ShadePattern } from './blockElements';
import { boxDrawingRects } from './boxDrawing';
import { GlyphSlots } from './glyphSlots';

export interface GlyphAtlas {
  readonly texture: Texture;
  /**
   * Atlas slot for a code point shown by one more grid cell; rasterises it when it is new in its slot. Unknown, or
   * every shared slot shown on screen now → slot of '?'. See `GlyphSlots`.
   */
  acquire(codePoint: number): number;
  /** A cell that showed `slot` shows something else now (its slot may be reused once no cell shows it). */
  release(slot: number): void;
  /** Slots per atlas row / column. */
  readonly cols: number;
  readonly rows: number;
  /** Size of one glyph cell in pixels. */
  readonly cellWidth: number;
  readonly cellHeight: number;
}

const ATLAS_COLS = 16;
/**
 * 512 slots: printable ASCII, then shared slots for box drawing and block elements, the symbols in use and a second
 * alphabet (e.g. Cyrillic for `ru`), reused as glyphs leave the screen (`GlyphSlots`).
 */
const ATLAS_ROWS = 32;
const FIRST_PRINTABLE = 32;
const LAST_PRINTABLE = 126;
/** Line height relative to the font size. */
const LINE_HEIGHT = 1.25;

/** Draws a Block Element with pixel-aligned rects (no font involved), so adjacent cells join seamlessly. */
function drawBlock(
  ctx: CanvasRenderingContext2D,
  block: readonly BlockRect[] | ShadePattern,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  if (typeof block === 'string') {
    // Fixed pixel dither: 1/4, 1/2 or 3/4 of the pixels set.
    const img = ctx.createImageData(w, h);
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        const on =
          block === 'light'
            ? (px & 1) === 0 && (py & 1) === 0
            : block === 'medium'
              ? ((px + py) & 1) === 0
              : !((px & 1) === 1 && (py & 1) === 1);
        if (on) img.data.fill(255, (py * w + px) * 4, (py * w + px) * 4 + 4);
      }
    }
    ctx.putImageData(img, x, y);
    return;
  }
  for (const r of block) {
    const x0 = Math.round(r.x * w);
    const y0 = Math.round(r.y * h);
    ctx.fillRect(x + x0, y + y0, Math.round((r.x + r.w) * w) - x0, Math.round((r.y + r.h) * h) - y0);
  }
}

/**
 * Builds the atlas for an already-loaded font family. `cellPx` is the font size in device
 * pixels; the cell is as wide as the font's advance and `LINE_HEIGHT` times as tall.
 * Printable ASCII (32–126) is rasterised up front into slots 0–94 (slot 0 is space).
 */
export async function buildAtlas(fontFamily: string, cellPx: number): Promise<GlyphAtlas> {
  const font = `${cellPx}px "${fontFamily}", monospace`;
  await document.fonts.load(font);

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas is not available for the glyph atlas');
  ctx.font = font;
  const m = ctx.measureText('M');
  const cellWidth = Math.max(1, Math.ceil(m.width));
  const cellHeight = Math.max(1, Math.ceil(cellPx * LINE_HEIGHT));
  const ascent = m.fontBoundingBoxAscent || cellPx * 0.8;
  const descent = m.fontBoundingBoxDescent || cellPx * 0.2;
  const baseline = Math.round((cellHeight - (ascent + descent)) / 2 + ascent);

  canvas.width = ATLAS_COLS * cellWidth;
  canvas.height = ATLAS_ROWS * cellHeight;
  ctx.font = font; // resizing the canvas resets the context state
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'center';

  const texture = new CanvasTexture(canvas);
  texture.magFilter = NearestFilter;
  texture.minFilter = NearestFilter;
  texture.generateMipmaps = false;
  texture.colorSpace = NoColorSpace;

  const rasterise = (slot: number, cp: number): void => {
    const x = (slot % ATLAS_COLS) * cellWidth;
    const y = Math.floor(slot / ATLAS_COLS) * cellHeight;
    ctx.clearRect(x, y, cellWidth, cellHeight);
    const lines = boxDrawingRects(cp, cellWidth, cellHeight);
    if (lines !== null) {
      for (const r of lines) ctx.fillRect(x + r.x, y + r.y, r.w, r.h);
      return;
    }
    const block = blockElementRects(cp);
    if (block !== null) {
      drawBlock(ctx, block, x, y, cellWidth, cellHeight);
      return;
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, cellWidth, cellHeight);
    ctx.clip();
    ctx.fillText(String.fromCodePoint(cp), x + cellWidth / 2, y + baseline);
    ctx.restore();
  };

  for (let cp = FIRST_PRINTABLE; cp <= LAST_PRINTABLE; cp++) rasterise(cp - FIRST_PRINTABLE, cp);

  const slots = new GlyphSlots(ATLAS_COLS * ATLAS_ROWS);
  const acquire = (cp: number): number => {
    const g = slots.acquire(cp);
    if (g.fresh) {
      rasterise(g.slot, cp);
      texture.needsUpdate = true;
    }
    return g.slot;
  };
  const release = (slot: number): void => slots.release(slot);

  return { texture, acquire, release, cols: ATLAS_COLS, rows: ATLAS_ROWS, cellWidth, cellHeight };
}
