/**
 * The app's `ModManager`: installed mods (the store), the player's mod order and disabled list (the account),
 * what happened to each mod at load, and mod code failing at tick time. Offers dropped zips to the player
 * through core's install dialog. Changes are saved at once and apply on reload. DOM-free (reload is injected).
 */

import { unloadMod, type InstalledMods, type LoadResult, type LoadedMod } from '../engine/mods/loader';
import type { ModStore } from '../engine/mods/store';
import { describePackage, readModZip } from '../engine/mods/zip';
import type { AccountSave } from '../engine/save/schema';
import type { Simulation } from '../engine/sim';
import { MOD_INSTALL_SCREEN, type ModConflict, type ModHost, type ModInstallOffer, type ModListing, type ModManager } from '../sdk/index';
import { appText } from './strings';

export interface AppModManager extends ModManager {
  /** Records what loading the mods did (failures, data errors). */
  booted(result: LoadResult): void;
  /** Reads a dropped zip and opens the install dialog, or shows on the notice line why it cannot be installed. */
  offer(bytes: Uint8Array, file: string): void;
  /**
   * A system threw: a third-party mod owning it is unloaded for this session (false: the simulation removes the
   * system); a built-in mod's system is kept (true), its failure shown once per system and message.
   */
  systemFailed(owner: string, systemId: string, err: unknown): boolean;
  /**
   * An event listener threw (on event `type`): a third-party mod owning it is unloaded likewise, so it is neither
   * called nor reported again; a built-in mod's failure is shown once per listener and message.
   */
  listenerFailed(owner: string | undefined, err: unknown, type: string): void;
  /** An entity-destroyed listener threw (the store already removed it): its mod is unloaded likewise. */
  destroyListenerFailed(owner: string | undefined, err: unknown): void;
  /** Another mod reported that code of mod `owner` it called failed (`host:mod_failed`): unloaded likewise. */
  modFailed(owner: string, reason: string): void;
}

export interface ModManagerOptions {
  sim: Simulation;
  host: ModHost;
  account: AccountSave;
  /** null: storage is unavailable, so nothing can be installed or removed. */
  store: ModStore | null;
  builtIn: readonly LoadedMod[];
  installed: InstalledMods;
  requestSave(): void;
  /** Resolves once requested saves are written. */
  saved(): Promise<void>;
  notice(text: string): void;
  reload(): void;
}

