/**
 * Installed mods, kept in the key-value store as versioned records `mod.<id>` → `{ manifest, bytes }`
 * (the original zip), and `importScript`, which runs a mod script as an ES module. The only engine
 * module besides `save/idb.ts` that touches browser APIs (Blob URLs, dynamic import).
 */

import { z } from 'zod';
import type { ModEntry } from '../../sdk/index';
import { decode, encode, type Versioned } from '../save/codec';
import type { KV } from '../save/idb';
import { ManifestError, parseManifest, type ModManifest } from './manifest';
import { readModZip } from './zip';

export interface StoredMod {
  manifest: ModManifest;
  /** The zip as installed. */
  bytes: Uint8Array;
}

const ManifestSchema = z.custom<ModManifest>((v) => {
  try {
    parseManifest(v);
    return true;
  } catch (err) {
    if (err instanceof ManifestError) return false;
    throw err;
  }
}, 'invalid manifest');

/** Persisted shape of one installed mod. */
export const StoredModDef: Versioned<StoredMod> = {
  version: 1,
  schema: z.object({ manifest: ManifestSchema, bytes: z.instanceof(Uint8Array) }),
  migrate: {},
};

export const MOD_KEY_PREFIX = 'mod.';

export interface ModStore {
  /** Installed mods' manifests, sorted by id. Records that cannot be read are skipped with a warning. */
  list(): Promise<ModManifest[]>;
  /** Validates the zip (`readModZip`, throws `ModZipError`) and stores it; replaces a mod with the same id. */
  put(bytes: Uint8Array): Promise<ModManifest>;
  get(id: string): Promise<Uint8Array | undefined>;
  remove(id: string): Promise<void>;
}

export function openModStore(kv: KV): ModStore {
  const read = async (key: string): Promise<StoredMod | undefined> => {
    const raw = await kv.get(key);
    if (raw === undefined) return undefined;
    try {
      return decode(StoredModDef, raw);
    } catch (err) {
      console.warn(`[mods] stored mod "${key}" cannot be read and is skipped: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  };
  return {
    async list() {
      const out: ModManifest[] = [];
      for (const key of (await kv.keys(MOD_KEY_PREFIX)).sort()) {
        const rec = await read(key);
        if (rec !== undefined) out.push(rec.manifest);
      }
      return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    },
    async put(bytes) {
      const { manifest } = readModZip(bytes);
      await kv.set(MOD_KEY_PREFIX + manifest.id, encode(StoredModDef, { manifest, bytes }));
      return manifest;
    },
    async get(id) {
      return (await read(MOD_KEY_PREFIX + id))?.bytes;
    },
    remove: (id) => kv.del(MOD_KEY_PREFIX + id),
  };
}

/** Runs `source` as an ES module from a Blob URL and returns its default export; the URL is revoked after the import. */
export async function importScript(source: string): Promise<ModEntry> {
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  try {
    const m = (await import(/* @vite-ignore */ url)) as { default?: unknown };
    if (typeof m.default !== 'function') throw new Error('the script has no default export function');
    return m.default as ModEntry;
  } finally {
    URL.revokeObjectURL(url);
  }
}
