/**
 * The hero kept in a character slot (`SlotSave.hero`, as its own `{ v, data }` envelope): level, progress,
 * gold and materials, skills, equipment and bag, potion, unlocked depths, and the checkpoint of a delve in
 * progress. Pure: no world access.
 */

import { IdSchema, SaveError, decode, z, type Id, type Versioned } from '@openascii/sdk';
import { PROGRESSION_DEFAULTS, grantXp } from './xp';
import { allAuto, noAuto, type AutoFlags } from './autoUse';
import { ownsAll, ownsNone, type Owned } from './conveniences';

/** Equipment slots, in the order screens list them. */
export const EQUIP_SLOTS = ['weapon', 'offhand', 'helm', 'armour', 'amulet', 'ring1', 'ring2'] as const;
export type EquipSlot = (typeof EQUIP_SLOTS)[number];

/** Active skill slots (keys 1–3 in a delve). */
export const SKILL_SLOTS = 3;
/** Cells in a new hero's bag. */
export const BAG_SIZE = 24;
/** A new hero's potion: share of max life it heals, and charges per delve. */
export const POTION_START = Object.freeze({ heal: 0.35, charges: 2 });
/**
 * The most gold a hero holds, and the most of one material: gold or materials that would go past it are not taken
 * (a sale is refused) or not kept (found in a delve). Large enough never to matter in play, small enough to stay
 * exact and to fit the screen.
 */
export const PURSE_MAX = 999_999_999;
/** A lane-runner character's coins become gold one to one, up to this many. */
export const MIGRATED_GOLD_CAP = 500;

export const RARITIES = ['common', 'magic', 'rare', 'unique'] as const;
export type Rarity = (typeof RARITIES)[number];

/** An item as stored: ids of its definitions plus what was rolled for it, never a copy of the definitions. */
export interface ItemInstance {
  /** Its base (an `items` entry). */
  base: Id;
  /** Item level. */
  ilvl: number;
  rarity: Rarity;
  /** The `uniques` entry, for a unique. */
  unique?: Id;
  /** Rolled affixes: the `affixes` entry and its rolled numbers. */
  affixes: { id: Id; rolls: number[] }[];
  /** Upgrade level from the smith. */
  upgrade: number;
  /**
   * Marked as junk by the player (the bag's `junk` key), for the Smith to sell or salvage with the other marked items.
   * Only an item in the bag carries it: wearing it, putting it in the stash or setting it aside drops the mark.
   */
  junk?: true;
}

/** What a delve has found: gold, materials (id → amount), the number of items, experience. */
export interface Found {
  gold: number;
  materials: Record<Id, number>;
  items: number;
  xp: number;
}

/**
 * A delve in progress, as of the last stairs room reached (the game saves there). `banked` is what the delve had
 * found by then; it is already in the hero. A hero loaded with a checkpoint was closed mid-delve: it returns to the
 * hub keeping what was banked (see `game/checkpoint.ts`).
 */
export interface DelveCheckpoint {
  dungeon: Id;
  /** The depth whose stairs were reached. */
  depth: number;
  banked: Found;
}

/**
 * The companion a hero has sworn (see `game/companion.ts`): its `companions` entry (null until the sworn node is taken)
 * and the ranks bought with Oath Marks. Ranks are kept as saved even when the definition cannot be read as it was
 * (its mod is not loaded, its cap was lowered): they are clamped when used, never rewritten.
 */
export interface CompanionSave {
  id: Id | null;
  vigour: number;
  arms: number;
  ability: number;
}

/** A hero with no companion yet. */
export const newCompanion = (): CompanionSave => ({ id: null, vigour: 0, arms: 0, ability: 0 });

