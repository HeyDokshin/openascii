import { z } from 'zod';
import { parseId, type Id } from '../ids';
import type { Registries } from '../registry';
import { SaveError, decode, encode, type Versioned } from './codec';

export const SLOT_COUNT = 6;
export const MAX_NAME_LENGTH = 24;

export interface SlotSave {
  name: string;
  classId: Id;
  metaCurrency: number;
  treeNodes: Id[];
  /** Tree nodes set aside because their content is not loaded now (its mod is missing); they return when it is. */
  parkedNodes: Id[];
  stats: { runs: number; wins: number; bestDistance: number; kills: number };
}

export interface AccountSave {
  slots: (SlotSave | null)[];
  activeSlot: number | null;
  unlocks: Id[];
  /** Unlocks set aside because their content is not loaded now; they return when it is. */
  parkedUnlocks: Id[];
  settings: Record<string, unknown>;
  mods: { order: string[]; disabled: string[] };
  /** mod id → version that last wrote the save */
  writtenWith: Record<string, string>;
  modData: Record<string, { v: number; data: unknown }>;
}

const idSchema = z.custom<Id>((s) => typeof s === 'string' && parseId(s) !== null, 'invalid id');
const count = z.number().finite().nonnegative();

const slotSchema: z.ZodType<SlotSave> = z.object({
  name: z.string(),
  classId: idSchema,
  metaCurrency: count,
  treeNodes: z.array(idSchema),
  parkedNodes: z.array(idSchema),
  stats: z.object({ runs: count, wins: count, bestDistance: count, kills: count }),
});

const accountSchema: z.ZodType<AccountSave> = z.object({
  slots: z.array(slotSchema.nullable()).length(SLOT_COUNT),
  activeSlot: z.number().int().min(0).max(SLOT_COUNT - 1).nullable(),
  unlocks: z.array(idSchema),
  parkedUnlocks: z.array(idSchema),
  settings: z.record(z.string(), z.unknown()),
  mods: z.object({ order: z.array(z.string()), disabled: z.array(z.string()) }),
  writtenWith: z.record(z.string(), z.string()),
  modData: z.record(z.string(), z.object({ v: z.number().int(), data: z.custom<unknown>(() => true) })),
});

export const AccountSaveDef: Versioned<AccountSave> = {
  version: 2,
  schema: accountSchema,
  migrate: {
    // v2: content of missing mods is set aside instead of dropped (`parkedNodes`, `parkedUnlocks`).
    1: (old: unknown) => {
      // a non-object payload is passed through for schema validation to reject
      if (typeof old !== 'object' || old === null || Array.isArray(old)) return old;
      const { slots } = old as { slots?: unknown };
      return {
        ...old,
        parkedUnlocks: [],
        slots: Array.isArray(slots) ? slots.map((s: unknown) => (typeof s === 'object' && s !== null ? { ...s, parkedNodes: [] } : s)) : slots,
      };
    },
  },
};

export function newAccount(): AccountSave {
  return {
    slots: Array.from({ length: SLOT_COUNT }, () => null),
    activeSlot: null,
    unlocks: [],
    parkedUnlocks: [],
    settings: {},
    mods: { order: [], disabled: [] },
    writtenWith: {},
    modData: {},
  };
}

function checkIndex(index: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= SLOT_COUNT)
    throw new Error(`slot index ${index} out of range 0..${SLOT_COUNT - 1}`);
}

export function createSlot(a: AccountSave, index: number, name: string, classId: Id): void {
  checkIndex(index);
  if (a.slots[index]) throw new Error(`slot ${index} is occupied`);
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new Error('slot name is empty');
  if (trimmed.length > MAX_NAME_LENGTH) throw new Error(`slot name longer than ${MAX_NAME_LENGTH}`);
  if (!parseId(classId)) throw new Error(`invalid class id: ${classId}`);
  a.slots[index] = {
    name: trimmed,
    classId,
    metaCurrency: 0,
    treeNodes: [],
    parkedNodes: [],
    stats: { runs: 0, wins: 0, bestDistance: 0, kills: 0 },
  };
  a.activeSlot = index;
}

export function deleteSlot(a: AccountSave, index: number): void {
  checkIndex(index);
  a.slots[index] = null;
  if (a.activeSlot === index) a.activeSlot = null;
}

/** Makes slot `index` the active one (it must hold a character), or clears the active slot with null. */
export function setActiveSlot(a: AccountSave, index: number | null): void {
  if (index === null) {
    a.activeSlot = null;
    return;
  }
  checkIndex(index);
  if (!a.slots[index]) throw new Error(`slot ${index} is empty`);
  a.activeSlot = index;
}

/** A loaded mod as a save records it. */
export interface ModVersion {
  readonly id: string;
  readonly version: string;
}

/** `writtenWith` for a save written now: mod id → version of every loaded mod. */
export function writtenWithOf(loaded: readonly ModVersion[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of loaded) out[m.id] = m.version;
  return out;
}

export interface Reconciled {
  /** One readable line per problem: a mod that is not loaded, ids of a loaded mod that it no longer has, an unplayable character. */
  warnings: string[];
  /** Mods the save has content of (or was written with) that are not loaded, sorted. */
  missingMods: string[];
  /** Indices of the slots whose class is not loaded: kept, but they cannot play. */
  unplayable: number[];
}

