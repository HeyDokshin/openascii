/**
 * Draws a sprite instance, with its attachments and effects, into the character grid. Only the
 * glyph and foreground of non-blank cells are written, over what the cell shows (`GridBuffer.over`): a block of the
 * backdrop stays behind a letter as its background.
 * Allocation-free.
 *
 * Placement: the anchor cell of the current frame lands on `(round(x + dx) − camX, round(y + dy))`.
 * Clipping: `x0`/`y0` inclusive, `x1`/`y1` exclusive, further limited to the grid.
 * Order: attachments marked `behind`, then the base, then the other attachments.
 * Given a `taken` mask (one byte per cell of the clip, row by row), it also sets the byte of every cell it writes.
 */
import { DEFAULT_FG, type GridBuffer } from '../grid';
import { effectProgress } from './effects';
import type { Attachment, SpriteInstance } from './instance';
import type { AnimState } from './animator';
import type { SpriteFrame, SpriteModel } from './model';

export interface ClipRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Sets the byte of grid cell (`col`, `row`), which is inside `clip`, in `taken` (one byte per cell of the clip, row by row). */
export function markTaken(taken: Uint8Array, clip: ClipRect, col: number, row: number): void {
  taken[(row - clip.y0) * (clip.x1 - clip.x0) + col - clip.x0] = 1;
}

const IDLE = 'idle';

/** The frame the animation state shows on `m`: its action, else `idle`; undefined when neither has frames. */
export function currentFrame(m: SpriteModel, anim: AnimState): SpriteFrame | undefined {
  const a = m.actions.get(anim.action) ?? m.actions.get(IDLE);
  if (a === undefined || a.frames.length === 0) return undefined;
  return a.frames[anim.frame < a.frames.length ? anim.frame : a.frames.length - 1];
}

/** Glyph of the cell being drawn; glyph effects rewrite it. */
let cellGlyph = 0;

/** Runs `inst`'s effects on one cell. Returns the colour, or -1 to hide it; the glyph goes to `cellGlyph`. */
function applyEffects(inst: SpriteInstance, fg: number, cell: number, role: number): number {
  for (let k = 0; k < inst.effectCount; k++) {
    const e = inst.effects[k]!;
    const def = e.def!;
    const t = effectProgress(e);
    if (def.glyph !== undefined) cellGlyph = def.glyph(cellGlyph, cell, t, e.param);
    fg = def.apply(cellGlyph, fg, cell, t, e.param, role);
    if (fg < 0) return -1;
  }
  return fg;
}

function drawCells(
  g: GridBuffer,
  inst: SpriteInstance,
  m: SpriteModel,
  frame: SpriteFrame,
  left: number,
  top: number,
  mirrored: boolean,
  clip: ClipRect,
  parent: SpriteInstance | null,
  taken: Uint8Array | null,
): void {
  const w = m.w;
  const r0 = Math.max(0, clip.y0 - top, -top);
  const r1 = Math.min(m.h, clip.y1 - top, g.rows - top);
  const c0 = Math.max(0, clip.x0 - left, -left);
  const c1 = Math.min(w, clip.x1 - left, g.cols - left);
  const codes = frame.codes;
  const roles = frame.roles;
  const pal = inst.palette;
  for (let r = r0; r < r1; r++) {
    for (let c = c0; c < c1; c++) {
      const idx = r * w + c;
      const code = codes[idx]!;
      if (code === 0) continue;
      const cell = mirrored ? r * w + (w - 1 - c) : idx;
      const role = roles[idx]!;
      let fg = pal[role] ?? DEFAULT_FG;
      cellGlyph = code;
      fg = applyEffects(inst, fg, cell, role);
      if (fg < 0) continue;
      if (parent !== null) {
        fg = applyEffects(parent, fg, cell, role);
        if (fg < 0) continue;
      }
      g.over(left + c, top + r, cellGlyph, fg);
      if (taken !== null) markTaken(taken, clip, left + c, top + r);
    }
  }
}

function drawAttachment(g: GridBuffer, base: SpriteInstance, bm: SpriteModel, bf: SpriteFrame, left: number, top: number, at: Attachment, clip: ClipRect, taken: Uint8Array | null): void {
  const child = at.inst;
  if (child === null || !child.visible) return;
  const p = bf.attach.get(at.point) ?? bm.attach.get(at.point);
  if (p === undefined) return;
  const mirrored = base.facing < 0;
  const cm = mirrored ? child.left : child.model;
  const cf = currentFrame(cm, child.anim);
  if (cf === undefined) return;
  const cx = left + p.col + Math.round(child.dx) - cm.anchor.col;
  const cy = top + p.row + Math.round(child.dy) - cm.anchor.row;
  drawCells(g, child, cm, cf, cx, cy, mirrored, clip, base, taken);
}

export function drawInstance(g: GridBuffer, i: SpriteInstance, camX: number, clip: ClipRect, taken: Uint8Array | null = null): void {
  if (!i.visible) return;
  const mirrored = i.facing < 0;
  const m = mirrored ? i.left : i.model;
  const frame = currentFrame(m, i.anim);
  if (frame === undefined) return;
  const left = Math.round(i.x + i.dx) - camX - m.anchor.col;
  const top = Math.round(i.y + i.dy) - m.anchor.row;
  const n = i.attachmentCount;
  for (let k = 0; k < n; k++) {
    const at = i.attachments[k]!;
    if (at.behind) drawAttachment(g, i, m, frame, left, top, at, clip, taken);
  }
  drawCells(g, i, m, frame, left, top, mirrored, clip, null, taken);
  for (let k = 0; k < n; k++) {
    const at = i.attachments[k]!;
    if (!at.behind) drawAttachment(g, i, m, frame, left, top, at, clip, taken);
  }
}
