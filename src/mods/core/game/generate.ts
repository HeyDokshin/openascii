/**
 * Dungeon floor generation: pure. Turns a dungeon, a depth, the room templates of its pool and a seeded Rng into a
 * FloorPlan. Knows nothing about entities, sprites, the screen or the save; enemies, features and bosses stay
 * the ids and tags the templates name.
 *
 * Shape of a floor (a directed acyclic graph, every edge goes to a higher index; `start` is always 0):
 *
 *   start ─▶ fork ─▶ fork ─▶ … ─▶ [boss ─▶] stairs
 *
 * The dungeon's `floorRooms` counts steps. Step 0 is the start room (a fight). The steps up to the last one are forks:
 * each offers `FORK_DOORS` rooms of distinct kinds (as far as the pool allows), and a door leads to one of them; every
 * room of a step leads on to the same rooms of the next, so the graph stays small. A template with a `chance` is
 * offered only at that share of the forks; a step left with one kind is one room, walked into without a choice. The room before the last step
 * has one door, into the stairs (or boss) room. On a boss floor (`depth % bossEvery === 0`) the last step is the boss
 * room and one stairs room follows it. A floor has at most one rest room and one treasure room.
 *
 * Mod data is untrusted: whatever the data or the arguments say, a valid floor comes back, with `problems` naming
 * what was wrong or replaced by plain fallback rooms. No loop here runs longer than the (clamped) floor, the room
 * kinds, or one pass over the pool.
 */

import type { Id, Rng } from '@openascii/sdk';
import { FLOOR_ROOMS_LIMITS, ROOM_KINDS, fallbackRoomId, type DungeonDef, type RoomDef, type RoomKind } from './defs';

/** How many doors a fork offers. */
export const FORK_DOORS = Object.freeze({ min: 2, max: 3 });

/** The kinds that are offered at forks (stairs and boss end a floor and are never a choice). */
const FORK_KINDS: readonly RoomKind[] = ROOM_KINDS.filter((k) => k !== 'stairs' && k !== 'boss');
/** Kinds that may appear once per floor. */
const ONCE_PER_FLOOR: ReadonlySet<RoomKind> = new Set<RoomKind>(['rest', 'treasure']);
/** The kind of the first room of a floor. */
const START_KIND: RoomKind = 'fight';
/** The size of a room seed. */
const SEED_RANGE = 2 ** 32;
/** Step count used when the data gives none that can be read. */
const FALLBACK_FLOOR_ROOMS = FLOOR_ROOMS_LIMITS.min + 4;

/** A door: labelled with the kind of the room behind it; `room` indexes `FloorPlan.rooms`. */
export interface DoorPlan {
  label: RoomKind;
  room: number;
}

/** One room of a floor: which template (or `fallbackRoomId(kind)`), its kind, a seed for what happens inside, its doors. */
export interface RoomPlan {
  def: Id;
  kind: RoomKind;
  seed: number;
  doors: DoorPlan[];
}

export interface FloorPlan {
  depth: number;
  rooms: RoomPlan[];
  start: number;
  /** What was wrong with the data or the arguments, once each; empty for a floor built exactly as asked. */
  problems: string[];
}

interface Candidate {
  id: Id;
  weight: number;
  /** The share of forks it may be offered at. */
  chance: number;
}

/** The usable templates of each kind at this depth, the sum of their weights, and whether any is not offered at every fork. */
interface KindPool {
  items: Candidate[];
  weight: number;
  rare: boolean;
}

const finiteOr = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** Floors, depth/step counts: whole, in `lo..hi`. NaN and infinity read as `fallback`. */
const clampWhole = (v: unknown, lo: number, hi: number, fallback: number): number => Math.min(hi, Math.max(lo, Math.floor(finiteOr(v, fallback))));

export function generateFloor(dungeon: DungeonDef, depth: number, rooms: readonly (readonly [Id, RoomDef])[], rng: Rng): FloorPlan {
  const problems: string[] = [];
  const report = (message: string): void => {
    if (!problems.includes(message)) problems.push(message);
  };
  const r = rng.fork(`floor:${typeof depth === 'number' && Number.isFinite(depth) ? Math.floor(depth) : 'x'}`);

  const floorDepth = clampWhole(depth, 1, Number.MAX_SAFE_INTEGER, 1);
  if (floorDepth !== depth) report(`depth ${String(depth)} is not a whole number from 1; used ${floorDepth}`);

  const bossEvery = finiteOr(dungeon.bossEvery, 0);
  if (!Number.isInteger(bossEvery) || bossEvery < 0) report(`bossEvery ${String(dungeon.bossEvery)} is not a whole number from 0; no boss floors`);
  const bossFloor = Number.isInteger(bossEvery) && bossEvery > 0 && floorDepth % bossEvery === 0;

  const steps = pickSteps(dungeon.floorRooms, r, report);
  const pools = indexPool(rooms, floorDepth, report);
  const pickDef = (kind: RoomKind, pool = pools.get(kind)): Id => {
    const chosen = pool === undefined ? undefined : r.pickWeighted(pool.items, (c) => c.weight);
    if (chosen !== undefined) return chosen.id;
    report(`no usable ${kind} room template at depth ${floorDepth}; used a plain ${kind} room`);
    return fallbackRoomId(kind);
  };

  const plan: RoomPlan[] = [];
  const add = (kind: RoomKind, pool?: KindPool): number => {
    plan.push({ def: pickDef(kind, pool), kind, seed: Math.floor(r.next() * SEED_RANGE), doors: [] });
    return plan.length - 1;
  };

  /** Room indices by step; every room of a step gets a door to every room of the next. */
  const layers: number[][] = [];
  const endKind: RoomKind = bossFloor ? 'boss' : 'stairs';
  if (steps === 1) {
    layers.push([add(endKind)]);
  } else {
    layers.push([add(START_KIND)]);
    const used = new Set<RoomKind>();
    for (let step = 1; step < steps - 1; step++) layers.push(addFork(pools, used, r, add, report));
    layers.push([add(endKind)]);
  }
  if (bossFloor) layers.push([add('stairs')]);

  for (let l = 0; l + 1 < layers.length; l++) {
    const next = layers[l + 1]!;
    for (const from of layers[l]!) for (const to of next) plan[from]!.doors.push({ label: plan[to]!.kind, room: to });
  }
  return { depth: floorDepth, rooms: plan, start: 0, problems };
}

