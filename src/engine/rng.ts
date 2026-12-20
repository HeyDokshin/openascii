/** Seeded sfc32 RNG. Deterministic; next() does not allocate. */

function mix32(x: number): number {
  // splitmix32-style finalizer
  x = (x + 0x9e3779b9) | 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}

function hashString(s: string): number {
  // FNV-1a
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

export class Rng {
  private readonly seed: number;
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(seed: number) {
    this.seed = seed >>> 0;
    let s = this.seed;
    s = mix32(s); this.a = s;
    s = mix32(s); this.b = s;
    s = mix32(s); this.c = s;
    s = mix32(s); this.d = s;
    for (let i = 0; i < 12; i++) this.step();
  }

  private step(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = ((this.c << 21) | (this.c >>> 11)) + t | 0;
    return t >>> 0;
  }

  /** Uniform float in [0,1). */
  next(): number {
    return this.step() / 4294967296;
  }

  /** Uniform integer in [0, maxExclusive). */
  int(maxExclusive: number): number {
    return Math.floor(this.next() * maxExclusive);
  }

  /** Child stream derived from this RNG's seed and the label; independent of stream position. */
  fork(label: string): Rng {
    return new Rng(mix32(this.seed ^ hashString(label)));
  }

  pickWeighted<T>(items: readonly T[], weight: (t: T) => number): T | undefined {
    let total = 0;
    for (let i = 0; i < items.length; i++) {
      const w = weight(items[i]!);
      if (w > 0) total += w;
    }
    if (total <= 0) return undefined;
    let r = this.next() * total;
    let last: T | undefined;
    for (let i = 0; i < items.length; i++) {
      const w = weight(items[i]!);
      if (w <= 0) continue;
      last = items[i];
      if (r < w) return last;
      r -= w;
    }
    return last;
  }
}
