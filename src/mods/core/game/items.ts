/**
 * Items: bases, affixes, uniques and materials as data; rolling an item; what it adds to the stats; equipping it.
 * Pure: no world access (the registries are passed in as an `ItemRegs` view).
 *
 * An item is stored as ids plus what was rolled for it (`ItemInstance` in `hero.ts`), never as a copy of the
 * definitions: its base (an `items` entry), item level, rarity, a unique's id, its affixes' ids and rolls, and its
 * upgrade level. A rarity fixes how many affixes an item has (`RARITY_AFFIXES`); a unique has none (its numbers are
 * its entry's). An affix applies to a base when its `slots` hold the base's slot, its `itemTags` (when given) hold a
 * tag the base is in, and its `minIlvl` is at most the item level.
 *
 * Roll order (part of the deterministic simulation, so it never changes silently): the base (weighted by `weight`
 * among the candidates whose `minIlvl` fits), then the rarity (weighted; non-common weights grow with `find_items`),
 * then for a unique its entry (weighted among the uniques the level and the candidate bases allow; none: a rare),
 * else the number of affixes and each affix in turn (weighted, at most `perKind` of a kind, never one twice), each
 * with one roll per modifier in order. Whole-number ranges roll whole numbers; others are rounded to hundredths.
 */

import { EffectSpecSchema, IdSchema, TagSchema, z, type Id, type Modifier, type Rng, type StatBlock } from '@openascii/sdk';
import { COMBAT_LIMITS, ColorSchema } from './defs';
import { EQUIP_SLOTS, RARITIES, type EquipSlot, type HeroSave, type ItemInstance, type Rarity } from './hero';
import { damageStat } from './stats';

/** The kinds of item, by where they are worn. Rings fit both ring slots. */
export const ITEM_SLOTS = ['weapon', 'offhand', 'helm', 'armour', 'amulet', 'ring'] as const;
export type ItemSlot = (typeof ITEM_SLOTS)[number];

/** Bounds of item data (mod data and saved items are untrusted). */
export const ITEM_LIMITS = Object.freeze({
  /** Highest item level; a saved one above it is pulled down. */
  maxIlvl: 100,
  /** Modifiers of one base, affix or unique. */
  maxMods: 6,
  /** Largest size of a flat or percentage modifier; `mul` modifiers stay within `minMul..maxMul`. */
  maxValue: 1e5,
  minMul: 0.1,
  maxMul: 10,
  maxWeight: 1e6,
  /** Effects one unique puts on whoever its wearer's blow damages. */
  maxOnHit: 4,
  /** Item tags one affix may name. */
  maxItemTags: 8,
});
const L = ITEM_LIMITS;

/**
 * The Smith's upgrades of an item (`ItemInstance.upgrade`): the highest level, and how much each level adds to its
 * base's own numbers (its implicit modifiers and a weapon's damage), as a share. Affixes and a unique's numbers are
 * not scaled: they are rolled, not forged.
 */
export const UPGRADE_LIMITS = Object.freeze({ max: 10, step: 0.1 });

/** What an item's upgrades multiply its base's numbers by (its level read within `0..max`). */
export const upgradeScale = (it: ItemInstance): number =>
  1 + UPGRADE_LIMITS.step * (Number.isFinite(it.upgrade) ? Math.min(UPGRADE_LIMITS.max, Math.max(0, Math.floor(it.upgrade))) : 0);

/** A base's modifier value scaled by `scale`: a `mul` scales what it adds above 1. */
export const scaledValue = (op: ModOp, value: number, scale: number): number => (op === 'mul' ? 1 + (value - 1) * scale : value * scale);

/** Affixes per rarity: how many, and at most how many of one kind (prefix or suffix) a roll gives. */
export const RARITY_AFFIXES = Object.freeze({
  magic: Object.freeze({ min: 1, max: 2, perKind: 1 }),
  rare: Object.freeze({ min: 3, max: 4, perKind: 2 }),
});

/** Rolls of non-whole ranges are rounded to 1 / this. */
const ROLL_STEP = 100;

const ModOpSchema = z.enum(['flat', 'add_pct', 'mul']);
export type ModOp = z.infer<typeof ModOpSchema>;

