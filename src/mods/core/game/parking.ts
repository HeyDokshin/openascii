/**
 * Items set aside: an item whose base, unique or any affix is not loaded (its mod is missing), or that cannot be as
 * stored (more affixes than its rarity has, …), is moved whole — every roll kept — out of the hero into its slot's
 * `parked` list (`SlotSave.parked`), and out of the account's `stash` into `parkedStash`. It is never deleted and
 * never shown as a broken row. When it can be read again (its mod is back), it returns exactly as it was (but for a
 * junk mark, which belongs to the bag and is dropped when the item is set aside): to the
 * slot it was worn in when that slot is free (and the two-handed rule allows it), else to the first free bag cell,
 * else it stays aside until there is room. Pure: no world access.
 *
 * Other saved item data is untrusted too: kept items have their level and rolls pulled into range
 * (`sanitizeItem`); an item worn in a slot that does not fit its base, or an off-hand beside a two-handed weapon,
 * goes to the bag; a bag of the wrong length is made `BAG_SIZE` cells long, and what does not fit is set aside
 * (from the bag) until there is room — nothing is lost.
 */

import { SaveError, decode, encode, z, type Versioned } from '@openascii/sdk';
import { BAG_SIZE, EQUIP_SLOTS, ItemInstanceSchema, type EquipSlot, type HeroSave, type ItemInstance } from './hero';
import { itemState, sanitizeItem, unmark, type ItemBase, type ItemRegs, type ItemState } from './items';

/** Cells of the account's stash, shared by every character (see `stash.ts`). */
export const STASH_SIZE = 48;

/** Marks core's parked items among whatever else a slot may hold aside. */
export const PARKED_ITEM_KIND = 'core:item';

/** Where a parked item was. */
export type ParkedFrom = 'bag' | EquipSlot;

/** An item set aside from a hero. */
export interface ParkedItem {
  kind: typeof PARKED_ITEM_KIND;
  from: ParkedFrom;
  item: ItemInstance;
}

/** Persisted shape of a `SlotSave.parked` entry holding one of core's items, `{ v, data }`. */
export const ParkedItemDef: Versioned<ParkedItem> = {
  version: 1,
  schema: z.object({ kind: z.literal(PARKED_ITEM_KIND), from: z.enum(['bag', ...EQUIP_SLOTS]), item: ItemInstanceSchema }) as z.ZodType<ParkedItem>,
  migrate: {},
};

/** Persisted shape of an `AccountSave.stash` (and `parkedStash`) entry: one item, `{ v, data }`. */
export const StoredItemDef: Versioned<ItemInstance> = { version: 1, schema: ItemInstanceSchema, migrate: {} };

/**
 * What a reconcile did, told apart by what brings the items back: set aside because their content's mod is not
 * loaded (`parked`: back with it), because they cannot be as stored (`invalid`: kept, but nothing brings them back
 * unless the content changes so they fit; for the stash also entries that are not readable items at all), or for want
 * of a bag cell (`noRoom`: back when there is one); items returned; whether anything changed.
 */
export interface ItemsReconciled {
  parked: number;
  invalid: number;
  noRoom: number;
  restored: number;
  changed: boolean;
}

/** `decode`, or undefined when the value is not one (a `SaveError`). */
function tryDecode<T>(def: Versioned<T>, raw: unknown): T | undefined {
  try {
    return decode(def, raw);
  } catch (err) {
    if (err instanceof SaveError) return undefined;
    throw err;
  }
}

/** The equip slots an item of slot `slot` may be worn in. */
const fits = (equip: EquipSlot, slot: ItemBase['slot']): boolean => (slot === 'ring' ? equip === 'ring1' || equip === 'ring2' : equip === slot);

const baseOf = (regs: ItemRegs, it: ItemInstance): ItemBase | undefined => regs.get<ItemBase>('items', it.base);

/**
 * Whether `it` may be worn in `slot` of `h` now: the slot is free and fits, and no two-handed weapon is in the way
 * (`keepWeapon`: a two-handed weapon wins over a worn off-hand, which is then moved instead).
 */
function canWear(h: HeroSave, slot: EquipSlot, it: ItemInstance, regs: ItemRegs, keepWeapon = false): boolean {
  const base = baseOf(regs, it);
  if (base === undefined || h.equipped[slot] !== undefined || !fits(slot, base.slot)) return false;
  if (slot === 'offhand') {
    const w = h.equipped.weapon;
    return w === undefined || baseOf(regs, w)?.twoHanded !== true;
  }
  return keepWeapon || !(slot === 'weapon' && base.twoHanded && h.equipped.offhand !== undefined);
}

/**
 * Fits hero `h` to the content loaded now (`regs`), in place: sets aside into `parked` what cannot be read, keeps
 * the rest in shape, and returns what `parked` holds that can be read again. Entries of `parked` that are not core's
 * items are left as they are.
 */
