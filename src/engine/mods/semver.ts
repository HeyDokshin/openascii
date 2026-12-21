/** Minimal semver: `x.y.z` versions; ranges `^x.y.z`, `~x.y.z`, `>=x.y.z`, `x.y.z` (exact), `*`. */

export interface Version {
  major: number;
  minor: number;
  patch: number;
}

export interface Range {
  /** Inclusive lower bound; null for `*`. */
  min: Version | null;
  /** Exclusive upper bound; null when unbounded. */
  below: Version | null;
}

const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const RANGE_RE = /^(\^|~|>=)?(.*)$/;

export function parseVersion(s: string): Version | null {
  const m = VERSION_RE.exec(s);
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) } : null;
}

function cmp(a: Version, b: Version): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

/** Negative / zero / positive like a sort comparator. Throws on unparsable input. */
export function compareVersions(a: string, b: string): number {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) throw new Error(`invalid version "${va ? b : a}"`);
  return cmp(va, vb);
}

export function parseRange(s: string): Range | null {
  if (s === '*') return { min: null, below: null };
  const [, op, rest] = RANGE_RE.exec(s)!;
  const v = parseVersion(rest!);
  if (!v) return null;
  const { major, minor, patch } = v;
  switch (op) {
    case '^':
      if (major > 0) return { min: v, below: { major: major + 1, minor: 0, patch: 0 } };
      if (minor > 0) return { min: v, below: { major: 0, minor: minor + 1, patch: 0 } };
      return { min: v, below: { major: 0, minor: 0, patch: patch + 1 } };
    case '~':
      return { min: v, below: { major, minor: minor + 1, patch: 0 } };
    case '>=':
      return { min: v, below: null };
    default:
      return { min: v, below: { major, minor, patch: patch + 1 } };
  }
}

/** False when either the version or the range does not parse. */
export function satisfies(version: string, range: string): boolean {
  const v = parseVersion(version);
  const r = parseRange(range);
  if (!v || !r) return false;
  return (r.min === null || cmp(v, r.min) >= 0) && (r.below === null || cmp(v, r.below) < 0);
}