const mulOk = (op: ModOp, v: number): boolean => op !== 'mul' || (v >= L.minMul && v <= L.maxMul);
const MUL_MESSAGE = `a "mul" modifier must be within ${L.minMul}..${L.maxMul}`;

/** A fixed stat modifier: `flat` adds, `add_pct` adds a share (0.1 = +10%), `mul` multiplies. */
export const ModifierSpecSchema = z
  .object({ stat: IdSchema, op: ModOpSchema, value: z.number().min(-L.maxValue).max(L.maxValue) })
  .refine((m) => mulOk(m.op, m.value), MUL_MESSAGE);
export type ModifierSpec = z.infer<typeof ModifierSpecSchema>;

/** One glyph. */
const GlyphSchema = z.string().refine((s) => [...s].length === 1, 'must be one glyph');

/** `[min, max]` within `lo..hi`, `min <= max`. */
const span = (lo: number, hi: number) =>
  z.tuple([z.number().min(lo).max(hi), z.number().min(lo).max(hi)]).refine(([a, b]) => a <= b, 'must be [min, max] with min <= max');

/** What a weapon strikes with: a blow of `damage` (rolled per blow within `[min, max]`) of `type`, every `interval` seconds, from `range` columns, or by loosing `projectile`. */
const WeaponSchema = z.object({
  damage: span(0, COMBAT_LIMITS.maxDamage),
  type: IdSchema,
  interval: z.number().min(COMBAT_LIMITS.minInterval).max(COMBAT_LIMITS.maxInterval),
  range: z.number().min(0).max(COMBAT_LIMITS.maxRange),
  projectile: z.object({ sprite: IdSchema, speed: z.number().min(1).max(COMBAT_LIMITS.maxProjectileSpeed) }).optional(),
});
export type WeaponDef = z.infer<typeof WeaponSchema>;

/** An item base (`items`): what an item is before rarity and affixes. */
export const ItemBaseSchema = z
  .object({
    name: z.string().min(1),
    slot: z.enum(ITEM_SLOTS),
    /** A two-handed weapon leaves no hand for the off-hand. */
    twoHanded: z.boolean().default(false),
    /** Modifiers every item of this base has. */
    implicit: z.array(ModifierSpecSchema).max(L.maxMods).default([]),
    /** The glyph it shows in the bag and on the floor. */
    icon: GlyphSchema,
    /** The model drawn on the hero when it is worn (weapons at `hand`, off-hands at `offhand`, helms at `head`); none: nothing is drawn. */
    sprite: IdSchema.optional(),
    /** A palette of that model (its own palette name or a `palettes` entry). */
    palette: z.string().min(1).optional(),
    /** The lowest item level it drops at, and its chance among the bases a drop may be. */
    minIlvl: z.number().int().min(1).max(L.maxIlvl).default(1),
    weight: z.number().min(0).max(L.maxWeight).default(1),
    weapon: WeaponSchema.optional(),
  })
  .refine((b) => (b.weapon !== undefined) === (b.slot === 'weapon'), 'a weapon base needs "weapon", and only a weapon base has it')
  .refine((b) => !b.twoHanded || b.slot === 'weapon', 'only a weapon can be two-handed');
export type ItemBase = z.infer<typeof ItemBaseSchema>;

/** An affix (`affixes`): a prefix or suffix an item of a fitting base may roll, with a range per modifier. */
export const AffixDefSchema = z.object({
  /** A prefix's name is a title (shown in quotes after the base's name); a suffix's an "of …" phrase. */
  name: z.string().min(1),
  kind: z.enum(['prefix', 'suffix']),
  slots: z.array(z.enum(ITEM_SLOTS)).min(1),
  /** The base must be in one of these item tags (e.g. `#core:weapons`); absent: any base of the slots. */
  itemTags: z.array(TagSchema).min(1).max(L.maxItemTags).optional(),
  minIlvl: z.number().int().min(1).max(L.maxIlvl).default(1),
  weight: z.number().min(0).max(L.maxWeight).default(1),
  mods: z
    .array(
      z
        .object({ stat: IdSchema, op: ModOpSchema, range: span(-L.maxValue, L.maxValue) })
        .refine((m) => mulOk(m.op, m.range[0]) && mulOk(m.op, m.range[1]), MUL_MESSAGE),
    )
    .min(1)
    .max(L.maxMods),
});
export type AffixDef = z.infer<typeof AffixDefSchema>;