export interface HeroSave {
  /** Level, from 1 (see `game/xp.ts`); read as any number and made to fit when the hero is loaded (`reconcileTree`). */
  level: number;
  /** Experience into the current level. */
  xp: number;
  gold: number;
  /** Material id → amount. */
  materials: Record<Id, number>;
  /**
   * Skill-tree node id → rank (see `game/progression.ts`). Skill points are not stored: the level gives them and the
   * tree holds what is spent. Read as any record and made to fit when the hero is loaded (`reconcileTree`).
   */
  tree: Record<Id, number>;
  /**
   * Active skill in each of the `SKILL_SLOTS` slots (keys 1–3), or null. A skill whose mod is not loaded stays here
   * (its key does nothing) and works again when the mod is back.
   */
  skillSlots: (Id | null)[];
  /** The slots have been filled once (with the class's defaults, or by the player); until then the next delve fills them. */
  skillsSlotted: boolean;
  equipped: Partial<Record<EquipSlot, ItemInstance>>;
  /** Bag cells; null is an empty cell. */
  bag: (ItemInstance | null)[];
  /** The potion as improved by the alchemist: share of max life healed, charges per delve. */
  potion: { heal: number; charges: number };
  /** Dungeon id → deepest depth reached (a starting depth the portal offers). */
  unlocked: Record<Id, number>;
  /** The delve in progress at its last checkpoint; null between delves. */
  checkpoint: DelveCheckpoint | null;
  /** Boss id → how many times this hero has slain it (banked with a delve's finds: see `bankBossKills`). */
  bossKills: Record<Id, number>;
  /** Delves this hero has ended (left, fallen or abandoned): the vendors' stock is rolled anew after each. */
  delves: number;
  /** Tonics bought for the next delve (`tonics` ids); drunk when it starts. One of a mod that is not loaded waits. */
  tonics: Id[];
  /** Vendor id → the places of its stock bought since the last delve (the stock stays rolled until the next one). */
  shop: Record<Id, number[]>;
  /**
   * Which skill slots and whether the potion use themselves in a delve (see `game/autoUse.ts`), once auto-use is owned;
   * all off for a new hero.
   */
  auto: AutoFlags;
  /** The faster speeds and auto-use, bought at the Mentor (see `game/conveniences.ts`); none for a new hero. */
  conveniences: Owned;
  /** The sworn companion and its ranks. */
  companion: CompanionSave;
}

const count = z.number().int().min(0);

/**
 * The purse rule, applied to gold and to material amounts whenever a hero is read: a finite number is made a whole
 * number in `0..PURSE_MAX`; anything else (a string, null — what a NaN or Infinity becomes in JSON — or Infinity) is 0.
 * A hand-edited purse is made to fit instead of making the hero unreadable.
 */
export const purse = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(PURSE_MAX, Math.max(0, Math.floor(v))) : 0);

/** Material amounts by the purse rule; an amount that comes to 0 is left out. Anything but a record is left for the schema to refuse. */
function pursedMaterials(v: unknown): unknown {
  if (!isRecord(v)) return v;
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(v)) {
    const p = purse(n);
    if (p > 0) out[k] = p;
  }
  return out;
}

/** A record keyed by qualified ids. */
const idRecord = <T extends z.ZodType>(value: T) =>
  z.record(z.string(), value).refine((r) => Object.keys(r).every((k) => IdSchema.safeParse(k).success), 'keys must be qualified ids');

const itemFields = {
  base: IdSchema,
  ilvl: z.number().int().min(1),
  rarity: z.enum(RARITIES),
  unique: IdSchema.optional(),
  affixes: z.array(z.object({ id: IdSchema, rolls: z.array(z.number().finite()) })),
  upgrade: count,
};

/** An item as stored worn, in the stash or set aside: without a junk mark (one found there is dropped when read). */
export const ItemInstanceSchema: z.ZodType<ItemInstance> = z.object(itemFields);

/** An item as stored in a bag cell: it may be marked as junk. */
const BagItemSchema: z.ZodType<ItemInstance> = z.object({ ...itemFields, junk: z.literal(true).optional() });

const FoundSchema: z.ZodType<Found> = z.object({
  gold: count,
  materials: idRecord(count),
  items: count,
  xp: z.number().finite().min(0),
}) as z.ZodType<Found>;

const CheckpointSchema: z.ZodType<DelveCheckpoint> = z.object({
  dungeon: IdSchema,
  depth: z.number().int().min(1),
  banked: FoundSchema,
});

const HeroSaveSchema: z.ZodType<HeroSave> = z.object({
  level: z.number(),
  xp: z.number(),
  gold: z.preprocess(purse, count),
  materials: z.preprocess(pursedMaterials, idRecord(count)),
  tree: z.record(z.string(), z.unknown()),
  skillSlots: z.array(IdSchema.nullable()).length(SKILL_SLOTS),
  skillsSlotted: z.boolean(),
  equipped: z.partialRecord(z.enum(EQUIP_SLOTS), ItemInstanceSchema),
  bag: z.array(BagItemSchema.nullable()),
  potion: z.object({ heal: z.number().gt(0).max(1), charges: count }),
  unlocked: idRecord(z.number().int().min(1)),
  checkpoint: CheckpointSchema.nullable(),
  bossKills: idRecord(count),
  delves: count,
  tonics: z.array(IdSchema),
  shop: idRecord(z.array(count)),
  auto: z.object({ skills: z.array(z.boolean()).length(SKILL_SLOTS), potion: z.boolean() }),
  companion: z.object({ id: IdSchema.nullable(), vigour: count, arms: count, ability: count }),
  conveniences: z.object({ speed2: z.boolean(), speed3: z.boolean(), autoUse: z.boolean() }),
}) as z.ZodType<HeroSave>;

