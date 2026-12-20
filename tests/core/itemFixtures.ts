/** Test helpers for the item code: registry views over plain entries. */

import { AffixDefSchema, ItemBaseSchema, UniqueDefSchema, type ItemRegs } from '../../src/mods/core/game/items';
import type { Id } from '../../src/sdk/index';

export type Raw = Record<string, Record<string, unknown>>;

/** A registry view over plain entries (parsed with core's schemas) and tags: what the item code reads. */
export function fakeRegs(data: { items?: Raw; affixes?: Raw; uniques?: Raw }, tags: Record<string, string[]> = {}): ItemRegs & { remove(kind: string, id: string): void } {
  const kinds: Record<string, Map<string, unknown>> = { items: new Map(), affixes: new Map(), uniques: new Map() };
  for (const [id, v] of Object.entries(data.items ?? {})) kinds.items!.set(id, ItemBaseSchema.parse(v));
  for (const [id, v] of Object.entries(data.affixes ?? {})) kinds.affixes!.set(id, AffixDefSchema.parse(v));
  for (const [id, v] of Object.entries(data.uniques ?? {})) kinds.uniques!.set(id, UniqueDefSchema.parse(v));
  return {
    get: <T>(kind: string, id: Id) => kinds[kind]?.get(id) as T | undefined,
    resolve: (kind, ref) => (ref.startsWith('#') ? (tags[`${kind} ${ref}`] ?? []).filter((id) => kinds[kind]?.has(id)) : kinds[kind]?.has(ref) ? [ref] : []) as Id[],
    ids: (kind) => [...(kinds[kind]?.keys() ?? [])] as Id[],
    remove: (kind, id) => void kinds[kind]?.delete(id),
  };
}

