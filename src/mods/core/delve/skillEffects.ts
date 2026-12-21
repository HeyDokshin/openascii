/**
 * Core's skill effects, as entries of the SDK's `effects` registry, so a skill is data: a list of `{ effect, params }`
 * (see `SKILL_EFFECT_PARAMS` in `game/defs.ts` for the params and their bounds).
 *
 * A skill's effects are applied with the caster as `target` (`skills.ts`). Effects that hurt act from it, on its foes
 * (the monsters for the hero's side, the hero for theirs): `core:damage_area` (every foe within `range` columns),
 * `core:damage_target` (the nearest within `range`), `core:projectile` (`count` projectiles that fly to the first foe
 * in their way) and `core:summon` (allies at the hero's back). They deal `damage` times the caster's own blow, as
 * damage `type` when given, and put `cast` (effects such as `core:stun`, `core:chill`, `core:poison`) on whoever they
 * damage. Effects that help act on the target itself: `core:shield` (absorbs a share of max life of damage),
 * `core:heal` (a share of max life, never past the maximum) and `core:buff` (a stat modifier for a while). `core:stun`
 * acts on its target: no step, no attack, no skill, and the wind-up in progress is lost.
 *
 * Params are read once per params object, pulled into their bounds (rank scaling may push them out); params that cannot
 * be read make the effect do nothing (warned once). Allies and buffs live in fixed pools (`POOLS`); a summon or buff
 * past a full pool is dropped. Allies stand behind the hero (behind its companion when it has one), are never targeted, strike the nearest monster within
 * their attack's range of the hero's front with their `enemies` entry's attack (grown with depth like a monster's) and
 * leave when their time is up. Nothing here reads the clock or `Math.random`; pictures are cosmetic.
 */

import {
  TICK_HZ,
  addEffect,
  play,
  removeEffect,
  type EffectHandler,
  type EffectSpec,
  type Id,
  type SpriteEffectDef,
  type SpriteInstance,
  type z,
} from '@openascii/sdk';
import type { Core } from '../core';
import { depthScale } from '../game/damage';
import { SKILL_EFFECT_PARAMS_CLAMPED, type DungeonDef, type EnemyDef, type SkillEffectId } from '../game/defs';
import { LOOK } from '../look';
import { gapBetween, leftOf } from './ai';
import { addPart, clearSnapshot, newSnapshot, type HitSnapshot } from './arena';
import type { Combat } from './attack';
import { SCENE_ROWS } from './backdrop';
import { SKILLS, type Fighter, type HeroSkills } from './components';
import { activeDelve, delveContext, rearEdge } from './context';
import { LAYER, warnOnce } from './flow';
import { playWindup } from './fx';
import { fireProjectile, placeHazard } from './projectiles';

/** Pool sizes: allies in play at once, timed buffs at once. */
export const POOLS = Object.freeze({ allies: 6, buffs: 16 });
/** Columns between allies, and between the hero and the nearest ally. */
const ALLY_GAP = 1;
/** Columns between the projectiles of one volley. */
const VOLLEY_SPACING = 3;
/** An area's bursts: every this many columns of its range, on this many rows above the floor. */
const AREA_BURST_STEP = 3;
const AREA_ROWS = 3;
/** The screen shake of an area skill landing. */
const AREA_SHAKE = Object.freeze({ amplitude: 1, ticks: 4 });
/** The tint of a stunned creature, the colours of life regained and of a ward raised, how long their numbers float. */
const LOOK_FX = Object.freeze({ dazed: 0x8a857c, heal: LOOK.moss, ward: 0x9ab0e0, numberTicks: 45 });
const EMITTER = Object.freeze({ area: 'core:hit_spark' as Id, target: 'core:magic' as Id, summon: 'core:magic' as Id, heal: 'core:mend' as Id, shield: 'core:ward' as Id, daze: 'core:daze' as Id });
const FADE = 'core:fade' as Id;
const TINT = 'core:tint' as Id;

