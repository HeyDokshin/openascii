/** Left-facing copies of sprite models. Pure; run once per model at load time. */

import { DEFAULT_MIRROR_PAIRS, type Cell, type SpriteAction, type SpriteFrame, type SpriteModel } from './model';

/** Characters swapped when a model is mirrored; each pair applies in both directions. */
export const DEFAULT_PAIRS: readonly [string, string][] = DEFAULT_MIRROR_PAIRS.map(([a, b]): [string, string] => [a, b]);

function mirrorCells(cells: ReadonlyMap<string, Cell>, w: number): Map<string, Cell> {
  const out = new Map<string, Cell>();
  for (const [name, cell] of cells) out.set(name, Object.freeze({ col: w - 1 - cell.col, row: cell.row }));
  return out;
}

function mirrorFrame(f: SpriteFrame, w: number, h: number, pairs: ReadonlyMap<number, number>): SpriteFrame {
  const codes = new Uint32Array(w * h);
  const roles = new Uint8Array(w * h);
  for (let r = 0; r < h; r++) {
    const row = r * w;
    for (let c = 0; c < w; c++) {
      const code = f.codes[row + w - 1 - c]!;
      codes[row + c] = pairs.get(code) ?? code;
      roles[row + c] = f.roles[row + w - 1 - c]!;
    }
  }
  return Object.freeze({ codes, roles, events: f.events, attach: mirrorCells(f.attach, w) });
}

/**
 * A precomputed left-facing copy: columns reversed, paired code points swapped (using the
 * model's own `pairs`), anchor and attachment columns mirrored. A `nomirror` model is returned
 * as is. Mirroring the result gives back the original, provided `pairs` is symmetric.
 */
export function mirrorModel(m: SpriteModel): SpriteModel {
  if (!m.mirror) return m;
  const actions = new Map<string, SpriteAction>();
  for (const [name, a] of m.actions) {
    const frames = a.frames.map((f) => mirrorFrame(f, m.w, m.h, m.pairs));
    actions.set(name, Object.freeze({ name: a.name, fps: a.fps, loop: a.loop, frames: Object.freeze(frames) }));
  }
  return Object.freeze({
    ...m,
    anchor: Object.freeze({ col: m.w - 1 - m.anchor.col, row: m.anchor.row }),
    actions,
    attach: mirrorCells(m.attach, m.w),
  });
}
