/**
 * The fight, one tick at a time (`core:combat`, after the hero's walk and before the room flow). In this order:
 *
 *  1. Enemies waiting to enter are let in (`admit`); the line is sorted, observed and its `ai`s run (`ai.ts`), then what
 *     behaviours do besides (`behaviours.ts`: a bomber's fuse, a lurker rising into the line), then the line moves (never so that a room cannot end: see `moveLine` and `STALL`).
 *  2. Cooldowns count down; enemies start attacks (only the first `meleeSlots` of the line up close; ranged ones with
 *     the hero in range); the player's part runs (`skills.ts`: mana, the potion is drunk, a skill key starts a skill's
 *     wind-up, allies start attacks); then the companion's part (`companion.ts`: it keeps behind the hero, its taunt
 *     counts down, it starts an attack or its ability); then the hero, unless it casts, starts one at the nearest enemy
 *     within its reach. A stunned fighter starts nothing.
 *  3. What is already in flight moves: projectiles, then hazards (a projectile or hazard loosed this tick first moves
 *     on the next one). Then a boss free to act starts its next move (`boss.ts`): marks it lays strike after its
 *     wind-up.
 *  4. Blows whose wind-up runs out this tick land: the hero's first, then its skill's effects and its allies' blows,
 *     then the companion's blow or ability, then the enemies' from the nearest out, then bosses' moves. While a taunt
 *     holds (`ctx.guard`) a blow aimed at the hero lands on the companion instead, as long as it has life. A ranged blow looses its projectile, a caster's
 *     places its hazard.
 *  5. Poison pulses; chill, stun and shields count down (the hero's, the enemies', then the companion's). A boss still alive enters the phases its life fell to.
 *  6. Deaths, checked once: a fallen boss's summoned enemies fall with it; every enemy at 0 life dies (`core:killed`; its xp is found and goes into the hero at once, a level
 *     reached shows, see `progress.ts`; a bomber's burst is placed and what a splitter leaves comes into play, see `behaviours.ts`; one the hero slew runs the tree's on-kill effects on it; an elite's `onDeath` effects
 *     run from it first, and its elite loot drops after its own, see `elites.ts`), then the hero, if at 0 life,
 *     falls (`heroDied`); between the two the companion, if at 0 life, falls (`core:companion_fell`: no xp, no loot, never
 *     `core:killed`, never the end of the delve). Everything due on a tick lands, whoever dies of it: two blows on the same tick both count,
 *     and a hero and an enemy can kill each other. A dead hero wins nothing: the delve is lost (`died`) even if the
 *     last enemy fell on the same tick, and no room is cleared, entered or left after it (the flow runs only while
 *     the delve is walked). A boss that fell is won only if the hero did not (`boss.ts`).
 *  7. Waiting enemies take the places of the fallen.
 *
 * The fight also runs while the hero stands at a room's feature (`use`: poison pulses, skills, a rest's guardians).
 * While the hero's death plays (`dying`) only the falls of the dead go on; when it ends the delve ends. Nothing here
 * reads the clock, `Math.random` or anything drawn: hit rolls come from the delve's combat Rng (`ctx.rolls`), so the
 * same seed and choices give the same fight at any speed, drawn or not. See `fx.ts` for how the pictures follow.
 */

import { TICK_HZ, type Id, type World } from '@openascii/sdk';
import type { Core } from '../core';
import { HIT_LIMITS, resolveHit, type DefenceInput } from '../game/damage';
import { BEHAVIOUR_AI } from '../game/defs';
import { DEFENCE_CAPS, STATS, damageStat, resistStat } from '../game/stats';
import { addPart, clearSnapshot, type HitSnapshot } from './arena';
import { STALL, gapBetween, moveLine, observeLine, runAis, sortLine } from './ai';
import type { DelveState, Fighter } from './components';
import { activeDelve, delveContext } from './context';
import { delveBroken, endDelve, heroDied, warnOnce } from './flow';
import { eliteDied, eliteLoot } from './elites';
import type { Behaviours } from './behaviours';
import type { BossPart } from './boss';
import type { CompanionPart } from './companion';
import { createFx, playWindup, type Fx } from './fx';
import { gainXp } from './progress';
import { fireProjectile, placeHazard, stepHazards, stepProjectiles, type Deal } from './projectiles';
import { admit, queueRoom } from './spawn';
import { absorb, stepStatus } from './status';