/** A unique (`uniques`): a hand-made item of a base (an id or a tag of bases) with fixed modifiers. */
export const UniqueDefSchema = z.object({
  name: z.string().min(1),
  base: z.union([IdSchema, TagSchema]),
  minIlvl: z.number().int().min(1).max(L.maxIlvl).default(1),
  weight: z.number().min(0).max(L.maxWeight).default(1),
  mods: z.array(ModifierSpecSchema).max(L.maxMods).default([]),
  /** Effects put on whoever the wearer's blow damages (the effects registry, as skills and enemy attacks use it). */
  onHit: z.array(EffectSpecSchema).max(L.maxOnHit).optional(),
  flavour: z.string().default(''),
  /** The worn model's palette, instead of the base's. */
  palette: z.string().min(1).optional(),
});
export type UniqueDef = z.infer<typeof UniqueDefSchema>;

/** A crafting material (`materials`), counted in the hero's `materials`. */
export const MaterialDefSchema = z.object({ name: z.string().min(1), icon: GlyphSchema, color: ColorSchema });
export type MaterialDef = z.infer<typeof MaterialDefSchema>;

/** What the item code reads of the registries. */
export interface ItemRegs {
  get<T>(kind: string, id: Id): T | undefined;
  resolve(kind: string, ref: Id | `#${string}`): readonly Id[];
  ids(kind: string): readonly Id[];
}

/** What an item roll needs besides the level and the Rng. */
export interface RollCtx {
  regs: ItemRegs;
  /** The bases this drop may be (resolved from the loot entry). */
  bases: readonly Id[];
  /** Relative chance of each rarity before `findItems`. */
  rarityWeights: Readonly<Record<Rarity, number>>;
  /** The finder's `core:find_items`: non-common weights are multiplied by `1 + findItems`. */
  findItems: number;
  /** Rarities below this are not rolled. */
  minRarity?: Rarity;
}

const baseOf = (regs: ItemRegs, id: Id): ItemBase | undefined => regs.get<ItemBase>('items', id);
const affixOf = (regs: ItemRegs, id: Id): AffixDef | undefined => regs.get<AffixDef>('affixes', id);
const uniqueOf = (regs: ItemRegs, id: Id): UniqueDef | undefined => regs.get<UniqueDef>('uniques', id);

/** A weighted pick (weights ≤ 0 never); undefined when nothing has weight. One `rng.next()` per pick. */
function pick<T>(items: readonly T[], weight: (t: T) => number, rng: Rng): T | undefined {
  return rng.pickWeighted(items, (t) => {
    const w = weight(t);
    return Number.isFinite(w) ? w : 0;
  });
}

/** A roll within `[lo, hi]`: whole numbers for a whole-number range, else hundredths. */
function rollIn(lo: number, hi: number, rng: Rng): number {
  const r = rng.next();
  if (Number.isInteger(lo) && Number.isInteger(hi)) return Math.min(hi, lo + Math.floor(r * (hi - lo + 1)));
  return Math.min(hi, Math.max(lo, Math.round((lo + r * (hi - lo)) * ROLL_STEP) / ROLL_STEP));
}

/** Fresh rolls of affix `def`'s modifiers, one per modifier in order (as an item roll gives them). */
export const rollAffix = (def: AffixDef, rng: Rng): number[] => def.mods.map((m) => rollIn(m.range[0], m.range[1], rng));

/** Whether affix `a` may roll on base `baseId` (of `base`) at item level `ilvl`. */
export function affixFits(regs: ItemRegs, a: AffixDef, baseId: Id, base: ItemBase, ilvl: number): boolean {
  if (!a.slots.includes(base.slot) || a.minIlvl > ilvl || !(a.weight > 0)) return false;
  return a.itemTags === undefined || a.itemTags.some((t) => regs.resolve('items', t).includes(baseId));
}

