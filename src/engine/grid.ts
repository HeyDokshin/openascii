/** Character-cell screen written by the simulation and read by the renderer. */

export const DEFAULT_FG = 0xc0c0c0;
export const DEFAULT_BG = 0x000000;
const SPACE = 32;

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
