/**
 * Loads built-in and installed mods into a simulation. A mod whose entry throws is
 * unloaded (systems, listeners, registry entries, screens, menu entries, config schema, strings)
 * and reported; loading continues with the next mod.
 *
 * This is the host side of the SDK, so (unlike the rest of the engine) it imports `src/sdk`.
 */

import { SDK_VERSION, createModApi, ensureSdkRegistries, type ModEntry, type ModHost } from '../../sdk/index';
import type { AccountSave } from '../save/schema';
import type { Simulation } from '../sim';
import type { ModManifest } from './manifest';
import { applyData } from './data';
import { resolveOrder } from './resolve';
import { applySprites, removeSprites, type SpriteFile } from './sprites';
import type { ModStore } from './store';
import { readModZip } from './zip';

export interface LoadedMod {
  manifest: ModManifest;
  /** Data files by path inside the mod (applied by `applyModData`). */
  data: Record<string, unknown>;
  /** locale → strings (`lang/<locale>.json`), added before the entry runs. */
  lang?: Record<string, Record<string, string>>;
  /** `sprites/**.sprite` files, registered before the entry runs (so it can use its own models). */
  sprites?: SpriteFile[];
  entry?: ModEntry;
  builtIn: boolean;
  /** Set when an installed mod could not be prepared (zip unreadable, script failed to import): it fails to load with this reason. */
  error?: string;
}

export interface InstalledMods {
  /** Every stored mod, sorted by id; disabled ones are included but their scripts are not imported. */
  mods: LoadedMod[];
  /** Ids of the stored mods that contain a script. */
  withScript: ReadonlySet<string>;
}

const describe = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err));

/**
 * Reads every mod in `store` and imports the scripts of those `account` does not disable. With no account
 * (the stored one cannot be read, so which mods the player disabled is unknown) no script is imported:
 * it fails closed. Never rejects: a mod that cannot be read or imported carries `error`; a store that
 * cannot be listed gives none.
 */
