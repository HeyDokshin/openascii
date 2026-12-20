/**
 * A zod object schema as a flat list of editable fields for the Settings screen (pure, no grid):
 * numbers (stepped within their bounds), booleans, enums, nested objects as labelled groups, and
 * anything else (strings, arrays, …) shown read-only.
 */

import { z } from '@openascii/sdk';

export type Path = readonly string[];

export type Field =
  | { kind: 'group'; label: string; depth: number }
  | { kind: 'number'; label: string; depth: number; path: Path; min: number; max: number; step: number; int: boolean }
  | { kind: 'boolean'; label: string; depth: number; path: Path }
  | { kind: 'enum'; label: string; depth: number; path: Path; options: readonly string[] }
  | { kind: 'readonly'; label: string; depth: number; path: Path };

/** Numbers beyond this are treated as unbounded (zod reports `int()` without max as MAX_SAFE_INTEGER). */
const UNBOUNDED = 1e12;
/** A bounded number steps through this many increments of its range. */
const STEPS_PER_RANGE = 20;

/** `laneSwitchTicks` → "Lane switch ticks"; `ability1` → "Ability 1". */
export function humanize(key: string): string {
  const words = key
    .replace(/([a-z])([A-Z0-9])/g, '$1 $2')
    .replace(/_/g, ' ')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

type Def = { type: string; innerType?: z.ZodType };

/** Strips default / prefault / optional / nullable wrappers. */
function unwrap(schema: z.ZodType): z.ZodType {
  let s = schema;
  for (;;) {
    const def = (s as unknown as { _zod: { def: Def } })._zod.def;
    if ((def.type === 'default' || def.type === 'prefault' || def.type === 'optional' || def.type === 'nullable') && def.innerType) s = def.innerType;
    else return s;
  }
}

const finite = (v: number | null | undefined, fallback: number): number =>
  v === null || v === undefined || !Number.isFinite(v) || Math.abs(v) >= UNBOUNDED ? fallback : v;

/** The fields of an object schema, depth-first; `label` gives a field's label by its path (default: its key, humanized). */
export function formFields(schema: z.ZodType, label: (path: Path) => string | undefined = () => undefined): Field[] {
  const out: Field[] = [];
  const walk = (obj: z.ZodObject, path: string[], depth: number): void => {
    for (const [key, raw] of Object.entries(obj.shape)) {
      const s = unwrap(raw as z.ZodType);
      const p = [...path, key];
      const text = label(p) ?? humanize(key);
      if (s instanceof z.ZodObject) {
        out.push({ kind: 'group', label: text, depth });
        walk(s, p, depth + 1);
      } else if (s instanceof z.ZodNumber) {
        const int = s.isInt === true;
        const min = finite(s.minValue, -Infinity);
        const max = finite(s.maxValue, Infinity);
        const step = Number.isFinite(min) && Number.isFinite(max) ? (int ? Math.max(1, Math.round((max - min) / STEPS_PER_RANGE)) : (max - min) / STEPS_PER_RANGE) : 1;
        out.push({ kind: 'number', label: text, depth, path: p, min, max, step, int });
      } else if (s instanceof z.ZodBoolean) out.push({ kind: 'boolean', label: text, depth, path: p });
      else if (s instanceof z.ZodEnum) out.push({ kind: 'enum', label: text, depth, path: p, options: s.options.map(String) });
      else out.push({ kind: 'readonly', label: text, depth, path: p });
    }
  };
  const root = unwrap(schema);
  if (root instanceof z.ZodObject) walk(root, [], 0);
  return out;
}

export function getAt(values: unknown, path: Path): unknown {
  let v = values;
  for (const k of path) v = typeof v === 'object' && v !== null ? (v as Record<string, unknown>)[k] : undefined;
  return v;
}

/** A copy of `values` with `path` set to `v` (objects along the path are copied, the rest shared). */
export function setAt(values: unknown, path: Path, v: unknown): Record<string, unknown> {
  const base = typeof values === 'object' && values !== null ? (values as Record<string, unknown>) : {};
  if (path.length === 0) return base;
  const [k, ...rest] = path;
  return { ...base, [k!]: rest.length === 0 ? v : setAt(base[k!], rest, v) };
}

/** `value` moved `dir` steps, clamped to the field's bounds; floats are rounded to 6 decimals. */
export function stepNumber(f: Extract<Field, { kind: 'number' }>, value: number, dir: number): number {
  const next = Math.min(f.max, Math.max(f.min, value + dir * f.step));
  return f.int ? Math.round(next) : Math.round(next * 1e6) / 1e6;
}

/** A value as shown in a row: numbers with up to 3 decimals, booleans as `on` / `off`. */
export function formatValue(v: unknown, on = 'on', off = 'off'): string {
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  if (typeof v === 'boolean') return v ? on : off;
  if (typeof v === 'string') return v;
  return JSON.stringify(v) ?? '—';
}