interface Installed {
  name: string;
  version: string;
  hasScript: boolean;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function createModManager(o: ModManagerOptions): AppModManager {
  const { sim, host, account } = o;
  const text = appText(host.i18n);
  const builtInIds = new Set(o.builtIn.map((m) => m.manifest.id));
  const installed = new Map<string, Installed>();
  for (const m of o.installed.mods)
    if (!builtInIds.has(m.manifest.id) && !installed.has(m.manifest.id))
      installed.set(m.manifest.id, { name: m.manifest.name, version: m.manifest.version, hasScript: o.installed.withScript.has(m.manifest.id) || m.entry !== undefined });
  /** Version each installed mod had when the game started. */
  const bootVersions = new Map([...installed].map(([id, m]) => [id, m.version]));
  const failures = new Map<string, string[]>();
  const dataErrors = new Map<string, string[]>();
  const offers = new WeakMap<ModInstallOffer, Uint8Array>();
  /** Failures of built-in code already shown (what failed and why): a kept system failing again is not shown again. */
  const shown = new Set<string>();
  const push = (map: Map<string, string[]>, id: string, text: string): void => {
    const list = map.get(id);
    if (list === undefined) map.set(id, [text]);
    else list.push(text);
  };

  /** Installed ids in the player's order; ones missing from it follow, by id. */
  const order = (): string[] => {
    const ids: string[] = [];
    for (const id of account.mods.order) if (installed.has(id) && !ids.includes(id)) ids.push(id);
    for (const id of [...installed.keys()].sort()) if (!ids.includes(id)) ids.push(id);
    return ids;
  };
  const snapshot = (): string =>
    JSON.stringify([
      order().map((id) => `${id}@${installed.get(id)!.version}`),
      account.mods.disabled.filter((id) => installed.has(id)).sort(),
    ]);
  const atBoot = snapshot();

  const status = (id: string, version: string): ModListing['status'] => {
    if (account.mods.disabled.includes(id) && !builtInIds.has(id)) return 'disabled';
    const running = host.mods.find((m) => m.id === id);
    if (running !== undefined && running.version === version) return 'loaded';
    if (failures.has(id) && (builtInIds.has(id) || bootVersions.get(id) === version)) return 'failed';
    return 'pending';
  };
  const errorsOf = (id: string): string[] => [...(failures.get(id) ?? []), ...(dataErrors.get(id) ?? [])];

  const offerFor = (bytes: Uint8Array, file: string): ModInstallOffer | null => {
    let pkg;
    try {
      pkg = readModZip(bytes);
    } catch (err) {
      o.notice(text('install.unreadable', { file, why: message(err) }));
      return null;
    }
    const id = pkg.manifest.id;
    const summary = describePackage(pkg, sim.registries);
    const replaces = installed.get(id)?.version;
    const refused = builtInIds.has(id)
      ? text('install.builtin_id', { id })
      : o.store === null
        ? text('install.no_storage')
        : undefined;
    const offer: ModInstallOffer = { file, manifest: pkg.manifest, ...summary, ...(replaces !== undefined ? { replaces } : {}), ...(refused !== undefined ? { refused } : {}) };
    offers.set(offer, bytes);
    return offer;
  };

  /**
   * Code of mod `owner` failed at tick time (`what` names it). A third-party mod that is running now is unloaded for
   * the session (also one installed or removed since the game started: it still runs until the reload); a built-in
   * mod's failure is only shown.
   */
  const fail = (owner: string, what: string, why: string, reason: string): void => {
    const running = host.mods.find((m) => m.id === owner);
    if (running === undefined || builtInIds.has(owner)) {
      const key = `${what}\u0000${why}`;
      if (shown.has(key)) return;
      shown.add(key);
      o.notice(text('system_error', { system: what, why }));
      return;
    }
    const problems = unloadMod(sim, host, owner);
    for (const p of problems) console.error(`[app] unloading mod "${owner}": ${p}`);
    push(failures, owner, reason);
    o.notice(text('mod_unloaded', { name: running.name, why }));
  };

  return {
    list() {
      const out: ModListing[] = [];
      for (const m of o.builtIn) {
        const { id, name, version } = m.manifest;
        out.push({ id, name, version, builtIn: true, enabled: true, hasScript: m.entry !== undefined, status: status(id, version), errors: errorsOf(id) });
      }
      for (const id of order()) {
        const m = installed.get(id)!;
        out.push({
          id,
          name: m.name,
          version: m.version,
          builtIn: false,
          enabled: !account.mods.disabled.includes(id),
          hasScript: m.hasScript,
          status: status(id, m.version),
          errors: errorsOf(id),
        });
      }
      return out;
    },
    conflicts() {
      const out: ModConflict[] = [];
      for (const kind of sim.registries.kinds()) {
        const reg = sim.registries.get(kind);
        for (const id of reg.ids()) {
          const sources = reg.sourcesOf(id);
          if (sources.length > 2) out.push({ kind, id, sources: [...sources] });
        }
      }
      return out;
    },
    setEnabled(id, enabled) {
      if (!installed.has(id)) return;
      const rest = account.mods.disabled.filter((d) => d !== id);
      account.mods.disabled = enabled ? rest : [...rest, id];
      o.requestSave();
    },
    move(id, delta) {
      const ids = order();
      const i = ids.indexOf(id);
      if (i < 0) return;
      const j = Math.max(0, Math.min(ids.length - 1, i + delta));
      ids.splice(i, 1);
      ids.splice(j, 0, id);
      account.mods.order = ids;
      o.requestSave();
    },
    async remove(id) {
      if (!installed.has(id)) return;
      if (o.store === null) throw new Error('storage is unavailable');
      await o.store.remove(id);
      installed.delete(id);
      account.mods.order = account.mods.order.filter((x) => x !== id);
      account.mods.disabled = account.mods.disabled.filter((x) => x !== id);
      o.requestSave();
    },
    async install(offer) {
      const bytes = offers.get(offer);
      if (bytes === undefined) throw new Error('this install offer is not from this game');
      if (offer.refused !== undefined) throw new Error(offer.refused);
      if (o.store === null) throw new Error('storage is unavailable');
      const m = await o.store.put(bytes);
      installed.set(m.id, { name: m.name, version: m.version, hasScript: offer.hasScript });
      if (!account.mods.order.includes(m.id)) account.mods.order = [...order().filter((x) => x !== m.id), m.id];
      account.mods.disabled = account.mods.disabled.filter((x) => x !== m.id);
      o.requestSave();
    },
    changed: () => snapshot() !== atBoot,
    reload() {
      o.saved().finally(() => o.reload());
    },
    booted(result) {
      for (const f of result.failed) push(failures, f.id, f.reason);
      for (const d of result.dataErrors) push(dataErrors, d.mod, `${d.file}: ${d.message}`);
    },
    offer(bytes, file) {
      const offer = offerFor(bytes, file);
      const stack = host.stack;
      if (offer === null || stack === undefined) return;
      try {
        if (stack.top() === MOD_INSTALL_SCREEN) stack.replace(MOD_INSTALL_SCREEN, offer);
        else stack.push(MOD_INSTALL_SCREEN, offer);
      } catch (err) {
        o.notice(text('install.no_dialog', { why: message(err) }));
      }
    },
    systemFailed(owner, systemId, err) {
      const why = message(err);
      const keep = builtInIds.has(owner);
      if (!keep || !shown.has(`${systemId}\u0000${why}`)) console.error(`[app] system "${systemId}" (mod "${owner}") threw and was ${keep ? 'kept (built-in)' : 'removed'}:`, err);
      fail(owner, systemId, why, text('mod_unloaded_reason', { system: systemId, why }));
      return keep;
    },
    listenerFailed(owner, err, type) {
      const why = message(err);
      const what = text('event_listener', { event: type });
      const third = owner !== undefined && !builtInIds.has(owner) && host.mods.some((m) => m.id === owner);
      if (third || !shown.has(`${what}\u0000${why}`)) console.error(`[app] a listener for "${type}" (mod "${owner ?? 'none'}") threw:`, err);
      if (owner !== undefined) fail(owner, what, why, text('mod_unloaded_listener', { event: type, why }));
    },
    destroyListenerFailed(owner, err) {
      const why = message(err);
      console.error(`[app] an entity-destroyed listener (mod "${owner ?? 'none'}") threw and was removed:`, err);
      if (owner !== undefined) fail(owner, text('destroy_listener'), why, text('mod_unloaded_destroy', { why }));
    },
    modFailed(owner, reason) {
      console.error(`[app] mod "${owner}" failed: ${reason}`);
      fail(owner, owner, reason, reason);
    },
  };
}
