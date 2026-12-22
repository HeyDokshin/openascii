/**
 * The player's part in a fight: the hero's active skills on keys 1–3 and the potion (`core:skills` on the hero).
 *
 * Set up when a delve starts (`core:delve_start`): the hero's slotted skills (its save's `skillSlots`) at its ranks,
 * full mana, the potion's charges for this delve (the save's `potion.charges`). Combat runs it at two places of its
 * tick (see `attack.ts`), only while the delve is walked (`walk` or `fight`), so a key pressed while the game is
 * paused, at a fork or the stairs, or while the hero's death plays does nothing — and the app drops presses no tick
 * sees, so none is kept for later:
 *
 * - `begin` (before the hero may start an attack): mana regenerates by `core:mana_regen` per second up to `core:mana`;
 *   cooldowns count down; buffs and allies (`skillEffects.ts`) count down and allies start attacks; then the
 *   potion key is read (drunk at once, so it counts against a blow landing later this tick), then the skill keys in
 *   slot order. A skill starts when its slot holds a loaded skill, the hero is not stunned and casts nothing else, its
 *   cooldown is over, the hero has at least its cost in mana (exactly the cost is enough) and — for a skill of nothing
 *   but heals — is not at full life (refused as 'full', the HUD says so, as the potion is). It then winds up for
 *   its `windup`: the hero's own attack in its wind-up is dropped and none starts until the skill lands. Any other
 *   case refuses the key (the HUD blinks it, with why). One rule for keys during a skill's wind-up: they are refused,
 *   never queued; of two keys on one tick the lower slot casts and the other is refused.
 *   Auto-use (`game/autoUse.ts`, the hero's `auto` flags, `autoUse` settings) is bought at the Mentor
 *   (`game/conveniences.ts`): without it the flags count as off and the `auto` key only says where it is learnt. With it,
 *   it follows the keys in the same order: the
 *   `auto` key first turns every flag off or on (`core:auto_toggled`); the potion drinks itself when it is not pressed
 *   and would be drunk now, below its life share; then per slot, a key is handled as above, else an auto slot starts
 *   when `start` would accept it (`ready`) and `wantsCast` says it is worth it. Auto never refuses, so a slot that
 *   cannot cast never blinks; a skill of only unknown effects has no profile and never uses itself. A support skill's
 *   `hold` (its effect's ticks, from when it landed) keeps it from casting again while its effect holds.
 * - `land` (after the hero's own blow): a skill whose wind-up runs out lands its effects in order, from the hero
 *   (`skillEffects.ts`); then its mana is spent and its cooldown (less `core:cooldown_rate`) starts, and
 *   `core:skill_cast` is sent. A skill lands on whatever is there then: cast as a room ends, it lands on nobody and is
 *   spent all the same. Allies' blows land after it. Deaths are checked after every blow of the tick (`attack.ts`):
 *   a skill that kills the last enemy on the tick the hero falls leaves the delve lost.
 *
 * Effects are other mods' code too: an unknown effect is warned about once and skipped (the rest land); one that
 * throws is warned about, its mod is reported with `host:mod_failed` (once), and the cast fails: nothing more of it
 * lands and no mana is spent, but what landed before stays, so the cooldown starts all the same (a failing cast is
 * never a free partial cast to repeat). A slotted skill whose mod is not loaded leaves its key empty; the hero's save
 * keeps it, and it works again when the mod is back.
 */

import {
  MOD_FAILED_EVENT,
  TICK_HZ,
  addEffect,
  type EffectHandler,
  type EffectSpec,
  type Id,
  type ModFailedEvent,
  type SpriteEffectDef,
  type SpriteInstance,
  type World,
} from '@openascii/sdk';
import type { Core } from '../core';
import { autoProfile, cycleAll, wantsCast, wantsPotion, type AutoView } from '../game/autoUse';
import type { SkillDef } from '../game/defs';
import { SKILL_SLOTS } from '../game/hero';
import { skillRank } from '../game/progression';
import { scaleEffects } from '../game/skills';
import { STATS } from '../game/stats';
import { t } from '../strings';
import type { Combat } from './attack';
import { SKILLS, type HeroSkills, type Refusal, type SkillSlot } from './components';
import { gapBetween } from './ai';
import { delveContext } from './context';
import { warnOnce } from './flow';
import { playWindup } from './fx';
import { createSkillEffects, removeEffectShowing } from './skillEffects';

