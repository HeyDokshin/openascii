/** Character-cell screen written by the simulation and read by the renderer. */

export const DEFAULT_FG = 0xc0c0c0;
export const DEFAULT_BG = 0x000000;
const SPACE = 32;

/** Unicode's block elements (U+2580..U+259F): the share of its cell each fills with its foreground. */
const BLOCKS = 0x2580;
const BLOCK_INK = new Float32Array([
  0.5, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1, 0.875, 0.75, 0.625, 0.5, 0.375, 0.25, 0.125,
  0.5, 0.25, 0.5, 0.75, 0.125, 0.125, 0.25, 0.25, 0.25, 0.75, 0.5, 0.75, 0.75, 0.25, 0.5, 0.75,
]);

/** How much of its cell a glyph fills with its foreground, 0..1: a block or a shade; 0 for a letter, a line or a blank. */
export function inkOf(code: number): number {
  const i = code - BLOCKS;
  return i >= 0 && i < BLOCK_INK.length ? BLOCK_INK[i]! : 0;
}

/** Colour `a` moved toward `b` by `t` (0..1), per channel. */
function mix(a: number, b: number, t: number): number {
  const r = (a >>> 16) & 255;
  const g = (a >>> 8) & 255;
  const bl = a & 255;
  return (Math.round(r + (((b >>> 16) & 255) - r) * t) << 16) | (Math.round(g + (((b >>> 8) & 255) - g) * t) << 8) | Math.round(bl + ((b & 255) - bl) * t);
}

export class GridBuffer {
  readonly cols: number;
  readonly rows: number;
  /** Unicode code point per cell. */
  readonly glyph: Uint32Array;
  /** 0xRRGGBB per cell. */
  readonly fg: Uint32Array;
  /** 0xRRGGBB per cell. */
  readonly bg: Uint32Array;

  private readonly dirtyFlag: Uint8Array;
  private readonly dirtyList: Uint32Array;
  private dirtyCount = 0;

  constructor(cols = 80, rows = 30) {
    this.cols = cols;
    this.rows = rows;
    const n = cols * rows;
    this.glyph = new Uint32Array(n).fill(SPACE);
    this.fg = new Uint32Array(n).fill(DEFAULT_FG);
    this.bg = new Uint32Array(n).fill(DEFAULT_BG);
    this.dirtyFlag = new Uint8Array(n).fill(1);
    this.dirtyList = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.dirtyList[i] = i;
    this.dirtyCount = n;
  }

  /** Out-of-bounds writes are ignored. */
  set(x: number, y: number, ch: string | number, fg = DEFAULT_FG, bg = DEFAULT_BG): void {
    if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return;
    const code = typeof ch === 'number' ? ch : (ch.codePointAt(0) ?? SPACE);
    this.write(Math.floor(y) * this.cols + Math.floor(x), code, fg, bg);
  }

  /** Writes a code point and foreground, keeping the cell's background. Out-of-bounds writes are ignored. */
  put(x: number, y: number, code: number, fg: number): void {
    if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return;
    const i = Math.floor(y) * this.cols + Math.floor(x);
    this.write(i, code, fg, this.bg[i]!);
  }

  /**
   * Writes a code point and foreground over what the cell shows. A glyph with no ink of its own (a letter, a line)
   * stands in front of it: a block or a shade under it stays as the cell's background, as much of its colour as it
   * filled of the cell, and a background already there is kept. A block or a shade covers the cell: its background
   * is the default. Out-of-bounds writes are ignored.
   */
  over(x: number, y: number, code: number, fg: number): void {
    if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return;
    const i = Math.floor(y) * this.cols + Math.floor(x);
    if (inkOf(code) !== 0) return this.write(i, code, fg, DEFAULT_BG);
    const under = inkOf(this.glyph[i]!);
    this.write(i, code, fg, under === 0 ? this.bg[i]! : mix(this.bg[i]!, this.fg[i]!, under));
  }

  /** One cell per code point; cells outside the grid are skipped. */
  text(x: number, y: number, s: string, fg = DEFAULT_FG, bg = DEFAULT_BG): void {
    if (y < 0 || y >= this.rows) return;
    let cx = x;
    for (const ch of s) {
      if (cx >= this.cols) return;
      if (cx >= 0) this.set(cx, y, ch.codePointAt(0)!, fg, bg);
      cx++;
    }
  }

  clear(ch = SPACE, fg = DEFAULT_FG, bg = DEFAULT_BG): void {
    for (let i = 0, n = this.glyph.length; i < n; i++) this.write(i, ch, fg, bg);
  }

  /** Writes dirty cell indices into `out`, returns how many, and resets tracking. */
  consumeDirty(out: Uint32Array): number {
    if (out.length < this.glyph.length) {
      throw new RangeError(`out must hold at least ${this.glyph.length} entries, got ${out.length}`);
    }
    const n = this.dirtyCount;
    for (let i = 0; i < n; i++) {
      const idx = this.dirtyList[i]!;
      out[i] = idx;
      this.dirtyFlag[idx] = 0;
    }
    this.dirtyCount = 0;
    return n;
  }

  private write(i: number, glyph: number, fg: number, bg: number): void {
    if (this.glyph[i] === glyph && this.fg[i] === fg && this.bg[i] === bg) return;
    this.glyph[i] = glyph;
    this.fg[i] = fg;
    this.bg[i] = bg;
    if (this.dirtyFlag[i] === 0) {
      this.dirtyFlag[i] = 1;
      this.dirtyList[this.dirtyCount++] = i;
    }
  }
}
