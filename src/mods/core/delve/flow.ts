/**
 * The room flow of a delve: floors, rooms, doors, stairs, checkpoints, and the one place a delve ends.
 *
 * The corridor is one line of world columns. A room spans `[roomStart, roomEnd)`; its doors stand at its end,
 * `doorSpacing` apart, the last at `roomEnd`. With one door the hero walks through it into the next room, which begins
 * at that door. With several the hero stops `doorLead` columns before the first (`fork`: the fork screen opens and the
 * simulation is held); the door chosen opens, the others fade, and the next room begins at the chosen door. A stairs
 * room has the stairs at its end: the hero stops before them (`stairs`) and the player descends or returns to the hub.
 *
 * Entering a room sends `core:room_entered`; other mods (combat, features) spawn into it then. While the room's feature
 * is still ahead of the hero (`featureStep`, see `features.ts`) the hero neither reaches the doors nor leaves. A room with no
 * monster (`core:unit` of team 1) is `fight` until the last one is gone; the hero does not leave a room while it fights.
 * `core:room_cleared` is sent once per room, when the room has no monster and the hero is done with its feature (a room
 * with none: at once) — so a cursed chest's guardians, let loose after the hero entered, are part of the room being
 * cleared, and the event is not sent twice for it. Entering a stairs room is a checkpoint: what was found
 * goes into the hero and the game saves. Arriving on a depth unlocks it as a starting depth (written at once).
 *
 * `endDelve(c, reason)` decides how a delve ends — `left` by the stairs, `died`, or `closed` (abandoned, or the game was
 * closed: see `resolveStaleCheckpoint`) — once: a second call for the same delve does nothing.
 */

import { TICK_HZ, createRng, encode, play, type Id, type SpriteEffectDef, type SpriteInstance, type World } from '@openascii/sdk';
import type { Core } from '../core';
import { fallbackRoom, ROOM_KINDS, type BackdropDef, type DungeonDef, type RoomDef, type RoomKind } from '../game/defs';
import { bankBossKills, bankCheckpoint, newFound, reachDepth, settleDelve, type DelveEndReason } from '../game/checkpoint';
import type { RoomFeatureDef } from '../game/features';
import { generateFloor, type RoomPlan } from '../game/generate';
import { HeroSaveDef, type HeroSave } from '../game/hero';
import { removeItem } from '../game/items';
import { LOOK } from '../look';
import { FORK_SCREEN } from '../screens/ids';
import { PLAIN_BACKDROP, SCENE_ROWS } from './backdrop';
import type { DelveState } from './components';
import { nextSpeed } from '../game/conveniences';
import { activeDelve, applySpeed, choosing, delveContext, ownedBy, speedInPlay, warnOnce, type DelveContext, type DelveEnd } from './context';
import { collectLoot } from './loot';

/** Sprite models of the room props. */
export const PROP = Object.freeze({ door: 'core:door' as Id, stairs: 'core:stairs' as Id, torch: 'core:torch' as Id });
/** Torches hang this many rows above the floor line. */
const TORCH_RISE = 6;
/** Draw layers: props behind the creatures. */
export const LAYER = Object.freeze({ prop: 0, unit: 1 });
/** A door that opened stays open. */
const HOLD_OPEN = Object.freeze({ fallback: 'open' });
const FADE = 'core:fade' as Id;
/** The kind of plain room standing in for a plan whose kind is unknown. */
const FALLBACK_KIND: RoomKind = 'fight';

/** The `rooms` entry a plan names, or the plain room of its kind (a fallback id, or a template whose mod is gone). */
export function roomDefOf(c: Core, plan: RoomPlan): RoomDef {
  const def = c.api.registries.get<RoomDef>('rooms', plan.def);
  if (def !== undefined) return def;
  const kinds: readonly string[] = ROOM_KINDS;
  return fallbackRoom(kinds.includes(plan.kind) ? plan.kind : FALLBACK_KIND);
}

/** Warns once per key for this simulation (kept here for the modules that import it from the room flow). */
export { warnOnce };

