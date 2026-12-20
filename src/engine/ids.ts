export type Id = `${string}:${string}`;
export type Tag = `#${string}:${string}`;

const ID_RE = /^([a-z0-9_]+):([a-z0-9_/]+)$/;
const TAG_RE = /^#[a-z0-9_]+:[a-z0-9_/]+$/;

export function parseId(s: string): { ns: string; name: string } | null {
  const m = ID_RE.exec(s);
  return m ? { ns: m[1]!, name: m[2]! } : null;
}

export function isTag(s: string): s is Tag {
  return TAG_RE.test(s);
}

/** 'goblin' -> 'ns:goblin'; already-qualified input is returned unchanged. */
export function qualify(ns: string, s: string): Id {
  return (s.includes(':') ? s : `${ns}:${s}`) as Id;
}
