/**
 * The hub's vendors (`vendors`) and tonics (`tonics`) as data, and every transaction they make, on the hero alone.
 * Pure: no world access (registries come in as an `ItemRegs` view).
 *
 * A vendor is a post of the hub: its model, its place among the posts (`order`, and a column `x` if it wants one),
 * the screen it opens (`core:shop` by default: a vendor that is only data gets the shop), and what it trades:
 * - `stock`: items rolled from a loot table, sold at their value times `markup`;
 * - `services`: small operations described by data — `sell` (items for gold, at their value times `share`),
 *   `upgrade` (an item's level, gold and materials by a growing cost), `reroll` (one chosen affix becomes another of
 *   its kind), `salvage` (an item into materials by its rarity), `potion` (a rank of the potion's heal or charges) and
 *   `tonics` (single-delve draughts, `tonics` entries).
 *
 * Money rules. An item's value (`itemValue`) is its level and rarity by core's economy settings, never its upgrades:
 * an upgrade never pays back in a sale. Buying costs at least the value (`markup >= 1`) and selling pays at most
 * it (`share <= 1`), so no round trip makes gold; mod data that would (a markup below 1, a share above 1, a negative
 * price) is refused by the schema. Every cost is a whole number in `0..PURSE_MAX` (a cost that grows past it is
 * PURSE_MAX, so it is refused for want of gold, never NaN or Infinity).
 *
 * Every transaction checks everything first and then changes the hero at once: a refusal changes nothing, a second
 * press on what is gone is refused (`empty`, `sold_out`), a purchase into a full bag is refused before the gold is
 * taken, and a sale or a salvage the purse cannot hold whole is refused (`purse_full`), so an item never goes for less
 * than its price or yield. What is worn is never sold or salvaged (`worn`: take it off first); it can be upgraded and rerolled.
 *
 * The stock (`rollStock`) is rolled from the hero's delve count, its slot and the vendor's id, at the item level of the deepest
 * depth the hero reached: the same on every reload, and anew after every delve (`settleDelve` counts it and forgets
 * what was bought, `HeroSave.shop`). Reloading cannot roll it again; only another delve does.
 */

import { IdSchema, RefSchema, createRng, z, type Id, type Rng } from '@openascii/sdk';
import { PURSE_MAX, POTION_START, RARITIES, type EquipSlot, type HeroSave, type ItemInstance, type Rarity } from './hero';
import { ITEM_LIMITS, ModifierSpecSchema, UPGRADE_LIMITS, affixFits, markedCells, rollAffix, type AffixDef, type ItemBase, type ItemRegs } from './items';
import { rollLoot, type Drop } from './loot';

/** The screen a vendor opens when its data names none: the shop, which trades what the data describes. */
export const SHOP_SCREEN = 'core:shop' as Id;

/** Bounds of vendor and tonic data (mod data is untrusted). */
export const VENDOR_LIMITS = Object.freeze({
  /** Items one vendor offers at a time. */
  maxStock: 8,
  /** Services of one vendor. */
  maxServices: 6,
  /** Tonics one vendor offers (the rest of its tag is not shown). */
  maxTonics: 5,
  maxMarkup: 100,
  /** The largest base price or cost in data. */
  maxPrice: 1e6,
  /** The largest growth of a cost per rank. */
  maxGrowth: 10,
  /** The largest amount of a material in one cost or yield. */
  maxAmount: 999,
  /** Materials one salvage gives per rarity. */
  maxYields: 4,
  /** Most potion charges the Alchemist may give. */
  maxCharges: 10,
  /** Column of the hub's world a post may stand on. */
  maxX: 400,
  /** Item levels a stock adds per depth reached. */
  maxIlvlPerDepth: 100,
});
const V = VENDOR_LIMITS;

/** Tonics a hero can carry into one delve. */
export const TONIC_SLOTS = 2;

/** How an item is valued (core's settings `economy`): `(valueBase + valuePerIlvl × ilvl) × rarity`. */
export interface Economy {
  valueBase: number;
  valuePerIlvl: number;
  rarity: Readonly<Record<Rarity, number>>;
}
export const ECONOMY_DEFAULTS: Readonly<Economy> = Object.freeze({
  valueBase: 4,
  valuePerIlvl: 2,
  rarity: Object.freeze({ common: 1, magic: 2.5, rare: 6, unique: 15 }),
});

