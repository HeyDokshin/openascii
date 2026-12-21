/**
 * The hero's growth in a delve: its class's stats at its level, its tree (passives, on-hit and on-kill effects, set up
 * when the delve starts), and the experience of every kill, which goes into the hero at once (`gainXp`).
 *
 * **A level reached mid-fight** (combat's deaths, see `attack.ts`): the class's stats of the new level apply at once
 * (`base` + `growth` × (level − 1)), life and mana are refilled — unless the hero is falling (life 0 on that tick):
 * a level never lifts a fallen hero — and it shows: LEVEL UP floats over the hero, which flashes, `core:level_up`
 * `{ level, levels }` is sent and the player is told. The points the level gives are spent at the Mentor, in the
 * hub; nothing else changes until then. Experience is the hero's from that moment: no end of the delve takes it back
 * (see `game/checkpoint.ts`).
 *
 * `core:restore` `{ life?, mana? }` (an `effects` entry, for on-kill nodes and other mods): gives back `life` (a share
 * of max life) and `mana` (a share of max mana), times the stacks; a fallen fighter gets nothing.
 */

import { addEffect, type EffectHandler, type EmitterDef, type Id, type ModApi, type RegistryView, type SpriteEffectDef, type StatBlock } from '@openascii/sdk';
import type { Core } from '../core';
import type { ClassDef } from '../game/defs';
import type { HeroSave } from '../game/hero';
import { applyTree, classTree, treeEffects } from '../game/progression';
import { STATS } from '../game/stats';
import { grantXp } from '../game/xp';
import { LOOK } from '../look';
import { localized, t } from '../strings';
import { FIGHTER, SKILLS, type Fighter, type HeroSkills } from './components';
import { delveContext, warnOnce, type DelveContext } from './context';

/** How a level-up looks: its floating text's ticks and rise over the hero's head, the flash, the burst. */
const LEVEL_FX = Object.freeze({ ticks: 90, rise: 2, emitter: 'core:blessing' as Id, flash: 'core:flash' as Id });

/** Sets class `cls`'s stats for `level` on `stats`: `base` + `growth` × (level − 1), each stat it names. */
export function setClassStats(stats: StatBlock, cls: ClassDef, level: number, regs: RegistryView): void {
  const above = Math.max(0, level - 1);
  for (const stat of Object.keys(cls.base) as Id[]) stats.setBase(stat, cls.base[stat]! + (cls.growth[stat] ?? 0) * above);
  for (const stat of Object.keys(cls.growth) as Id[]) {
    if (Object.hasOwn(cls.base, stat)) continue;
    stats.setBase(stat, (regs.get<{ base: number }>('stats', stat)?.base ?? 0) + cls.growth[stat]! * above);
  }
}

/**
 * The hero of a delve starting: its class (`clsId`, `cls`), its class's stats at its level, its tree (problems in the
 * class's tree data warned about once) with its passives on its stats and its on-hit and on-kill effects.
 */
export function setUpProgress(c: Core, ctx: DelveContext, hero: HeroSave, clsId: Id, cls: ClassDef): void {
  const regs = c.api.world.registries;
  ctx.heroClass = cls;
  const tree = classTree(regs, clsId);
  ctx.tree = tree;
  if (tree.problems.length > 0) warnOnce(c, ctx, `tree:${clsId}`, `the skill tree of ${clsId}: ${tree.problems.join('; ')}`);
  const stats = c.api.world.stats(ctx.hero);
  setClassStats(stats, cls, hero.level, regs);
  applyTree(stats, hero, tree);
  ctx.treeOnHit = treeEffects(hero, tree, 'onHit');
  ctx.heroOnKill = treeEffects(hero, tree, 'onKill');
}

const levelTexts = new WeakMap<DelveContext, () => string>();

/** The hero of the delve in progress earns `amount` experience (a kill's); a level reached shows (see the notes). */
export function gainXp(c: Core, amount: number): void {
  const ctx = delveContext(c);
  const hero = ctx.heroSave;
  const cls = ctx.heroClass;
  if (hero === null || cls === null || ctx.hero === 0) return;
  const levels = grantXp(hero, amount, ctx.config().progression);
  if (levels > 0) levelUp(c, ctx, hero, cls, levels);
}

function levelUp(c: Core, ctx: DelveContext, hero: HeroSave, cls: ClassDef, levels: number): void {
  const api = c.api;
  const world = api.world;
  const stats = world.stats(ctx.hero);
  setClassStats(stats, cls, hero.level, world.registries);
  const f = world.entities.component<Fighter>(FIGHTER).get(ctx.hero);
  if (f !== undefined) {
    f.maxLife = Math.max(1, stats.get(STATS.life));
    if (f.life > 0) {
      f.life = f.maxLife;
      const k = world.entities.component<HeroSkills>(SKILLS).get(ctx.hero);
      if (k !== undefined) k.mana = stats.get(STATS.mana);
    }
  }
  const sprite = ctx.units.get(ctx.hero)?.sprite ?? null;
  if (sprite !== null) {
    let text = levelTexts.get(ctx);
    if (text === undefined) levelTexts.set(ctx, (text = localized(c, () => t(c, 'delve.level_up'))));
    const s = text();
    ctx.scene.particles.text(s, Math.round(sprite.x) - (s.length >> 1), sprite.y - sprite.model.h - LEVEL_FX.rise, LOOK.torch, LEVEL_FX.ticks);
    const flash = api.registries.get<SpriteEffectDef>('sprite_effects', LEVEL_FX.flash);
    if (flash !== undefined) addEffect(sprite, flash, LOOK.torch);
    const burst = api.registries.get<EmitterDef>('emitters', LEVEL_FX.emitter);
    if (burst !== undefined) ctx.scene.particles.emit(burst, sprite.x, sprite.y - (sprite.model.h >> 1), ctx.fx);
  }
  const p = ctx.payloads.levelUp;
  p.level = hero.level;
  p.levels = levels;
  api.events.emit('core:level_up', p);
  const points = levels * ctx.config().progression.pointsPerLevel;
  api.ui.notice(points > 0 ? t(c, 'delve.level_notice', { level: hero.level, n: points }) : t(c, 'delve.level_up_notice', { level: hero.level }));
}

/** `params[key]` as a share in 0..1 (anything that is not a positive number: 0). */
const share = (params: unknown, key: string): number => {
  const v = typeof params === 'object' && params !== null ? (params as Record<string, unknown>)[key] : undefined;
  return typeof v === 'number' && v > 0 ? Math.min(1, v) : 0;
};

/** Registers `core:restore`. */
export function registerProgressEffects(api: ModApi): void {
  const restore: EffectHandler = (w, target, params, stacks) => {
    const f = w.entities.component<Fighter>(FIGHTER).get(target);
    if (f === undefined || f.life <= 0) return;
    const n = Math.max(1, stacks);
    const life = share(params, 'life') * n;
    if (life > 0) f.life = Math.min(f.maxLife, f.life + life * f.maxLife);
    const k = w.entities.component<HeroSkills>(SKILLS).get(target);
    const mana = share(params, 'mana') * n;
    if (k !== undefined && mana > 0) {
      const max = w.stats(target).get(STATS.mana);
      k.mana = Math.min(max, k.mana + mana * max);
    }
  };
  api.effects.register('restore', restore);
}
