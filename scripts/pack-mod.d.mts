/** Types of `pack-mod.mjs` for the tests. */

export interface PackedMod {
  /** The zip. */
  bytes: Uint8Array;
  /** The parsed `mod.json` (only `id` is checked here). */
  manifest: { id: string; version?: string } & Record<string, unknown>;
  /** Paths packed, `/`-separated, sorted. */
  files: string[];
}

export function packMod(dir: string): PackedMod;