/** The backdrop a dungeon names, or the plain one (warned once) when it is not loaded. */
export function backdropOf(c: Core, ctx: DelveContext, dungeon: DungeonDef, id: Id): BackdropDef {
  const def = c.api.registries.get<BackdropDef>('backdrops', dungeon.backdrop);
  if (def !== undefined) return def;
  warnOnce(c, ctx, `backdrop:${dungeon.backdrop}`, `dungeon ${id}: backdrop ${dungeon.backdrop} is not loaded; drawing a plain one`);
  return PLAIN_BACKDROP;
}

function removeProps(ctx: DelveContext, list: SpriteInstance[]): void {
  for (const i of list) ctx.scene.remove(i);
  list.length = 0;
}

function addProp(c: Core, ctx: DelveContext, model: Id, x: number, y: number, palette?: string): SpriteInstance {
  const m = c.api.sprites.model(model);
  const inst = ctx.scene.add(m, c.api.sprites.palette(m, palette));
  inst.x = x;
  inst.y = y;
  inst.layer = LAYER.prop;
  ctx.props.push(inst);
  return inst;
}

/**
 * Writes the hero being played into its slot and asks for a save. What is stored is a copy: the live hero changes
 * between writes (items picked up go into its bag at once) and storage must hold it as at this write.
 */
export function writeHero(c: Core, slot: number, hero: HeroSave): void {
  const s = c.api.account.slots()[slot];
  if (s === null || s === undefined) {
    c.api.log.warn(`the character in slot ${slot} is gone; its hero is not written`);
    return;
  }
  s.hero = encode(HeroSaveDef, structuredClone(hero));
  c.api.account.requestSave();
}

/** Monsters in the room: units of team 1, and those still waiting to enter. */
export const hostiles = (ctx: DelveContext): number => {
  let n = ctx.arena.waitingLeft;
  const ids = ctx.unitQuery.ids;
  for (let k = 0; k < ids.length; k++) if (ctx.units.get(ids[k]!)!.team === 1) n++;
  return n;
};

/** Generates floor `depth` from the delve's seed and puts the hero at the start of its first room. */
export function buildFloor(c: Core, ctx: DelveContext, s: DelveState, depth: number): void {
  const api = c.api;
  const dungeon = api.registries.get<DungeonDef>('dungeons', s.dungeon);
  if (dungeon === undefined) {
    endDelve(c, 'closed');
    return;
  }
  const pool = api.registries.resolve('rooms', dungeon.rooms).map((id) => [id, api.registries.get<RoomDef>('rooms', id)!] as const);
  s.floor = generateFloor(dungeon, depth, pool, createRng(s.seed));
  s.depth = s.floor.depth;
  const hero = ctx.heroSave;
  if (hero !== null && reachDepth(hero, s.dungeon, s.depth)) writeHero(c, s.slot, hero);
  if (s.floor.problems.length > 0) warnOnce(c, ctx, `floor:${s.dungeon}`, `dungeon ${s.dungeon}: ${s.floor.problems.join('; ')}`);
  let steps = 1;
  for (let k = s.floor.start, guard = 0; s.floor.rooms[k]!.doors.length > 0 && guard < s.floor.rooms.length; guard++, steps++) k = s.floor.rooms[k]!.doors[0]!.room;
  s.steps = steps;
  s.step = 0;
  removeProps(ctx, ctx.previousProps);
  removeProps(ctx, ctx.props);
  ctx.arena.clear(ctx.scene);
  ctx.backdrop.use(backdropOf(c, ctx, dungeon, s.dungeon), (s.seed ^ s.depth) | 0);
  const pos = ctx.pos.get(ctx.hero);
  if (pos !== undefined) pos.x = ctx.config().heroScreenX;
  ctx.scene.camX = 0;
  enterRoom(c, ctx, s, s.floor.start, 0);
}

