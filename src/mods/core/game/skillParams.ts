/** Walking the numeric params of a skill's effects, nested `cast` lists included. Pure. */

import type { EffectSpec } from '@openascii/sdk';

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** How deep `cast` lists inside `cast` lists are followed (rank scaling, and the check of `perRank` keys). */
export const CAST_DEPTH = 3;

/** The effects an effect puts on whoever it hits: the `cast` list of its params, if it has one. */
export function castOf(params: Record<string, unknown>): readonly EffectSpec[] | null {
  const c = params.cast;
  return Array.isArray(c) ? (c as EffectSpec[]) : null;
}

/** Whether any effect of `specs`, or any effect they cast (to `CAST_DEPTH` levels), has a numeric param named `key`. */
export function hasNumericParam(specs: readonly EffectSpec[], key: string, depth = CAST_DEPTH): boolean {
  for (const spec of specs) {
    const params = spec.params;
    if (!isRecord(params)) continue;
    if (typeof params[key] === 'number') return true;
    const cast = depth > 0 ? castOf(params) : null;
    if (cast !== null && hasNumericParam(cast, key, depth - 1)) return true;
  }
  return false;
}