const POISON = 'core:poison' as Id;
/** The least reach counted for the hero when pulling far enemies in, so a hero without reach still meets them. */
const MELEE_REACH = 1;
/** The emitter of the hero's own wounds. */
const HERO_EMITTER = 'core:blood' as Id;
/** The burst on an elite whose blow gave it life back. */
const LEECH_EMITTER = 'core:blood' as Id;
/** Scratch: a dying elite's modifiers. */
const deadMods: Id[] = [];

/** The player's part in the fight (`skills.ts`), run by combat at its places in the tick. */
export interface PlayerPart {
  /** Step 2, before the hero may start an attack: mana and cooldowns, the potion, a skill key, allies' attacks. */
  begin(w: World): void;
  /** Whether the hero is busy with a skill (it starts no attack of its own). */
  busy(): boolean;
  /** Step 4, after the hero's own blow: a skill whose wind-up runs out lands, then allies' blows. */
  land(w: World): void;
}

export interface Combat {
  /** The combat system. */
  system(w: World): void;
  /** On `core:room_entered`: the room's enemies wait to enter, and the first of them do. */
  roomEntered(): void;
  /** Deals a blow (defences, shield, life, `core:hit`, its effects, its pictures); deaths are checked later in the tick. */
  readonly deal: Deal;
  /** Fills `out` with fighter `e`'s blow now: the hero's from its damage stats, an enemy's (or the companion's) from its attack. */
  blowOf(e: number, out: HitSnapshot): void;
  /** Poison damage `amount` (before resistance) to `dst`, whose fighter is `f`: no block, no crit, no armour. */
  readonly poison: (dst: number, f: Fighter, amount: number) => void;
  /** Starts `f`'s (entity `e`) attack at `target`: its wind-up and cooldown (`interval` ticks), its `action` played to land with it. */
  readonly startAttack: (e: number, f: Fighter, target: number, interval: number, action: string) => void;
  readonly fx: Fx;
  /** Set by the skills (`skills.ts`). */
  player: PlayerPart | null;
  /** Set by the bosses (`boss.ts`). */
  bosses: BossPart | null;
  /** Set by the companion (`companion.ts`). */
  companion: CompanionPart | null;
  /** Set by the enemies' behaviours (`behaviours.ts`). */
  behaviours: Behaviours | null;
}

