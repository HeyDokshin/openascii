/**
 * Drops in a delve. A slain enemy (`core:killed`) rolls its `loot` table (`rollLoot`, with the delve's own loot Rng:
 * forked from the delve's seed and used by nothing else, so the same seed drops the same things at any speed, drawn
 * or not). What it drops lies on the floor where it fell, one column apart in roll order (`core:loot_dropped`
 * `{ kind, id, amount, x }`), never past where the hero stops in that room.
 *
 * Picking up (the `loot` system, after the fight and before the room flow): while the hero stands in its room, alive
 * (every phase but `dying` and `ended`), every drop it has reached (its column at most the hero's) is picked up, in
 * the order dropped (`core:loot_picked` `{ kind, id, amount }`). Gold and materials count as found (`found`; they
 * reach the hero at the next checkpoint, as before); an item goes into the first free cell of the bag at once,
 * counts in `found.items` and is listed in `foundItems`.
 *
 * The full-bag rule — an item is never lost without the player being told, and the notice promises only what holds:
 * - a full bag: the item stays on the floor and the player is told once, naming it, that it lies on the floor of this
 *   room (`loot.bag_full`). Until the hero leaves the room, a cell freed in the bag picks it up: when the bag closes
 *   (the bag holds the simulation, so this is before anything else happens), and on any later tick in the room;
 * - the ways out of a room, each checked against that promise:
 *   - a single door: the hero walks on through it; the item is still there to take until then (the bag can be opened
 *     at any moment, and holds the simulation);
 *   - a fork, the stairs, a feature's choice: the simulation is held and the bag can be opened from the choice
 *     screen; closing it picks up. Choosing a door makes the hero walk to it, picking up on the way;
 *   - the stairs, descend (`descend`) or return to the hub (`endDelve('left')`): picking up runs once more first, so a
 *     cell freed there however it was freed takes the item along;
 *   - a feature being used (`use`) or offered (`offer`): the hero is still in the room and picks up as above;
 *   - abandoning (the pause screen, which says so) or closing the game: the delve's finds since the last stairs are
 *     lost, picked up or not;
 *   - the hero falling: the fight runs first, so a fallen hero picks nothing up, on that tick or after; the delve ends
 *     as `died` (keeping what that keeps), and what lies on the floor is gone with it;
 * - two items reached on one tick with one free cell: the one dropped first goes in;
 * - the tick the hero reaches the stairs: picking up runs before the room flow, so what lies there is picked up and
 *   counts as found by the stairs;
 * - the floor is full (`FLOOR_DROPS` drops at once): a new drop is picked up at once if it can be, else it is lost
 *   with a notice saying so (`loot.lost`);
 * - entering the next room (or a new delve, or a new floor): whatever is still on the floor is gone.
 * Only the hero being played picks up; the delve ends do the rest (`flow.ts`: an abandoned delve loses the items
 * found since its last checkpoint).
 */

import type { Id, Rng, Tag, World } from '@openascii/sdk';
import type { Core } from '../core';
import type { DungeonDef, EnemyDef } from '../game/defs';
import type { ItemInstance } from '../game/hero';
import { addToBag, type ItemBase, type MaterialDef } from '../game/items';
import { LOOT_LIMITS, rollLoot, type Drop, type LootCtx } from '../game/loot';
import { STATS } from '../game/stats';
import { GOLD_GLYPH, LOOK, RARITY_FG } from '../look';
import { itemName } from '../screens/itemText';
import { t } from '../strings';
import type { DelvePhase } from './components';
import { activeDelve, delveContext, warnOnce, type DelvePayloads } from './context';
import type { FloorDrop } from './drops';

/**
 * The Oath Mark tables: rolled with the delve's `marksRng`, never `lootRng`, so adding them moves no other drop.
 * A foe (an elite too, not a boss or a summoned enemy) rolls `foe`; an elite's own loot also rolls `elite`; a boss won
 * rolls `boss` after its other drops.
 */
export const MARK_LOOT = Object.freeze({ foe: 'core:marks_foe' as Id, elite: 'core:marks_elite' as Id, boss: 'core:marks_boss' as Id });

/** Drops of one slain enemy lie this many columns apart. */
const SPREAD = 1;
const UNKNOWN_GLYPH = '?'.codePointAt(0)!;
const GOLD = GOLD_GLYPH.codePointAt(0)!;

