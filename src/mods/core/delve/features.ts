/**
 * Room features in a delve (`room_features`, see `game/features.ts`): shrines, chests, rest spots, the stairs.
 *
 * Placing: on `core:room_entered`, a room whose `feature` is loaded and does something (a `use` or an `offer`) gets
 * its prop at `at` of its width, kept clear of the entrance and in front of where the hero stops for the doors; the
 * hero then stops `featureLead` columns before the prop (`stopAt`; the room's own stop waits in `roomStop`) and has
 * it `ahead`. A feature that does nothing is scenery: drawn, walked past (the stairs of a stairs room are drawn with
 * it by the room flow). A feature that is not loaded is not there: the room is crossed as if it had none (a mod
 * room naming the feature of a mod that is not loaded), with one warning per feature id.
 *
 * Reaching (the `features` system, after the fight and the loot and before the room flow): while the delve is walked
 * (`walk`: the room's fight is over) and the hero has reached the stop, the feature is used at once, or the player is
 * offered a choice (`offer`: the choice screen opens and holds the simulation, like a fork; the delve screen opens it
 * again if it goes away without a choice). The hero never leaves a room with its feature ahead: the room flow waits.
 *
 * Using: the feature is done with; the prop plays its use and holds its after action; its emitter bursts;
 * `core:feature_used` `{ feature, x }` is sent; its handler (`feature_handlers`) runs with a `FeatureUse`. Then, if the
 * use let monsters loose (a cursed chest's guardians), the room fights (`fight`), else the hero stands there for the
 * feature's `seconds` (`use`) while the fight's clock runs (poison, chill, skills), then walks on. Passing by does
 * nothing.
 *
 * When things meet on one tick: the fight runs before features and checks deaths once, so a hero who falls on a tick
 * uses nothing that tick (touching a shrine, or the tick a rest would heal) — a dead hero wins nothing. A feature
 * comes before the room's end: a cursed chest's guardians let loose on the tick the hero would have walked through
 * the door keep it in the room until they are dead. A choice pending when the delve ends (abandoned from the pause
 * screen, or closed) is dropped with it: nothing of it is used.
 *
 * Third-party handlers: a handler that is not loaded makes its use do nothing (warned once); one that throws is warned
 * about, its mod is reported with `host:mod_failed` (once), and the room goes on as if it had been used.
 *
 * Core's handlers: `core:bless` (a blessing: stat changes as removable modifiers for a while or the rest of the delve,
 * potion charges back, effects on the hero), `core:chest` (loot through the loot tables and the pickup rules),
 * `core:cursed_chest` (the same, a curse, and the room's guardians as elites) and `core:rest` (life and mana back over
 * the use). Blessings and curses sit in a fixed pool (`ctx.blessings`); each holds its modifiers under its own
 * source on the hero's stats, taken off when it runs out and when the delve ends (left, died or abandoned), so the
 * hero then has the stats its class and gear give and nothing else. None of this is saved: a delve is not.
 */

import { MOD_FAILED_EVENT, TICK_HZ, createRng, play, z, type Id, type ModFailedEvent, type Rng, type SpriteInstance, type Tag, type World } from '@openascii/sdk';
import type { Core } from '../core';
import type { RoomPack } from '../game/defs';
import type { DoorHero } from '../game/doors';
import { FEATURE_HANDLER_PARAMS, type BlessParams, type FeatureHandlerId, type RoomFeatureDef } from '../game/features';
import { STATS } from '../game/stats';
import { LOOK } from '../look';
import { contentText, t } from '../strings';
import type { Combat } from './attack';
import { SCENE_ROWS } from './backdrop';
import { SKILLS, type DelveState, type HeroSkills } from './components';
import { activeDelve, applySpeed, delveContext, type Blessing, type DelveContext } from './context';
import { LAYER, hostiles, roomDefOf, warnOnce } from './flow';
import { dropTable } from './loot';
import { ROOM_ENTRY_CLEAR, releaseGuardians } from './spawn';

/** What a feature handler is given (one object per simulation, reused: copy what you keep). */
export interface FeatureUse {
  /** The feature whose use runs: the room's own, or the option the player chose. */
  feature: Id;
  /** Its `use.params`, as in its data. */
  params: unknown;
  /** The hero's entity. */
  hero: number;
  /** World column of the prop. */
  x: number;
  depth: number;
  /** Index of the room in the floor (`core:delve`'s `floor.rooms`). */
  room: number;
  /** For whatever the use draws: forked from the room's seed, so the same room does the same at any speed. */
  rng: Rng;
}