export async function prepareInstalled(
  store: ModStore,
  account: AccountSave | null,
  importScript: (source: string) => Promise<ModEntry>,
): Promise<InstalledMods> {
  const mods: LoadedMod[] = [];
  const withScript = new Set<string>();
  let manifests: ModManifest[];
  try {
    manifests = await store.list();
  } catch (err) {
    console.warn(`[mods] installed mods cannot be listed: ${describe(err)}`);
    return { mods, withScript };
  }
  const disabled = account === null ? null : new Set(account.mods.disabled);
  for (const manifest of manifests) {
    const mod: LoadedMod = { manifest, data: {}, builtIn: false };
    mods.push(mod);
    try {
      const bytes = await store.get(manifest.id);
      if (bytes === undefined) throw new Error('its zip is missing from storage');
      const pkg = readModZip(bytes);
      mod.manifest = pkg.manifest;
      mod.data = pkg.data;
      mod.lang = pkg.lang;
      mod.sprites = pkg.sprites;
      if (pkg.hasScript) withScript.add(manifest.id);
      if (pkg.script === undefined || disabled === null || disabled.has(manifest.id)) continue;
      try {
        mod.entry = await importScript(pkg.script);
      } catch (err) {
        mod.error = `script could not be imported: ${describe(err)}`;
      }
    } catch (err) {
      mod.error = `stored zip could not be read: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  return { mods, withScript };
}

export interface LoadResult {
  loaded: string[];
  /**
   * `kind` tells a UI what happened: `reserved-id` = an installed mod reused a built-in id and was
   * refused, `duplicate` = a second installed mod with an id already taken. In both cases the mod
   * with that id that did load is unaffected. Absent = the mod itself failed to load.
   */
  failed: { id: string; reason: string; kind?: 'duplicate' | 'reserved-id' }[];
  /**
   * Problems in mod data, sprite and language files (including strings another mod protects). They do not fail the
   * mod: the entries, models and strings that were fine are applied (a sprite that cannot be read as the fallback block).
   */
  dataErrors: { mod: string; file: string; message: string }[];
}

function applyModData(sim: Simulation, mod: LoadedMod): LoadResult['dataErrors'] {
  return applyData(sim.registries, mod.manifest.id, mod.data).errors.map((e) => ({ mod: mod.manifest.id, ...e }));
}

/**
 * Removes everything `modId` registered. Patches it applied to other mods' entries stay (see Registry.removeSource).
 * Every step is attempted even if an earlier one throws (e.g. a frozen registry); returns what could not be removed.
 */
export function unloadMod(sim: Simulation, host: ModHost, modId: string): string[] {
  const problems: string[] = [];
  const attempt = (what: string, fn: () => void): void => {
    try {
      fn();
    } catch (err) {
      problems.push(`${what}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  attempt('systems and listeners', () => sim.removeOwner(modId));
  const reg = sim.registries;
  for (const kind of reg.kinds()) attempt(`registry "${kind}"`, () => reg.get(kind).removeSource(modId));
  attempt('sprite problems', () => removeSprites(reg, modId));
  attempt('screens', () => host.screens.removeSource(modId));
  attempt('menu entries', () => {
    const entries = host.menuEntries;
    let w = 0;
    for (let i = 0; i < entries.length; i++) if (entries[i]!.owner !== modId) entries[w++] = entries[i]!;
    entries.length = w;
  });
  attempt('config schema', () => void host.configSchemas.delete(modId));
  attempt('strings', () => host.i18n.remove(modId));
  attempt('mod list', () => {
    const i = host.mods.findIndex((m) => m.id === modId);
    if (i >= 0) host.mods.splice(i, 1);
  });
  return problems;
}

/** Registries are left unfrozen; the caller decides when to freeze them. */
export function loadMods(sim: Simulation, host: ModHost, mods: LoadedMod[], account: AccountSave): LoadResult {
  ensureSdkRegistries(sim);
  // Built-in mods claim their ids first; among installed mods the first in the array wins.
  const byId = new Map<string, LoadedMod>();
  const failed: LoadResult['failed'] = [];
  for (const m of mods) if (m.builtIn && !byId.has(m.manifest.id)) byId.set(m.manifest.id, m);
  const builtIn = new Set(byId.keys());
  for (const m of mods) {
    if (m.builtIn) continue;
    const id = m.manifest.id;
    if (builtIn.has(id)) {
      failed.push({ id, kind: 'reserved-id', reason: `id "${id}" is reserved by a built-in mod; this copy (version ${m.manifest.version}) was not loaded` });
    } else if (byId.has(id)) {
      failed.push({ id, kind: 'duplicate', reason: `duplicate mod id "${id}" (version ${m.manifest.version}); the first one found is used` });
    } else byId.set(id, m);
  }
  const disabled = account.mods.disabled.filter((id) => byId.get(id)?.builtIn !== true);
  const { order, rejected } = resolveOrder(
    [...byId.values()].map((m) => m.manifest),
    account.mods.order,
    disabled,
    SDK_VERSION,
    builtIn,
  );

  const loaded: string[] = [];
  const dataErrors: LoadResult['dataErrors'] = [];
  failed.push(...rejected);
  const failedIds = new Set(rejected.map((r) => r.id));

  for (const id of order) {
    const mod = byId.get(id)!;
    if (mod.error !== undefined) {
      failed.push({ id, reason: mod.error });
      failedIds.add(id);
      continue;
    }
    const brokenDep = Object.keys(mod.manifest.dependencies ?? {}).find((d) => failedIds.has(d));
    if (brokenDep !== undefined) {
      failed.push({ id, reason: `dependency "${brokenDep}" failed to load` });
      failedIds.add(id);
      continue;
    }
    try {
      // Strings and sprites first, so the entry can translate and use its models; data after the entry: it may
      // define the registry kinds its own data files fill.
      const langErrors: LoadResult['dataErrors'] = [];
      for (const [locale, table] of Object.entries(mod.lang ?? {})) {
        const ignored = host.i18n.add(locale, id, table);
        if (ignored.length > 0)
          langErrors.push({ mod: id, file: `lang/${locale}.json`, message: `protected strings of other mods cannot be changed; ignored ${ignored.join(', ')}` });
      }
      const spriteErrors = applySprites(sim.registries, id, mod.sprites ?? []).map((e) => ({ mod: id, ...e }));
      mod.entry?.(createModApi(sim, host, id));
      const errs = applyModData(sim, mod);
      dataErrors.push(...langErrors, ...spriteErrors, ...errs);
      loaded.push(id);
      const m = mod.manifest;
      host.mods.push(Object.freeze({ id, version: m.version, name: m.name, builtIn: mod.builtIn }));
    } catch (err) {
      unloadMod(sim, host, id);
      failed.push({ id, reason: err instanceof Error ? `${err.name}: ${err.message}` : `threw ${String(err)}` });
      failedIds.add(id);
    }
  }
  return { loaded, failed, dataErrors };
}
