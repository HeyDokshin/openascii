/**
 * Loads built-in and installed mods into a simulation. A mod whose entry throws is
 * unloaded (systems, listeners, registry entries, screens, menu entries, config schema)
 * and reported; loading continues with the next mod.
 *
 * This is the host side of the SDK, so (unlike the rest of the engine) it imports `src/sdk`.
 */

import { SDK_VERSION, createModApi, ensureSdkRegistries, type ModEntry, type ModHost } from '../../sdk/index';
import type { AccountSave } from '../save/schema';
import type { Simulation } from '../sim';
import type { ModManifest } from './manifest';
import { resolveOrder } from './resolve';

export interface LoadedMod {
  manifest: ModManifest;
  /** Data files by path inside the mod (applied by `applyModData`). */
  data: Record<string, unknown>;
  entry?: ModEntry;
  builtIn: boolean;
}

export interface LoadResult {
  loaded: string[];
  failed: { id: string; reason: string }[];
}

/** TODO(Task 11): load `mod.data` into registries (adds, tags, patches). No-op until then. */
function applyModData(_sim: Simulation, _mod: LoadedMod): void {}

/** Removes everything `modId` registered. Patches it applied to other mods' entries stay (see Registry.removeSource). */
export function unloadMod(sim: Simulation, host: ModHost, modId: string): void {
  sim.removeOwner(modId);
  sim.registries.removeSource(modId);
  host.screens.removeSource(modId);
  const entries = host.menuEntries;
  let w = 0;
  for (let i = 0; i < entries.length; i++) if (entries[i]!.owner !== modId) entries[w++] = entries[i]!;
  entries.length = w;
  host.configSchemas.delete(modId);
}

/** Registries are left unfrozen; the caller decides when to freeze them. */
export function loadMods(sim: Simulation, host: ModHost, mods: LoadedMod[], account: AccountSave): LoadResult {
  ensureSdkRegistries(sim);
  const byId = new Map<string, LoadedMod>();
  for (const m of mods) if (!byId.has(m.manifest.id)) byId.set(m.manifest.id, m);
  const disabled = account.mods.disabled.filter((id) => byId.get(id)?.builtIn !== true);
  const { order, rejected } = resolveOrder(
    mods.map((m) => m.manifest),
    account.mods.order,
    disabled,
    SDK_VERSION,
  );

  const loaded: string[] = [];
  const failed: LoadResult['failed'] = [...rejected];
  const failedIds = new Set(rejected.map((r) => r.id));

  for (const id of order) {
    const mod = byId.get(id)!;
    const brokenDep = Object.keys(mod.manifest.dependencies ?? {}).find((d) => failedIds.has(d));
    if (brokenDep !== undefined) {
      failed.push({ id, reason: `dependency "${brokenDep}" failed to load` });
      failedIds.add(id);
      continue;
    }
    try {
      applyModData(sim, mod);
      mod.entry?.(createModApi(sim, host, id));
      loaded.push(id);
    } catch (err) {
      unloadMod(sim, host, id);
      failed.push({ id, reason: err instanceof Error ? `${err.name}: ${err.message}` : `threw ${String(err)}` });
      failedIds.add(id);
    }
  }
  return { loaded, failed };
}
