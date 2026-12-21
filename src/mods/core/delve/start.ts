/**
 * Starting a delve: the active character's hero goes into `dungeon` at `depth`. A checkpoint left by a delve that was
 * closed is resolved first. Creates the delve's entity and the hero's (its sprite from its class, its stats from the
 * class at its level and its tree's passives: `progress.ts`, and the tonics it bought, drunk now; its attack from the class, full life; its skills and
 * potion: `skills.ts`), builds the first floor, sends
 * `core:delve_start` and opens the delve screen. The `core:start_delve` event `{ dungeon, depth?, seed? }` does the
 * same (the dev path `?delve=` and other mods use it).
 */

import { IdSchema, TICK_HZ, createRng, z, type Id, type StatBlock } from '@openascii/sdk';
import type { Core } from '../core';
import type { ClassDef, DungeonDef } from '../game/defs';
import type { HeroSave } from '../game/hero';
import { slotClassSkills } from '../game/skills';
import type { TonicDef } from '../game/vendors';
import { STATS } from '../game/stats';
import { DELVE_SCREEN } from '../screens/ids';
import { t } from '../strings';
import { SCENE_ROWS } from './backdrop';
import { activeDelve, applySpeed, delveContext } from './context';
import { applyGear } from './gear';
import { loadSlotHero } from '../hub/heroSlot';
import { LAYER, buildFloor, writeHero } from './flow';
import { setUpProgress } from './progress';

/** A delve's seed is a whole number in `[0, SEED_RANGE)`. */
const SEED_RANGE = 2 ** 32;

export const DelveRequestSchema = z.object({
  dungeon: IdSchema,
  depth: z.number().int().min(1).default(1),
  seed: z.number().int().min(0).max(SEED_RANGE - 1).optional(),
});
export type DelveRequest = z.input<typeof DelveRequestSchema>;

/** The stat source of the tonics drunk for a delve. */
const TONIC_SOURCE = 'core:tonic';

/**
 * The hero's tonics (`HeroSave.tonics`) go on its stats for this delve and leave the hero; one whose mod is not loaded
 * waits for a delve when it is. Returns whether the hero changed.
 */
function drinkTonics(c: Core, hero: HeroSave, stats: StatBlock): boolean {
  if (hero.tonics.length === 0) return false;
  const waiting: Id[] = [];
  for (const id of hero.tonics) {
    const def = c.api.registries.get<TonicDef>('tonics', id);
    if (def === undefined) {
      waiting.push(id);
      continue;
    }
    for (const m of def.mods) stats.add({ stat: m.stat, op: m.op, value: m.value, source: TONIC_SOURCE });
  }
  const changed = waiting.length !== hero.tonics.length;
  hero.tonics = waiting;
  return changed;
}

/** Starts a delve for the active character; false (with a notice or a warning) when it cannot. */
export function startDelve(c: Core, request: DelveRequest): boolean {
  const api = c.api;
  const ctx = delveContext(c);
  const parsed = DelveRequestSchema.safeParse(request);
  if (!parsed.success) {
    api.log.warn(`a delve cannot start: ${parsed.error.message}`);
    return false;
  }
  const req = parsed.data;
  if (activeDelve(ctx) !== undefined) {
    api.log.warn('a delve is already in progress');
    return false;
  }
  const index = api.account.activeSlotIndex();
  const slot = api.account.activeSlot();
  if (index === null || slot === null) {
    api.log.warn('a delve cannot start: no character is active');
    return false;
  }
  const dungeon = api.registries.get<DungeonDef>('dungeons', req.dungeon);
  if (dungeon === undefined) {
    api.ui.notice(t(c, 'delve.no_dungeon', { id: req.dungeon }));
    api.log.warn(`a delve cannot start: the dungeon ${req.dungeon} is not loaded`);
    return false;
  }
  const cls = api.registries.get<ClassDef>('classes', slot.classId);
  const hero = cls === undefined ? null : loadSlotHero(c, slot);
  if (cls === undefined || hero === null) {
    api.ui.notice(t(c, 'hub.unreadable', { name: slot.name }));
    api.log.warn(`a delve cannot start: the hero of "${slot.name}" cannot be played`);
    return false;
  }
  // `loadSlotHero` resolved a checkpoint left by a delve that was closed first, so its banked finds never meet this
  // delve's, and fitted the hero's items to the content loaded now.
  // A hero not played yet, or from before skills, gets its class's skills in its slots.
  if (slotClassSkills(hero, cls)) writeHero(c, index, hero);
  const world = api.world;
  const seed = req.seed ?? Math.floor(world.rng.next() * SEED_RANGE);
  const entities = world.entities;

  ctx.heroSave = hero;
  ctx.fx = createRng(seed).fork('fx');
  ctx.rolls = createRng(seed).fork('rolls');
  ctx.lootRng = createRng(seed).fork('loot');
  ctx.marksRng = createRng(seed).fork('marks');
  ctx.classAttack = cls.attack;
  ctx.heroAttack = cls.attack;
  ctx.heroWeapon = null;
  ctx.heroOnHit = null;
  ctx.gear.length = 0;
  ctx.deathEnd = null;
  ctx.holds = 0;
  ctx.choiceOpen = false;
  ctx.scene.clear();

  const e = entities.create();
  const s = ctx.delves.add(e);
  s.slot = index;
  s.dungeon = req.dungeon;
  s.seed = seed;

  const h = entities.create();
  ctx.hero = h;
  const model = api.sprites.model((cls.sprite ?? slot.classId) as Id);
  const sprite = ctx.scene.add(model, api.sprites.palette(model));
  sprite.y = SCENE_ROWS.floor;
  sprite.layer = LAYER.unit;
  const pos = ctx.pos.add(h);
  pos.w = model.w;
  const unit = ctx.units.add(h);
  unit.team = 0;
  unit.sprite = sprite;
  setUpProgress(c, ctx, hero, slot.classId, cls);
  const stats = world.stats(h);
  if (drinkTonics(c, hero, stats)) writeHero(c, index, hero);
  const fighter = ctx.fighters.add(h);
  fighter.role = cls.attack.projectile !== undefined ? 'ranged' : 'melee';
  fighter.maxLife = fighter.life = Math.max(1, stats.get(STATS.life));
  fighter.range = cls.attack.range;
  fighter.interval = Math.max(1, Math.round(cls.attack.interval * TICK_HZ));
  fighter.windupTicks = Math.max(1, Math.round(cls.attack.windup * TICK_HZ));
  fighter.hitEmitter = 'core:blood' as Id;
  // Worn gear: its stats, the attack it fights with, its models; then full life.
  applyGear(c, ctx);
  fighter.life = fighter.maxLife;

  const start = ctx.payloads.start;
  start.slot = index;
  start.dungeon = req.dungeon;
  start.depth = req.depth;
  start.seed = seed;
  api.ui.push(DELVE_SCREEN);
  // The floor needs the dungeon's depth first; delve_start goes before the first room is entered.
  s.depth = req.depth;
  s.startDepth = req.depth;
  s.startTick = world.tickCount;
  s.startLevel = hero.level;
  api.events.emit('core:delve_start', start);
  buildFloor(c, ctx, s, req.depth);
  sprite.x = pos.x;
  applySpeed(c, ctx);
  return true;
}
