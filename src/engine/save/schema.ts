import { z } from 'zod';
import { parseId, type Id } from '../ids';
import type { Registries } from '../registry';
import { SaveError, decode, encode, type Versioned } from './codec';

export const SLOT_COUNT = 6;
export const MAX_NAME_LENGTH = 24;

export interface SlotSave {
  name: string;
  classId: Id;
  /**
   * The character's game state, owned by the mod that plays it (core's hero, as its own `{ v, data }` envelope).
   * null: a character not played yet.
   */
  hero: unknown;
  /** The character's things set aside because their content is not loaded now (its mod is missing); they return when it is. */
  parked: unknown[];
  /** Lifetime counters, by name. */
  counters: Record<string, number>;
  /** When the character was created (ms since 1970), 0 when unknown. */
  createdAt: number;
}

export interface AccountSave {
  slots: (SlotSave | null)[];
  activeSlot: number | null;
  settings: Record<string, unknown>;
  mods: { order: string[]; disabled: string[] };
  /** mod id → version that last wrote the save */
  writtenWith: Record<string, string>;
  modData: Record<string, { v: number; data: unknown }>;
  /** Storage shared by every character of the account (items, owned by the game's mod). */
  stash: unknown[];
  /** Stash entries set aside because their content is not loaded now; they return when it is. */
  parkedStash: unknown[];
}

const idSchema = z.custom<Id>((s) => typeof s === 'string' && parseId(s) !== null, 'invalid id');
const count = z.number().finite().nonnegative();
const anything = z.custom<unknown>(() => true);

const slotSchema: z.ZodType<SlotSave> = z.object({
  name: z.string(),
  classId: idSchema,
  hero: anything,
  parked: z.array(anything),
  counters: z.record(z.string(), count),
  createdAt: count,
});

const accountSchema: z.ZodType<AccountSave> = z.object({
  slots: z.array(slotSchema.nullable()).length(SLOT_COUNT),
  activeSlot: z.number().int().min(0).max(SLOT_COUNT - 1).nullable(),
  settings: z.record(z.string(), z.unknown()),
  mods: z.object({ order: z.array(z.string()), disabled: z.array(z.string()) }),
  writtenWith: z.record(z.string(), z.string()),
  modData: z.record(z.string(), z.object({ v: z.number().int(), data: anything })),
  stash: z.array(anything),
  parkedStash: z.array(anything),
});

/** The class every character of the lane-runner era (account v2 and older) becomes: core's default melee class. */
export const MIGRATED_CLASS_ID = 'core:warden' as Id;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A lane-runner character (v2) as a v3 one: its name, `MIGRATED_CLASS_ID`, and its meta-currency handed to the
 * game's hero as a version-0 hero `{ coins }` (core turns it into gold). Upgrade trees and run records are dropped.
 * A value that is not an object is passed through for schema validation to reject.
 */
function slotFromRunner(old: unknown): unknown {
  if (!isRecord(old)) return old;
  const coins = typeof old.metaCurrency === 'number' && Number.isFinite(old.metaCurrency) && old.metaCurrency > 0 ? old.metaCurrency : 0;
  return { name: old.name, classId: MIGRATED_CLASS_ID, hero: { v: 0, data: { coins } }, parked: [], counters: {}, createdAt: 0 };
}

export const AccountSaveDef: Versioned<AccountSave> = {
  version: 3,
  schema: accountSchema,
  migrate: {
    // v2: content of missing mods is set aside instead of dropped (`parkedNodes`, `parkedUnlocks`).
    1: (old: unknown) => {
      // a non-object payload is passed through for schema validation to reject
      if (!isRecord(old)) return old;
      const { slots } = old;
      return {
        ...old,
        parkedUnlocks: [],
        slots: Array.isArray(slots) ? slots.map((s: unknown) => (typeof s === 'object' && s !== null ? { ...s, parkedNodes: [] } : s)) : slots,
      };
    },
    // v3: the lane runner is gone. Characters become heroes (`slotFromRunner`); account unlocks and core's runner
    // settings are dropped; the account gains a shared stash.
    2: (old: unknown) => {
      if (!isRecord(old)) return old;
      const { unlocks: _unlocks, parkedUnlocks: _parked, slots, settings, ...rest } = old;
      const { core: _runnerConfig, ...otherSettings } = isRecord(settings) ? settings : {};
      return {
        ...rest,
        settings: isRecord(settings) ? otherSettings : settings,
        slots: Array.isArray(slots) ? slots.map((s: unknown) => (s === null ? null : slotFromRunner(s))) : slots,
        stash: [],
        parkedStash: [],
      };
    },
  },
};