/** The hero is in room `index`, which begins at world column `startX`. */
export function enterRoom(c: Core, ctx: DelveContext, s: DelveState, index: number, startX: number): void {
  const cfg = ctx.config();
  const plan = s.floor.rooms[index]!;
  const def = roomDefOf(c, plan);
  s.room = index;
  s.step++;
  s.roomStart = startX;
  s.roomEnd = startX + def.width;
  s.next = -1;
  s.doorX = s.roomEnd;
  s.phase = 'walk';
  s.roomCleared = false;

  // The room before the last one scrolls out of sight now.
  removeProps(ctx, ctx.previousProps);
  const older = ctx.previousProps;
  ctx.previousProps = ctx.props;
  ctx.props = older;
  ctx.doors.length = 0;
  ctx.doorXs.length = 0;

  const backdrop = ctx.backdrop.def;
  const n = plan.doors.length;
  const firstDoor = s.roomEnd - Math.max(0, n - 1) * cfg.doorSpacing;
  if (backdrop.torchEvery > 0)
    for (let x = startX + Math.floor(backdrop.torchEvery / 2); x < firstDoor - cfg.doorLead; x += backdrop.torchEvery) {
      const at = ctx.backdrop.wallNear(x);
      if (at < firstDoor - cfg.doorLead) addProp(c, ctx, PROP.torch, at, SCENE_ROWS.floor - TORCH_RISE, backdrop.torchPalette);
    }
  if (n === 0) {
    // The stairs are drawn with the room's feature (`core:stairs_down`), or the plain stairs.
    const stairs = def.feature === undefined ? undefined : c.api.registries.resolve('room_features', def.feature)[0];
    const look = stairs === undefined ? undefined : c.api.registries.get<RoomFeatureDef>('room_features', stairs);
    addProp(c, ctx, look?.sprite ?? PROP.stairs, s.roomEnd, SCENE_ROWS.floor, look?.palette);
    s.stopAt = s.roomEnd - cfg.doorLead;
  } else {
    for (let i = 0; i < n; i++) {
      const x = firstDoor + i * cfg.doorSpacing;
      ctx.doors.push(addProp(c, ctx, PROP.door, x, SCENE_ROWS.floor));
      ctx.doorXs.push(x);
    }
    if (n === 1) {
      s.next = plan.doors[0]!.room;
      s.stopAt = Infinity;
    } else s.stopAt = firstDoor - cfg.doorLead;
  }

  const api = c.api;
  const room = ctx.payloads.room;
  room.index = index;
  room.kind = plan.kind;
  api.events.emit('core:room_entered', room);
  if (plan.kind === 'stairs') reachStairs(c, ctx, s);
  if (hostiles(ctx) > 0) s.phase = 'fight';
  else clearRoom(c, ctx, s);
}

/**
 * Sends `core:room_cleared` for the room the hero is in, once: when the delve walks (no fight, no choice, no use in
 * progress), no monster is left and the room's feature is not still ahead (it may let monsters loose, which are then
 * part of this room's fight).
 */
function clearRoom(c: Core, ctx: DelveContext, s: DelveState): void {
  if (s.roomCleared || s.phase !== 'walk' || s.featureStep === 'ahead' || hostiles(ctx) > 0) return;
  s.roomCleared = true;
  c.api.events.emit('core:room_cleared');
}

/** A stairs room: the floor is done; a checkpoint is written (the game saves at every stairs room). */
function reachStairs(c: Core, ctx: DelveContext, s: DelveState): void {
  s.stairsReached++;
  const floor = ctx.payloads.floor;
  floor.depth = s.depth;
  c.api.events.emit('core:floor_done', floor);
  const hero = ctx.heroSave;
  if (hero === null) return;
  // A boss slain on this floor is banked here (a checkpoint); the next depth unlocks when the hero arrives on it.
  bankBossKills(hero, s.bossKills);
  s.bossesBanked.push(...s.bossKills);
  s.bossKills.length = 0;
  bankCheckpoint(hero, s.dungeon, s.depth, s.found);
  s.checkpoint = structuredClone(hero.checkpoint);
  writeHero(c, s.slot, hero);
}

/** Opens the choice at a fork, the stairs or a feature (the fork screen), which holds the simulation. */
function openChoice(c: Core, ctx: DelveContext): void {
  ctx.choiceOpen = true;
  c.api.ui.push(FORK_SCREEN);
}

/** At a fork: the hero takes door `door` of the room. Does nothing outside a fork or for a door the room lacks. */
export function chooseDoor(c: Core, door: number): void {
  const ctx = delveContext(c);
  const s = activeDelve(ctx);
  if (s === undefined || s.phase !== 'fork') return;
  const doors = s.floor.rooms[s.room]!.doors;
  if (!(door >= 0 && door < doors.length)) return;
  s.next = doors[door]!.room;
  s.doorX = ctx.doorXs[door]!;
  s.stopAt = Infinity;
  s.phase = 'walk';
  const fade = c.api.registries.get<SpriteEffectDef>('sprite_effects', FADE);
  for (let i = 0; i < ctx.doors.length; i++) {
    const inst = ctx.doors[i]!;
    if (i === door) play(inst.anim, inst.model, 'open', HOLD_OPEN);
    else if (fade !== undefined) {
      const k = ctx.props.indexOf(inst);
      if (k >= 0) ctx.props.splice(k, 1);
      ctx.scene.removeWith(inst, fade, LOOK.shadow);
    }
  }
  const p = ctx.payloads.door;
  p.door = door;
  c.api.events.emit('core:door_chosen', p);
  applySpeed(c, ctx);
}