/** The id a stored id refers to: tree nodes are stored as `<tree id>/<node>`, which refers to the tree. */
const baseOf = (id: Id): Id => {
  const i = id.indexOf('/');
  return (i < 0 ? id : id.slice(0, i)) as Id;
};
const nsOf = (id: Id): string => id.slice(0, id.indexOf(':'));
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Fits `a` to the content loaded now, in place. An id is known when its mod is loaded and some registry
 * has it (a tree node by its tree). Unknown ids move from `treeNodes` / `unlocks` to `parkedNodes` /
 * `parkedUnlocks`, and parked ids that are known again move back, so a mod that is re-installed finds
 * its content where it left it. A slot whose class is unknown is kept and reported in `unplayable`.
 * Mod save sections (`modData`) and settings are never touched.
 */
export function reconcileAccount(a: AccountSave, loaded: readonly ModVersion[], regs: Registries): Reconciled {
  const loadedIds = new Set(loaded.map((m) => m.id));
  const kinds = regs.kinds().map((k) => regs.get(k));
  const known = (id: Id): boolean => {
    const base = baseOf(id);
    return loadedIds.has(nsOf(base)) && kinds.some((r) => r.has(base));
  };
  /** Unknown ids by mod id, in the order found. */
  const unknown = new Map<string, { nodes: number; unlocks: number; ids: Id[] }>();
  const note = (id: Id, what: 'nodes' | 'unlocks'): void => {
    const ns = nsOf(id);
    let u = unknown.get(ns);
    if (u === undefined) unknown.set(ns, (u = { nodes: 0, unlocks: 0, ids: [] }));
    u[what]++;
    u.ids.push(id);
  };
  /** Splits `live` + `parked` (deduplicated, live first) into the two arrays, in place. */
  const sort = (live: Id[], parked: Id[], what: 'nodes' | 'unlocks'): void => {
    const all = [...new Set([...live, ...parked])];
    live.length = 0;
    parked.length = 0;
    for (const id of all) {
      if (known(id)) live.push(id);
      else {
        parked.push(id);
        note(id, what);
      }
    }
  };

  const warnings: string[] = [];
  const unplayable: number[] = [];
  const unplayableNs = new Set<string>();
  for (let i = 0; i < a.slots.length; i++) {
    const slot = a.slots[i];
    if (!slot) continue;
    sort(slot.treeNodes, slot.parkedNodes, 'nodes');
    if (!known(slot.classId)) {
      unplayable.push(i);
      unplayableNs.add(nsOf(slot.classId));
    }
  }
  sort(a.unlocks, a.parkedUnlocks, 'unlocks');

  const mentioned = new Set([...Object.keys(a.writtenWith), ...Object.keys(a.modData), ...unknown.keys(), ...unplayableNs]);
  const missingMods = [...mentioned].filter((id) => !loadedIds.has(id)).sort();
  for (const id of missingMods) {
    const u = unknown.get(id);
    const parts: string[] = [];
    if (u !== undefined && u.nodes > 0) parts.push(plural(u.nodes, 'upgrade'));
    if (u !== undefined && u.unlocks > 0) parts.push(plural(u.unlocks, 'unlock'));
    if (a.modData[id] !== undefined) parts.push('its saved data');
    const version = a.writtenWith[id];
    const name = `Mod "${id}"${version === undefined ? '' : ` ${version}`}`;
    if (parts.length > 0) warnings.push(`${name} is not loaded; its content in this save (${parts.join(', ')}) is kept until it is back.`);
    // Otherwise only a character's class names it (reported below), or the save was merely written with it.
    else if (version !== undefined) warnings.push(`${name} is not loaded (this save was written with it).`);
  }
  for (const [id, u] of unknown)
    if (loadedIds.has(id)) warnings.push(`Mod "${id}" no longer has ${u.ids.join(', ')}; kept aside in case it returns.`);
  for (const i of unplayable) {
    const slot = a.slots[i]!;
    warnings.push(`Character "${slot.name}" (slot ${i + 1}) cannot play: its class "${slot.classId}" is not loaded.`);
  }
  return { warnings, missingMods, unplayable };
}

/** One character as exported to a file: the slot and the mods the account was written with. */
export interface SlotExport {
  slot: SlotSave;
  writtenWith: Record<string, string>;
}

const validName = (n: string): boolean => n.trim() === n && n.length > 0 && n.length <= MAX_NAME_LENGTH;

/** Persisted shape of an exported slot (a file the player keeps), `{ v, data }` as JSON. */
export const SlotExportDef: Versioned<SlotExport> = {
  version: 1,
  schema: z.object({
    slot: slotSchema.refine((s) => validName(s.name), `name must be 1..${MAX_NAME_LENGTH} characters without surrounding spaces`),
    writtenWith: z.record(z.string(), z.string()),
  }),
  migrate: {},
};

/** Slot `index` as JSON text (`SlotExportDef`), with `a.writtenWith`. Throws on an empty or out-of-range slot. */
export function exportSlot(a: AccountSave, index: number): string {
  checkIndex(index);
  const slot = a.slots[index];
  if (!slot) throw new Error(`slot ${index} is empty`);
  return JSON.stringify(encode(SlotExportDef, { slot, writtenWith: a.writtenWith }), null, 2);
}

/**
 * Decodes an exported slot (`exportSlot`) into free slot `index`; the active slot does not change.
 * Throws SaveError when the text is not a readable export, Error for an occupied or out-of-range slot;
 * either way the account is unchanged. Does not reconcile or save.
 */
export function importSlot(a: AccountSave, index: number, json: string): void {
  checkIndex(index);
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (err) {
    throw new SaveError('malformed', `not JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  const { slot } = decode(SlotExportDef, raw);
  if (a.slots[index]) throw new Error(`slot ${index} is occupied`);
  a.slots[index] = slot;
}