export type FeatureHandler = (w: World, use: FeatureUse) => void;
export const FeatureHandlerSchema = z.custom<FeatureHandler>((v) => typeof v === 'function', 'a feature handler must be a function (world, use) => void');

/** Fewest ticks the hero stands at a feature, whatever its data says (a use of 0 seconds still takes one). */
const MIN_USE_TICKS = 1;
/** A rest's mend puffs every this many ticks. */
const MEND_PUFF_TICKS = 20;
/** How long a feature's floating text lasts. */
const TEXT_TICKS = 70;
/** The screen shake of a cursed chest's curse. */
const CURSE_SHAKE = Object.freeze({ amplitude: 1, ticks: 10 });
const EMITTER = Object.freeze({ mend: 'core:mend' as Id, summon: 'core:magic' as Id });

/** Life and mana a rest gives back over its use: totals and per tick. */
interface Mend {
  life: number;
  mana: number;
  lifePerTick: number;
  manaPerTick: number;
  healed: number;
}

/** Sets up the features of `c`'s simulation: core's handlers, the system, the listeners. Returns the system. */
export function createFeatures(c: Core, combat: Combat): (w: World) => void {
  const api = c.api;
  const world = api.world;
  const ctx = delveContext(c);
  const skills = world.entities.component<HeroSkills>(SKILLS);
  const mend: Mend = { life: 0, mana: 0, lifePerTick: 0, manaPerTick: 0, healed: 0 };
  const use: FeatureUse = { feature: '' as Id, params: undefined, hero: 0, x: 0, depth: 1, room: 0, rng: createRng(0) };
  const featureDef = (id: Id): RoomFeatureDef | undefined => api.registries.get<RoomFeatureDef>('room_features', id);
  const name = (id: Id, def: RoomFeatureDef): string => contentText(c, 'room_features', id, 'name', def.name);

  /** Params of core's handlers, read once per params object. */
  const readCache = new WeakMap<object, unknown>();
  const read = <K extends FeatureHandlerId>(id: K, raw: unknown): z.output<(typeof FEATURE_HANDLER_PARAMS)[K]> | null => {
    const key = typeof raw === 'object' && raw !== null ? raw : null;
    if (key !== null && readCache.has(key)) return readCache.get(key) as z.output<(typeof FEATURE_HANDLER_PARAMS)[K]> | null;
    const r = FEATURE_HANDLER_PARAMS[id].safeParse(raw ?? {});
    if (!r.success) warnOnce(c, ctx, `feature_params:${id}:${r.error.message}`, `feature handler ${id}: params cannot be read (${r.error.issues.map((i) => i.message).join('; ')}); it does nothing`);
    const value = r.success ? r.data : null;
    if (key !== null) readCache.set(key, value);
    return value as z.output<(typeof FEATURE_HANDLER_PARAMS)[K]> | null;
  };

  const heroSprite = (): SpriteInstance | null => ctx.units.get(ctx.hero)?.sprite ?? null;
  const floatText = (text: string, color: number): void => {
    const s = heroSprite();
    if (s !== null) ctx.scene.particles.text(text, Math.round(s.x) - ([...text].length >> 1), s.y - s.model.h - 2, color, TEXT_TICKS);
  };

  /** The hero's most life and mana follow its stats (after a blessing comes or goes); what it has stays, within them. */
  const syncHero = (): void => {
    const f = ctx.fighters.get(ctx.hero);
    if (f === undefined) return;
    const stats = world.stats(ctx.hero);
    f.maxLife = Math.max(1, stats.get(STATS.life));
    f.life = Math.min(f.life, f.maxLife);
    const k = skills.get(ctx.hero);
    if (k !== undefined) k.mana = Math.min(k.mana, stats.get(STATS.mana));
  };

  const removeBlessing = (b: Blessing): void => {
    b.active = false;
    if (ctx.hero !== 0 && world.entities.alive(ctx.hero)) world.stats(ctx.hero).removeSource(b.source);
  };

  /** Puts blessing (or curse) `p` of feature `id` on the hero: renews one of the same feature, else takes a free slot. */
  const bless = (id: Id, p: BlessParams, curse: boolean): void => {
    if (ctx.hero === 0) return;
    let slot: Blessing | undefined;
    for (let i = 0; i < ctx.blessings.length && slot === undefined; i++) if (ctx.blessings[i]!.active && ctx.blessings[i]!.feature === id) slot = ctx.blessings[i];
    for (let i = 0; i < ctx.blessings.length && slot === undefined; i++) if (!ctx.blessings[i]!.active) slot = ctx.blessings[i];
    if (slot === undefined) {
      warnOnce(c, ctx, 'blessings_full', `more than ${ctx.blessings.length} blessings and curses at once; the newest is dropped`);
      return;
    }
    if (slot.active) removeBlessing(slot);
    const stats = world.stats(ctx.hero);
    slot.active = true;
    slot.feature = id;
    slot.curse = curse;
    slot.ticks = p.seconds === undefined ? -1 : Math.max(1, Math.round(p.seconds * TICK_HZ));
    slot.count = Math.min(p.mods.length, slot.mods.length);
    for (let i = 0; i < slot.count; i++) {
      const m = slot.mods[i]!;
      m.stat = p.mods[i]!.stat;
      m.op = p.mods[i]!.op;
      m.value = p.mods[i]!.value;
      stats.add(m);
    }
    syncHero();
    const k = skills.get(ctx.hero);
    const hero = ctx.heroSave;
    if (k !== undefined && hero !== null && p.potions > 0) k.potions = Math.max(k.potions, Math.min(hero.potion.charges, k.potions + p.potions));
    if (p.effects !== undefined && p.effects.length > 0) api.effects.apply(ctx.hero, p.effects);
    const def = featureDef(id);
    if (def !== undefined) floatText(name(id, def), curse ? LOOK.blood : LOOK.torch);
  };

  /** Every blessing and curse goes (a delve ends or starts). */
  const clearBlessings = (): void => {
    for (const b of ctx.blessings) if (b.active) removeBlessing(b);
  };

  const stepBlessings = (): void => {
    let changed = false;
    for (let i = 0; i < ctx.blessings.length; i++) {
      const b = ctx.blessings[i]!;
      if (!b.active || b.ticks < 0 || --b.ticks > 0) continue;
      removeBlessing(b);
      changed = true;
    }
    if (changed) syncHero();
  };

  /** Rolls `loot` `rolls` times and spills it from the prop at `x`. */
  const spill = (loot: Id | Tag, rolls: number, x: number): void => {
    for (let i = 0; i < rolls; i++) dropTable(c, loot, x + 1);
  };

  const handlers: Record<string, FeatureHandler> = {
    bless(_w, u) {
      const p = read('core:bless', u.params);
      if (p !== null) bless(u.feature, p, false);
    },
    chest(_w, u) {
      const p = read('core:chest', u.params);
      if (p !== null) spill(p.loot, p.rolls, u.x);
    },
    cursed_chest(_w, u) {
      const p = read('core:cursed_chest', u.params);
      const s = activeDelve(ctx);
      if (p === null || s === undefined) return;
      spill(p.loot, p.rolls, u.x);
      if (p.curse !== undefined) bless(u.feature, p.curse, true);
      ctx.scene.shake(CURSE_SHAKE.amplitude, CURSE_SHAKE.ticks);
      const guardians: readonly RoomPack[] = roomDefOf(c, s.floor.rooms[s.room]!).guardians ?? [];
      releaseGuardians(c, ctx, s, guardians, u.x, p.modifiers, u.rng, EMITTER.summon);
    },
    rest(_w, u) {
      const p = read('core:rest', u.params);
      const f = ctx.fighters.get(u.hero);
      if (p === null || f === undefined) return;
      mend.life = p.life * f.maxLife;
      mend.mana = p.mana * world.stats(u.hero).get(STATS.mana);
      mend.healed = 0;
    },
  };
  for (const [n, fn] of Object.entries(handlers)) api.registries.add('feature_handlers', n, fn);

  /** Per simulation: handlers already reported failed (once each). */
  const reported = new Set<string>();
  const failed = (w: World, handler: Id, err: unknown): void => {
    const why = err instanceof Error ? err.message : String(err);
    warnOnce(c, ctx, `feature_threw:${handler}`, `feature handler "${handler}" threw (${why}); the room goes on`);
    const mod = w.registries.sourceOf('feature_handlers', handler);
    if (mod === undefined || mod === api.modId || reported.has(handler)) return;
    reported.add(handler);
    const event: ModFailedEvent = { mod, reason: t(c, 'mods.failure_feature', { id: handler, why }) };
    w.events.emit(MOD_FAILED_EVENT, event);
  };

  /** The hero is done with the room's feature: it stops where the room says again. */
  const done = (s: DelveState): void => {
    s.featureStep = 'done';
    s.stopAt = s.roomStop;
    s.phase = 'walk';
  };

  /** Feature `id` (the room's own or the option chosen) is used at the room's prop. */
  const useFeature = (s: DelveState, id: Id): void => {
    const def = featureDef(id);
    const room = featureDef(s.feature as Id);
    done(s);
    const prop = ctx.featureProp;
    if (prop !== null && room !== undefined) play(prop.anim, prop.model, room.actions.use, { force: true, fallback: room.actions.after });
    const emitter = def?.emitter ?? room?.emitter;
    if (emitter !== undefined) {
      combat.fx.burst(emitter, s.featureX, SCENE_ROWS.floor - 2);
      const hs = heroSprite();
      if (hs !== null) combat.fx.burst(emitter, hs.x, hs.y - 1);
    }
    const payload = ctx.payloads.feature;
    payload.feature = id;
    payload.x = s.featureX;
    api.events.emit('core:feature_used', payload);
    mend.life = mend.mana = 0;
    if (def?.use !== undefined) {
      const handler = api.registries.get<FeatureHandler>('feature_handlers', def.use.handler);
      if (handler === undefined) warnOnce(c, ctx, `feature_handler:${def.use.handler}`, `feature ${id}: handler ${def.use.handler} is not loaded; it does nothing`);
      else {
        use.feature = id;
        use.params = def.use.params;
        use.hero = ctx.hero;
        use.x = s.featureX;
        use.depth = s.depth;
        use.room = s.room;
        use.rng = createRng(s.floor.rooms[s.room]!.seed).fork(`feature:${id}`);
        try {
          handler(world, use);
        } catch (err) {
          failed(world, def.use.handler, err);
        }
      }
    }
    if (activeDelve(ctx) !== s || s.phase !== 'walk') return;
    if (hostiles(ctx) > 0) {
      s.phase = 'fight';
      return;
    }
    s.phase = 'use';
    s.useTicks = Math.max(MIN_USE_TICKS, Math.round((def?.seconds ?? 0) * TICK_HZ));
    mend.lifePerTick = mend.life / s.useTicks;
    mend.manaPerTick = mend.mana / s.useTicks;
  };

  /** The hero has reached the room's feature: used at once, or the player chooses. */
  const reach = (s: DelveState): void => {
    const def = featureDef(s.feature as Id);
    const offer = ctx.offer;
    offer.options.length = 0;
    offer.pass = false;
    if (def === undefined) return done(s);
    if (def.offer !== undefined) {
      for (const id of def.offer) {
        if (featureDef(id) !== undefined) offer.options.push(id);
        else warnOnce(c, ctx, `feature:${id}`, `feature ${s.feature} offers ${id}, which is not loaded; it is not offered`);
      }
      if (offer.options.length === 0) return done(s);
    } else if (def.ask) {
      offer.options.push(s.feature as Id);
      offer.pass = true;
    } else return useFeature(s, s.feature as Id);
    s.phase = 'offer';
    applySpeed(c, ctx);
  };

  const stepUse = (s: DelveState): void => {
    const f = ctx.fighters.get(ctx.hero);
    if (f !== undefined && f.life > 0 && mend.lifePerTick > 0) {
      const before = f.life;
      f.life = Math.min(f.maxLife, f.life + mend.lifePerTick);
      mend.healed += f.life - before;
    }
    const k = skills.get(ctx.hero);
    if (k !== undefined && mend.manaPerTick > 0) k.mana = Math.min(world.stats(ctx.hero).get(STATS.mana), k.mana + mend.manaPerTick);
    const hs = heroSprite();
    if (hs !== null && mend.lifePerTick + mend.manaPerTick > 0 && s.useTicks % MEND_PUFF_TICKS === 0) combat.fx.burst(EMITTER.mend, hs.x, hs.y - 1);
    if (--s.useTicks > 0) return;
    if (mend.healed >= 1) floatText(`+${Math.round(mend.healed)}`, LOOK.moss);
    mend.life = mend.mana = mend.lifePerTick = mend.manaPerTick = mend.healed = 0;
    s.phase = hostiles(ctx) > 0 ? 'fight' : 'walk';
  };

  /** Places the feature of the room just entered (see the placing rules above). */
  const place = (): void => {
    const s = activeDelve(ctx);
    ctx.featureProp = null;
    if (s === undefined) return;
    s.feature = '';
    s.featureStep = 'none';
    s.roomStop = s.stopAt;
    const plan = s.floor.rooms[s.room]!;
    const ref = roomDefOf(c, plan).feature;
    if (ref === undefined || plan.doors.length === 0) return;
    const ids = api.registries.resolve('room_features', ref);
    const id = ids[0];
    const def = id === undefined ? undefined : featureDef(id);
    if (id === undefined || def === undefined) {
      warnOnce(c, ctx, `feature:${ref}`, `room ${plan.def}: feature ${ref} is not loaded; the room has none`);
      return;
    }
    if (def.use === undefined && def.offer === undefined) return;
    const cfg = ctx.config();
    const model = api.sprites.model(def.sprite);
    const doorStop = plan.doors.length > 1 ? s.stopAt : s.roomEnd - cfg.doorLead;
    const hi = doorStop - model.w;
    const x = Math.round(Math.max(Math.min(s.roomStart + ROOM_ENTRY_CLEAR + model.w, hi), Math.min(hi, s.roomStart + (s.roomEnd - s.roomStart) * def.at)));
    const prop = ctx.scene.add(model, api.sprites.palette(model, def.palette));
    prop.x = x;
    prop.y = SCENE_ROWS.floor;
    prop.layer = LAYER.prop;
    ctx.props.push(prop);
    ctx.featureProp = prop;
    const hero = ctx.pos.get(ctx.hero);
    const heroW = hero?.w ?? 0;
    s.feature = id;
    s.featureX = x;
    s.featureStep = 'ahead';
    s.stopAt = x - (model.w >> 1) - cfg.featureLead - (heroW - (heroW >> 1));
  };

  offerTaker.set(ctx, (s, id) => (id === null ? done(s) : useFeature(s, id)));
  api.events.on('core:room_entered', place);
  api.events.on('core:delve_start', () => {
    clearBlessings();
    mend.life = mend.mana = mend.lifePerTick = mend.manaPerTick = 0;
  });
  api.events.on('core:delve_end', clearBlessings);

  return () => {
    const s = activeDelve(ctx);
    if (s === undefined || s.phase === 'dying') return;
    stepBlessings();
    if (s.phase === 'use') stepUse(s);
    else if (s.phase === 'walk' && s.featureStep === 'ahead') {
      const pos = ctx.pos.get(ctx.hero);
      if (pos !== undefined && pos.x >= s.stopAt) reach(s);
    }
  };
}

