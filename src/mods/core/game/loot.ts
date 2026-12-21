/**
 * Loot tables (`loot_tables`): what a slain enemy (and later a chest) drops. Pure: no world access.
 *
 * A table succeeds with `chance` (grown by depth: `chancePerDepth`); then `rolls` entries are drawn by weight, each giving gold, a material, an item, the
 * draws of another table, or nothing. Mod tables are untrusted: entries, weights, amounts, rolls and item level
 * bonuses are bounded (`LOOT_LIMITS`), a table may name another (or itself) only `maxDepth` deep, and one roll gives
 * at most `maxDrops` drops.
 *
 * Roll order (fixed): `chance`, then the number of draws, then per draw the entry, then the entry's own rolls in
 * order — gold: its amount; a material: its amount; an item: as `rollItem` (base, rarity, unique or affixes and
 * their values); a table: that table's rolls, depth first. A tag of tables rolls each table it names, in order.
 *
 * Gold is `amount` grown by depth (`goldPerDepth` per depth below the first) and by the finder's `core:find_gold`;
 * an item's level is the depth's (`itemLevel`) plus the entry's `ilvlBonus`.
 */

import { IdSchema, RefSchema, z, type Id, type Rng, type Tag } from '@openascii/sdk';
import { depthScale } from './damage';
import { RARITIES, type ItemInstance, type Rarity } from './hero';
import { itemLevel, rollItem, type ItemRegs } from './items';

export const LOOT_LIMITS = Object.freeze({
  maxEntries: 32,
  maxWeight: 1e6,
  /** Draws of one table. */
  maxRolls: 6,
  /** How deep tables may name tables (the first table is depth 0). */
  maxDepth: 4,
  /** Drops one roll of a table gives, nested tables included. */
  maxDrops: 12,
  maxGold: 1e6,
  /** A material entry's largest amount. */
  maxStack: 999,
  maxIlvlBonus: 20,
  /** The largest `find_gold` and `find_items` counted. */
  maxFind: 10,
  /** Tables rolled plus entries drawn in one `rollLoot`, nested tables and tags included. */
  maxDraws: 256,
});
const L = LOOT_LIMITS;

const weight = z.number().min(0).max(L.maxWeight);
const span = (lo: number, hi: number) =>
  z.tuple([z.number().int().min(lo).max(hi), z.number().int().min(lo).max(hi)]).refine(([a, b]) => a <= b, 'must be [min, max] with min <= max');

const LootEntrySchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('gold'), weight, amount: span(0, L.maxGold) }),
  z.object({ type: z.literal('material'), weight, material: IdSchema, amount: span(1, L.maxStack) }),
  z.object({
    type: z.literal('item'),
    weight,
    /** The bases it may be: an id or a tag (every base by default). */
    items: RefSchema.default('#core:items' as Tag),
    minRarity: z.enum(RARITIES).optional(),
    ilvlBonus: z.number().int().min(-L.maxIlvlBonus).max(L.maxIlvlBonus).default(0),
  }),
  z.object({ type: z.literal('table'), weight, table: RefSchema }),
  z.object({ type: z.literal('nothing'), weight }),
]);
export type LootEntry = z.infer<typeof LootEntrySchema>;

export const LootTableDefSchema = z.object({
  /** Chance (0..1) that the table drops anything. */
  chance: z.number().min(0).max(1).default(1),
  /** Share of `chance` added per depth below the first: the chance at depth d is `min(1, chance × (1 + chancePerDepth × (d − 1)))`. */
  chancePerDepth: z.number().min(0).max(1).default(0),
  /** How many entries are drawn, `[min, max]`. */
  rolls: span(0, L.maxRolls).default([1, 1]),
  entries: z.array(LootEntrySchema).min(1).max(L.maxEntries),
});
export type LootTableDef = z.infer<typeof LootTableDefSchema>;