/** The number of steps: `floorRooms` read defensively, clamped to the limits, then one value drawn from the range. */
function pickSteps(floorRooms: unknown, r: Rng, report: (m: string) => void): number {
  const [rawLo, rawHi] = Array.isArray(floorRooms) ? (floorRooms as unknown[]) : [];
  let lo = clampWhole(rawLo, FLOOR_ROOMS_LIMITS.min, FLOOR_ROOMS_LIMITS.max, FALLBACK_FLOOR_ROOMS);
  let hi = clampWhole(rawHi, FLOOR_ROOMS_LIMITS.min, FLOOR_ROOMS_LIMITS.max, FALLBACK_FLOOR_ROOMS);
  if (lo > hi) [lo, hi] = [hi, lo];
  if (rawLo !== lo || rawHi !== hi) report(`floorRooms ${JSON.stringify(floorRooms)} is not [min, max] of whole numbers in ${FLOOR_ROOMS_LIMITS.min}..${FLOOR_ROOMS_LIMITS.max} with min <= max; used ${lo}..${hi}`);
  return lo + r.int(hi - lo + 1);
}

/** Groups the pool's usable templates by kind: known kind, a positive finite weight, allowed at this depth. */
function indexPool(rooms: readonly (readonly [Id, RoomDef])[], depth: number, report: (m: string) => void): Map<RoomKind, KindPool> {
  const pools = new Map<RoomKind, KindPool>();
  const known: readonly string[] = ROOM_KINDS;
  for (const [id, def] of rooms) {
    if (!known.includes(def.kind)) {
      report(`room ${id} has an unknown kind ${JSON.stringify(def.kind)}; skipped`);
      continue;
    }
    if (typeof def.weight !== 'number' || Number.isNaN(def.weight)) {
      report(`room ${id} has a weight that is not a number; skipped`);
      continue;
    }
    if (!(def.weight > 0) || depth < finiteOr(def.minDepth, 1)) continue;
    const weight = Math.min(def.weight, Number.MAX_VALUE / 1e6);
    let pool = pools.get(def.kind);
    if (pool === undefined) pools.set(def.kind, (pool = { items: [], weight: 0, rare: false }));
    const chance = Math.min(1, Math.max(0, finiteOr(def.chance, 1)));
    pool.items.push({ id, weight, chance });
    pool.weight += weight;
    if (chance < 1) pool.rare = true;
  }
  if (pools.size === 0) report(`the dungeon has no usable room templates at depth ${depth}; floors are made of plain rooms`);
  return pools;
}

/**
 * The rooms of one fork: distinct kinds picked by the weight of their templates; `used` tracks the once-per-floor
 * kinds. A template with a `chance` is offered at this fork only when its roll passes. When that leaves fewer kinds
 * than a fork has doors, the passage does not fork here: one room, of what is left.
 */
function addFork(pools: Map<RoomKind, KindPool>, used: Set<RoomKind>, r: Rng, add: (kind: RoomKind, pool?: KindPool) => number, report: (m: string) => void): number[] {
  const open = FORK_KINDS.filter((k) => pools.has(k) && !used.has(k));
  const offered = new Map<RoomKind, KindPool>();
  for (const kind of open) {
    const pool = pools.get(kind)!;
    if (!pool.rare) {
      offered.set(kind, pool);
      continue;
    }
    const items = pool.items.filter((c) => c.chance >= 1 || r.next() < c.chance);
    if (items.length > 0) offered.set(kind, { items, weight: items.reduce((sum, c) => sum + c.weight, 0), rare: true });
  }
  const available = open.filter((k) => offered.has(k));
  const want = FORK_DOORS.min + r.int(FORK_DOORS.max - FORK_DOORS.min + 1);
  const kinds: RoomKind[] = [];
  while (kinds.length < want && available.length > 0) {
    const kind = r.pickWeighted(available, (k) => offered.get(k)!.weight);
    if (kind === undefined) break;
    available.splice(available.indexOf(kind), 1);
    kinds.push(kind);
  }
  if (kinds.length < FORK_DOORS.min) {
    if (open.length >= FORK_DOORS.min) {
      if (kinds.length === 0) kinds.push(START_KIND);
    } else {
      report('a fork has fewer distinct room kinds than doors; kinds repeat');
      const repeatable = kinds.filter((k) => !ONCE_PER_FLOOR.has(k));
      for (let i = 0; kinds.length < FORK_DOORS.min; i++) kinds.push(repeatable.length > 0 ? repeatable[i % repeatable.length]! : START_KIND);
    }
  }
  for (const kind of kinds) if (ONCE_PER_FLOOR.has(kind)) used.add(kind);
  return kinds.map((kind) => add(kind, offered.get(kind)));
}