/** The rarity rolled: weights below `minRarity` are 0, the others but common grow with `findItems`. */
function rollRarity(ctx: RollCtx, rng: Rng): Rarity {
  const floor = ctx.minRarity === undefined ? 0 : RARITIES.indexOf(ctx.minRarity);
  const find = Math.max(0, Number.isFinite(ctx.findItems) ? ctx.findItems : 0);
  return pick(RARITIES, (r) => (RARITIES.indexOf(r) < floor ? 0 : ctx.rarityWeights[r] * (r === 'common' ? 1 : 1 + find)), rng) ?? (RARITIES[floor] ?? 'common');
}

/**
 * Rolls an item of level `ilvl` (see the roll order above). null when no base of `ctx.bases` is loaded at that level.
 * A unique that cannot be had falls back to a rare; a magic or rare item that finds fewer affixes than its rarity
 * needs is the rarity its affixes fit (common with none; a rare demoted to magic keeps the first affix of each kind).
 */
export function rollItem(ctx: RollCtx, ilvl: number, rng: Rng): ItemInstance | null {
  const regs = ctx.regs;
  const level = Math.max(1, Math.min(L.maxIlvl, Math.floor(ilvl) || 1));
  const candidates = ctx.bases.filter((id) => {
    const b = baseOf(regs, id);
    return b !== undefined && b.minIlvl <= level;
  });
  const baseId = pick(candidates, (id) => baseOf(regs, id)!.weight, rng);
  if (baseId === undefined) return null;
  let rarity = rollRarity(ctx, rng);
  if (rarity === 'unique') {
    const uniques = regs.ids('uniques').filter((id) => {
      const u = uniqueOf(regs, id)!;
      return u.minIlvl <= level && regs.resolve('items', u.base).some((b) => candidates.includes(b));
    });
    const uid = pick(uniques, (id) => uniqueOf(regs, id)!.weight, rng);
    if (uid !== undefined) {
      const bases = regs.resolve('items', uniqueOf(regs, uid)!.base).filter((b) => candidates.includes(b));
      return { base: bases[rng.int(bases.length)]!, ilvl: level, rarity, unique: uid, affixes: [], upgrade: 0 };
    }
    rarity = 'rare';
  }
  const item: ItemInstance = { base: baseId, ilvl: level, rarity, affixes: [], upgrade: 0 };
  if (rarity === 'common') return item;
  const rule = RARITY_AFFIXES[rarity];
  const count = rule.min + rng.int(rule.max - rule.min + 1);
  const base = baseOf(regs, baseId)!;
  const fitting = regs.ids('affixes').filter((id) => affixFits(regs, affixOf(regs, id)!, baseId, base, level));
  const kinds = { prefix: 0, suffix: 0 };
  for (let n = 0; n < count; n++) {
    const id = pick(fitting, (a) => {
      const def = affixOf(regs, a)!;
      return kinds[def.kind] >= rule.perKind || item.affixes.some((x) => x.id === a) ? 0 : def.weight;
    }, rng);
    if (id === undefined) break;
    const def = affixOf(regs, id)!;
    kinds[def.kind]++;
    item.affixes.push({ id, rolls: rollAffix(def, rng) });
  }
  const n = item.affixes.length;
  item.rarity = n === 0 ? 'common' : n < RARITY_AFFIXES.rare.min ? 'magic' : 'rare';
  // A rare demoted to magic keeps the magic rule: the first affix of each kind, in roll order.
  if (item.rarity === 'magic' && n > 1) {
    const seen = { prefix: 0, suffix: 0 };
    item.affixes = item.affixes.filter((a) => ++seen[affixOf(regs, a.id)!.kind] <= RARITY_AFFIXES.magic.perKind);
  }
  return item;
}

/** The item level of a drop at `depth`: depth 1 is level 1, each depth below adds `perDepth`, plus `bonus`; within `1..maxIlvl`. */
export function itemLevel(depth: number, perDepth: number, bonus = 0): number {
  const d = Number.isFinite(depth) ? Math.max(1, Math.floor(depth)) : 1;
  const per = Number.isFinite(perDepth) ? Math.max(0, perDepth) : 0;
  const v = Math.round(1 + (d - 1) * per + (Number.isFinite(bonus) ? bonus : 0));
  return Math.max(1, Math.min(L.maxIlvl, v));
}