const price = z.number().int().min(0).max(V.maxPrice);
const amount = z.number().int().min(1).max(V.maxAmount);
/** A cost growing by rank: `base × growth^rank`, rounded. */
const CostSchema = z.object({ base: z.number().min(0).max(V.maxPrice), growth: z.number().min(1).max(V.maxGrowth).default(1) });
export type Cost = z.infer<typeof CostSchema>;

export const ServiceSchema = z.discriminatedUnion('type', [
  /** Buys items from the hero's bag for their value × `share`. */
  z.object({ type: z.literal('sell'), share: z.number().min(0).max(1).default(0.25) }),
  /** An item's level +1 (up to `UPGRADE_LIMITS.max`), for gold and, when `material` is set, that material, both growing with the level. */
  z.object({ type: z.literal('upgrade'), gold: CostSchema, material: IdSchema.optional(), materials: CostSchema.default({ base: 1, growth: 1 }) }),
  /** One chosen affix becomes another of its kind fitting the item, with fresh rolls, for `amount` of `material` and `gold`. */
  z.object({ type: z.literal('reroll'), material: IdSchema, amount, gold: price.default(0) }),
  /** An item into materials by its rarity. */
  z.object({
    type: z.literal('salvage'),
    yields: z.partialRecord(z.enum(RARITIES), z.array(z.object({ material: IdSchema, amount })).max(V.maxYields)),
  }),
  /** A rank of the potion: `field` grows by `step` up to `max`, for gold growing with the ranks taken. */
  z
    .object({ type: z.literal('potion'), field: z.enum(['heal', 'charges']), step: z.number().gt(0).max(1), max: z.number().gt(0).max(V.maxCharges), gold: CostSchema })
    .refine((p) => p.field === 'charges' || p.max <= 1, 'the heal is a share of life: its max is at most 1')
    .refine((p) => p.field === 'heal' || Number.isInteger(p.step), 'charges grow by whole numbers'),
  /** Sells the tonics of an id or tag (`tonics` entries). */
  z.object({ type: z.literal('tonics'), tonics: RefSchema }),
]);
export type ServiceDef = z.infer<typeof ServiceSchema>;
export type ServiceType = ServiceDef['type'];

export const StockSchema = z.object({
  /** The loot table (or tag of tables) the stock is rolled from; only its items are offered. */
  table: RefSchema,
  size: z.number().int().min(0).max(V.maxStock),
  /** Price as a multiple of the item's value. */
  markup: z.number().min(1).max(V.maxMarkup).default(4),
  /** Item levels per depth reached, and added to them. */
  ilvlPerDepth: z.number().min(0).max(V.maxIlvlPerDepth).default(1.5),
  ilvlBonus: z.number().int().min(-ITEM_LIMITS.maxIlvl).max(ITEM_LIMITS.maxIlvl).default(0),
});
export type StockDef = z.infer<typeof StockSchema>;

/** A post of the hub (`vendors`). */
export const VendorDefSchema = z.object({
  name: z.string().min(1),
  /** One line under its name in the hub. */
  desc: z.string().default(''),
  sprite: IdSchema,
  /** Its model's palette (a palette name or a `palettes` entry). */
  palette: z.string().min(1).optional(),
  /** The screen it opens (given the vendor's id). */
  screen: IdSchema.default(SHOP_SCREEN),
  /** Posts stand left to right by `order`. */
  order: z.number().finite(),
  /** The column of the hub's world it stands on; absent: after the post before it. */
  x: z.number().int().min(0).max(V.maxX).optional(),
  stock: StockSchema.optional(),
  services: z.array(ServiceSchema).max(V.maxServices).default([]),
});
export type VendorDef = z.infer<typeof VendorDefSchema>;

/** A single-delve draught (`tonics`): its modifiers are on the hero for the next delve. */
export const TonicDefSchema = z.object({
  name: z.string().min(1),
  icon: z.string().refine((s) => [...s].length === 1, 'must be one glyph'),
  desc: z.string().default(''),
  price: price,
  mods: z.array(ModifierSpecSchema).min(1).max(ITEM_LIMITS.maxMods),
});
export type TonicDef = z.infer<typeof TonicDefSchema>;

/** Why a transaction was refused. */
export type Refusal =
  | 'empty'
  | 'gold'
  | 'materials'
  | 'bag_full'
  | 'sold_out'
  | 'worn'
  | 'missing'
  | 'purse_full'
  | 'maxed'
  | 'no_affix'
  | 'tonic_held'
  | 'tonics_full'
  | 'none_marked';
