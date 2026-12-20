import { z } from 'zod';
import { parseId, type Id } from '../ids';
import type { Versioned } from './codec';

export const SLOT_COUNT = 6;
export const MAX_NAME_LENGTH = 24;

export interface SlotSave {
  name: string;
  classId: Id;
  metaCurrency: number;
  treeNodes: Id[];
  stats: { runs: number; wins: number; bestDistance: number; kills: number };
}

export interface AccountSave {
  slots: (SlotSave | null)[];
  activeSlot: number | null;
  unlocks: Id[];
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
  stats: z.object({ runs: count, wins: count, bestDistance: count, kills: count }),
});

const accountSchema: z.ZodType<AccountSave> = z.object({
  slots: z.array(slotSchema.nullable()).length(SLOT_COUNT),
  activeSlot: z.number().int().min(0).max(SLOT_COUNT - 1).nullable(),
  unlocks: z.array(idSchema),
  settings: z.record(z.string(), z.unknown()),
  mods: z.object({ order: z.array(z.string()), disabled: z.array(z.string()) }),
  writtenWith: z.record(z.string(), z.string()),
  modData: z.record(z.string(), z.object({ v: z.number().int(), data: z.custom<unknown>(() => true) })),
});

export const AccountSaveDef: Versioned<AccountSave> = {
  version: 1,
  schema: accountSchema,
  migrate: {},
};

export function newAccount(): AccountSave {
  return {
    slots: Array.from({ length: SLOT_COUNT }, () => null),
    activeSlot: null,
    unlocks: [],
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