export function reconcileHeroItems(h: HeroSave, parked: unknown[], regs: ItemRegs): ItemsReconciled {
  const r: ItemsReconciled = { parked: 0, invalid: 0, noRoom: 0, restored: 0, changed: false };
  /** Sets `item` aside; `why` is its state (`missing`, `invalid`) or `room` when it only has no cell. */
  const park = (item: ItemInstance, from: ParkedFrom, why: ItemState | 'room'): void => {
    parked.push(encode(ParkedItemDef, { kind: PARKED_ITEM_KIND, from, item: unmark(item) }));
    if (why === 'invalid') r.invalid++;
    else if (why === 'room') r.noRoom++;
    else r.parked++;
    r.changed = true;
  };
  /** Into the first free cell, else aside (from the bag). */
  const stow = (item: ItemInstance): void => {
    const i = h.bag.indexOf(null);
    if (i >= 0) h.bag[i] = item;
    else park(item, 'bag', 'room');
    r.changed = true;
  };

  // The bag is BAG_SIZE cells: extra cells' items move into free cells (or aside).
  if (h.bag.length !== BAG_SIZE) {
    const extra = h.bag.slice(BAG_SIZE);
    h.bag.length = Math.min(h.bag.length, BAG_SIZE);
    while (h.bag.length < BAG_SIZE) h.bag.push(null);
    r.changed = true;
    for (const it of extra) if (it !== null) stow(it);
  }
  for (const slot of EQUIP_SLOTS) {
    const it = h.equipped[slot];
    if (it === undefined) continue;
    const state = itemState(it, regs);
    if (state !== 'ok') {
      delete h.equipped[slot];
      park(it, slot, state);
      continue;
    }
    if (sanitizeItem(it, regs)) r.changed = true;
  }
  for (const slot of EQUIP_SLOTS) {
    const it = h.equipped[slot];
    if (it === undefined) continue;
    delete h.equipped[slot];
    if (canWear(h, slot, it, regs, true)) h.equipped[slot] = it;
    else stow(it);
  }
  for (let i = 0; i < h.bag.length; i++) {
    const it = h.bag[i];
    if (it === null || it === undefined) continue;
    const state = itemState(it, regs);
    if (state !== 'ok') {
      h.bag[i] = null;
      park(it, 'bag', state);
    } else if (sanitizeItem(it, regs)) r.changed = true;
  }

  // What can be read again comes back.
  for (let k = 0; k < parked.length; ) {
    const p = tryDecode(ParkedItemDef, parked[k]);
    if (p === undefined || itemState(p.item, regs) !== 'ok') {
      k++;
      continue;
    }
    const cell = h.bag.indexOf(null);
    if (p.from !== 'bag' && canWear(h, p.from, p.item, regs)) h.equipped[p.from] = p.item;
    else if (cell >= 0) h.bag[cell] = p.item;
    else {
      k++;
      continue;
    }
    sanitizeItem(p.item, regs);
    parked.splice(k, 1);
    r.restored++;
    r.changed = true;
  }
  return r;
}

/**
 * The account's stash, the same way: entries that are not readable items of loaded content (missing mods, or not
 * items at all) move, untouched, to `parkedStash`; entries there that read as such items come back (at the end)
 * while the stash has room (`STASH_SIZE`), else they wait. Readable items past `STASH_SIZE` (a hand-edited save) are
 * set aside too, for want of room (`noRoom`), and come back the same way.
 */
export function reconcileStash(account: { stash: unknown[]; parkedStash: unknown[] }, regs: ItemRegs): ItemsReconciled {
  const r: ItemsReconciled = { parked: 0, invalid: 0, noRoom: 0, restored: 0, changed: false };
  const usable = (raw: unknown): ItemInstance | undefined => {
    const it = tryDecode(StoredItemDef, raw);
    return it !== undefined && itemState(it, regs) === 'ok' ? it : undefined;
  };
  /** Why an entry that is not usable is: its mod is not loaded (`missing`), or it cannot be read as an item. */
  const missing = (raw: unknown): boolean => {
    const it = tryDecode(StoredItemDef, raw);
    return it !== undefined && itemState(it, regs) === 'missing';
  };
  const back: unknown[] = [];
  let room = STASH_SIZE - account.stash.length;
  for (let k = 0; k < account.parkedStash.length; ) {
    const it = room > 0 ? usable(account.parkedStash[k]) : undefined;
    if (it === undefined) {
      k++;
      continue;
    }
    room--;
    sanitizeItem(it, regs);
    back.push(encode(StoredItemDef, it));
    account.parkedStash.splice(k, 1);
    r.restored++;
  }
  for (let k = 0; k < account.stash.length; ) {
    const raw = account.stash[k];
    const it = usable(raw);
    if (it === undefined) {
      account.parkedStash.push(raw);
      account.stash.splice(k, 1);
      if (missing(raw)) r.parked++;
      else r.invalid++;
      continue;
    }
    if (sanitizeItem(it, regs)) {
      account.stash[k] = encode(StoredItemDef, it);
      r.changed = true;
    }
    k++;
  }
  // Past the stash's size (only a hand-edited save gets there): aside until there is room.
  if (account.stash.length + back.length > STASH_SIZE) {
    const extra = account.stash.splice(STASH_SIZE);
    account.parkedStash.push(...extra);
    r.noRoom += extra.length;
  }
  account.stash.push(...back);
  if (r.parked > 0 || r.invalid > 0 || r.restored > 0 || r.noRoom > 0) r.changed = true;
  return r;
}