export type Outcome = { ok: true } | { ok: false; reason: Refusal };
const OK: Outcome = Object.freeze({ ok: true });
const no = (reason: Refusal): Outcome => ({ ok: false, reason });

/** Where an item the hero holds is: a bag cell or a worn slot. */
export type Place = { kind: 'bag'; cell: number } | { kind: 'worn'; slot: EquipSlot };

/** The item at `p`, or null. */
export const itemAt = (h: HeroSave, p: Place): ItemInstance | null => (p.kind === 'bag' ? (h.bag[p.cell] ?? null) : (h.equipped[p.slot] ?? null));

/** A whole number in `0..PURSE_MAX`; anything not finite, or past it, is PURSE_MAX (a cost no purse meets). */
const cost = (v: number): number => (Number.isFinite(v) ? Math.min(PURSE_MAX, Math.max(0, Math.round(v))) : PURSE_MAX);
/** `c` at `rank`. */
export const growCost = (c: Cost, rank: number): number => cost(c.base * c.growth ** Math.max(0, rank));

/** What an item is worth to a vendor: its level and rarity, never its upgrades. */
export function itemValue(it: ItemInstance, e: Economy): number {
  const v = (e.valueBase + e.valuePerIlvl * it.ilvl) * (e.rarity[it.rarity] ?? 0);
  return Number.isFinite(v) ? Math.min(PURSE_MAX, Math.max(0, Math.round(v))) : 0;
}
/** What a vendor asks for `it` from its stock: at least 1. */
export const stockPrice = (it: ItemInstance, s: StockDef, e: Economy): number => Math.max(1, cost(Math.ceil(itemValue(it, e) * s.markup)));
/** What a vendor pays for `it`. */
export const sellPrice = (it: ItemInstance, share: number, e: Economy): number => Math.max(0, Math.floor(itemValue(it, e) * Math.min(1, Math.max(0, share))));

const has = (h: HeroSave, material: Id, n: number): boolean => (h.materials[material] ?? 0) >= n;
function spend(h: HeroSave, material: Id, n: number): void {
  const left = (h.materials[material] ?? 0) - n;
  if (left > 0) h.materials[material] = left;
  else delete h.materials[material];
}
const gain = (h: HeroSave, material: Id, n: number): void => {
  h.materials[material] = Math.min(PURSE_MAX, (h.materials[material] ?? 0) + n);
};

/** What the stock needs besides the vendor and the hero. */
export interface StockCtx {
  regs: ItemRegs;
  /** The character's slot: two characters with the same delve count are not offered the same wares. */
  slot: number;
  rarityWeights: Readonly<Record<Rarity, number>>;
}

/** The deepest depth the hero reached in any dungeon (1 when none). */
export const deepest = (h: HeroSave): number => Math.max(1, ...Object.values(h.unlocked).filter((d) => Number.isFinite(d)));

/**
 * The vendor `id`'s stock now: `size` places, each the first item a roll of its table gives (null when the roll gives
 * none, or the place was bought since the last delve). Rolled from the hero's delve count and the vendor's id.
 */
export function rollStock(id: Id, s: StockDef, h: HeroSave, ctx: StockCtx): (ItemInstance | null)[] {
  const rng = createRng(h.delves).fork(id).fork(`slot${ctx.slot}`);
  const bought = h.shop[id] ?? [];
  const drops: Drop[] = [];
  const out: (ItemInstance | null)[] = [];
  const loot = { regs: ctx.regs, depth: deepest(h), ilvlPerDepth: s.ilvlPerDepth, goldPerDepth: 0, findGold: 0, findItems: 0, rarityWeights: ctx.rarityWeights };
  for (let i = 0; i < s.size; i++) {
    drops.length = 0;
    rollLoot(s.table, loot, rng.fork(`stock${i}`), drops);
    const d = drops.find((x) => x.kind === 'item');
    let it = d?.kind === 'item' ? d.item : null;
    if (it !== null && s.ilvlBonus !== 0) it = { ...it, ilvl: Math.max(1, Math.min(ITEM_LIMITS.maxIlvl, it.ilvl + s.ilvlBonus)) };
    out.push(bought.includes(i) ? null : it);
  }
  return out;
}

