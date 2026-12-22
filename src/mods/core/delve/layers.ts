/**
 * A far or a near layer of a scene (`far` and `near` of a `backdrops` entry, and the town's own): whole motifs
 * scattered along the corridor, moving slower or faster than the camera, so that the picture has depth. The layer's
 * world is cut into slots as wide as its widest motif and `SLOT_GAP` columns more; a hash of the slot and the seed says whether the slot
 * holds a motif, which one, and where in the slot it stands. No random stream is touched, the same seed looks the same
 * on every frame, and drawing allocates nothing (`use` splits the motifs into cells once).
 */

import type { ClipRect, GridBuffer } from '@openascii/sdk';
import type { Layer } from '../game/defs';

/** Columns a slot is wider than the widest motif: at least one of them stays blank between two motifs. */
const SLOT_GAP = 2;
const SPACE = 0x20;

/** Independent values `cellHash` gives for the same slot. */
const SALT = Object.freeze({ holds: 0, motif: 1, offset: 2 });

/** A hash of (x, y, seed) in [0, 1); `salt` picks an independent second value for the same cell. */
export function cellHash(x: number, y: number, seed: number, salt: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y + salt * 0x3c6ef372, 0x165667b1) ^ seed;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** A motif as cells (row by row, `SPACE` see-through), and the screen row of its first line. */
interface Motif {
  w: number;
  h: number;
  top: number;
  cells: Int32Array;
}

function motifOf(text: string, rows: Layer['rows']): Motif {
  const lines = text.split('\n').map((line) => [...line]);
  const h = lines.length;
  const w = Math.max(...lines.map((line) => line.length));
  const band = rows.find(([from, to]) => to - from + 1 >= h) ?? rows[0]!;
  const cells = new Int32Array(w * h).fill(SPACE);
  lines.forEach((line, r) => line.forEach((ch, c) => (cells[r * w + c] = ch.codePointAt(0)!)));
  return { w, h, top: band[1] - h + 1, cells };
}

export interface LayerPainter {
  /** Draws `def` from now on (nothing when undefined), its motifs placed by `seed`. */
  use(def: Layer | undefined, seed: number): void;
  /**
   * Draws the layer for a camera at `camX`: moving at its own `scroll`, or with the camera when `still` (reduced
   * motion). A cell for which `taken` is true is left as it is.
   */
  draw(g: GridBuffer, camX: number, clip: ClipRect, still: boolean, taken?: (col: number, row: number) => boolean): void;
}

export function createLayer(): LayerPainter {
  let motifs: Motif[] = [];
  let slotW = 1;
  let seed = 0;
  let density = 0;
  let color = 0;
  let scroll = 1;
  return {
    use(def, s) {
      seed = s | 0;
      motifs = def === undefined ? [] : def.glyphs.map((m) => motifOf(m, def.rows));
      if (def === undefined) return;
      slotW = Math.max(...motifs.map((m) => m.w)) + SLOT_GAP;
      ({ density, color, scroll } = def);
    },
    draw(g, camX, clip, still, taken) {
      if (motifs.length === 0) return;
      const cam = still ? camX : Math.round(camX * scroll);
      const last = Math.floor((cam + clip.x1 - 1) / slotW);
      for (let slot = Math.floor((cam + clip.x0) / slotW); slot <= last; slot++) {
        if (cellHash(slot, 0, seed, SALT.holds) >= density) continue;
        const m = motifs[Math.floor(cellHash(slot, 0, seed, SALT.motif) * motifs.length)]!;
        const left = slot * slotW + Math.floor(cellHash(slot, 0, seed, SALT.offset) * (slotW - m.w)) - cam;
        const c1 = Math.min(m.w, clip.x1 - left);
        const r1 = Math.min(m.h, clip.y1 - m.top);
        for (let r = Math.max(0, clip.y0 - m.top); r < r1; r++) {
          for (let c = Math.max(0, clip.x0 - left); c < c1; c++) {
            const glyph = m.cells[r * m.w + c]!;
            if (glyph !== SPACE && (taken === undefined || !taken(left + c, m.top + r))) g.set(left + c, m.top + r, glyph, color);
          }
        }
      }
    },
  };
}
