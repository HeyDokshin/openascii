/** Text widgets drawn into a GridBuffer. DOM-free and three-free. */

import { DEFAULT_BG, DEFAULT_FG, type GridBuffer } from '../engine/grid';

export const DIM_FG = 0x606060;
const BAR_EMPTY_FG = 0x404040;

/** Light-line frame; `title` is inset in the top edge as `─ Title ─`. */
export function box(g: GridBuffer, x: number, y: number, w: number, h: number, title?: string, fg = DEFAULT_FG): void {
  if (w < 2 || h < 2) return;
  const r = x + w - 1;
  const b = y + h - 1;
  for (let cx = x + 1; cx < r; cx++) {
    g.set(cx, y, '─', fg);
    g.set(cx, b, '─', fg);
  }
  for (let cy = y + 1; cy < b; cy++) {
    g.set(x, cy, '│', fg);
    g.set(r, cy, '│', fg);
  }
  g.set(x, y, '┌', fg);
  g.set(r, y, '┐', fg);
  g.set(x, b, '└', fg);
  g.set(r, b, '┘', fg);
  if (title) {
    const room = w - 6; // corners, one rule cell and one space on each side of the title
    if (room > 0) g.text(x + 2, y, ` ${[...title].slice(0, room).join('')} `, fg);
  }
}

/** Horizontal gauge of `w` cells; `frac` is clamped to 0..1 (NaN counts as 0). */
export function bar(g: GridBuffer, x: number, y: number, w: number, frac: number, fg = DEFAULT_FG): void {
  const f = Number.isNaN(frac) ? 0 : Math.min(1, Math.max(0, frac));
  const filled = Math.round(f * w);
  for (let i = 0; i < w; i++) {
    if (i < filled) g.set(x + i, y, '█', fg);
    else g.set(x + i, y, '░', BAR_EMPTY_FG);
  }
}

export interface MenuItem {
  label: string;
  id: string;
  disabled?: boolean;
}

export class MenuList {
  private index: number;

  constructor(private readonly items: MenuItem[]) {
    this.index = items.findIndex((i) => !i.disabled);
  }

  /** Moves by `delta` enabled items, skipping disabled ones and wrapping. */
  move(delta: number): void {
    if (this.index < 0 || delta === 0) return;
    const n = this.items.length;
    const step = delta > 0 ? 1 : -1;
    for (let left = Math.abs(delta); left > 0; left--) {
      let i = this.index;
      do i = (i + step + n) % n;
      while (this.items[i]!.disabled);
      this.index = i;
    }
  }

  /** Id of the highlighted item, or '' when nothing can be selected. */
  selected(): string {
    return this.index < 0 ? '' : this.items[this.index]!.id;
  }

  draw(g: GridBuffer, x: number, y: number, w: number): void {
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i]!;
      const sel = i === this.index;
      const fg = item.disabled ? DIM_FG : DEFAULT_FG;
      for (let c = 0; c < w; c++) g.set(x + c, y + i, ' ', fg, DEFAULT_BG);
      g.text(x, y + i, `${sel ? '> ' : '  '}${item.label}`.slice(0, w), fg);
    }
  }
}