/** At the stairs: the next depth, on a new floor. */
export function descend(c: Core): void {
  const ctx = delveContext(c);
  const s = activeDelve(ctx);
  if (s === undefined || s.phase !== 'stairs') return;
  // What a cell freed at the stairs lets the hero take is taken before the floor goes.
  collectLoot(c);
  buildFloor(c, ctx, s, s.depth + 1);
  applySpeed(c, ctx);
}

/** The flow system: rooms cleared, doors reached, the hero arriving at a fork or the stairs, a pending choice opened, and the speed key. */
export function flowSystem(c: Core): (w: World) => void {
  const ctx = delveContext(c);
  return (w) => {
    const s = activeDelve(ctx);
    if (s === undefined) return;
    if (w.input.pressedTick('speed')) {
      // With one speed owned the key has nowhere to go: nothing changes, nothing is said.
      const now = speedInPlay(ctx);
      const next = nextSpeed(ctx.config().speeds, now, ownedBy(ctx));
      if (next !== now) {
        ctx.speedIndex = next;
        applySpeed(c, ctx);
      }
    }
    if (s.phase === 'fight' && hostiles(ctx) === 0) s.phase = 'walk';
    clearRoom(c, ctx, s);
    const pos = ctx.pos.get(ctx.hero);
    if (s.phase === 'walk' && pos !== undefined && s.featureStep !== 'ahead') {
      if (s.next >= 0 && pos.x >= s.doorX) enterRoom(c, ctx, s, s.next, s.doorX);
      else if (pos.x >= s.stopAt) {
        const doors = s.floor.rooms[s.room]!.doors;
        if (doors.length > 1) {
          s.phase = 'fork';
          const fork = ctx.payloads.fork;
          fork.doors.length = 0;
          for (let i = 0; i < doors.length; i++) fork.doors.push(doors[i]!.label);
          c.api.events.emit('core:fork', fork);
        } else s.phase = 'stairs';
        applySpeed(c, ctx);
      }
    }
    if (choosing(s) && !ctx.choiceOpen) openChoice(c, ctx);
  };
}

/** Removes the delve's entities and sprites. */
function tearDown(c: Core, ctx: DelveContext): void {
  const entities = c.api.world.entities;
  ctx.arena.clear(ctx.scene);
  removeProps(ctx, ctx.previousProps);
  removeProps(ctx, ctx.props);
  ctx.doors.length = 0;
  ctx.doorXs.length = 0;
  ctx.featureProp = null;
  ctx.backdrop.shade = null;
  ctx.scene.clear();
  const ids = ctx.unitQuery.ids;
  for (let k = ids.length - 1; k >= 0; k--) entities.destroy(ids[k]!);
  const d = ctx.delveQuery.ids;
  for (let k = d.length - 1; k >= 0; k--) entities.destroy(d[k]!);
  ctx.hero = 0;
  ctx.companion = 0;
  ctx.guard.e = 0;
  ctx.guard.ticks = 0;
  ctx.heroSave = null;
}

export type { DelveEnd };