/** A hero of level 1 with nothing yet. */
export function newHero(): HeroSave {
  return {
    level: 1,
    xp: 0,
    gold: 0,
    materials: {},
    tree: {},
    skillSlots: Array.from({ length: SKILL_SLOTS }, () => null),
    skillsSlotted: false,
    equipped: {},
    bag: Array.from({ length: BAG_SIZE }, () => null),
    potion: { heal: POTION_START.heal, charges: POTION_START.charges },
    unlocked: {},
    checkpoint: null,
    bossKills: {},
    delves: 0,
    tonics: [],
    shop: {},
    auto: noAuto(),
    companion: newCompanion(),
    conveniences: ownsNone(),
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Version 0: what the account migration hands over from a lane-runner character, its coins. */
const RunnerLeftoverSchema = z.object({ coins: z.number().finite().min(0) });

/** Persisted shape of `SlotSave.hero`. Any change of the shape bumps `version` and adds a `migrate` step. */
export const HeroSaveDef: Versioned<HeroSave> = {
  version: 10,
  schema: HeroSaveSchema,
  migrate: {
    // v1: a lane-runner character (account v2) starts as a new hero whose gold is its coins, up to MIGRATED_GOLD_CAP.
    0: (old: unknown) => {
      const r = RunnerLeftoverSchema.safeParse(old);
      if (!r.success) return old;
      return { ...newHero(), gold: Math.min(Math.floor(r.data.coins), MIGRATED_GOLD_CAP) };
    },
    // v2: delves keep a checkpoint; a v1 hero is between delves.
    1: (old: unknown) => (isRecord(old) ? { ...old, checkpoint: null } : old),
    // v3: skills; a v2 hero whose slots are all empty gets its class's defaults when it is next played.
    2: (old: unknown) => (isRecord(old) ? { ...old, skillsSlotted: Array.isArray(old.skillSlots) && old.skillSlots.some((s) => s !== null) } : old),
    // v4: bosses; a v3 hero has slain none.
    3: (old: unknown) => (isRecord(old) ? { ...old, bossKills: {} } : old),
    // v5: levels. A v4 hero's xp is all it ever banked (nothing levelled): it becomes levels from its level by the
    // default curve, the rest xp into the level. Skill points are no longer stored (the level gives them).
    4: (old: unknown) => {
      if (!isRecord(old)) return old;
      const { skillPoints: _, ...rest } = old;
      const level = typeof old.level === 'number' && Number.isInteger(old.level) && old.level >= 1 ? old.level : 1;
      const h = { level, xp: 0 };
      grantXp(h, typeof old.xp === 'number' ? old.xp : 0, PROGRESSION_DEFAULTS);
      return { ...rest, level: h.level, xp: h.xp };
    },
    // v6: the hub's vendors. A v5 hero has ended no delve (its stock is the first round's), carries no tonic and has
    // bought nothing.
    5: (old: unknown) => (isRecord(old) ? { ...old, delves: 0, tonics: [], shop: {} } : old),
    // v7: a bag item may be marked as junk (`ItemInstance.junk`). A v6 hero has none marked: nothing to change.
    6: (old: unknown) => old,
    // v8: skills and the potion may use themselves. A v7 hero has them all on.
    7: (old: unknown) => (isRecord(old) ? { ...old, auto: allAuto() } : old),
    // v9: a companion may be sworn. A v8 hero has none.
    8: (old: unknown) => (isRecord(old) ? { ...old, companion: newCompanion() } : old),
    // v10: speeds and auto-use are bought. A v9 hero had them: it owns them all (its auto flags stay as they are).
    9: (old: unknown) => (isRecord(old) ? { ...old, conveniences: ownsAll() } : old),
  },
};

/**
 * The hero stored in a slot: a new hero for a character not played yet (`null`), else decoded (and migrated)
 * with `HeroSaveDef`. null when it cannot be read; the stored value is left for the caller to keep as it is.
 */
export function readHero(stored: unknown): HeroSave | null {
  if (stored === null) return newHero();
  try {
    return decode(HeroSaveDef, stored);
  } catch (err) {
    if (err instanceof SaveError) return null;
    throw err;
  }
}