export function newAccount(): AccountSave {
  return {
    slots: Array.from({ length: SLOT_COUNT }, () => null),
    activeSlot: null,
    settings: {},
    mods: { order: [], disabled: [] },
    writtenWith: {},
    modData: {},
    stash: [],
    parkedStash: [],
  };
}

function checkIndex(index: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= SLOT_COUNT)
    throw new Error(`slot index ${index} out of range 0..${SLOT_COUNT - 1}`);
}

/** Creates a character in free slot `index` (not played yet: `hero` null) and makes it active. `createdAt` in ms since 1970. */
export function createSlot(a: AccountSave, index: number, name: string, classId: Id, createdAt = 0): void {
  checkIndex(index);
  if (a.slots[index]) throw new Error(`slot ${index} is occupied`);
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new Error('slot name is empty');
  if (trimmed.length > MAX_NAME_LENGTH) throw new Error(`slot name longer than ${MAX_NAME_LENGTH}`);
  if (!parseId(classId)) throw new Error(`invalid class id: ${classId}`);
  if (!Number.isFinite(createdAt) || createdAt < 0) throw new Error(`invalid creation time: ${createdAt}`);
  a.slots[index] = { name: trimmed, classId, hero: null, parked: [], counters: {}, createdAt };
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
  /** One readable line per problem: a mod that is not loaded, an unplayable character. */
  warnings: string[];
  /** Mods the save has content of (or was written with) that are not loaded, sorted. */
  missingMods: string[];
  /** Indices of the slots whose class is not loaded: kept, but they cannot play. */
  unplayable: number[];
}

const nsOf = (id: Id): string => id.slice(0, id.indexOf(':'));

/**
 * Fits `a` to the content loaded now, in place, and reports what does not fit. A slot whose class is unknown
 * (its mod is not loaded, or no longer has it) is kept and reported in `unplayable`. Mod save sections
 * (`modData`), the characters' heroes, parked things, the stash and settings are never touched here.
 */
export function reconcileAccount(a: AccountSave, loaded: readonly ModVersion[], regs: Registries): Reconciled {
  const loadedIds = new Set(loaded.map((m) => m.id));
  const kinds = regs.kinds().map((k) => regs.get(k));
  const known = (id: Id): boolean => loadedIds.has(nsOf(id)) && kinds.some((r) => r.has(id));

  const warnings: string[] = [];
  const unplayable: number[] = [];
  const unplayableNs = new Set<string>();
  for (let i = 0; i < a.slots.length; i++) {
    const slot = a.slots[i];
    if (!slot || known(slot.classId)) continue;
    unplayable.push(i);
    unplayableNs.add(nsOf(slot.classId));
  }

  const mentioned = new Set([...Object.keys(a.writtenWith), ...Object.keys(a.modData), ...unplayableNs]);
  const missingMods = [...mentioned].filter((id) => !loadedIds.has(id)).sort();
  for (const id of missingMods) {
    const version = a.writtenWith[id];
    const name = `Mod "${id}"${version === undefined ? '' : ` ${version}`}`;
    if (a.modData[id] !== undefined) warnings.push(`${name} is not loaded; its content in this save (its saved data) is kept until it is back.`);
    // Otherwise only a character's class names it (reported below), or the save was merely written with it.
    else if (version !== undefined) warnings.push(`${name} is not loaded (this save was written with it).`);
  }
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
  version: 2,
  schema: z.object({
    slot: slotSchema.refine((s) => validName(s.name), `name must be 1..${MAX_NAME_LENGTH} characters without surrounding spaces`),
    writtenWith: z.record(z.string(), z.string()),
  }),
  migrate: {
    // v2: a lane-runner character becomes a hero, as in AccountSaveDef v3.
    1: (old: unknown) => (isRecord(old) ? { ...old, slot: slotFromRunner(old.slot) } : old),
  },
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