/** The skill keys, slot by slot. */
export const SKILL_ACTIONS: readonly string[] = Array.from({ length: SKILL_SLOTS }, (_, i) => `skill${i + 1}`);
export const POTION_ACTION = 'potion';
/** The delve key that turns every auto flag off (any on) or on (all off). */
export const AUTO_ACTION = 'auto';
const NO_EFFECTS: readonly EffectSpec[] = Object.freeze([]);
/** The hero's look while it is shielded or strengthened (a tint, until it ends). */
const STATUS_TINT = Object.freeze({ shield: 0x6f8fd8, buff: 0xd07a3a });
const EMITTER = Object.freeze({ potion: 'core:mend' as Id });
const TINT = 'core:tint' as Id;
const HEAL = 'core:heal' as Id;

/** Payloads, reused: listeners copy what they keep. */
export interface SkillPayloads {
  cast: { slot: number; skill: string };
  potion: { charges: number; healed: number };
  auto: { on: boolean };
}

export function createSkills(c: Core, combat: Combat): void {
  const api = c.api;
  const world = api.world;
  const ctx = delveContext(c);
  const store = world.entities.component<HeroSkills>(SKILLS);
  const effects = createSkillEffects(c, combat);
  const payloads: SkillPayloads = { cast: { slot: 0, skill: '' }, potion: { charges: 0, healed: 0 }, auto: { on: false } };
  /** What auto-use reads this tick (reused). */
  const view: AutoView = { nearestGap: Infinity, lifeShare: 1, holding: false };
  const secs = (s: number): number => Math.max(1, Math.round(s * TICK_HZ));
  let tinted = 0;

  /** The slot's skill as loaded now, at the hero's rank (looked up again only when its entry changed). */
  const bind = (slot: SkillSlot): void => {
    const def = slot.id === null ? undefined : api.registries.get<SkillDef>('skills', slot.id);
    if ((def ?? null) === slot.def) return;
    slot.def = def ?? null;
    slot.effects = def === undefined || ctx.heroSave === null || ctx.tree === null ? NO_EFFECTS : scaleEffects(def, Math.max(1, skillRank(ctx.heroSave, ctx.tree, slot.id!)));
    slot.healOnly = slot.effects.length > 0 && slot.effects.every((spec) => spec.effect === HEAL);
    // Auto-use goes by the effects that would land: a skill of only unknown effects never uses itself.
    const known = slot.effects.filter((spec) => api.registries.get<EffectHandler>('effects', spec.effect) !== undefined);
    slot.profile = known.length === 0 ? null : autoProfile(known, ctx.config().autoUse, TICK_HZ);
    slot.hold = 0;
  };

  const setup = (): void => {
    const hero = ctx.heroSave;
    if (ctx.hero === 0 || hero === null) return;
    effects.clear();
    tinted = 0;
    const k = store.add(ctx.hero);
    for (let i = 0; i < k.slots.length; i++) {
      const slot = k.slots[i]!;
      slot.id = hero.skillSlots[i] ?? null;
      bind(slot);
      if (slot.id !== null && slot.def === null) warnOnce(c, ctx, `skill:${slot.id}`, `skill ${slot.id} is not loaded; its key does nothing until it is`);
    }
    k.mana = world.stats(ctx.hero).get(STATS.mana);
    k.potions = hero.potion.charges;
  };

  const refuse = (k: HeroSkills, slot: SkillSlot | null, why: Refusal): void => {
    if (slot === null) {
      k.potionRefusedAt = world.tickCount;
      k.potionRefusal = why;
    } else {
      slot.refusedAt = world.tickCount;
      slot.refusal = why;
    }
  };

  const heroSprite = (): SpriteInstance | null => ctx.units.get(ctx.hero)?.sprite ?? null;

  const drink = (k: HeroSkills): void => {
    const hf = ctx.fighters.get(ctx.hero);
    const hero = ctx.heroSave;
    if (hf === undefined || hero === null) return;
    if (k.potions <= 0) return refuse(k, null, 'empty');
    if (k.potionCooldown > 0) return refuse(k, null, 'cooldown');
    if (hf.life >= hf.maxLife) return refuse(k, null, 'full');
    const before = hf.life;
    hf.life = Math.min(hf.maxLife, hf.life + hero.potion.heal * hf.maxLife);
    k.potions--;
    k.potionCooldown = secs(ctx.config().potionCooldown);
    const p = payloads.potion;
    p.charges = k.potions;
    p.healed = hf.life - before;
    api.events.emit('core:potion', p);
    const sprite = heroSprite();
    if (sprite !== null) combat.fx.burst(EMITTER.potion, sprite.x, sprite.y - 1);
  };

  /** `start`'s gating without its side effects: whether slot `i` would cast now. */
  const ready = (k: HeroSkills, i: number): boolean => {
    const slot = k.slots[i]!;
    const hf = ctx.fighters.get(ctx.hero);
    const def = slot.def;
    if (hf === undefined || def === null) return false;
    if (hf.stunTicks > 0 || k.casting >= 0 || slot.cooldown > 0 || k.mana < def.cost) return false;
    return !(slot.healOnly && hf.life >= hf.maxLife);
  };

  /** Whether the potion would be drunk now (charges, its cooldown over, not at full life). */
  const drinkable = (k: HeroSkills): boolean => {
    const hf = ctx.fighters.get(ctx.hero);
    return hf !== undefined && k.potions > 0 && k.potionCooldown === 0 && hf.life < hf.maxLife;
  };

  /** Fills `view` for this tick: the gap to the nearest enemy in the line, and the hero's share of life. */
  const observe = (): void => {
    const hero = ctx.pos.get(ctx.hero);
    const hf = ctx.fighters.get(ctx.hero);
    const first = ctx.arena.order[0];
    const near = first === undefined ? undefined : ctx.pos.get(first);
    view.nearestGap = hero === undefined || near === undefined ? Infinity : gapBetween(hero, near);
    view.lifeShare = hf === undefined || hf.maxLife <= 0 ? 1 : hf.life / hf.maxLife;
  };

  const start = (k: HeroSkills, i: number): void => {
    const slot = k.slots[i]!;
    const hf = ctx.fighters.get(ctx.hero);
    const def = slot.def;
    if (hf === undefined) return;
    if (def === null) return refuse(k, slot, 'empty');
    if (hf.stunTicks > 0) return refuse(k, slot, 'stunned');
    if (k.casting >= 0) return refuse(k, slot, 'busy');
    if (slot.cooldown > 0) return refuse(k, slot, 'cooldown');
    if (k.mana < def.cost) return refuse(k, slot, 'mana');
    if (slot.healOnly && hf.life >= hf.maxLife) return refuse(k, slot, 'full');
    k.casting = i;
    k.windup = secs(def.windup);
    hf.windup = -1;
    hf.target = 0;
    const sprite = heroSprite();
    if (sprite === null) return;
    playWindup(sprite, def.anim, k.windup);
    if (def.emitter !== undefined) combat.fx.burst(def.emitter, sprite.x, sprite.y - (sprite.model.h >> 1));
  };

  /** Runs the slot's effects from the hero; false when one threw (the cast fails there). */
  const run = (w: World, slot: SkillSlot): boolean => {
    const list = slot.effects;
    for (let i = 0; i < list.length; i++) {
      const spec = list[i]!;
      const handler = w.registries.get<EffectHandler>('effects', spec.effect);
      if (handler === undefined) {
        warnOnce(c, ctx, `effect:${spec.effect}`, `unknown effect "${spec.effect}" in skill ${slot.id} skipped`);
        continue;
      }
      try {
        handler(w, ctx.hero, spec.params, 1);
      } catch (err) {
        failed(w, slot, spec.effect, err);
        return false;
      }
    }
    return true;
  };

  /** Per simulation: effects already reported failed (once each). */
  const reported = new Set<string>();
  const failed = (w: World, slot: SkillSlot, effect: Id, err: unknown): void => {
    const why = err instanceof Error ? err.message : String(err);
    warnOnce(c, ctx, `effect_threw:${effect}`, `effect "${effect}" of skill ${slot.id} threw (${why}); the cast fails`);
    const mod = w.registries.sourceOf('effects', effect);
    if (mod === undefined || mod === api.modId || reported.has(effect)) return;
    reported.add(effect);
    const event: ModFailedEvent = { mod, reason: t(c, 'mods.failure_effect', { id: effect, why }) };
    w.events.emit(MOD_FAILED_EVENT, event);
  };

  const land = (w: World, k: HeroSkills, i: number): void => {
    const slot = k.slots[i]!;
    const def = slot.def;
    if (def === null) return;
    const landed = run(w, slot);
    // What a failed cast landed before the failure stays, so it still starts the cooldown (never a free partial cast
    // to repeat); only its mana is kept.
    if (landed) {
      k.mana = Math.max(0, k.mana - def.cost);
      slot.hold = slot.profile?.holdTicks ?? 0;
    }
    const cut = Math.min(1, Math.max(0, world.stats(ctx.hero).get(STATS.cooldownRate)));
    slot.cooldown = slot.cooldownTotal = Math.round(def.cooldown * TICK_HZ * (1 - cut));
    if (!landed) return;
    const p = payloads.cast;
    p.slot = i;
    p.skill = slot.id!;
    api.events.emit('core:skill_cast', p);
    const sprite = heroSprite();
    if (sprite !== null && def.emitter !== undefined) combat.fx.burst(def.emitter, sprite.x, sprite.y - (sprite.model.h >> 1));
  };

  /** The hero's tint follows its shield and buffs. */
  const look = (): void => {
    const sprite = heroSprite();
    const hf = ctx.fighters.get(ctx.hero);
    const tint = api.registries.get<SpriteEffectDef>('sprite_effects', TINT);
    if (sprite === null || hf === undefined || tint === undefined) return;
    const want = hf.shield > 0 ? STATUS_TINT.shield : effects.buffed(ctx.hero) ? STATUS_TINT.buff : 0;
    if (want === tinted) return;
    const was = tinted;
    tinted = want;
    if (want === 0) removeEffectShowing(sprite, tint, was);
    else addEffect(sprite, tint, want);
  };

  api.events.on('core:delve_start', setup);
  combat.player = {
    begin(w) {
      const k = store.get(ctx.hero);
      if (k === undefined) return;
      const stats = world.stats(ctx.hero);
      const most = stats.get(STATS.mana);
      k.mana = Math.min(most, k.mana + stats.get(STATS.manaRegen) / TICK_HZ);
      for (let i = 0; i < k.slots.length; i++) {
        const slot = k.slots[i]!;
        if (slot.cooldown > 0) slot.cooldown--;
        if (slot.hold > 0) slot.hold--;
        bind(slot);
      }
      if (k.potionCooldown > 0) k.potionCooldown--;
      effects.begin();
      const hero = ctx.heroSave;
      const trained = hero?.conveniences.autoUse === true;
      if (hero !== null && w.input.pressedTick(AUTO_ACTION)) {
        if (!trained) api.ui.notice(t(c, 'convenience.need_auto'));
        else {
          payloads.auto.on = cycleAll(hero.auto);
          api.events.emit('core:auto_toggled', payloads.auto);
        }
      }
      const auto = ctx.config().autoUse;
      observe();
      // A key is handled as before; an auto slot casts only when it would be accepted and is worth it, so it is never
      // refused (an unusable slot never blinks). Lower slots first, keys or auto alike.
      if (w.input.pressedTick(POTION_ACTION)) drink(k);
      else if (trained && hero.auto.potion && drinkable(k) && wantsPotion(view.lifeShare, k.potions, auto)) drink(k);
      observe(); // a potion drunk just now counts for the heals below
      for (let i = 0; i < k.slots.length; i++) {
        const slot = k.slots[i]!;
        if (w.input.pressedTick(SKILL_ACTIONS[i]!)) start(k, i);
        else if (trained && hero.auto.skills[i] === true && slot.profile !== null && ready(k, i)) {
          view.holding = slot.hold > 0;
          if (wantsCast(slot.profile, view, auto)) start(k, i);
        }
      }
      look();
    },
    busy() {
      const k = store.get(ctx.hero);
      return k !== undefined && k.casting >= 0;
    },
    land(w) {
      const k = store.get(ctx.hero);
      if (k !== undefined && k.casting >= 0) {
        if (k.windup > 0) k.windup--;
        if (k.windup === 0) {
          const i = k.casting;
          k.casting = -1;
          k.windup = -1;
          land(w, k, i);
        }
      }
      effects.land();
    },
  };
}