/**
 * - `ok`: every id it names is loaded and its shape fits its rarity;
 * - `missing`: its base, its unique or one of its affixes is not loaded (its mod is gone): it is set aside whole;
 * - `invalid`: it names loaded content but cannot be (more affixes than its rarity has, or more of one kind, an affix
 *   twice, a unique without its entry or with affixes, a non-unique naming a unique): it is set aside too, and stays
 *   aside unless the content changes so that it fits.
 */
export type ItemState = 'ok' | 'missing' | 'invalid';

export function itemState(it: ItemInstance, regs: ItemRegs): ItemState {
  if (baseOf(regs, it.base) === undefined) return 'missing';
  if (it.unique !== undefined && uniqueOf(regs, it.unique) === undefined) return 'missing';
  for (const a of it.affixes) if (affixOf(regs, a.id) === undefined) return 'missing';
  const n = it.affixes.length;
  if (new Set(it.affixes.map((a) => a.id)).size !== n) return 'invalid';
  if (it.rarity === 'unique') return it.unique !== undefined && n === 0 ? 'ok' : 'invalid';
  if (it.unique !== undefined) return 'invalid';
  if (it.rarity === 'common') return n === 0 ? 'ok' : 'invalid';
  const rule = RARITY_AFFIXES[it.rarity];
  if (n < rule.min || n > rule.max) return 'invalid';
  const kinds = { prefix: 0, suffix: 0 };
  for (const a of it.affixes) if (++kinds[affixOf(regs, a.id)!.kind] > rule.perKind) return 'invalid';
  return 'ok';
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Roll `k` of an affix modifier `m`: pulled into its range; a missing one is the minimum. */
const rollOf = (rolls: readonly number[], k: number, range: readonly [number, number]): number => {
  const v = rolls[k];
  return v === undefined || !Number.isFinite(v) ? range[0] : clamp(v, range[0], range[1]);
};

/**
 * Pulls a loaded item into what its definitions allow, in place: its level into `1..maxIlvl`, its upgrade into
 * `0..UPGRADE_LIMITS.max`, each roll into its
 * modifier's range (a missing roll becomes the minimum, rolls past the affix's modifiers are dropped). Returns
 * whether it changed. Affixes that are not loaded are left alone.
 */
export function sanitizeItem(it: ItemInstance, regs: ItemRegs): boolean {
  let changed = false;
  const ilvl = clamp(Math.floor(it.ilvl), 1, L.maxIlvl);
  if (ilvl !== it.ilvl) {
    it.ilvl = ilvl;
    changed = true;
  }
  const upgrade = clamp(Math.floor(it.upgrade), 0, UPGRADE_LIMITS.max);
  if (upgrade !== it.upgrade) {
    it.upgrade = upgrade;
    changed = true;
  }
  for (const a of it.affixes) {
    const def = affixOf(regs, a.id);
    if (def === undefined) continue;
    const rolls = def.mods.map((m, k) => rollOf(a.rolls, k, m.range));
    if (rolls.length !== a.rolls.length || rolls.some((v, k) => v !== a.rolls[k])) {
      a.rolls = rolls;
      changed = true;
    }
  }
  return changed;
}

/** The middle of a weapon's damage range: what it adds to its type's damage stat (each blow rolls within the range). */
export const weaponMid = (w: WeaponDef): number => (w.damage[0] + w.damage[1]) / 2;

/**
 * The stat modifiers item `it` gives, with `source`: its base's implicit ones, its weapon's damage (the middle of
 * the range, on the type's damage stat) — both scaled by its upgrades (`upgradeScale`) — then its unique's or its
 * affixes' (rolls pulled into range). null when its
 * base, unique or an affix is not loaded: it gives nothing then.
 */
export function itemModifiers(it: ItemInstance, regs: ItemRegs, source = ''): Modifier[] | null {
  const base = baseOf(regs, it.base);
  if (base === undefined) return null;
  const out: Modifier[] = [];
  const scale = upgradeScale(it);
  for (const m of base.implicit) out.push({ stat: m.stat, op: m.op, value: scaledValue(m.op, m.value, scale), source });
  if (base.weapon !== undefined) out.push({ stat: damageStat(base.weapon.type), op: 'flat', value: weaponMid(base.weapon) * scale, source });
  if (it.unique !== undefined) {
    const u = uniqueOf(regs, it.unique);
    if (u === undefined) return null;
    for (const m of u.mods) out.push({ stat: m.stat, op: m.op, value: m.value, source });
  }
  for (const a of it.affixes) {
    const def = affixOf(regs, a.id);
    if (def === undefined) return null;
    def.mods.forEach((m, k) => out.push({ stat: m.stat, op: m.op, value: rollOf(a.rolls, k, m.range), source }));
  }
  return out;
}

/** The stat source of what is worn in `slot`. */
export const equipSource = (slot: EquipSlot): string => `equip:${slot}`;

/**
 * Sets the modifiers of everything `h` wears on `stats`, replacing what this did before (each slot is its own
 * source, removed first): equipping and taking off leave nothing behind. An item whose content is not loaded adds
 * nothing.
 */
export function applyEquipment(stats: StatBlock, h: HeroSave, regs: ItemRegs): void {
  for (const slot of EQUIP_SLOTS) {
    const source = equipSource(slot);
    stats.removeSource(source);
    const it = h.equipped[slot];
    if (it === undefined) continue;
    const mods = itemModifiers(it, regs, source);
    if (mods !== null) for (const m of mods) stats.add(m);
  }
}

export type EquipResult = { ok: true; slot: EquipSlot } | { ok: false; reason: 'empty' | 'missing' | 'bag_full' };

/** `it` without a junk mark (the mark lives only in the bag: see `ItemInstance.junk`). */
export function unmark(it: ItemInstance): ItemInstance {
  delete it.junk;
  return it;
}

/** Marks or unmarks the item in bag cell `cell` as junk: its new state, or null for an empty cell. */
export function toggleJunk(h: HeroSave, cell: number): boolean | null {
  const it = h.bag[cell];
  if (it === null || it === undefined) return null;
  if (it.junk === true) delete it.junk;
  else it.junk = true;
  return it.junk === true;
}

/** The bag cells holding an item marked as junk, in bag order. */
export const markedCells = (h: HeroSave): number[] => h.bag.flatMap((it, i) => (it?.junk === true ? [i] : []));

/** Index of the first empty bag cell, or -1. */
export const freeCell = (h: HeroSave): number => h.bag.indexOf(null);

/** Puts `it` in the first empty bag cell; its index, or -1 when the bag is full. */
export function addToBag(h: HeroSave, it: ItemInstance): number {
  const i = freeCell(h);
  if (i >= 0) h.bag[i] = it;
  return i;
}

/** The slot a base goes into: a ring the first free ring slot (else the first). */
function targetSlot(h: HeroSave, slot: ItemSlot): EquipSlot {
  if (slot !== 'ring') return slot;
  if (h.equipped.ring1 === undefined) return 'ring1';
  if (h.equipped.ring2 === undefined) return 'ring2';
  return 'ring1';
}

/** Whether what is worn in `slot` is a two-handed weapon. */
function twoHandedIn(h: HeroSave, slot: EquipSlot, regs: ItemRegs): boolean {
  const it = h.equipped[slot];
  return it !== undefined && baseOf(regs, it.base)?.twoHanded === true;
}

/** Where wearing an item of `base` puts it (`slot`) and the other slot it empties (`other`: the two-handed rule). */
function equipPlan(h: HeroSave, base: ItemBase, regs: ItemRegs): { slot: EquipSlot; other: EquipSlot | null } {
  const slot = targetSlot(h, base.slot);
  return { slot, other: base.twoHanded ? 'offhand' : slot === 'offhand' && twoHandedIn(h, 'weapon', regs) ? 'weapon' : null };
}

/**
 * Wears the item in bag cell `bagIndex`. What it replaces goes into that cell. A two-handed weapon also takes the
 * off-hand off, and an off-hand a two-handed weapon; that one needs another free cell, else nothing changes
 * (`bag_full`). An empty cell or an item whose content is not loaded is refused.
 */
export function equip(h: HeroSave, bagIndex: number, regs: ItemRegs): EquipResult {
  const it = h.bag[bagIndex];
  if (it === null || it === undefined) return { ok: false, reason: 'empty' };
  const base = baseOf(regs, it.base);
  if (base === undefined || itemState(it, regs) !== 'ok') return { ok: false, reason: 'missing' };
  const { slot, other } = equipPlan(h, base, regs);
  const extra = other !== null ? h.equipped[other] : undefined;
  const old = h.equipped[slot];
  if (extra !== undefined && old !== undefined && h.bag.indexOf(null) < 0) return { ok: false, reason: 'bag_full' };
  h.bag[bagIndex] = old ?? null;
  h.equipped[slot] = unmark(it);
  if (other !== null && extra !== undefined) {
    delete h.equipped[other];
    h.bag[h.bag[bagIndex] === null ? bagIndex : h.bag.indexOf(null)] = extra;
  }
  return { ok: true, slot };
}

export type UnequipResult = { ok: true; cell: number } | { ok: false; reason: 'empty' | 'bag_full' };

/** Takes off what is worn in `slot` into the first empty bag cell; refused when the bag is full. */
export function unequip(h: HeroSave, slot: EquipSlot): UnequipResult {
  const it = h.equipped[slot];
  if (it === undefined) return { ok: false, reason: 'empty' };
  const cell = addToBag(h, it);
  if (cell < 0) return { ok: false, reason: 'bag_full' };
  delete h.equipped[slot];
  return { ok: true, cell };
}

/** Removes the item object `it` from wherever `h` holds it (bag or worn); whether it was there. */
export function removeItem(h: HeroSave, it: ItemInstance): boolean {
  const i = h.bag.indexOf(it);
  if (i >= 0) {
    h.bag[i] = null;
    return true;
  }
  for (const slot of EQUIP_SLOTS)
    if (h.equipped[slot] === it) {
      delete h.equipped[slot];
      return true;
    }
  return false;
}

/** One line of a comparison: how much `stat` changes by modifiers of `op`. */
export interface StatDelta {
  stat: Id;
  op: ModOp;
  delta: number;
}

/**
 * What wearing `candidate` instead of the worn items `current` (what it would take off: `wornFor`) changes, by stat
 * and op, sorted; unchanged ones left out.
 */
export function compareItems(candidate: ItemInstance, current: readonly ItemInstance[], regs: ItemRegs): StatDelta[] {
  const sums = new Map<string, StatDelta>();
  const add = (it: ItemInstance, sign: number): void => {
    for (const m of itemModifiers(it, regs) ?? []) {
      const key = `${m.stat} ${m.op}`;
      const d = sums.get(key) ?? { stat: m.stat, op: m.op, delta: 0 };
      d.delta += sign * (m.op === 'mul' ? m.value - 1 : m.value);
      sums.set(key, d);
    }
  };
  add(candidate, 1);
  for (const it of current) add(it, -1);
  return [...sums.values()]
    .map((d) => ({ ...d, delta: Math.round(d.delta * ROLL_STEP * ROLL_STEP) / (ROLL_STEP * ROLL_STEP) }))
    .filter((d) => d.delta !== 0)
    .sort((a, b) => (a.stat < b.stat ? -1 : a.stat > b.stat ? 1 : a.op < b.op ? -1 : a.op > b.op ? 1 : 0));
}

/**
 * The worn items wearing `candidate` would take off, as `equip` does it (what the comparison is against): what is in
 * the slot it goes into (a ring: none while a ring slot is free), then what the two-handed rule takes off with it.
 * Empty when nothing would come off or its base is not loaded.
 */
export function wornFor(h: HeroSave, candidate: ItemInstance, regs: ItemRegs): ItemInstance[] {
  const base = baseOf(regs, candidate.base);
  if (base === undefined) return [];
  const { slot, other } = equipPlan(h, base, regs);
  const out: ItemInstance[] = [];
  const a = h.equipped[slot];
  if (a !== undefined) out.push(a);
  const b = other === null ? undefined : h.equipped[other];
  if (b !== undefined) out.push(b);
  return out;
}