export interface LootPayloads {
  dropped: { kind: FloorDrop['kind']; id: Id | ''; amount: number; x: number };
  picked: { kind: FloorDrop['kind']; id: Id | ''; amount: number };
}

const payloads = new WeakMap<World, LootPayloads>();
function lootPayloads(c: Core): LootPayloads {
  let p = payloads.get(c.api.world);
  if (p === undefined) {
    p = { dropped: { kind: 'gold', id: '', amount: 0, x: 0 }, picked: { kind: 'gold', id: '', amount: 0 } };
    payloads.set(c.api.world, p);
  }
  return p;
}

const glyphOf = (s: string | undefined): number => (s === undefined || s.length === 0 ? UNKNOWN_GLYPH : s.codePointAt(0)!);

/** The column a drop can lie on at most in the room the hero is in: where it stops, and never at the door. */
function lastColumn(c: Core): number {
  const ctx = delveContext(c);
  const s = activeDelve(ctx);
  if (s === undefined) return Infinity;
  return Math.min(s.stopAt, s.roomEnd - ctx.config().doorLead);
}

/** Puts `drops` on the floor from column `x` on (one column apart, in order), as a slain enemy's. */
export function dropLoot(c: Core, drops: readonly Drop[], x: number): void {
  const ctx = delveContext(c);
  if (activeDelve(ctx) === undefined) return;
  const regs = c.api.world.registries;
  const last = lastColumn(c);
  const p = lootPayloads(c).dropped;
  for (let k = 0; k < drops.length; k++) {
    const drop = drops[k]!;
    const d = ctx.loot.take();
    const at = Math.min(x + k * SPREAD, last);
    if (d === null) {
      // The floor is full (a pool of `FLOOR_DROPS`): it is picked up at once if it can be.
      pickUp(c, drop.kind, drop.kind === 'material' ? drop.id : drop.kind === 'item' ? drop.item.base : '', drop.kind === 'item' ? 0 : drop.amount, drop.kind === 'item' ? drop.item : null, true);
      continue;
    }
    d.x = at;
    d.kind = drop.kind;
    if (drop.kind === 'gold') {
      d.id = '';
      d.amount = drop.amount;
      d.item = null;
      d.glyph = GOLD;
      d.fg = LOOK.torch;
    } else if (drop.kind === 'material') {
      d.id = drop.id;
      d.amount = drop.amount;
      d.item = null;
      const m = regs.get<MaterialDef>('materials', drop.id);
      d.glyph = glyphOf(m?.icon);
      d.fg = m?.color ?? LOOK.bone;
    } else {
      d.id = drop.item.base;
      d.amount = 1;
      d.item = drop.item;
      d.glyph = glyphOf(regs.get<ItemBase>('items', drop.item.base)?.icon);
      d.fg = RARITY_FG[drop.item.rarity];
    }
    p.kind = d.kind;
    p.id = d.id;
    p.amount = d.amount;
    p.x = d.x;
    c.api.events.emit('core:loot_dropped', p);
  }
}

/**
 * Gives one drop to the hero being played: true when it was taken. An item that does not fit stays (false), and the
 * player is told once (`told`); `lost` says it cannot stay anywhere (the floor is full).
 */
function pickUp(c: Core, kind: FloorDrop['kind'], id: Id | '', amount: number, item: ItemInstance | null, lost: boolean, d?: FloorDrop): boolean {
  const ctx = delveContext(c);
  const s = activeDelve(ctx);
  const hero = ctx.heroSave;
  if (s === undefined || hero === null) return false;
  if (kind === 'gold') s.found.gold += amount;
  else if (kind === 'material') s.found.materials[id as Id] = (s.found.materials[id as Id] ?? 0) + amount;
  else if (item !== null) {
    if (addToBag(hero, item) < 0) {
      if (d === undefined || !d.told) c.api.ui.notice(t(c, lost ? 'loot.lost' : 'loot.bag_full', { item: itemName(c, item) }));
      if (d !== undefined) d.told = true;
      return false;
    }
    s.found.items++;
    s.foundItems.push(item);
  }
  const p = lootPayloads(c).picked;
  p.kind = kind;
  p.id = id;
  p.amount = kind === 'item' ? 1 : amount;
  c.api.events.emit('core:loot_picked', p);
  return true;
}

/** The phases in which the hero stands in its room, alive: what it has reached can be picked up. */
const IN_ROOM: Readonly<Record<DelvePhase, boolean>> = Object.freeze({ walk: true, fight: true, fork: true, stairs: true, offer: true, use: true, dying: false, ended: false });

