/**
 * Elites in a delve (`game/elites.ts` for the data). An enemy spawned with modifiers (`spawn.ts`) becomes an elite:
 *
 * - its life, damage and xp grow by core's `elite` settings and its modifiers' multipliers (on top of depth), its
 *   speed by its modifiers'; its modifiers' ward is a shield of that share of its life for the fight;
 * - its modifiers' stat changes go on its stats under the source `core:elite`;
 * - its blows carry its attack's effects and its modifiers' `onHit`; its leech gives it back a share of the damage
 *   they deal (`attack.ts`);
 * - it is drawn with the first palette its modifiers name and an aura (the first modifier's) pinned at its feet,
 *   behind it; the HUD names it `Name «Epithet»`;
 * - when it dies (`eliteDied`, from combat's death check, before it is removed) its modifiers' `onDeath` effects run
 *   from it, its aura goes, and besides its own loot it drops every elite's (`ELITE_LOOT`, a guaranteed drop) and
 *   each modifier's `loot`.
 *
 * A modifier that is not loaded is left out (warned once); an enemy left with none is a plain enemy. An `onDeath`
 * effect that is not loaded is skipped (warned once); one that throws is warned about, its mod is reported with
 * `host:mod_failed` (once), and the rest of the death goes on.
 */

import { MOD_FAILED_EVENT, TICK_HZ, attach, type EffectHandler, type EffectSpec, type Id, type ModFailedEvent, type SpriteInstance, type World } from '@openascii/sdk';
import type { Core } from '../core';
import { COMBAT_LIMITS } from '../game/defs';
import { eliteNumbers, newEliteNumbers, type EnemyModifierDef } from '../game/elites';
import { STATS } from '../game/stats';
import { t } from '../strings';
import type { Fighter } from './components';
import { delveContext, type DelveContext } from './context';
import { warnOnce } from './flow';
import { dropTable, MARK_LOOT } from './loot';

/** The loot table every elite drops besides its own: its guaranteed drop. */
export const ELITE_LOOT = 'core:elite' as Id;
/** The source of an elite's stat changes. */
const SOURCE = 'core:elite';
/** The attachment point its aura is pinned to, behind it. */
const AURA_POINT = 'feet';
/** Seconds an elite's ward lasts (the fight, in practice). */
const WARD_SECONDS = 600;
/** Fastest an elite walks, in columns per second. */
const MAX_SPEED = COMBAT_LIMITS.maxSpeed;

const numbers = newEliteNumbers();
const defs: EnemyModifierDef[] = [];

/** Makes enemy `e` (just spawned: its fighter `f` and sprite) an elite with modifiers `ids[0..count)`. */
export function makeElite(c: Core, ctx: DelveContext, e: number, f: Fighter, sprite: SpriteInstance, ids: readonly Id[], count: number): void {
  const api = c.api;
  defs.length = 0;
  const el = ctx.elites.add(e);
  for (let i = 0; i < count; i++) {
    const def = api.registries.get<EnemyModifierDef>('enemy_modifiers', ids[i]!);
    if (def === undefined) {
      warnOnce(c, ctx, `modifier:${ids[i]}`, `enemy modifier ${ids[i]} is not loaded; elites are made without it`);
      continue;
    }
    defs.push(def);
    el.mods[el.count++] = ids[i]!;
  }
  if (defs.length === 0) {
    ctx.elites.remove(e);
    return;
  }
  const cfg = ctx.config().elite;
  const n = eliteNumbers(defs, numbers);
  f.maxLife = f.life = Math.max(1, Math.round(f.maxLife * cfg.life * n.life));
  f.damage *= cfg.damage * n.damage;
  f.speed = Math.min(MAX_SPEED / TICK_HZ, f.speed * n.speed);
  f.xp *= cfg.xp;
  if (n.ward > 0) {
    f.shield = n.ward * f.maxLife;
    f.shieldTicks = WARD_SECONDS * TICK_HZ;
  }
  el.leech = n.leech;
  const stats = api.world.stats(e);
  stats.setBase(STATS.life, f.maxLife);
  let cast: EffectSpec[] | null = f.attack?.cast !== undefined ? [...f.attack.cast] : null;
  let palette: Id | undefined;
  for (const def of defs) {
    for (const m of def.mods) stats.add({ stat: m.stat, op: m.op, value: m.value, source: SOURCE });
    if (def.onHit !== undefined && def.onHit.length > 0) (cast ??= []).push(...def.onHit);
    palette ??= def.palette;
  }
  el.cast = cast;
  if (palette !== undefined) sprite.palette = api.sprites.palette(sprite.model, palette);
  const auraModel = api.sprites.model(defs[0]!.aura);
  const aura = ctx.scene.add(auraModel, api.sprites.palette(auraModel, palette));
  if (attach(sprite, AURA_POINT, aura, true)) el.aura = aura;
  else ctx.scene.remove(aura);
}

/** Per simulation: on-death effects already reported failed (once each). */
const reported = new WeakMap<DelveContext, Set<string>>();

/**
 * Elite `e` dies (combat's death check, before it is removed): its `onDeath` effects run from it, its aura goes, and
 * its modifiers are copied to `out` (their count returned) for `eliteLoot` once it is gone.
 */
export function eliteDied(c: Core, ctx: DelveContext, w: World, e: number, out: Id[]): number {
  const el = ctx.elites.get(e);
  if (el === undefined) return 0;
  const regs = c.api.registries;
  for (let i = 0; i < el.count; i++) {
    const def = regs.get<EnemyModifierDef>('enemy_modifiers', el.mods[i]!);
    out[i] = el.mods[i]!;
    const list = def?.onDeath;
    if (list === undefined) continue;
    for (const spec of list) {
      const handler = regs.get<EffectHandler>('effects', spec.effect);
      if (handler === undefined) {
        warnOnce(c, ctx, `effect:${spec.effect}`, `unknown effect "${spec.effect}" of enemy modifier ${el.mods[i]} skipped`);
        continue;
      }
      try {
        handler(w, e, spec.params, 1);
      } catch (err) {
        deathEffectFailed(c, ctx, w, spec.effect, el.mods[i]!, err);
      }
    }
  }
  if (el.aura !== null) ctx.scene.remove(el.aura);
  el.aura = null;
  return el.count;
}

function deathEffectFailed(c: Core, ctx: DelveContext, w: World, effect: Id, modifier: Id, err: unknown): void {
  const why = err instanceof Error ? err.message : String(err);
  warnOnce(c, ctx, `effect_threw:${effect}`, `effect "${effect}" of enemy modifier ${modifier} threw (${why}); the elite dies all the same`);
  const mod = w.registries.sourceOf('effects', effect);
  let done = reported.get(ctx);
  if (done === undefined) reported.set(ctx, (done = new Set()));
  if (mod === undefined || mod === c.api.modId || done.has(effect)) return;
  done.add(effect);
  const event: ModFailedEvent = { mod, reason: t(c, 'mods.failure_effect', { id: effect, why }) };
  w.events.emit(MOD_FAILED_EVENT, event);
}

/** A slain elite's drops at column `x`: every elite's, then each of its modifiers' (`mods[0..count)`). */
export function eliteLoot(c: Core, mods: readonly Id[], count: number, x: number): void {
  dropTable(c, ELITE_LOOT, x);
  for (let i = 0; i < count; i++) {
    const loot = c.api.registries.get<EnemyModifierDef>('enemy_modifiers', mods[i]!)?.loot;
    if (loot !== undefined) dropTable(c, loot, x);
  }
  dropTable(c, MARK_LOOT.elite, x, delveContext(c).marksRng);
}