/**
 * At a feature's offer: the player takes option `option` (the features offered in order, then "pass by" when it is
 * offered). Does nothing outside an offer or for an option that is not there.
 */
export function chooseOffer(c: Core, option: number): void {
  const ctx = delveContext(c);
  const s = activeDelve(ctx);
  if (s === undefined || s.phase !== 'offer') return;
  const offer = ctx.offer;
  const n = offer.options.length + (offer.pass ? 1 : 0);
  if (!(option >= 0 && option < n)) return;
  const take = offerTaker.get(ctx);
  if (take !== undefined) take(s, option < offer.options.length ? offer.options[option]! : null);
  applySpeed(c, ctx);
}

/** Per simulation: what taking an option does (set by `createFeatures`). */
const offerTaker = new WeakMap<DelveContext, (s: DelveState, id: Id | null) => void>();

/** Ticks the hero still holds the blessing of feature `id`: 0 when it holds none, `Infinity` for the rest of the delve. */
export function blessingLeft(ctx: DelveContext, id: Id): number {
  for (let i = 0; i < ctx.blessings.length; i++) {
    const b = ctx.blessings[i]!;
    if (b.active && b.feature === id) return b.ticks < 0 ? Infinity : b.ticks;
  }
  return 0;
}

/** The hero as a fork's doors are judged by (`game/doors.ts`), written into `out`: what it has left of its life and its mana. */
export function doorHero(c: Core, ctx: DelveContext, out: DoorHero): DoorHero {
  const world = c.api.world;
  const body = ctx.fighters.get(ctx.hero);
  out.lifeShare = body === undefined || body.maxLife <= 0 ? 1 : body.life / body.maxLife;
  const k = world.entities.component<HeroSkills>(SKILLS).get(ctx.hero);
  const most = k === undefined ? 0 : world.stats(ctx.hero).get(STATS.mana);
  out.manaShare = k === undefined || most <= 0 ? 1 : k.mana / most;
  return out;
}