/** Buys place `index` of `stock` (vendor `id`) for `price`: into the first free cell, remembered as bought. */
export function buyStock(h: HeroSave, id: Id, index: number, stock: readonly (ItemInstance | null)[], price: number): { ok: true; cell: number } | { ok: false; reason: Refusal } {
  const it = stock[index];
  if (it === null || it === undefined || (h.shop[id] ?? []).includes(index)) return { ok: false, reason: 'sold_out' };
  if (h.gold < price) return { ok: false, reason: 'gold' };
  const cell = h.bag.indexOf(null);
  if (cell < 0) return { ok: false, reason: 'bag_full' };
  h.gold -= price;
  h.bag[cell] = structuredClone(it);
  (h.shop[id] ??= []).push(index);
  return { ok: true, cell };
}

/** Sells what is in bag place `p` for `price`. */
export function sell(h: HeroSave, p: Place, price: number): Outcome {
  if (p.kind === 'worn') return itemAt(h, p) === null ? no('empty') : no('worn');
  if (itemAt(h, p) === null) return no('empty');
  if (h.gold + price > PURSE_MAX) return no('purse_full');
  h.bag[p.cell] = null;
  h.gold += price;
  return OK;
}

/** The next upgrade of `it`: gold, and the material and amount (none: `material` undefined). */
export function upgradeCost(it: ItemInstance, svc: Extract<ServiceDef, { type: 'upgrade' }>): { gold: number; material?: Id; materials: number } {
  const rank = it.upgrade;
  const gold = growCost(svc.gold, rank);
  return svc.material === undefined ? { gold, materials: 0 } : { gold, material: svc.material, materials: Math.max(1, growCost(svc.materials, rank)) };
}

/** Upgrades the item at `p` by one level. */
export function upgrade(h: HeroSave, p: Place, svc: Extract<ServiceDef, { type: 'upgrade' }>, regs: ItemRegs): Outcome {
  const it = itemAt(h, p);
  if (it === null) return no('empty');
  if (regs.get<ItemBase>('items', it.base) === undefined) return no('missing');
  if (it.upgrade >= UPGRADE_LIMITS.max) return no('maxed');
  const c = upgradeCost(it, svc);
  if (h.gold < c.gold) return no('gold');
  if (c.material !== undefined && !has(h, c.material, c.materials)) return no('materials');
  h.gold -= c.gold;
  if (c.material !== undefined) spend(h, c.material, c.materials);
  it.upgrade++;
  return OK;
}

/** What a reroll costs. */
export const rerollCost = (svc: Extract<ServiceDef, { type: 'reroll' }>): { gold: number; material: Id; materials: number } => ({ gold: svc.gold, material: svc.material, materials: svc.amount });

/**
 * Rerolls affix `affix` of the item at `p`: it becomes another affix of its kind that fits the item and is not on it
 * yet (weighted as drops are), with fresh rolls; when none other fits, its own numbers are rolled again.
 */
export function reroll(h: HeroSave, p: Place, affix: number, svc: Extract<ServiceDef, { type: 'reroll' }>, regs: ItemRegs, rng: Rng): Outcome {
  const it = itemAt(h, p);
  if (it === null) return no('empty');
  const a = it.affixes[affix];
  if (a === undefined) return no('no_affix');
  const base = regs.get<ItemBase>('items', it.base);
  const own = regs.get<AffixDef>('affixes', a.id);
  if (base === undefined || own === undefined) return no('missing');
  const c = rerollCost(svc);
  if (h.gold < c.gold) return no('gold');
  if (!has(h, c.material, c.materials)) return no('materials');
  const others = regs.ids('affixes').filter((id) => {
    if (it.affixes.some((x) => x.id === id)) return false;
    const def = regs.get<AffixDef>('affixes', id)!;
    return def.kind === own.kind && affixFits(regs, def, it.base, base, it.ilvl);
  });
  const id = rng.pickWeighted(others, (x) => regs.get<AffixDef>('affixes', x)!.weight) ?? a.id;
  h.gold -= c.gold;
  spend(h, c.material, c.materials);
  it.affixes[affix] = { id, rolls: rollAffix(regs.get<AffixDef>('affixes', id)!, rng) };
  return OK;
}

/** The materials salvaging `it` gives. */
export const salvageYield = (it: ItemInstance, svc: Extract<ServiceDef, { type: 'salvage' }>): readonly { material: Id; amount: number }[] => svc.yields[it.rarity] ?? [];

