/**
 * A layer of a scene (`sky`, `deep`, `far`, `props` and `near` of a `backdrops` entry, and the town's own): whole motifs
 * scattered along the corridor, moving at the layer's own share of the camera, so that the picture has depth. The
 * layer's world is cut into slots as wide as its widest motif and its `gap` more; a hash of the slot and the seed says whether the slot
 * holds a motif, which one, and where in the slot it stands. No random stream is touched, the same seed looks the same
 * on every frame, and drawing allocates nothing (`use` splits the motifs into cells once).
 */

import type { ClipRect, GridBuffer } from '@openascii/sdk';
import { HOLE, type Layer } from '../game/defs';

const SPACE = 0x20;
const HOLE_CP = HOLE.codePointAt(0)!;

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

/** A motif as cells (row by row, `SPACE` see-through) with their colours, and the screen row of its first line. */
interface Motif {
  w: number;
  h: number;
  top: number;
  cells: Int32Array;
  fg: Uint32Array;
}

function motifOf(text: string, { rows, color, tints }: Layer): Motif {
  const lines = text.split('\n').map((line) => [...line]);
  const h = lines.length;
  const w = Math.max(...lines.map((line) => line.length));
  const band = rows.find(([from, to]) => to - from + 1 >= h) ?? rows[0]!;
  const cells = new Int32Array(w * h).fill(SPACE);
  const fg = new Uint32Array(w * h).fill(color);
  lines.forEach((line, r) =>
    line.forEach((ch, c) => {
      cells[r * w + c] = ch.codePointAt(0)!;
      fg[r * w + c] = tints?.[ch] ?? color;
    }),
  );
  return { w, h, top: band[1] - h + 1, cells, fg };
}

export interface LayerPainter {
  /** Draws `def` from now on (nothing when undefined), its motifs placed by `seed`. */
  use(def: Layer | undefined, seed: number): void;
  /**
   * Draws the layer for a camera at `camX`: moving at its own `scroll`, or with the camera when `still` (reduced
   * motion). A cell for which `taken` is true is left as it is. A hole in a motif blanks its cell and is told to `hole`.
   */
  draw(g: GridBuffer, camX: number, clip: ClipRect, still: boolean, taken?: (col: number, row: number) => boolean, hole?: (col: number, row: number) => void): void;
  /** Whether a layer that moves with the camera (`scroll` 1) has a motif in world columns `from`..`to`. */
  occupies(from: number, to: number): boolean;
}

export function createLayer(): LayerPainter {
  let motifs: Motif[] = [];
  let slotW = 1;
  let seed = 0;
  let density = 0;
  let scroll = 1;
  /** The motif slot `slot` holds, or null. */
  const motifIn = (slot: number): Motif | null =>
    cellHash(slot, 0, seed, SALT.holds) >= density ? null : motifs[Math.floor(cellHash(slot, 0, seed, SALT.motif) * motifs.length)]!;
  /** The layer's column slot `slot`'s motif `m` starts on. */
  const startOf = (slot: number, m: Motif): number => slot * slotW + Math.floor(cellHash(slot, 0, seed, SALT.offset) * (slotW - m.w));
  return {
    use(def, s) {
      seed = s | 0;
      motifs = def === undefined ? [] : def.glyphs.map((m) => motifOf(m, def));
      if (def === undefined) return;
      slotW = Math.max(...motifs.map((m) => m.w)) + def.gap;
      ({ density, scroll } = def);
    },
    occupies(from, to) {
      if (motifs.length === 0) return false;
      for (let slot = Math.floor(from / slotW); slot <= Math.floor(to / slotW); slot++) {
        const m = motifIn(slot);
        if (m !== null && startOf(slot, m) <= to && startOf(slot, m) + m.w > from) return true;
      }
      return false;
    },
    draw(g, camX, clip, still, taken, hole) {
      if (motifs.length === 0) return;
      const cam = still ? camX : Math.round(camX * scroll);
      const last = Math.floor((cam + clip.x1 - 1) / slotW);
      for (let slot = Math.floor((cam + clip.x0) / slotW); slot <= last; slot++) {
        const m = motifIn(slot);
        if (m === null) continue;
        const left = startOf(slot, m) - cam;
        const c1 = Math.min(m.w, clip.x1 - left);
        const r1 = Math.min(m.h, clip.y1 - m.top);
        for (let r = Math.max(0, clip.y0 - m.top); r < r1; r++) {
          for (let c = Math.max(0, clip.x0 - left); c < c1; c++) {
            const glyph = m.cells[r * m.w + c]!;
            if (glyph === SPACE || (taken !== undefined && taken(left + c, m.top + r))) continue;
            // A letter or a line stands in front of the planes behind it; a block covers them (`GridBuffer.over`).
            if (glyph !== HOLE_CP) g.over(left + c, m.top + r, glyph, m.fg[r * m.w + c]!);
            else {
              g.set(left + c, m.top + r, SPACE);
              hole?.(left + c, m.top + r);
            }
          }
        }
      }
    },
  };
}