type Params<K extends SkillEffectId> = z.output<(typeof SKILL_EFFECT_PARAMS_CLAMPED)[K]>;
type BlowParams = { damage: number; type?: Id | undefined; cast?: EffectSpec[] | undefined };

interface Ally {
  active: boolean;
  e: number;
  def: EnemyDef | null;
  sprite: SpriteInstance | null;
  /** Ticks left before it leaves. */
  ticks: number;
  cooldown: number;
  /** Ticks until its blow lands; -1 when not attacking. */
  windup: number;
  target: number;
  interval: number;
  windupTicks: number;
  damage: number;
}

interface Buff {
  active: boolean;
  e: number;
  ticks: number;
  /** The modifier it holds on the entity's stats (one object per pool entry, reused). */
  mod: { stat: Id; op: 'flat' | 'add_pct' | 'mul'; value: number; source: string };
}

export interface SkillEffects {
  /** Step 2 of combat: buffs and allies count down, allies keep at the hero's back and start attacks; stun pictures. */
  begin(): void;
  /** Step 4: allies' blows land. */
  land(): void;
  /** Whether entity `e` has a buff running. */
  buffed(e: number): boolean;
  /** Forgets every ally and buff (a new delve). */
  clear(): void;
}

/** Registers core's skill effects; the pools they keep are stepped by the skills (`skills.ts`). */
export function createSkillEffects(c: Core, combat: Combat): SkillEffects {
  const api = c.api;
  const world = api.world;
  const ctx = delveContext(c);
  const fx = combat.fx;
  const scene = ctx.scene;
  const blow: HitSnapshot = newSnapshot();
  const allyBlow: HitSnapshot = newSnapshot();
  const allies: Ally[] = Array.from({ length: POOLS.allies }, () => ({
    active: false,
    e: 0,
    def: null,
    sprite: null,
    ticks: 0,
    cooldown: 0,
    windup: -1,
    target: 0,
    interval: 1,
    windupTicks: 1,
    damage: 0,
  }));
  const buffs: Buff[] = Array.from({ length: POOLS.buffs }, (_, i) => ({
    active: false,
    e: 0,
    ticks: 0,
    mod: { stat: '' as Id, op: 'flat', value: 0, source: `core:skill_buff_${i}` },
  }));
  const effect = (id: Id): SpriteEffectDef | undefined => api.registries.get<SpriteEffectDef>('sprite_effects', id);
  const secs = (s: number): number => Math.max(1, Math.round(s * TICK_HZ));

  /** Params read once per params object. */
  const readCache = new WeakMap<object, unknown>();
  const read = <K extends SkillEffectId>(id: K, raw: unknown): Params<K> | null => {
    const key = typeof raw === 'object' && raw !== null ? raw : null;
    if (key !== null && readCache.has(key)) return readCache.get(key) as Params<K> | null;
    const r = SKILL_EFFECT_PARAMS_CLAMPED[id].safeParse(raw ?? {});
    const value = r.success ? (r.data as Params<K>) : null;
    if (!r.success) warnOnce(c, ctx, `params:${id}:${r.error.message}`, `effect ${id}: params cannot be read (${r.error.issues.map((i) => i.message).join('; ')}); it does nothing`);
    if (key !== null) readCache.set(key, value);
    return value;
  };

  const fighter = (e: number): Fighter | undefined => ctx.fighters.get(e);
  const teamOf = (e: number): 0 | 1 | -1 => ctx.units.get(e)?.team ?? -1;

  /** `out` = the caster's blow times `p.damage`, as damage `p.type` when given, carrying `p.cast`. */
  const skillBlow = (caster: number, p: BlowParams, out: HitSnapshot): void => {
    combat.blowOf(caster, out);
    if (p.type !== undefined) {
      let total = 0;
      for (let i = 0; i < out.parts.length; i++) total += out.parts[i]!.amount;
      out.parts.length = 0;
      addPart(out, p.type, total * p.damage);
    } else for (let i = 0; i < out.parts.length; i++) out.parts[i]!.amount *= p.damage;
    out.cast = p.cast ?? null;
  };

  /** Bursts `emitter` along `range` columns from the caster's front, toward `dir`, from the floor up `AREA_ROWS` rows. */
  const sweep = (emitter: Id, from: number, range: number, dir: 1 | -1): void => {
    for (let d = 0; d <= range; d += AREA_BURST_STEP) for (let r = 1; r <= AREA_ROWS; r++) fx.burst(emitter, from + dir * d, SCENE_ROWS.floor - r);
  };

  const damageArea: EffectHandler = (_w, caster, raw) => {
    const p = read('core:damage_area', raw);
    const cp = ctx.pos.get(caster);
    const team = teamOf(caster);
    if (p === null || cp === undefined || team < 0) return;
    skillBlow(caster, p, blow);
    if (team === 0) {
      const order = ctx.arena.order;
      for (let k = 0; k < order.length; k++) {
        const e = order[k]!;
        const ep = ctx.pos.get(e);
        if (ep !== undefined && gapBetween(cp, ep) <= p.range && (ctx.fighters.get(e)?.life ?? 0) > 0) combat.deal(caster, e, blow, 1);
      }
      sweep(p.emitter ?? EMITTER.area, leftOf(cp) + cp.w, p.range, 1);
    } else {
      const hp = ctx.pos.get(ctx.hero);
      if (hp !== undefined && gapBetween(hp, cp) <= p.range) combat.deal(caster, ctx.hero, blow, -1);
      sweep(p.emitter ?? EMITTER.area, leftOf(cp), p.range, -1);
    }
    scene.shake(AREA_SHAKE.amplitude, AREA_SHAKE.ticks);
  };

  const damageTarget: EffectHandler = (_w, caster, raw) => {
    const p = read('core:damage_target', raw);
    const cp = ctx.pos.get(caster);
    const team = teamOf(caster);
    if (p === null || cp === undefined || team < 0) return;
    const target = team === 0 ? ctx.arena.order[0] : ctx.hero;
    const tp = target === undefined ? undefined : ctx.pos.get(target);
    if (target === undefined || tp === undefined) return;
    if ((team === 0 ? gapBetween(cp, tp) : gapBetween(tp, cp)) > p.range) return;
    skillBlow(caster, p, blow);
    combat.deal(caster, target, blow, team === 0 ? 1 : -1);
    fx.burst(p.emitter ?? EMITTER.target, tp.x, SCENE_ROWS.floor - 2);
  };

  const projectile: EffectHandler = (_w, caster, raw) => {
    const p = read('core:projectile', raw);
    const cp = ctx.pos.get(caster);
    const team = teamOf(caster);
    if (p === null || cp === undefined || team === -1) return;
    skillBlow(caster, p, blow);
    const dir: 1 | -1 = team === 0 ? 1 : -1;
    const front = cp.x + dir * (cp.w >> 1);
    for (let k = 0; k < p.count; k++) fireProjectile(c, ctx, caster, team, front - dir * k * VOLLEY_SPACING, dir, p.sprite, p.speed, blow, p.palette);
  };

  const shield: EffectHandler = (_w, target, raw) => {
    const p = read('core:shield', raw);
    const f = fighter(target);
    if (p === null || f === undefined || f.life <= 0) return;
    const before = f.shield;
    f.shield = Math.max(f.shield, p.amount * f.maxLife);
    f.shieldTicks = Math.max(f.shieldTicks, secs(p.seconds));
    const s = ctx.units.get(target)?.sprite;
    if (s === null || s === undefined) return;
    fx.burst(EMITTER.shield, s.x, s.y - (s.model.h >> 1));
    const gained = Math.round(f.shield - before);
    if (gained < 1) return;
    const text = plusText(gained);
    scene.particles.text(text, Math.round(s.x) - (text.length >> 1), s.y - s.model.h - 1, LOOK_FX.ward, LOOK_FX.numberTicks);
  };

  const heal: EffectHandler = (_w, target, raw) => {
    const p = read('core:heal', raw);
    const f = fighter(target);
    if (p === null || f === undefined || f.life <= 0) return;
    const before = f.life;
    f.life = Math.min(f.maxLife, f.life + p.share * f.maxLife);
    healed(ctx.units.get(target)?.sprite ?? null, f.life - before);
  };

  /** The picture of `amount` life regained by `sprite`. */
  const healed = (sprite: SpriteInstance | null, amount: number): void => {
    if (sprite === null) return;
    fx.burst(EMITTER.heal, sprite.x, sprite.y - 1);
    if (amount < 1) return;
    const s = plusText(Math.round(amount));
    scene.particles.text(s, Math.round(sprite.x) - (s.length >> 1), sprite.y - sprite.model.h - 1, LOOK_FX.heal, LOOK_FX.numberTicks);
  };

  const buff: EffectHandler = (w, target, raw) => {
    const p = read('core:buff', raw);
    if (p === null || !w.entities.alive(target)) return;
    // The same stat and kind of modifier on the same entity is renewed, not stacked.
    let slot: Buff | undefined;
    for (let i = 0; i < buffs.length && slot === undefined; i++) {
      const b = buffs[i]!;
      if (b.active && b.e === target && b.mod.stat === p.stat && b.mod.op === p.op) slot = b;
    }
    for (let i = 0; i < buffs.length && slot === undefined; i++) if (!buffs[i]!.active) slot = buffs[i];
    if (slot === undefined) {
      warnOnce(c, ctx, 'buffs_full', `more than ${POOLS.buffs} buffs at once; the newest is dropped`);
      return;
    }
    const stats = w.stats(target);
    if (slot.active) stats.removeSource(slot.mod.source);
    slot.active = true;
    slot.e = target;
    slot.ticks = secs(p.seconds);
    slot.mod.stat = p.stat;
    slot.mod.op = p.op;
    slot.mod.value = p.value;
    stats.add(slot.mod);
    const s = ctx.units.get(target)?.sprite;
    if (s !== null && s !== undefined) fx.burst('core:embers' as Id, s.x, s.y - 1);
  };

  const stun: EffectHandler = (w, target, raw) => {
    const p = read('core:stun', raw);
    const f = fighter(target);
    if (p === null || f === undefined || f.life <= 0) return;
    f.stunTicks = Math.max(f.stunTicks, secs(p.seconds));
    f.windup = -1;
    f.target = 0;
    const k = w.entities.component<HeroSkills>(SKILLS).get(target);
    if (k !== undefined) {
      k.casting = -1;
      k.windup = -1;
    }
    const s = ctx.units.get(target)?.sprite;
    if (s === null || s === undefined) return;
    const tint = effect(TINT);
    if (tint !== undefined) addEffect(s, tint, LOOK_FX.dazed);
    play(s.anim, s.model, 'hurt', FORCE);
    fx.burst(EMITTER.daze, s.x, s.y - s.model.h);
  };

  const summon: EffectHandler = (_w, caster, raw) => {
    const p = read('core:summon', raw);
    const s = activeDelve(ctx);
    if (p === null || s === undefined || teamOf(caster) !== 0) return;
    const def = api.registries.get<EnemyDef>('enemies', p.enemy);
    if (def === undefined) {
      warnOnce(c, ctx, `summon:${p.enemy}`, `effect core:summon: enemy ${p.enemy} is not loaded; nothing answers`);
      return;
    }
    const scaling = api.registries.get<DungeonDef>('dungeons', s.dungeon)?.scaling;
    for (let n = 0; n < p.count; n++) {
      let a: Ally | undefined;
      for (let i = 0; i < allies.length && a === undefined; i++) if (!allies[i]!.active) a = allies[i];
      if (a === undefined) {
        warnOnce(c, ctx, 'allies_full', `more than ${POOLS.allies} allies at once; the newest is not called`);
        return;
      }
      const e = world.entities.create();
      const model = api.sprites.model(def.sprite);
      const pos = ctx.pos.add(e);
      pos.w = model.w;
      const unit = ctx.units.add(e);
      unit.team = 0;
      const sprite = scene.add(model, api.sprites.palette(model, def.palette));
      sprite.y = SCENE_ROWS.floor;
      sprite.layer = LAYER.unit;
      sprite.facing = 1;
      unit.sprite = sprite;
      a.active = true;
      a.e = e;
      a.def = def;
      a.sprite = sprite;
      a.ticks = secs(p.seconds);
      a.cooldown = 0;
      a.windup = -1;
      a.target = 0;
      a.interval = secs(def.attack.interval);
      a.windupTicks = secs(def.attack.windup);
      a.damage = def.attack.damage * depthScale(scaling?.damage ?? 0, s.depth);
    }
    placeAllies(true);
  };

  /** Keeps the allies in a row at the hero's back (behind its companion); `appear`: they have just come (a burst where each stands). */
  const placeAllies = (appear: boolean): void => {
    const hp = ctx.pos.get(ctx.hero);
    if (hp === undefined) return;
    let edge = rearEdge(ctx, hp);
    for (let i = 0; i < allies.length; i++) {
      const a = allies[i]!;
      if (!a.active) continue;
      const p = ctx.pos.get(a.e);
      if (p === undefined) continue;
      edge -= ALLY_GAP + p.w;
      const x = edge + (p.w >> 1);
      const moved = p.x !== x;
      p.x = x;
      const sprite = a.sprite;
      if (sprite === null) continue;
      sprite.x = x;
      if (appear) fx.burst(EMITTER.summon, x, SCENE_ROWS.floor - 2);
      if (a.windup >= 0) continue;
      const action = sprite.anim.action;
      if (action === 'attack' || action === 'cast') continue;
      if (moved && !appear) play(sprite.anim, sprite.model, 'walk');
      else if (action === 'walk') play(sprite.anim, sprite.model, 'idle', FORCE);
    }
  };

  const dismiss = (a: Ally): void => {
    a.active = false;
    a.def = null;
    const sprite = a.sprite;
    a.sprite = null;
    const unit = ctx.units.get(a.e);
    if (unit !== undefined) unit.sprite = null;
    if (sprite !== null) {
      const fade = effect(FADE);
      if (fade !== undefined) scene.removeWith(sprite, fade, LOOK.shadow);
      else scene.remove(sprite);
    }
    if (world.entities.alive(a.e)) world.entities.destroy(a.e);
  };

  /** Ally `a`'s blow lands on its target. */
  const strike = (a: Ally): void => {
    const def = a.def!;
    const target = a.target;
    a.target = 0;
    const p = ctx.pos.get(a.e);
    if (p === undefined) return;
    clearSnapshot(allyBlow);
    addPart(allyBlow, def.attack.type, a.damage);
    const stats = world.stats(a.e);
    allyBlow.critChance = stats.get('core:crit_chance' as Id);
    allyBlow.critMult = stats.get('core:crit_mult' as Id);
    allyBlow.cast = def.attack.cast ?? null;
    const at = def.attack;
    if (at.projectile !== undefined) fireProjectile(c, ctx, a.e, 0, p.x + (p.w >> 1), 1, at.projectile.sprite, at.projectile.speed, allyBlow);
    else if (at.hazard !== undefined) {
      const tp = ctx.pos.get(target);
      if (tp !== undefined) placeHazard(c, ctx, a.e, 0, tp.x, at.hazard.width, secs(at.hazard.warn), allyBlow);
    } else if (target !== 0 && ctx.fighters.get(target) !== undefined) {
      fx.lunge(a.sprite, 1);
      combat.deal(a.e, target, allyBlow, 1);
    }
  };

  /** Stun pictures follow the stun: the daze tint goes when it ends (the enemies' and the companion's). */
  const dazed = (): void => {
    const tint = effect(TINT);
    if (tint === undefined) return;
    const order = ctx.arena.order;
    for (let k = 0; k < order.length; k++) daze(tint, order[k]!);
    if (ctx.companion !== 0) daze(tint, ctx.companion);
  };
  const daze = (tint: SpriteEffectDef, e: number): void => {
    const f = ctx.fighters.get(e);
    const s = ctx.units.get(e)?.sprite;
    if (f === undefined || s === null || s === undefined) return;
    if (f.stunTicks === 0) removeEffectShowing(s, tint, LOOK_FX.dazed);
    else if (f.stunTicks % DAZE_PUFF_TICKS === 0) fx.burst(EMITTER.daze, s.x, s.y - s.model.h);
  };

  api.effects.register('damage_area', damageArea);
  api.effects.register('damage_target', damageTarget);
  api.effects.register('projectile', projectile);
  api.effects.register('shield', shield);
  api.effects.register('heal', heal);
  api.effects.register('buff', buff);
  api.effects.register('summon', summon);
  api.effects.register('stun', stun);

  return {
    begin() {
      for (let i = 0; i < buffs.length; i++) {
        const b = buffs[i]!;
        if (!b.active || --b.ticks > 0) continue;
        b.active = false;
        if (world.entities.alive(b.e)) world.stats(b.e).removeSource(b.mod.source);
      }
      const hp = ctx.pos.get(ctx.hero);
      const order = ctx.arena.order;
      for (let i = 0; i < allies.length; i++) {
        const a = allies[i]!;
        if (!a.active) continue;
        if (--a.ticks <= 0 || !world.entities.alive(a.e)) {
          dismiss(a);
          continue;
        }
        if (a.cooldown > 0) a.cooldown--;
        const nearest = order[0];
        if (a.windup >= 0 || a.cooldown > 0 || nearest === undefined || hp === undefined) continue;
        const np = ctx.pos.get(nearest);
        if (np === undefined || gapBetween(hp, np) > a.def!.attack.range) continue;
        a.windup = a.windupTicks;
        a.cooldown = Math.max(a.windup, a.interval);
        a.target = nearest;
        if (a.sprite !== null) playWindup(a.sprite, a.def!.attack.hazard !== undefined ? 'cast' : 'attack', a.windup);
      }
      placeAllies(false);
      dazed();
    },
    land() {
      for (let i = 0; i < allies.length; i++) {
        const a = allies[i]!;
        if (!a.active || a.windup < 0) continue;
        if (a.windup > 0) a.windup--;
        if (a.windup > 0) continue;
        a.windup = -1;
        strike(a);
      }
    },
    buffed(e) {
      for (let i = 0; i < buffs.length; i++) if (buffs[i]!.active && buffs[i]!.e === e) return true;
      return false;
    },
    clear() {
      for (const a of allies) {
        a.active = false;
        a.def = null;
        a.sprite = null;
      }
      for (const b of buffs) b.active = false;
    },
  };
}

/**
 * Takes `def` off `sprite` only if it still shows `param`: the effect has one slot per kind, so a tint of another colour
 * was put there by something else (a flash, a mod) and is left alone.
 */
export function removeEffectShowing(sprite: SpriteInstance, def: SpriteEffectDef, param: number): void {
  for (let i = 0; i < sprite.effectCount; i++) {
    const e = sprite.effects[i]!;
    if (e.def === def) {
      if (e.param === param) removeEffect(sprite, def);
      return;
    }
  }
}

const FORCE = Object.freeze({ force: true });
/** A stunned creature's dazed stars puff every this many ticks. */
const DAZE_PUFF_TICKS = 20;

/** "+12", made once per value. */
const pluses = new Map<number, string>();
function plusText(n: number): string {
  let s = pluses.get(n);
  if (s === undefined) pluses.set(n, (s = `+${n}`));
  return s;
}