export type Drop = { kind: 'gold'; amount: number } | { kind: 'material'; id: Id; amount: number } | { kind: 'item'; item: ItemInstance };

/** What a roll needs to know of where it happens and who finds it. */
export interface LootCtx {
  regs: ItemRegs;
  depth: number;
  /** The dungeon's item levels per depth (`scaling.ilvlPerDepth`). */
  ilvlPerDepth: number;
  /** Gold added per depth below the first, as a share. */
  goldPerDepth: number;
  /** The finder's `core:find_gold` and `core:find_items`. */
  findGold: number;
  findItems: number;
  rarityWeights: Readonly<Record<Rarity, number>>;
}

const finite = (v: number): number => (Number.isFinite(v) ? v : 0);
const find = (v: number): number => Math.min(L.maxFind, Math.max(0, finite(v)));
const within = (r: readonly [number, number], rng: Rng): number => r[0] + rng.int(r[1] - r[0] + 1);

/** What is left of one `rollLoot`'s work (`maxDraws`). */
interface Budget {
  left: number;
  /** Work was left undone. */
  cut: boolean;
}

/** Takes one unit of work: false (and marks the roll cut short) when none is left. */
function spend(budget: Budget): boolean {
  if (budget.left <= 0) {
    budget.cut = true;
    return false;
  }
  budget.left--;
  return true;
}

function rollTable(def: LootTableDef, ctx: LootCtx, rng: Rng, out: Drop[], depth: number, budget: Budget): void {
  if (!spend(budget)) return;
  if (!(rng.next() < Math.min(1, def.chance * (1 + def.chancePerDepth * Math.max(0, finite(ctx.depth) - 1))))) return;
  const draws = within(def.rolls, rng);
  for (let n = 0; n < draws && out.length < L.maxDrops; n++) {
    if (!spend(budget)) return;
    const e = rng.pickWeighted(def.entries, (x) => x.weight);
    if (e === undefined) return;
    if (e.type === 'gold') {
      const amount = Math.round(within(e.amount, rng) * depthScale(Math.max(0, finite(ctx.goldPerDepth)), ctx.depth) * (1 + find(ctx.findGold)));
      if (amount > 0) out.push({ kind: 'gold', amount: Math.min(L.maxGold, amount) });
    } else if (e.type === 'material') out.push({ kind: 'material', id: e.material, amount: within(e.amount, rng) });
    else if (e.type === 'item') {
      const item = rollItem(
        { regs: ctx.regs, bases: ctx.regs.resolve('items', e.items), rarityWeights: ctx.rarityWeights, findItems: find(ctx.findItems), ...(e.minRarity !== undefined ? { minRarity: e.minRarity } : {}) },
        itemLevel(ctx.depth, ctx.ilvlPerDepth, e.ilvlBonus),
        rng,
      );
      if (item !== null) out.push({ kind: 'item', item });
    } else if (e.type === 'table' && depth + 1 < L.maxDepth) rollRef(e.table, ctx, rng, out, depth + 1, budget);
  }
}

function rollRef(ref: Id | Tag, ctx: LootCtx, rng: Rng, out: Drop[], depth: number, budget: Budget): void {
  const ids = ctx.regs.resolve('loot_tables', ref);
  for (let i = 0; i < ids.length && out.length < L.maxDrops && !budget.cut; i++) {
    const def = ctx.regs.get<LootTableDef>('loot_tables', ids[i]!);
    if (def !== undefined) rollTable(def, ctx, rng, out, depth, budget);
  }
}

/**
 * Rolls table `ref` (an id, or a tag: each table in it) into `out` (see the roll order above). False when the roll
 * was cut short by `maxDraws` (what was dropped until then stays in `out`).
 */
export function rollLoot(ref: Id | Tag, ctx: LootCtx, rng: Rng, out: Drop[]): boolean {
  const budget: Budget = { left: L.maxDraws, cut: false };
  rollRef(ref, ctx, rng, out, 0, budget);
  return !budget.cut;
}