export function createCombat(c: Core): Combat {
  const api = c.api;
  const world = api.world;
  const ctx = delveContext(c);
  const arena = ctx.arena;
  const fx = createFx(c, ctx);
  const payload = ctx.payloads;

  /** Stat ids per damage type, made once each. */
  const resistIds = new Map<Id, Id>();
  const damageIds = new Map<Id, Id>();
  const cached = (map: Map<Id, Id>, type: Id, make: (t: Id) => Id): Id => {
    let id = map.get(type);
    if (id === undefined) map.set(type, (id = make(type)));
    return id;
  };
  let defender = 0;
  const defence: DefenceInput = {
    armour: 0,
    block: 0,
    armourScale: 1,
    resist: (type) => world.stats(defender).get(cached(resistIds, type, resistStat)),
  };

  /** The hero's blow now: its damage stats by type (the weapon's part rolled), its crit, its gear's on-hit effects. */
  const heroBlow = (out: HitSnapshot): void => {
    clearSnapshot(out);
    const stats = world.stats(ctx.hero);
    const types = world.registries.ids('damage_types');
    for (let i = 0; i < types.length; i++) {
      const v = stats.get(cached(damageIds, types[i]!, damageStat));
      if (v > 0) addPart(out, types[i]!, v);
    }
    // The worn weapon's blow is rolled within its range (its stat holds the middle of it), from the combat Rng. The
    // roll's offset from the middle is added to the finished stat: percentages and multipliers of the damage stat
    // scale the middle of the range (with the rest of the stat), never its spread — a 4–8 blade's blow varies by ±2
    // however much the hero's damage grows. Deliberate: the spread is the weapon's own, as its description shows it.
    const w = ctx.heroWeapon;
    if (w !== null && w.max > w.min)
      for (let i = 0; i < out.parts.length; i++) {
        const part = out.parts[i]!;
        if (part.type === w.type) part.amount = Math.max(0, part.amount + w.min + ctx.rolls.next() * (w.max - w.min) - (w.min + w.max) / 2);
      }
    out.critChance = stats.get(STATS.critChance);
    out.critMult = stats.get(STATS.critMult);
    out.cast = ctx.heroOnHit;
  };
  /** Enemy `e`'s blow now. */
  const enemyBlow = (e: number, f: Fighter, out: HitSnapshot): void => {
    clearSnapshot(out);
    const stats = world.stats(e);
    if (f.attack !== null) {
      addPart(out, f.attack.type, f.damage);
      out.cast = ctx.elites.get(e)?.cast ?? f.attack.cast ?? null;
    }
    out.critChance = stats.get(STATS.critChance);
    out.critMult = stats.get(STATS.critMult);
  };

  /** Deals `hit` from `src` to `dst` (pushed toward `dir`): defences, life, `core:hit`, effects, pictures. */
  const deal = (src: number, to: number, hit: HitSnapshot, dir: 1 | -1): void => {
    const dst = to === ctx.hero ? guarded() : to;
    const f = ctx.fighters.get(dst);
    if (f === undefined || f.hidden) return;
    const stats = world.stats(dst);
    defender = dst;
    defence.armour = stats.get(STATS.armour);
    defence.block = stats.get(STATS.block);
    defence.armourScale = ctx.config().armourScale;
    const r = resolveHit(hit, defence, ctx.rolls, arena.result);
    arena.stallTicks = 0;
    const amount = combat.behaviours?.damage(src, dst, r.amount, dir) ?? r.amount;
    const taken = absorb(f, amount);
    f.life -= taken;
    f.lastHitBy = src;
    f.aggro = true;
    if (src === ctx.hero && !r.blocked) {
      const h = ctx.fighters.get(ctx.hero);
      const heal = h !== undefined ? world.stats(ctx.hero).get(STATS.lifeOnHit) : 0;
      if (h !== undefined && heal > 0 && h.life > 0) h.life = Math.min(h.maxLife, h.life + heal);
    }
    // An elite's leech: a share of the life its blow took comes back to it.
    const leech = taken > 0 ? (ctx.elites.get(src)?.leech ?? 0) : 0;
    if (leech > 0) {
      const sf = ctx.fighters.get(src);
      if (sf !== undefined && sf.life > 0) {
        sf.life = Math.min(sf.maxLife, sf.life + taken * leech);
        const sp = ctx.units.get(src)?.sprite;
        if (sp !== null && sp !== undefined) fx.burst(LEECH_EMITTER, sp.x, sp.y - (sp.model.h >> 1));
      }
    }
    const p = payload.hit;
    p.src = src;
    p.dst = dst;
    p.amount = amount;
    p.type = r.type;
    p.crit = r.crit;
    p.blocked = r.blocked;
    api.events.emit('core:hit', p);
    if (!r.blocked && hit.cast !== null && hit.cast.length > 0) api.effects.apply(dst, hit.cast);
    const hero = dst === ctx.hero;
    const sprite = ctx.units.get(dst)?.sprite ?? null;
    if (taken < amount) fx.warded(sprite, amount - taken);
    if (taken > 0 || r.blocked) fx.hit(sprite, dir, taken, r.crit, r.blocked, r.type, hero ? HERO_EMITTER : f.hitEmitter, hero, f.windup >= 0, taken / Math.max(1, f.maxLife), ctx.bosses.get(dst) !== undefined);
  };

  /** Who a blow aimed at the hero lands on: the taunting companion while its taunt holds and it has life, else the hero. */
  const guarded = (): number => {
    const g = ctx.guard;
    if (g.ticks <= 0) return ctx.hero;
    const gf = ctx.fighters.get(g.e);
    return gf !== undefined && gf.life > 0 ? g.e : ctx.hero;
  };

  /** Poison damage `amount` (before resistance) to `dst`: no block, no crit, no armour. */
  const poison = (dst: number, f: Fighter, amount: number): void => {
    const resist = world.stats(dst).get(cached(resistIds, POISON, resistStat));
    const done = Math.max(1, Math.round(amount * (1 - Math.min(DEFENCE_CAPS.resist, Math.max(HIT_LIMITS.resistFloor, resist || 0)))));
    const taken = absorb(f, done);
    f.life -= taken;
    const p = payload.hit;
    p.src = f.lastHitBy;
    p.dst = dst;
    p.amount = done;
    p.type = POISON;
    p.crit = false;
    p.blocked = false;
    api.events.emit('core:hit', p);
    const sprite = ctx.units.get(dst)?.sprite ?? null;
    if (taken < done) fx.warded(sprite, done - taken);
    if (taken > 0) fx.hit(sprite, 1, taken, false, false, POISON, 'core:magic' as Id, dst === ctx.hero, true, 0);
  };

  /** Starts `f`'s attack (wind-up and cooldown) at `target`, its picture played to land with it. */
  const startAttack = (e: number, f: Fighter, target: number, interval: number, action: string): void => {
    const speed = world.stats(e).get(STATS.attackSpeed);
    f.windup = Math.max(1, f.windupTicks);
    f.cooldown = Math.max(f.windup, Math.round((interval * (1 + f.chill)) / Math.max(0.1, speed)));
    f.target = target;
    const sprite = ctx.units.get(e)?.sprite;
    if (sprite !== null && sprite !== undefined) playWindup(sprite, action, f.windup);
  };

  /** The blow of `e`'s attack lands (or its projectile or hazard is loosed). */
  const land = (e: number, f: Fighter): void => {
    const target = f.target;
    f.target = 0;
    const p = ctx.pos.get(e)!;
    const sprite = ctx.units.get(e)?.sprite ?? null;
    if (e === ctx.hero) {
      heroBlow(arena.blow);
      const ha = ctx.heroAttack;
      if (ha?.projectile !== undefined) {
        fireProjectile(c, ctx, e, 0, p.x + (p.w >> 1), 1, ha.projectile.sprite, ha.projectile.speed, arena.blow);
        return;
      }
      fx.lunge(sprite, 1);
      if (target !== 0 && ctx.fighters.get(target) !== undefined) deal(e, target, arena.blow, 1);
      return;
    }
    enemyBlow(e, f, arena.blow);
    const a = f.attack;
    if (f.firstBlow !== 1) {
      for (let i = 0; i < arena.blow.parts.length; i++) arena.blow.parts[i]!.amount *= f.firstBlow;
      f.firstBlow = 1;
    }
    // A lurker's wind-up as it rose was its first blow's only.
    if (f.ai === BEHAVIOUR_AI.lurker && a !== null) f.windupTicks = Math.max(1, Math.round(a.windup * TICK_HZ));
    if (a?.projectile !== undefined) {
      fireProjectile(c, ctx, e, 1, p.x - (p.w >> 1), -1, a.projectile.sprite, a.projectile.speed, arena.blow);
      return;
    }
    if (a?.hazard !== undefined) {
      const at = ctx.pos.get(target)?.x ?? p.x;
      placeHazard(c, ctx, e, 1, at, a.hazard.width, Math.round(a.hazard.warn * TICK_HZ), arena.blow);
      return;
    }
    fx.lunge(sprite, -1);
    if (target !== 0 && ctx.fighters.get(target) !== undefined) deal(e, target, arena.blow, -1);
  };

  /** Counts down `f`'s wind-up; true when its blow lands this tick. */
  const due = (f: Fighter): boolean => {
    if (f.windup < 0) return false;
    if (f.windup > 0) f.windup--;
    if (f.windup > 0) return false;
    f.windup = -1;
    return true;
  };

  /** The tick's deaths: enemies first, then the hero. */
  const deaths = (s: DelveState): void => {
    if (combat.bosses?.beforeDeaths() === true) rebuildOrder();
    const order = arena.order;
    for (let k = 0; k < order.length; k++) {
      // A listener of an earlier death may have destroyed the hero: the delve then ends as closed (`delveBroken`).
      if (!world.entities.alive(ctx.hero)) return;
      const e = order[k]!;
      const f = ctx.fighters.get(e);
      if (f === undefined || f.life > 0) continue;
      const unit = ctx.units.get(e);
      const p = payload.killed;
      p.e = e;
      p.def = f.def;
      p.by = f.lastHitBy;
      p.x = ctx.pos.get(e)?.x ?? 0;
      p.summoned = f.summoned;
      p.boss = ctx.bosses.get(e) !== undefined;
      s.found.xp += f.xp;
      s.kills++;
      gainXp(c, f.xp);
      combat.behaviours?.dying(s, e);
      if (p.by === ctx.hero && ctx.heroOnKill.length > 0) api.effects.apply(ctx.hero, ctx.heroOnKill);
      const elite = eliteDied(c, ctx, world, e, deadMods);
      if (combat.bosses?.fell(e, unit?.sprite ?? null, p.x) !== true) fx.fall(unit?.sprite ?? null);
      if (unit !== undefined) unit.sprite = null;
      world.entities.destroy(e);
      api.events.emit('core:killed', p);
      if (elite > 0) eliteLoot(c, deadMods, elite, p.x);
    }
    combat.companion?.deaths();
    const h = ctx.fighters.get(ctx.hero);
    const falls = h !== undefined && h.life <= 0;
    if (falls) {
      h.life = 0;
      h.windup = -1;
      const sprite = ctx.units.get(ctx.hero)?.sprite ?? null;
      if (sprite !== null) fx.die(sprite);
      arena.dropInFlight(ctx.scene);
      heroDied(c, h.lastHitBy);
    }
    combat.bosses?.settle(falls);
  };

  /** Keeps the enemies' pictures on their units: position, walking or standing. */
  const syncSprites = (): void => {
    const order = arena.order;
    for (let k = 0; k < order.length; k++) {
      const e = order[k]!;
      const sprite = ctx.units.get(e)?.sprite;
      if (sprite === null || sprite === undefined) continue;
      const f = ctx.fighters.get(e)!;
      const p = ctx.pos.get(e)!;
      const moved = sprite.x !== p.x;
      sprite.x = p.x;
      const action = sprite.anim.action;
      if (action === 'attack' || action === 'cast') continue;
      sprite.anim.speed = 1;
      if (moved) fx.walk(sprite);
      else if (action === 'walk' && f.windup < 0) fx.idle(sprite);
    }
  };

  /**
   * The last resort (`STALL`): counts the ticks of a fight in which no blow landed (`deal` resets the count), the hero
   * did not move and no enemy came closer; past `STALL.seconds` the room's enemies notice the hero and are drawn in
   * until the room ends.
   */
  const watchStall = (s: DelveState, order: readonly number[], heroX: number, closer: boolean): void => {
    const quiet = order.length > 0 && !closer && heroX === arena.heroX;
    arena.heroX = heroX;
    arena.stallTicks = quiet ? arena.stallTicks + 1 : 0;
    if (arena.stallTicks >= STALL.seconds * TICK_HZ && !arena.stalled) {
      arena.stalled = true;
      warnOnce(c, ctx, 'stalled', `a fight in room ${s.floor.rooms[s.room]?.def} went ${STALL.seconds} s without a blow or a step; its enemies are drawn to the hero`);
    }
    if (arena.stalled) for (let k = 0; k < order.length; k++) ctx.fighters.get(order[k]!)!.aggro = true;
  };

  const rebuildOrder = (): void => {
    const order = arena.order;
    order.length = 0;
    const ids = ctx.fighterQuery.ids;
    for (let k = 0; k < ids.length; k++) {
      if (ctx.units.get(ids[k]!)!.team !== 1) continue;
      // One lying in wait is not in the line, unless it has no life left: then it dies like the rest.
      const f = ctx.fighters.get(ids[k]!)!;
      if (!f.hidden || f.life <= 0) order.push(ids[k]!);
    }
    sortLine(ctx, order);
  };

  const blowOf = (e: number, out: HitSnapshot): void => {
    if (e === ctx.hero) heroBlow(out);
    else {
      const f = ctx.fighters.get(e);
      if (f !== undefined) enemyBlow(e, f, out);
      else clearSnapshot(out);
    }
  };

  const combat: Combat = {
    deal,
    blowOf,
    poison,
    startAttack,
    fx,
    player: null,
    bosses: null,
    companion: null,
    behaviours: null,
    roomEntered() {
      const s = activeDelve(ctx);
      if (s === undefined) return;
      queueRoom(c, ctx, s);
      admit(c, ctx, s, false);
      combat.bosses?.roomEntered(s);
    },
    system(w) {
      const s = activeDelve(ctx);
      if (s === undefined) return;
      fx.step();
      if (s.phase === 'dying') {
        if (--ctx.dyingTicks <= 0) endDelve(c, 'died');
        return;
      }
      if (s.phase !== 'walk' && s.phase !== 'fight' && s.phase !== 'use') return;
      // Other mods' code runs inside the fight (ais, listeners of core:hit and core:killed, effects, skills, bosses'
      // moves) and may destroy any unit: the hero (the delve then ends as closed, see `delveBroken`) or an enemy (the
      // line is rebuilt after those points, and every fighter read after one is checked).
      if (delveBroken(c, ctx)) return;
      const hero = ctx.pos.get(ctx.hero);
      const hf = ctx.fighters.get(ctx.hero);
      if (hero === undefined || hf === undefined) return;
      const cfg = ctx.config();
      admit(c, ctx, s, true);
      rebuildOrder();
      const order = arena.order;
      observeLine(ctx, order, hero, cfg.queueGap, cfg.aggroRange, true);
      runAis(c, ctx, w, order);
      if (delveBroken(c, ctx)) return;
      rebuildOrder(); // an ai may have destroyed something
      combat.bosses?.observe();
      combat.behaviours?.observe(w);
      // The farthest column the hero can strike from where it may stand in this room (see the walk).
      const stand = Math.min(s.stopAt, s.roomEnd - cfg.doorLead);
      const closer = moveLine(ctx, order, hero, cfg.queueGap, stand - (hero.w >> 1) + hero.w + Math.max(hf.range, MELEE_REACH), arena.stalled);
      watchStall(s, order, hero.x, closer);
      observeLine(ctx, order, hero, cfg.queueGap, cfg.aggroRange, false);

      // Attacks start: enemies, then the hero.
      if (hf.cooldown > 0) hf.cooldown--;
      for (let k = 0; k < order.length; k++) {
        const e = order[k]!;
        const f = ctx.fighters.get(e)!;
        if (f.cooldown > 0) f.cooldown--;
        if (!f.aggro || !f.strike || f.cooldown > 0 || f.windup >= 0 || f.stunTicks > 0) continue;
        const allowed = f.role === 'melee' ? f.inLine && k < cfg.meleeSlots : f.heroGap <= f.range;
        if (allowed) startAttack(e, f, ctx.hero, f.interval, f.role === 'caster' ? 'cast' : 'attack');
      }
      combat.player?.begin(w);
      if (delveBroken(c, ctx)) return;
      combat.companion?.begin(w);
      if (delveBroken(c, ctx)) return;
      const nearest = order[0];
      const near = nearest === undefined ? undefined : ctx.pos.get(nearest);
      const free = hf.stunTicks === 0 && combat.player?.busy() !== true;
      if (near !== undefined && free && hf.windup < 0 && hf.cooldown <= 0 && gapBetween(hero, near) <= hf.range) startAttack(ctx.hero, hf, nearest!, hf.interval, 'attack');

      // In flight, then the blows due.
      stepProjectiles(c, ctx, fx, deal);
      stepHazards(c, ctx, fx, deal);
      combat.bosses?.begin(w);
      if (delveBroken(c, ctx)) return;
      if (due(hf)) land(ctx.hero, hf);
      if (delveBroken(c, ctx)) return;
      combat.player?.land(w);
      if (delveBroken(c, ctx)) return;
      combat.companion?.land(w);
      if (delveBroken(c, ctx)) return;
      for (let k = 0; k < order.length; k++) {
        const e = order[k]!;
        const f = ctx.fighters.get(e);
        if (f !== undefined && due(f)) land(e, f);
      }
      if (delveBroken(c, ctx)) return;
      combat.bosses?.land(w);
      if (delveBroken(c, ctx)) return;
      rebuildOrder(); // a blow's listeners and effects may have destroyed something

      // Poison.
      const pulse = stepStatus(hf);
      if (pulse > 0 && hf.life > 0) poison(ctx.hero, hf, pulse);
      if (delveBroken(c, ctx)) return;
      for (let k = 0; k < order.length; k++) {
        const e = order[k]!;
        const f = ctx.fighters.get(e);
        if (f === undefined) continue;
        const dose = stepStatus(f);
        if (dose > 0 && f.life > 0) poison(e, f, dose);
      }
      if (delveBroken(c, ctx)) return;
      combat.companion?.status();

      if (delveBroken(c, ctx)) return;
      combat.bosses?.phases();
      deaths(s);
      if (ctx.deathEnd !== null || delveBroken(c, ctx)) return;
      admit(c, ctx, s, true);
      rebuildOrder();
      syncSprites();
    },
  };
  return combat;
}