/** Applies the end of the delve `s` for `reason` to the hero (`settleDelve`) and writes it; what it kept and lost. */
function settle(c: Core, ctx: DelveContext, s: DelveState, reason: DelveEndReason): DelveEnd {
  const hero = ctx.heroSave;
  const summary = { dungeon: s.dungeon, depth: s.depth, startDepth: s.startDepth, kills: s.kills, ticks: Math.max(0, c.api.world.tickCount - s.startTick) };
  if (hero === null) return { reason, ...summary, kept: newFound(), lost: newFound(), levels: 0, bosses: [...s.bossesBanked] };
  // Abandoned: the items picked up since the last checkpoint go, wherever they are now (bag or worn).
  if (reason === 'closed') {
    const banked = hero.checkpoint?.banked.items ?? 0;
    for (let i = banked; i < s.foundItems.length; i++) removeItem(hero, s.foundItems[i]!);
  } else {
    bankBossKills(hero, s.bossKills);
    s.bossesBanked.push(...s.bossKills);
  }
  // Left or fallen: a boss slain since the last stairs is kept, like experience. Abandoned: it is lost with the
  // floor's other finds.
  s.bossKills.length = 0;
  const end: DelveEnd = {
    reason,
    ...summary,
    ...settleDelve(hero, s.found, reason, ctx.config().death.lossShare),
    levels: Math.max(0, hero.level - s.startLevel),
    bosses: [...s.bossesBanked],
  };
  writeHero(c, s.slot, hero);
  return end;
}

/**
 * Ends the delve in progress for `reason`: applies the outcome to the hero (`settleDelve`), writes it and asks for a
 * save, sends `core:delve_end` (kept as `lastEnd` for the town's summary), removes the delve and stops the simulation
 * (the delve screen then returns to the hub).
 * Does nothing when no delve is in progress, so a delve ends exactly once. While the hero's death plays (`dying`) the
 * outcome is already `died` and settled: whatever `reason` says, the delve ends with it.
 */
export function endDelve(c: Core, reason: DelveEndReason): void {
  const ctx = delveContext(c);
  const s = activeDelve(ctx);
  if (s === undefined) return;
  // Leaving by the stairs: what the hero can still take from the room's floor is taken first.
  if (reason === 'left' && s.phase !== 'dying') collectLoot(c);
  const end = s.phase === 'dying' && ctx.deathEnd !== null ? ctx.deathEnd : settle(c, ctx, s, reason);
  s.phase = 'ended';
  ctx.deathEnd = null;
  tearDown(c, ctx);
  applySpeed(c, ctx);
  ctx.lastEnd = end;
  c.api.events.emit('core:delve_end', end);
}

/**
 * The hero fell: the delve is lost (`died`) at once — settled and written, so a game closed during the fall keeps it —
 * and its death plays for `deathPause` seconds before the delve ends (`endDelve`). Nothing else happens meanwhile:
 * no room is entered or cleared, no blow lands. Only the first call for a delve counts.
 */
export function heroDied(c: Core, by: number): void {
  const ctx = delveContext(c);
  const s = activeDelve(ctx);
  if (s === undefined || s.phase === 'dying') return;
  s.phase = 'dying';
  ctx.deathEnd = settle(c, ctx, s, 'died');
  ctx.dyingTicks = Math.max(1, Math.round(ctx.config().deathPause * TICK_HZ));
  const p = ctx.payloads.heroDied;
  p.by = by;
  c.api.events.emit('core:hero_died', p);
}

/**
 * Whether the delve's systems must stop for this tick: no delve is walked any more (it ended during the tick), or its
 * hero's entity was destroyed by code other than the delve's own (a mod's listener, effect or system). A lost hero
 * ends the delve at once as `closed` (once: the hero keeps what was banked), with a warning.
 */
export function delveBroken(c: Core, ctx: DelveContext): boolean {
  if (activeDelve(ctx) === undefined) return true;
  if (c.api.world.entities.alive(ctx.hero)) return false;
  c.api.log.warn(`the hero's entity ${ctx.hero} was destroyed during the delve (by another mod); the delve ends as closed`);
  endDelve(c, 'closed');
  return true;
}

/**
 * A hero loaded with a checkpoint was closed mid-delve: it ends as `closed` (the hero already holds what was banked;
 * nothing else is lost or applied), with `core:delve_end`. The checkpoint's dungeon need not be loaded. Returns
 * whether the hero changed.
 */
export function resolveStaleCheckpoint(c: Core, hero: HeroSave): boolean {
  const cp = hero.checkpoint;
  if (cp === null) return false;
  // What the closed delve did besides its finds is not known any more: no kills, levels, bosses or time are claimed.
  const end: DelveEnd = { reason: 'closed', dungeon: cp.dungeon, depth: cp.depth, startDepth: cp.depth, ...settleDelve(hero, cp.banked, 'closed', 0), kills: 0, levels: 0, bosses: [], ticks: 0 };
  c.api.events.emit('core:delve_end', end);
  return true;
}