/**
 * Picks up what the hero has reached, in the order dropped, while it is in its room (any phase but `dying` and
 * `ended`). Run every tick by the loot system, and also when the bag closes in a delve and just before the hero
 * leaves a room by the stairs (`descend`, `endDelve('left')`): those happen while the simulation is held.
 * Allocation-free when nothing is picked up.
 */
export function collectLoot(c: Core): void {
  const ctx = delveContext(c);
  const s = activeDelve(ctx);
  if (s === undefined || !IN_ROOM[s.phase]) return;
  const at = ctx.pos.get(ctx.hero)?.x;
  if (at === undefined || (ctx.fighters.get(ctx.hero)?.life ?? 0) <= 0) return;
  const drops = ctx.loot.drops;
  // In drop order: repeatedly the reached drop with the lowest `seq` not yet looked at this tick.
  for (let i = 0; i < drops.length; i++) drops[i]!.pass = 0;
  for (;;) {
    let next: FloorDrop | null = null;
    for (let i = 0; i < drops.length; i++) {
      const d = drops[i]!;
      if (d.active && d.pass === 0 && d.x <= at && (next === null || d.seq < next.seq)) next = d;
    }
    if (next === null) return;
    next.pass = 1;
    if (pickUp(c, next.kind, next.id, next.amount, next.item, false, next)) ctx.loot.release(next);
  }
}

/** The loot rolls of `c`'s simulation: one context reused (`dropTable`). */
const rollers = new WeakMap<World, { lc: LootCtx; out: Drop[] }>();

/**
 * Rolls loot table `ref` (an id or a tag) for the hero being played, where it is now (the delve's depth and dungeon,
 * its find stats, core's rarity settings), with the delve's loot Rng, and puts what it gives on the floor from
 * column `x` on (`dropLoot`). Used for the slain, chests and elites alike. `rng` is the delve's loot Rng unless given
 * (the Oath Mark tables roll with `marksRng`).
 */
export function dropTable(c: Core, ref: Id | Tag, x: number, rng: Rng = delveContext(c).lootRng): void {
  const api = c.api;
  const ctx = delveContext(c);
  const s = activeDelve(ctx);
  if (s === undefined) return;
  const regs = api.world.registries;
  const cfg = ctx.config();
  let r = rollers.get(api.world);
  if (r === undefined) rollers.set(api.world, (r = { lc: { regs, depth: 1, ilvlPerDepth: 0, goldPerDepth: 0, findGold: 0, findItems: 0, rarityWeights: cfg.loot.rarity }, out: [] }));
  const { lc, out } = r;
  const stats = api.world.stats(ctx.hero);
  lc.depth = s.depth;
  lc.ilvlPerDepth = regs.get<DungeonDef>('dungeons', s.dungeon)?.scaling.ilvlPerDepth ?? 0;
  lc.goldPerDepth = cfg.loot.goldPerDepth;
  lc.findGold = stats.get(STATS.findGold);
  lc.findItems = stats.get(STATS.findItems);
  lc.rarityWeights = cfg.loot.rarity;
  out.length = 0;
  if (!rollLoot(ref, lc, rng, out))
    warnOnce(c, ctx, `loot_draws:${ref}`, `loot table ${ref}: one roll does more than ${LOOT_LIMITS.maxDraws} draws; it was cut short`);
  if (out.length > 0) dropLoot(c, out, x);
}

/** The loot system, the drops of the slain, and the floor cleared with each room. */
export function createLoot(c: Core): (w: World) => void {
  const api = c.api;
  const ctx = delveContext(c);
  const regs = api.world.registries;
  api.events.on('core:killed', (p: DelvePayloads['killed']) => {
    // A boss's summoned enemy drops nothing (a boss is no farm), nor does one a splitter left; a boss's own drops are its fight's (`boss.ts`), and an
    // enemy of the same id as a boss is not it.
    if (p.summoned || p.boss) return;
    const def = regs.get<EnemyDef>('enemies', p.def as Id);
    if (def?.loot !== undefined) dropTable(c, def.loot, p.x);
    dropTable(c, MARK_LOOT.foe, p.x, ctx.marksRng);
  });
  api.events.on('core:room_entered', () => ctx.loot.clear());
  api.events.on('core:delve_start', () => ctx.loot.clear());
  api.events.on('core:delve_end', () => ctx.loot.clear());
  return () => collectLoot(c);
}
