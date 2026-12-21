/**
 * The hero's sworn companion in a delve (`game/companion.ts` holds its rules and numbers; `HeroSave.companion` what the
 * hero has sworn and bought). A unit of the hero's side that the game plays, run by combat at its places in the tick
 * (see `attack.ts`):
 *
 * - It joins on `core:delve_start` when the hero's companion's `companions` entry is loaded (one whose entry is not is
 *   warned about once, and nothing joins): `core:pos`, `core:unit` (team 0), `core:fighter` with its life and damage
 *   from `companionStats` at the hero's level, its attack (its role from it, like an enemy's) and its armour and
 *   resistances as stats. `core:companion_joined` `{ e, def }`. It is never in the enemies' line (`arena.order`).
 * - `begin` (step 2, after the player's part): it stands `companion.gap` columns behind the hero's back, walking or
 *   standing as the hero does; its taunt counts down; its cooldowns count down; then, unless it is stunned or busy, it
 *   casts its ability (rank 1 or more, its cooldown over, an enemy within `ability.reach` of the hero's front: a
 *   wind-up as long as its attack's, its `cast` played) or starts an attack at the nearest enemy (`arena.order[0]`)
 *   within its attack's range of the hero's front, by the combat rules (`startAttack`).
 * - `land` (step 4, after the player's): its ability lands — `abilityEffects` through the `effects` registry with the
 *   companion as caster (an unknown effect is warned about once and skipped; one that throws is warned about, its mod
 *   is reported with `host:mod_failed` once, and the rest of the cast is lost), then its cooldown starts — or its blow
 *   lands: `deal` up close, a projectile of team 0 for a ranged attack, a hazard of team 0 for a caster's.
 * - `status` (step 5): its poison pulses; chill, stun and its shield count down. It is stunned, poisoned and chilled
 *   like any fighter.
 * - `deaths` (step 6, after the enemies' deaths, before the hero's): at 0 life it falls (its `die` played), its entity
 *   goes, its taunt with it, and `core:companion_fell` `{ e, by }` is sent. No xp, no loot, never `core:killed`, never
 *   the end of the delve. On the `companion.downRooms`-th `core:room_entered` after that it returns with
 *   `companion.returnLife` of its life (`core:companion_returned` `{ e }`).
 *
 * `core:taunt` `{ seconds }` (an `effects` entry): cast by the companion, blows aimed at the hero land on it for
 * `seconds` while it has life (`ctx.guard`, read by `deal`); cast by anyone else it does nothing. `core:level_up` raises
 * its life (keeping its share of it) and its damage. Kills it makes are the hero's like any kill (its xp), but the
 * hero's on-kill effects run only for the hero's own blows. Nothing here reads the clock or `Math.random`: its blows'
 * rolls are the combat Rng's, used only when it strikes, so a delve without a companion plays as it would without
 * this module.
 */

import { MOD_FAILED_EVENT, TICK_HZ, type EffectHandler, type EffectSpec, type Id, type ModFailedEvent, type World, type z } from '@openascii/sdk';
import type { Core } from '../core';
import { companionStats, type CompanionDef } from '../game/companion';
import { SKILL_EFFECT_PARAMS_CLAMPED } from '../game/defs';
import { STATS, resistStat } from '../game/stats';
import { t } from '../strings';
import { gapBetween } from './ai';
import { newSnapshot } from './arena';
import type { Combat } from './attack';
import { SCENE_ROWS } from './backdrop';
import { delveContext, rearEdge, warnOnce } from './context';
import { LAYER } from './flow';
import { playWindup } from './fx';
import { fireProjectile, placeHazard } from './projectiles';
import { roleOfAttack } from './spawn';
import { stepStatus } from './status';

/** The companion's part in the fight, run by combat at its places in the tick (see the notes above). */
export interface CompanionPart {
  /** Step 2, after the player's part: keep behind the hero, cooldowns, start an attack or the ability; the taunt counts down. */
  begin(w: World): void;
  /** Step 4, after the player's part: its blow or ability lands. */
  land(w: World): void;
  /** Step 5: its poison pulses; chill, stun and shield count down. */
  status(): void;
  /** Step 6, after the enemies' deaths and before the hero's. */
  deaths(): void;
}

