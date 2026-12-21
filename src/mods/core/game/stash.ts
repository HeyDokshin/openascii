/**
 * The account's stash (`AccountSave.stash`, shared by every character): `STASH_SIZE` places of items, each stored as
 * its own versioned value (`StoredItemDef`). Items move between a hero's bag and the stash in one step that changes
 * both at once — the caller writes the hero into its slot in the same step and asks for one save of the account,
 * which holds both — so no save can see an item in both places or in neither. Entries core cannot read (their mod is
 * not loaded) are kept aside in `parkedStash` by `reconcileStash` and are never listed or taken. Pure: no world access.
 *
 * A junk mark is the bag's own (`ItemInstance.junk`): an item put in the stash loses it, and comes back unmarked.
 *
 * An exported character (`exportSlot`) is its slot only: its hero's own gear and what it set aside, never the stash.
 */

import { SaveError, decode, encode } from '@openascii/sdk';
import type { HeroSave, ItemInstance } from './hero';
import { unmark } from './items';
import { STASH_SIZE, StoredItemDef } from './parking';

export { STASH_SIZE };

/** The two arrays of the account the stash is. */
export interface StashHolder {
  stash: unknown[];
  parkedStash: unknown[];
}

export type StashOutcome = { ok: true } | { ok: false; reason: 'empty' | 'stash_full' };
export type TakeOutcome = { ok: true; cell: number } | { ok: false; reason: 'empty' | 'bag_full' | 'missing' };

/** The stash's entry `raw` as an item, or null when it cannot be read. */
function read(raw: unknown): ItemInstance | null {
  try {
    return decode(StoredItemDef, raw);
  } catch (err) {
    if (err instanceof SaveError) return null;
    throw err;
  }
}

/** The stash's items, place by place (null: an entry that cannot be read, which `reconcileStash` sets aside). */
export const stashItems = (a: StashHolder): (ItemInstance | null)[] => a.stash.map(read);

/** Puts bag cell `cell` of `h` into the stash (at its end). */
export function toStash(h: HeroSave, cell: number, a: StashHolder): StashOutcome {
  const it = h.bag[cell];
  if (it === null || it === undefined) return { ok: false, reason: 'empty' };
  if (a.stash.length >= STASH_SIZE) return { ok: false, reason: 'stash_full' };
  a.stash.push(encode(StoredItemDef, unmark(structuredClone(it))));
  h.bag[cell] = null;
  return { ok: true };
}

/** Takes stash place `index` into the first free cell of `h`'s bag. */
export function fromStash(h: HeroSave, index: number, a: StashHolder): TakeOutcome {
  if (!(index >= 0 && index < a.stash.length)) return { ok: false, reason: 'empty' };
  const it = read(a.stash[index]);
  if (it === null) return { ok: false, reason: 'missing' };
  const cell = h.bag.indexOf(null);
  if (cell < 0) return { ok: false, reason: 'bag_full' };
  h.bag[cell] = it;
  a.stash.splice(index, 1);
  return { ok: true, cell };
}
