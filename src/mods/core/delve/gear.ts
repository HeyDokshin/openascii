/**
 * The hero's worn gear in a delve: its stats (each slot a modifier source, `applyEquipment`), the attack it fights
 * with (a weapon's reach, pace, damage roll and projectile; its class's own without one; the class's wind-up, never
 * longer than the pace), the on-hit effects of the tree and of worn uniques, its life (kept, but never above the new maximum), and
 * the models drawn on its sprite: a weapon at `hand`, an off-hand at `offhand`, a helm at `head`. A base without a
 * model (or whose model is not loaded) shows nothing. Run when a delve starts and whenever the gear changes (the bag
 * screen); not per tick.
 *
 * Held items (`hand`, `offhand`) play the hero's action, frame for frame (`followHero`, each tick before the scene
 * steps); an action the item lacks shows its `idle`. Their frame events (`swing`) are pictures only.
 */

import { TICK_HZ, attach, play, type EffectSpec, type SpriteInstance, type SpriteScene } from '@openascii/sdk';
import type { Core } from '../core';
import type { ClassDef } from '../game/defs';
import { EQUIP_SLOTS, type EquipSlot, type HeroSave } from '../game/hero';
import { applyEquipment, itemState, upgradeScale, type ItemBase, type UniqueDef } from '../game/items';
import { STATS } from '../game/stats';
import type { DelveContext } from './context';

/** Where worn gear is drawn on the hero. */
const GEAR_POINTS: Partial<Record<EquipSlot, string>> = Object.freeze({ weapon: 'hand', offhand: 'offhand', helm: 'head' });
/** Points whose models are held: they play the hero's actions. */
const HELD = new Set(['hand', 'offhand']);
const FORCE = Object.freeze({ force: true });
const IDLE = 'idle';

/** Applies the gear of the hero being played (`ctx.heroSave`) to its entity and sprite. */
export function applyGear(c: Core, ctx: DelveContext): void {
  const hero = ctx.heroSave;
  const cls = ctx.classAttack;
  if (hero === null || cls === null || ctx.hero === 0) return;
  const api = c.api;
  const regs = api.world.registries;
  const stats = api.world.stats(ctx.hero);
  applyEquipment(stats, hero, regs);

  const usable = (slot: EquipSlot) => {
    const it = hero.equipped[slot];
    return it !== undefined && itemState(it, regs) === 'ok' ? it : undefined;
  };
  const weaponItem = usable('weapon');
  const weapon = weaponItem === undefined ? undefined : regs.get<ItemBase>('items', weaponItem.base)?.weapon;
  const attack: ClassDef['attack'] =
    weapon === undefined
      ? cls
      : { range: weapon.range, interval: weapon.interval, windup: Math.min(cls.windup, weapon.interval), ...(weapon.projectile !== undefined ? { projectile: weapon.projectile } : {}) };
  ctx.heroAttack = attack;
  // An upgraded weapon's whole range grows with it, as its stat's middle does (`itemModifiers`).
  const scale = weaponItem === undefined ? 1 : upgradeScale(weaponItem);
  ctx.heroWeapon = weapon === undefined ? null : { type: weapon.type, min: weapon.damage[0] * scale, max: weapon.damage[1] * scale };

  const onHit: EffectSpec[] = [...ctx.treeOnHit];
  for (const slot of EQUIP_SLOTS) {
    const it = usable(slot);
    const u = it?.unique === undefined ? undefined : regs.get<UniqueDef>('uniques', it.unique);
    if (u?.onHit !== undefined) onHit.push(...u.onHit);
  }
  ctx.heroOnHit = onHit.length > 0 ? onHit : null;

  const f = ctx.fighters.get(ctx.hero);
  if (f !== undefined) {
    f.role = attack.projectile !== undefined ? 'ranged' : 'melee';
    f.range = attack.range;
    f.interval = Math.max(1, Math.round(attack.interval * TICK_HZ));
    f.windupTicks = Math.max(1, Math.round(attack.windup * TICK_HZ));
    f.maxLife = Math.max(1, stats.get(STATS.life));
    f.life = Math.min(f.life, f.maxLife);
  }
  dressSprite(c, ctx);
}

/** Pins the models of the worn gear to the hero's sprite, replacing those pinned before. */
function dressSprite(c: Core, ctx: DelveContext): void {
  dressHero(c, ctx.scene, ctx.units.get(ctx.hero)?.sprite ?? null, ctx.heroSave, ctx.gear);
}

/**
 * Pins the models of what `hero` wears to `body` in `scene` (the delve's, or the hub's), replacing those listed in
 * `gear` (which then lists the new ones). Not per frame: when the hero or its gear changes.
 */
export function dressHero(c: Core, scene: SpriteScene, body: SpriteInstance | null, hero: HeroSave | null, gear: SpriteInstance[]): void {
  const api = c.api;
  const regs = api.world.registries;
  for (const g of gear) scene.remove(g);
  gear.length = 0;
  if (body === null || hero === null) return;
  for (const slot of EQUIP_SLOTS) {
    const point = GEAR_POINTS[slot];
    const it = hero.equipped[slot];
    if (point === undefined || it === undefined || itemState(it, regs) !== 'ok') continue;
    const base = regs.get<ItemBase>('items', it.base)!;
    if (base.sprite === undefined || regs.get('sprites', base.sprite) === undefined) continue;
    const model = api.sprites.model(base.sprite);
    const unique = it.unique === undefined ? undefined : regs.get<UniqueDef>('uniques', it.unique);
    const inst = scene.add(model, api.sprites.palette(model, unique?.palette ?? base.palette));
    if (!attach(body, point, inst)) {
      scene.remove(inst);
      continue;
    }
    gear.push(inst);
    followHero(inst, body);
  }
}

/** A held item plays its hero's action at the same frame and pace; anything else, and an action it lacks, its `idle`. */
function followHero(item: SpriteInstance, body: SpriteInstance): void {
  const own = item.anim;
  const theirs = body.anim;
  const point = item.parent === body ? pointOf(body, item) : '';
  const held = HELD.has(point) && item.model.actions.has(theirs.action);
  const action = held ? theirs.action : IDLE;
  if (own.action !== action) play(own, item.model, action, FORCE);
  if (!held) return;
  const frames = item.model.actions.get(action)!.frames.length;
  own.frame = Math.min(theirs.frame, Math.max(0, frames - 1));
  own.ticksInFrame = theirs.ticksInFrame;
  own.speed = theirs.speed;
  own.done = theirs.done;
  own.queued = null;
  own.fallback = theirs.fallback;
}

function pointOf(body: SpriteInstance, item: SpriteInstance): string {
  for (let k = 0; k < body.attachmentCount; k++) if (body.attachments[k]!.inst === item) return body.attachments[k]!.point;
  return '';
}

/** Keeps the held gear in step with the hero (each tick, before the scene steps). Allocation-free. */
export function syncGear(ctx: DelveContext): void {
  followBody(ctx.gear, ctx.units.get(ctx.hero)?.sprite ?? null);
}

/** Keeps `gear` (from `dressHero`) in step with `body`. Allocation-free. */
export function followBody(gear: readonly SpriteInstance[], body: SpriteInstance | null): void {
  if (body === null) return;
  for (let i = 0; i < gear.length; i++) followHero(gear[i]!, body);
}