/** Payloads, reused: listeners copy what they keep. */
export interface CompanionPayloads {
  joined: { e: number; def: string };
  fell: { e: number; by: number };
  returned: { e: number };
}

const NO_EFFECTS: readonly EffectSpec[] = Object.freeze([]);
/** The particles raised where it joins or returns. */
const EMITTER = Object.freeze({ join: 'core:magic' as Id });
type TauntParams = z.output<(typeof SKILL_EFFECT_PARAMS_CLAMPED)['core:taunt']>;

export function createCompanion(c: Core, combat: Combat): void {
  const api = c.api;
  const world = api.world;
  const ctx = delveContext(c);
  const fx = combat.fx;
  const blow = newSnapshot();
  const payloads: CompanionPayloads = { joined: { e: 0, def: '' }, fell: { e: 0, by: 0 }, returned: { e: 0 } };
  const secs = (s: number): number => Math.max(1, Math.round(s * TICK_HZ));

  /** The companion of this delve (its entry was loaded when it joined), or null. */
  let def: CompanionDef | null = null;
  let id: Id | null = null;
  /** Its ability's rank and effects, as at its last join or level. */
  let abilityRank = 0;
  let abilityEffects: readonly EffectSpec[] = NO_EFFECTS;
  /** Ticks left of its ability's wind-up (-1: none), and until it may cast it again. */
  let casting = -1;
  let abilityCooldown = 0;
  /** It fell and waits for `roomsLeft` more rooms. */
  let down = false;
  let roomsLeft = 0;

  /** Its life and damage for the hero's level now, and its ability's rank and effects. */
  const statsNow = (): { life: number; damage: number } | null => {
    const hero = ctx.heroSave;
    if (hero === null || def === null) return null;
    const st = companionStats(def, hero.level, hero.companion);
    abilityRank = st.abilityRank;
    abilityEffects = st.abilityEffects;
    return st;
  };

  /** Stands it behind the hero: true when it moved. */
  const place = (e: number): boolean => {
    const hp = ctx.pos.get(ctx.hero);
    const cp = ctx.pos.get(e);
    if (hp === undefined || cp === undefined) return false;
    const x = rearEdge(ctx, hp) + (cp.w >> 1);
    const moved = cp.x !== x;
    cp.x = x;
    const sprite = ctx.units.get(e)?.sprite;
    if (sprite !== null && sprite !== undefined) sprite.x = x;
    return moved;
  };

  /** It comes into play with `share` of its life. */
  const spawn = (share: number): number => {
    const st = statsNow();
    if (st === null || def === null || id === null) return 0;
    const e = world.entities.create();
    const model = api.sprites.model(def.sprite);
    const pos = ctx.pos.add(e);
    pos.w = model.w;
    const unit = ctx.units.add(e);
    unit.team = 0;
    const sprite = ctx.scene.add(model, api.sprites.palette(model, def.palette));
    sprite.y = SCENE_ROWS.floor;
    sprite.layer = LAYER.unit;
    sprite.facing = 1;
    unit.sprite = sprite;
    const f = ctx.fighters.add(e);
    const a = def.attack;
    f.def = id;
    f.role = roleOfAttack(a);
    f.maxLife = Math.max(1, st.life);
    f.life = Math.max(1, f.maxLife * share);
    f.attack = a;
    f.damage = st.damage;
    f.range = a.range;
    f.interval = secs(a.interval);
    f.windupTicks = secs(a.windup);
    f.hitEmitter = def.hitEmitter;
    f.aggro = true;
    const stats = world.stats(e);
    stats.setBase(STATS.life, f.maxLife);
    if (def.armour !== undefined) stats.setBase(STATS.armour, def.armour);
    if (def.resist !== undefined) for (const type of Object.keys(def.resist) as Id[]) stats.setBase(resistStat(type), def.resist[type]!);
    ctx.companion = e;
    casting = -1;
    place(e);
    fx.burst(EMITTER.join, sprite.x, SCENE_ROWS.floor - 2);
    return e;
  };

  const clearGuard = (): void => {
    ctx.guard.e = 0;
    ctx.guard.ticks = 0;
  };

  /** It is out of play: it waits `downRooms` rooms. */
  const goDown = (): void => {
    ctx.companion = 0;
    casting = -1;
    clearGuard();
    down = true;
    roomsLeft = ctx.config().companion.downRooms;
  };

  api.events.on('core:delve_start', () => {
    ctx.companion = 0;
    clearGuard();
    def = null;
    id = null;
    down = false;
    casting = -1;
    abilityCooldown = 0;
    abilityRank = 0;
    abilityEffects = NO_EFFECTS;
    const sworn = ctx.heroSave?.companion.id ?? null;
    if (ctx.hero === 0 || sworn === null) return;
    const d = api.registries.get<CompanionDef>('companions', sworn);
    if (d === undefined) {
      warnOnce(c, ctx, `companion:${sworn}`, `companion ${sworn} is not loaded; it does not join the delve (the hero keeps it)`);
      return;
    }
    def = d;
    id = sworn;
    const e = spawn(1);
    if (e === 0) return;
    const p = payloads.joined;
    p.e = e;
    p.def = sworn;
    api.events.emit('core:companion_joined', p);
  });

  api.events.on('core:room_entered', () => {
    if (ctx.companion !== 0) {
      place(ctx.companion);
      return;
    }
    if (!down || --roomsLeft > 0) return;
    down = false;
    const e = spawn(ctx.config().companion.returnLife);
    if (e === 0) return;
    payloads.returned.e = e;
    api.events.emit('core:companion_returned', payloads.returned);
  });

  api.events.on('core:level_up', () => {
    const e = ctx.companion;
    const f = e === 0 ? undefined : ctx.fighters.get(e);
    if (f === undefined) return;
    const st = statsNow();
    if (st === null) return;
    const share = f.maxLife > 0 ? f.life / f.maxLife : 1;
    f.maxLife = Math.max(1, st.life);
    f.life = share * f.maxLife;
    f.damage = st.damage;
    world.stats(e).setBase(STATS.life, f.maxLife);
  });

  // --- core:taunt -------------------------------------------------------------------------------------------------

  const reads = new WeakMap<object, TauntParams | null>();
  const readTaunt = (raw: unknown): TauntParams | null => {
    const key = typeof raw === 'object' && raw !== null ? raw : null;
    if (key !== null && reads.has(key)) return reads.get(key)!;
    const r = SKILL_EFFECT_PARAMS_CLAMPED['core:taunt'].safeParse(raw ?? {});
    if (!r.success) warnOnce(c, ctx, 'params:core:taunt', `effect core:taunt: params cannot be read (${r.error.issues.map((i) => i.message).join('; ')}); it does nothing`);
    const v = r.success ? r.data : null;
    if (key !== null) reads.set(key, v);
    return v;
  };
  const taunt: EffectHandler = (_w, caster, raw) => {
    if (caster === 0 || caster !== ctx.companion) return;
    const p = readTaunt(raw);
    if (p === null) return;
    ctx.guard.e = caster;
    ctx.guard.ticks = secs(p.seconds);
  };
  api.effects.register('taunt', taunt);

  // --- Its ability and its blow -------------------------------------------------------------------------------------

  const reported = new Set<string>();
  const failed = (w: World, effect: Id, err: unknown): void => {
    const why = err instanceof Error ? err.message : String(err);
    warnOnce(c, ctx, `companion_effect_threw:${effect}`, `effect "${effect}" of companion ${id}'s ability threw (${why}); the cast fails`);
    const mod = w.registries.sourceOf('effects', effect);
    if (mod === undefined || mod === api.modId || reported.has(effect)) return;
    reported.add(effect);
    const event: ModFailedEvent = { mod, reason: t(c, 'mods.failure_effect', { id: effect, why }) };
    w.events.emit(MOD_FAILED_EVENT, event);
  };

  const cast = (w: World, e: number): void => {
    const list = abilityEffects;
    for (let i = 0; i < list.length; i++) {
      if (!w.entities.alive(e)) break;
      const spec = list[i]!;
      const handler = w.registries.get<EffectHandler>('effects', spec.effect);
      if (handler === undefined) {
        warnOnce(c, ctx, `effect:${spec.effect}`, `unknown effect "${spec.effect}" in companion ${id}'s ability skipped`);
        continue;
      }
      try {
        handler(w, e, spec.params, 1);
      } catch (err) {
        failed(w, spec.effect, err);
        break;
      }
    }
    if (def !== null) abilityCooldown = secs(def.ability.cooldown);
  };

  const strike = (e: number): void => {
    const f = ctx.fighters.get(e);
    const p = ctx.pos.get(e);
    if (f === undefined || p === undefined || f.attack === null) return;
    const target = f.target;
    f.target = 0;
    combat.blowOf(e, blow);
    const a = f.attack;
    if (a.projectile !== undefined) {
      fireProjectile(c, ctx, e, 0, p.x + (p.w >> 1), 1, a.projectile.sprite, a.projectile.speed, blow);
      return;
    }
    if (a.hazard !== undefined) {
      const tp = ctx.pos.get(target);
      if (tp !== undefined) placeHazard(c, ctx, e, 0, tp.x, a.hazard.width, secs(a.hazard.warn), blow);
      return;
    }
    fx.lunge(ctx.units.get(e)?.sprite ?? null, 1);
    if (target !== 0 && ctx.fighters.get(target) !== undefined) combat.deal(e, target, blow, 1);
  };

  combat.companion = {
    begin() {
      const g = ctx.guard;
      if (g.ticks > 0 && --g.ticks === 0) g.e = 0;
      const e = ctx.companion;
      if (e === 0) return;
      if (!world.entities.alive(e)) {
        // Another mod's code took it: it is out, as if it had fallen (no event: it did not fall in the fight).
        goDown();
        return;
      }
      const f = ctx.fighters.get(e);
      const hp = ctx.pos.get(ctx.hero);
      if (f === undefined || hp === undefined) return;
      const moved = place(e);
      const sprite = ctx.units.get(e)?.sprite ?? null;
      if (sprite !== null && f.windup < 0 && casting < 0) {
        const action = sprite.anim.action;
        if (action !== 'attack' && action !== 'cast') {
          if (moved) fx.walk(sprite);
          else if (action === 'walk') fx.idle(sprite);
        }
      }
      if (f.cooldown > 0) f.cooldown--;
      if (abilityCooldown > 0) abilityCooldown--;
      if (f.stunTicks > 0) {
        casting = -1; // a stun loses the ability's wind-up, as it does a blow's
        return;
      }
      if (casting >= 0 || f.windup >= 0) return;
      const nearest = ctx.arena.order[0];
      const np = nearest === undefined ? undefined : ctx.pos.get(nearest);
      if (nearest === undefined || np === undefined) return;
      const gap = gapBetween(hp, np);
      if (def !== null && abilityRank >= 1 && abilityEffects.length > 0 && abilityCooldown <= 0 && gap <= def.ability.reach) {
        casting = Math.max(1, f.windupTicks);
        if (sprite !== null) playWindup(sprite, 'cast', casting);
        return;
      }
      if (f.cooldown <= 0 && gap <= f.range) combat.startAttack(e, f, nearest, f.interval, f.role === 'caster' ? 'cast' : 'attack');
    },
    land(w) {
      const e = ctx.companion;
      const f = e === 0 ? undefined : ctx.fighters.get(e);
      if (f === undefined) return;
      if (casting >= 0) {
        if (casting > 0) casting--;
        if (casting === 0) {
          casting = -1;
          cast(w, e);
        }
      }
      if (f.windup < 0) return;
      if (f.windup > 0) f.windup--;
      if (f.windup > 0) return;
      f.windup = -1;
      strike(e);
    },
    status() {
      const e = ctx.companion;
      const f = e === 0 ? undefined : ctx.fighters.get(e);
      if (f === undefined) return;
      const dose = stepStatus(f);
      if (dose > 0 && f.life > 0) combat.poison(e, f, dose);
    },
    deaths() {
      const e = ctx.companion;
      const f = e === 0 ? undefined : ctx.fighters.get(e);
      if (f === undefined || f.life > 0) return;
      f.life = 0;
      const unit = ctx.units.get(e);
      fx.fall(unit?.sprite ?? null);
      if (unit !== undefined) unit.sprite = null;
      const by = f.lastHitBy;
      world.entities.destroy(e);
      goDown();
      const p = payloads.fell;
      p.e = e;
      p.by = by;
      api.events.emit('core:companion_fell', p);
    },
  };
}
