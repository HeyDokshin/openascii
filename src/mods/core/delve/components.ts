/**
 * The delve's components: core's public contract with other mods (documented in `docs/modding.md`).
 *
 * - `core:pos` — where a unit stands along the corridor: `x` the world column of its anchor, `w` its width in columns.
 * - `core:unit` — a creature in the delve: `team` 0 the hero's side, 1 the monsters'; `sprite` its scene instance
 *   (null when it has none); `engaged` set while it stands and fights instead of walking.
 * - `core:delve` — the delve in progress, on one entity while a delve runs (see `DelveState`).
 */

import type { Id, SpriteInstance, WorldEntities } from '@openascii/sdk';
import type { DelveCheckpoint, Found } from '../game/hero';
import type { FloorPlan } from '../game/generate';

export const POS = 'core:pos';
export const UNIT = 'core:unit';
export const DELVE = 'core:delve';

export interface Pos {
  x: number;
  w: number;
}

export interface Unit {
  team: 0 | 1;
  sprite: SpriteInstance | null;
  engaged: boolean;
}

/**
 * - `walk`: the hero walks on (and stops when a monster is within the engage range).
 * - `fight`: the room's monsters are not all dead yet; the hero does not leave the room.
 * - `fork`: the hero waits at the room's doors for the player's choice (the simulation is held).
 * - `stairs`: the hero waits at the stairs: descend or return to the hub (held too).
 * - `ended`: the delve is over (`core:delve_end` was sent); the delve screen closes.
 */
export type DelvePhase = 'walk' | 'fight' | 'fork' | 'stairs' | 'ended';

export interface DelveState {
  /** The character slot the hero belongs to. */
  slot: number;
  dungeon: Id;
  depth: number;
  /** The delve's seed: every floor is generated from it and the depth. */
  seed: number;
  floor: FloorPlan;
  /** Steps of this floor (rooms on any path through it) and the step the hero is on, from 1. */
  steps: number;
  step: number;
  /** Index of the room the hero is in (`floor.rooms`). */
  room: number;
  /** World columns the room spans: `[roomStart, roomEnd)`. */
  roomStart: number;
  roomEnd: number;
  /** Where the hero stops to wait for a choice (a fork or the stairs); Infinity when it walks through. */
  stopAt: number;
  /** The room the hero walks into next (-1: none chosen yet), through the door at world column `doorX`. */
  next: number;
  doorX: number;
  phase: DelvePhase;
  /** Everything found since the delve began (what of it is already in the hero: `checkpoint.banked`). */
  found: Found;
  /** Stairs rooms reached during this delve. */
  stairsReached: number;
  /** The last checkpoint written (also in the hero's save), or null before the first stairs. */
  checkpoint: DelveCheckpoint | null;
}

const newPos = (): Pos => ({ x: 0, w: 0 });
const resetPos = (p: Pos): void => {
  p.x = 0;
  p.w = 0;
};
const newUnit = (): Unit => ({ team: 0, sprite: null, engaged: false });
const resetUnit = (u: Unit): void => {
  u.team = 0;
  u.sprite = null;
  u.engaged = false;
};
const newDelve = (): DelveState => ({
  slot: 0,
  dungeon: '' as Id,
  depth: 1,
  seed: 0,
  floor: { depth: 1, rooms: [], start: 0, problems: [] },
  steps: 0,
  step: 0,
  room: 0,
  roomStart: 0,
  roomEnd: 0,
  stopAt: Infinity,
  next: -1,
  doorX: 0,
  phase: 'walk',
  found: { gold: 0, materials: {}, items: 0, xp: 0 },
  stairsReached: 0,
  checkpoint: null,
});
const resetDelve = (d: DelveState): void => {
  Object.assign(d, newDelve());
};

/** Defines the three components on the shared entity store (once per simulation). */
export function defineDelveComponents(entities: WorldEntities): void {
  entities.defineComponent(POS, newPos, resetPos);
  entities.defineComponent(UNIT, newUnit, resetUnit);
  entities.defineComponent(DELVE, newDelve, resetDelve);
}