/** Salvages what is in bag place `p` into materials. */
export function salvage(h: HeroSave, p: Place, svc: Extract<ServiceDef, { type: 'salvage' }>): Outcome {
  if (p.kind === 'worn') return itemAt(h, p) === null ? no('empty') : no('worn');
  const it = itemAt(h, p);
  if (it === null) return no('empty');
  const yields = salvageYield(it, svc);
  // The purse must hold all of it: an item is never broken down for less than its yield.
  for (const y of yields) {
    const total = yields.reduce((n, o) => (o.material === y.material ? n + o.amount : n), h.materials[y.material] ?? 0);
    if (total > PURSE_MAX) return no('purse_full');
  }
  h.bag[p.cell] = null;
  for (const y of yields) gain(h, y.material, y.amount);
  return OK;
}

/**
 * Sells every bag item marked as junk, each for `priceOf` it: all of them or none — refused (`purse_full`, nothing
 * changed) when the purse cannot hold the whole sum, and `none_marked` when nothing is marked.
 */
export function sellMarked(h: HeroSave, priceOf: (it: ItemInstance) => number): { ok: true; count: number; gold: number } | { ok: false; reason: Refusal } {
  const cells = markedCells(h);
  if (cells.length === 0) return { ok: false, reason: 'none_marked' };
  let gold = 0;
  for (const k of cells) gold += priceOf(h.bag[k]!);
  if (h.gold + gold > PURSE_MAX) return { ok: false, reason: 'purse_full' };
  for (const k of cells) h.bag[k] = null;
  h.gold += gold;
  return { ok: true, count: cells.length, gold };
}

/**
 * Salvages every bag item marked as junk: all of them or none — refused (`purse_full`, nothing changed) when the
 * purse cannot hold all of a material they give, and `none_marked` when nothing is marked. `materials`: what they gave.
 */
export function salvageMarked(h: HeroSave, svc: Extract<ServiceDef, { type: 'salvage' }>): { ok: true; count: number; materials: Record<Id, number> } | { ok: false; reason: Refusal } {
  const cells = markedCells(h);
  if (cells.length === 0) return { ok: false, reason: 'none_marked' };
  const materials: Record<Id, number> = {};
  for (const k of cells) for (const y of salvageYield(h.bag[k]!, svc)) materials[y.material] = (materials[y.material] ?? 0) + y.amount;
  for (const [m, n] of Object.entries(materials) as [Id, number][]) if ((h.materials[m] ?? 0) + n > PURSE_MAX) return { ok: false, reason: 'purse_full' };
  for (const k of cells) h.bag[k] = null;
  for (const [m, n] of Object.entries(materials) as [Id, number][]) gain(h, m, n);
  return { ok: true, count: cells.length, materials };
}

/** Ranks of `svc` the hero's potion has (from where a new hero's starts). */
export const potionRank = (h: HeroSave, svc: Extract<ServiceDef, { type: 'potion' }>): number =>
  Math.max(0, Math.round((h.potion[svc.field] - POTION_START[svc.field]) / svc.step));
/** The next rank's price. */
export const potionCost = (h: HeroSave, svc: Extract<ServiceDef, { type: 'potion' }>): number => growCost(svc.gold, potionRank(h, svc));
/** Shares are kept to this many places, so steps add up exactly. */
const SHARE_PLACES = 1e4;
/** The value the next rank gives (the current one at the maximum). */
export const potionNext = (h: HeroSave, svc: Extract<ServiceDef, { type: 'potion' }>): number =>
  Math.round(Math.min(svc.max, h.potion[svc.field] + svc.step) * SHARE_PLACES) / SHARE_PLACES;

/** A rank of the potion. */
export function improvePotion(h: HeroSave, svc: Extract<ServiceDef, { type: 'potion' }>): Outcome {
  if (h.potion[svc.field] >= svc.max) return no('maxed');
  const gold = potionCost(h, svc);
  if (h.gold < gold) return no('gold');
  h.gold -= gold;
  h.potion[svc.field] = potionNext(h, svc);
  return OK;
}

/** Buys tonic `id` for the next delve. */
export function buyTonic(h: HeroSave, id: Id, def: TonicDef): Outcome {
  if (h.tonics.includes(id)) return no('tonic_held');
  if (h.tonics.length >= TONIC_SLOTS) return no('tonics_full');
  if (h.gold < def.price) return no('gold');
  h.gold -= def.price;
  h.tonics.push(id);
  return OK;
}
