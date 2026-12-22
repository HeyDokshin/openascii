/**
 * Bosses in a delve (`game/bosses.ts` for the data). A boss is a fighter like any monster — it walks, queues, strikes
 * with its plain attack by combat's rules — plus a `core:boss` component that runs its fight: its entrance, its phases
 * and its moves. Combat calls this module at its places in the tick (`attack.ts`):
 *
 * - **The room.** On `core:room_entered`, a `boss` room gets the boss its dungeon names for this floor
 *   (`bossOfFloor`; a tag's boss drawn from the room's seed). It waits unseen at `boss.at` of the room's width, still,
 *   and counts as a monster of the room, so the hero does not leave it while it lives. A boss that is not loaded (a mod
 *   dungeon naming a boss of a mod that is not loaded) is not there: the room is crossed as if it had none, with one
 *   warning.
 * - **The entrance** (`observe`, after the ais run): once the hero is `boss.entrance` columns from it (or within its
 *   own reach), the boss is hit, or the stall guard trips, it enters: it drops in, the screen shakes,
 *   `core:boss_spawned` `{ e, def }` is sent and its life bar shows. For `boss.intro` seconds it stands and roars.
 *   While it is unseen, standing or winding up a move it neither walks nor starts a plain attack, whatever its ai says.
 * - **Moves** (`begin`, after the projectiles and hazards in flight moved): each move of its phase counts down from
 *   its `first`; the first one due starts when the boss is free (awake, not stunned, no attack or move winding up) and
 *   the hero is within its `range`: the boss plays its `action` so its hit frame comes when the wind-up ends, and the
 *   move's handler runs (`stage: 'start'`, its telegraph: core's slam, sweep and barrage lay their marks then, which
 *   strike `windup` ticks later). Then it waits `every` seconds. When the wind-up runs out (`land`, after the
 *   monsters' blows) the handler runs again (`stage: 'land'`: core's spit looses its projectiles, core's summon raises
 *   its enemies). A stun loses the move winding up (its marks still strike).
 * - **Phases** (`phases`, after every blow of the tick, before deaths): a boss still alive whose life fell to a later
 *   phase's `below` enters every such phase in order, once each (`core:boss_phase` `{ e, def, index }`): its ai, plain
 *   attack, damage, pace, colours and enrage change, the move winding up is dropped, its moves count down afresh; it
 *   plays `cast` and the screen shakes. A boss at no life changes no phase: a killing blow ends the fight.
 * - **Summons** are ordinary enemies of the move's `enemies`, rising behind the farthest monster: never more than the
 *   room's `maxEnemiesOnScreen` in play, nor `BOSS_LIMITS.maxAdds` of one boss's alive. They give no xp and drop
 *   nothing (a boss is no farm), and they fall on the tick their boss does — those raised on that very tick too — so
 *   they never keep the room from ending.
 * - **Death** (`fell`/`settle`, combat's death check: monsters first, then the hero). A slain boss falls heavily (a
 *   slow fall, a long shake). Its experience counts like any monster's. Then, if the hero lived through the tick, it
 *   wins the fight (`core:boss_killed` `{ e, def, x, first, won: true }`): every boss's guaranteed drop (`BOSS_LOOT`,
 *   rare or better), the boss's `loot`, and its `firstKill` spoils when this hero had not slain it before, all on the
 *   floor by the pickup rules (`loot.ts`: a full bag is told, never silently lost); the door ahead opens; the kill is
 *   remembered in the delve and banked into the hero (`bossKills`) at the next stairs room, or when the delve ends `left`
 *   or `died` (a record like experience: a hero who falls after winning keeps it); it opens no depth — a depth unlocks
 *   only when the hero arrives on it. If the hero fell on the same tick, the
 *   delve is lost (`died`): the boss's experience is kept, its spoils do not drop and the kill is not remembered, and
 *   the player is told so (`core:boss_killed` with `won: false`). Abandoning the delve during the fall (or at any time
 *   before the next stairs) loses the kill with the rest of the floor's finds.
 *
 * Third-party moves (`boss_moves` entries, `(world, call) => void`): the handler is given a `BossMoveCall` (one object,
 * reused) whose `hazard`, `projectile` and `summon` are bounded — at most `BOSS_LIMITS.maxSpawnsPerCall` per call,
 * widths, warn times and damage pulled into their bounds, NaN read as nothing. A move that is not loaded does
 * nothing (warned once); one that throws is warned about, its mod is reported with `host:mod_failed` (once), and the
 * boss goes on without that move, with its plain attack and its other moves. Its phase's `ai` is isolated by combat
 * like any monster's. A boss that never attacks and cannot be reached still ends: the stall guard draws it in.
 *
 * Nothing here reads the clock, `Math.random` or anything drawn; pictures use the cosmetic Rng (`ctx.fx`).
 */

import {
  MOD_FAILED_EVENT,
  TICK_HZ,
  TWEEN_SLOT,
  createRng,
  play,
  tween,
  z,
  type EmitterDef,
  type Id,
  type ModFailedEvent,
  type Rng,
  type SpriteInstance,
  type Tag,
  type TweenPreset,
  type World,
} from '@openascii/sdk';
import type { Core } from '../core';
import { depthScale } from '../game/damage';
import { BOSS_LIMITS, BOSS_MOVE_PARAMS, SUMMON_MOVE, SUMMON_WINDUP, bossOfFloor, phaseAfter, pickBoss, type BossDef, type BossMove, type BossMoveId } from '../game/bosses';
import { COMBAT_LIMITS, DEFAULT_AI, type DungeonDef } from '../game/defs';
import { STATS, resistStat } from '../game/stats';
import { contentText, t } from '../strings';
import { leftOf } from './ai';
import { addPart, clearSnapshot, newSnapshot, type HitSnapshot } from './arena';
import type { Combat } from './attack';
import { SCENE_ROWS } from './backdrop';
import type { Boss, DelveState, Fighter } from './components';
import { activeDelve, delveContext } from './context';
import { LAYER, PROP, warnOnce } from './flow';
import { playWindup } from './fx';
import { dropTable, MARK_LOOT } from './loot';
import { fireProjectile, placeHazard } from './projectiles';
import { ROOM_ENTRY_CLEAR, liveEnemies, roleOfAttack, spawnEnemy } from './spawn';

/** The loot table every boss drops besides its own: its guaranteed drop (an item, rare or better). */
export const BOSS_LOOT = 'core:boss' as Id;
/** The source of a phase's enrage on the boss's stats. */
const ENRAGE = 'core:boss_enrage';
/** Cosmetic: the entrance's tween and shake, a phase change's shake, the bursts of an entrance and of a summon. */
const LOOK_FX = Object.freeze({
  drop: 'core:drop_in' as Id,
  enterShake: { amplitude: 2, ticks: 24 },
  phaseShake: { amplitude: 1, ticks: 18 },
  dust: 'core:dust' as Id,
  rise: 'core:magic' as Id,
});
/** Columns between the projectiles of one spit, one behind the other. */
const VOLLEY_SPACING = 3;
const FORCE = Object.freeze({ force: true });
const HOLD_OPEN = Object.freeze({ fallback: 'open' });

/** What a boss move's handler is given: one object per simulation, reused (copy what you keep). */
export interface BossMoveCall {
  /** `start`: the move begins its wind-up (lay telegraphs); `land`: the wind-up ran out. */
  stage: 'start' | 'land';
  move: Id;
  /** The move's `params`, as in the boss's data. */
  params: unknown;
  boss: number;
  hero: number;
  /** Ticks of the move's wind-up. */
  windup: number;
  depth: number;
  /** World columns: the hero's middle, and the boss's front (its left edge, facing the hero). */
  heroX: number;
  front: number;
  /** Forked from the boss room's seed: the same room draws the same at any speed. */
  rng: Rng;
  /** A telegraphed mark of `width` columns centred on column `x`, striking after `warn` seconds with `damage` times the boss's blow (as `type`). False when refused (the call's budget, a full pool). */
  hazard(x: number, width: number, warn: number, damage: number, type?: Id): boolean;
  /** A projectile of model `sprite` loosed at the hero from the boss's front at `speed` columns per second, `damage` times its blow; `behind` columns back (a volley). */
  projectile(sprite: Id, speed: number, damage: number, palette?: string, type?: Id, behind?: number): boolean;
  /** Up to `count` ordinary enemies of `enemies` rise behind the farthest monster; how many did. */
  summon(enemies: Id | Tag, count: number): number;
}

export type BossMoveHandler = (w: World, call: BossMoveCall) => void;
export const BossMoveHandlerSchema = z.custom<BossMoveHandler>((v) => typeof v === 'function', 'a boss move must be a function (world, call) => void');

export interface BossPart {
  /** A boss room was entered: its boss waits in it. */
  roomEntered(s: DelveState): void;
  /** After the ais: entrances, and the boss held still while unseen, entering or winding up. */
  observe(): void;
  /** After what is in flight moved: moves start. */
  begin(w: World): void;
  /** After the monsters' blows: moves land. */
  land(w: World): void;
  /** After every blow, before deaths: phases. */
  phases(): void;
  /** Before deaths: a fallen boss's summoned enemies fall with it. True when the line must be sorted again (enemies rose this tick). */
  beforeDeaths(): boolean;
  /** In the death check, for a fallen monster: true when it is a boss (its fall is played here). */
  fell(e: number, sprite: SpriteInstance | null, x: number): boolean;
  /** After the hero's death check: what the bosses that fell this tick give (`heroDied`: the hero fell too). */
  settle(heroDied: boolean): void;
}

/** Whether a pool has a free entry. */
const hasFree = (list: readonly { active: boolean }[]): boolean => {
  for (let i = 0; i < list.length; i++) if (!list[i]!.active) return true;
  return false;
};

const clampN = (v: number, lo: number, hi: number, dflt: number): number => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);

/** A boss slain this tick, kept until the hero's death check. */
interface Fallen {
  e: number;
  def: Id;
  x: number;
}

export function createBosses(c: Core, combat: Combat): BossPart {
  const api = c.api;
  const world = api.world;
  const ctx = delveContext(c);
  const regs = api.registries;
  const fx = combat.fx;
  const scratch: HitSnapshot = newSnapshot();
  const fallen: Fallen[] = Array.from({ length: 4 }, () => ({ e: 0, def: '' as Id, x: 0 }));
  let fallenCount = 0;
  /** Enemies rose this tick, or one lying in wait falls with its boss (the line is sorted again before deaths). */
  let rose = false;
  /** Moves whose handler threw: left out for the rest of the simulation. */
  const failed = new Set<Id>();
  const reported = new Set<string>();
  /** Params of core's moves as read, per params object. */
  const readCache = new WeakMap<object, unknown>();
  const NO_PARAMS = Object.freeze({});

  const defOf = (b: Boss): BossDef | undefined => regs.get<BossDef>('bosses', b.def);
  const preset = (id: Id): TweenPreset | undefined => regs.get<TweenPreset>('tweens', id);
  const burst = (emitter: Id, x: number, y: number): void => {
    const def = regs.get<EmitterDef>('emitters', emitter);
    if (def !== undefined) ctx.scene.particles.emit(def, x, y, ctx.fx);
  };
  const scaling = (s: DelveState) => regs.get<DungeonDef>('dungeons', s.dungeon)?.scaling;

  // --- The call handed to a move's handler ----------------------------------------------------------------------

  let budget = 0;
  let callBoss = 0;
  const blowTimes = (damage: number, type: Id | undefined): HitSnapshot => {
    combat.blowOf(callBoss, scratch);
    const mul = clampN(damage, 0, BOSS_LIMITS.maxDamage, 0);
    if (type !== undefined && scratch.parts.length > 0) {
      let sum = 0;
      for (let i = 0; i < scratch.parts.length; i++) sum += scratch.parts[i]!.amount;
      const cast = scratch.cast;
      const cc = scratch.critChance;
      const cm = scratch.critMult;
      clearSnapshot(scratch);
      addPart(scratch, type, sum);
      scratch.cast = cast;
      scratch.critChance = cc;
      scratch.critMult = cm;
    }
    for (let i = 0; i < scratch.parts.length; i++) scratch.parts[i]!.amount *= mul;
    return scratch;
  };
  const call: BossMoveCall = {
    stage: 'start',
    move: '' as Id,
    params: undefined,
    boss: 0,
    hero: 0,
    windup: 0,
    depth: 1,
    heroX: 0,
    front: 0,
    rng: createRng(0),
    hazard(x, width, warn, damage, type) {
      if (budget <= 0 || !Number.isFinite(x)) return false;
      budget--;
      const w = Math.round(clampN(width, 1, COMBAT_LIMITS.maxHazardWidth, 1));
      const ticks = Math.max(1, Math.round(clampN(warn, 1 / TICK_HZ, COMBAT_LIMITS.maxWarn, call.windup / TICK_HZ) * TICK_HZ));
      const live = hasFree(ctx.arena.hazards);
      placeHazard(c, ctx, callBoss, 1, x, w, ticks, blowTimes(damage, type));
      return live;
    },
    projectile(sprite, speed, damage, palette, type, behind = 0) {
      if (budget <= 0) return false;
      budget--;
      const live = hasFree(ctx.arena.projectiles);
      const sp = ctx.units.get(callBoss)?.sprite;
      const rise = sp === null || sp === undefined ? undefined : sp.model.h >> 1;
      const x = call.front + clampN(behind, 0, COMBAT_LIMITS.maxHazardWidth, 0);
      fireProjectile(c, ctx, callBoss, 1, x, -1, sprite, clampN(speed, 1, COMBAT_LIMITS.maxProjectileSpeed, 1), blowTimes(damage, type), palette, rise);
      return live;
    },
    summon(enemies, count) {
      if (budget <= 0) return 0;
      budget--;
      return summon(callBoss, enemies, Math.floor(clampN(count, 0, BOSS_LIMITS.maxSummon, 0)));
    },
  };

  /** Raises up to `count` enemies of `ref` for boss `e`, behind the farthest monster. */
  const summon = (e: number, ref: Id | Tag, count: number): number => {
    const s = activeDelve(ctx);
    if (s === undefined || count <= 0) return 0;
    const ids = regs.resolve('enemies', ref);
    if (ids.length === 0) {
      warnOnce(c, ctx, `boss_summon:${ref}`, `a boss summons ${ref}, which names no enemy; none rises`);
      return 0;
    }
    let adds = 0;
    const all = ctx.fighterQuery.ids;
    for (let k = 0; k < all.length; k++) if (ctx.fighters.get(all[k]!)!.summoner === e) adds++;
    const room = Math.min(count, ctx.config().maxEnemiesOnScreen - liveEnemies(ctx), BOSS_LIMITS.maxAdds - adds);
    const gap = ctx.config().queueGap;
    let n = 0;
    for (let i = 0; i < room; i++) {
      let edge = -Infinity;
      for (let k = 0; k < all.length; k++) {
        const u = ctx.units.get(all[k]!);
        const p = ctx.pos.get(all[k]!);
        if (u !== undefined && p !== undefined && u.team === 1) edge = Math.max(edge, leftOf(p) + p.w);
      }
      const id = ids[ctx.bossRng.int(ids.length)]!;
      const model = api.sprites.model(regs.get<{ sprite: Id }>('enemies', id)?.sprite ?? id);
      const add = spawnEnemy(c, ctx, s, id, edge + gap + 1 + (model.w >> 1));
      if (add === 0) break;
      const f = ctx.fighters.get(add)!;
      f.summoner = e;
      f.summoned = true;
      f.xp = 0;
      f.aggro = true;
      const sprite = ctx.units.get(add)?.sprite;
      // One that lies in wait comes unseen.
      if (sprite !== null && sprite !== undefined && !f.hidden) {
        const drop = preset(LOOK_FX.drop);
        if (drop !== undefined) tween(sprite, TWEEN_SLOT.motion, drop, 1);
        burst(LOOK_FX.rise, sprite.x, SCENE_ROWS.floor - 1);
      }
      rose = true;
      n++;
    }
    return n;
  };

  // --- Core's moves ----------------------------------------------------------------------------------------------

  const read = <K extends BossMoveId>(id: K, raw: unknown): z.infer<(typeof BOSS_MOVE_PARAMS)[K]> | null => {
    const key = (typeof raw === 'object' && raw !== null ? raw : NO_PARAMS) as object;
    if (readCache.has(key)) return readCache.get(key) as z.infer<(typeof BOSS_MOVE_PARAMS)[K]> | null;
    const r = BOSS_MOVE_PARAMS[id].safeParse(raw ?? {});
    if (!r.success) warnOnce(c, ctx, `boss_params:${id}`, `boss move ${id}: params that cannot be read; it does nothing`);
    const v = r.success ? r.data : null;
    readCache.set(key, v);
    return v as z.infer<(typeof BOSS_MOVE_PARAMS)[K]> | null;
  };
  const coreMoves: Record<BossMoveId, BossMoveHandler> = {
    'core:slam': (_w, m) => {
      const p = read('core:slam', m.params);
      if (m.stage === 'start' && p !== null) m.hazard(m.heroX, p.width, m.windup / TICK_HZ, p.damage, p.type);
    },
    'core:sweep': (_w, m) => {
      const p = read('core:sweep', m.params);
      if (m.stage === 'start' && p !== null) m.hazard(m.front - p.width / 2, p.width, m.windup / TICK_HZ, p.damage, p.type);
    },
    'core:barrage': (_w, m) => {
      const p = read('core:barrage', m.params);
      if (m.stage !== 'start' || p === null) return;
      const step = p.width + p.spacing;
      for (let i = 0; i < p.count; i++) m.hazard(m.heroX + (i - (p.count - 1) / 2) * step, p.width, m.windup / TICK_HZ + i * p.stagger, p.damage, p.type);
    },
    'core:spit': (_w, m) => {
      const p = read('core:spit', m.params);
      if (m.stage !== 'land' || p === null) return;
      for (let i = 0; i < p.count; i++) m.projectile(p.sprite, p.speed, p.damage, p.palette, p.type, i * VOLLEY_SPACING);
    },
    'core:summon': (_w, m) => {
      const p = read('core:summon', m.params);
      if (m.stage === 'land' && p !== null) m.summon(p.enemies, p.count);
    },
  };
  for (const [id, fn] of Object.entries(coreMoves)) api.registries.add('boss_moves', id.slice('core:'.length), fn);

  // --- Phases and moves ------------------------------------------------------------------------------------------

  /** The phase's summon, as a move (`moves[phase.moves.length]`), made once per phase object. */
  const summonMoves = new WeakMap<object, BossMove>();
  const moveOf = (def: BossDef, b: Boss, i: number): BossMove | undefined => {
    const phase = def.phases[b.phase];
    if (phase === undefined) return undefined;
    if (i < phase.moves.length) return phase.moves[i];
    if (i !== phase.moves.length || phase.summon === undefined) return undefined;
    let m = summonMoves.get(phase);
    if (m === undefined) {
      const sm = phase.summon;
      m = { move: SUMMON_MOVE, every: sm.every, first: sm.first, windup: SUMMON_WINDUP, action: 'cast', params: { enemies: sm.enemies, count: sm.count } };
      summonMoves.set(phase, m);
    }
    return m;
  };
  const movesIn = (def: BossDef, b: Boss): number => {
    const phase = def.phases[b.phase];
    return phase === undefined ? 0 : Math.min(BOSS_LIMITS.maxMoves + 1, phase.moves.length + (phase.summon !== undefined ? 1 : 0));
  };

  /** Puts boss `e` into phase `index`: its numbers, ai, colours and enrage; its moves count down afresh. */
  const enterPhase = (s: DelveState, e: number, b: Boss, f: Fighter, def: BossDef, index: number, announce: boolean): void => {
    b.phase = index;
    b.move = -1;
    b.moveTicks = 0;
    const phase = def.phases[index]!;
    for (let i = 0; i < movesIn(def, b); i++) {
      const m = moveOf(def, b, i)!;
      b.timers[i] = Math.round((m.first ?? m.every) * TICK_HZ);
    }
    const attack = phase.attack ?? def.attack;
    const sc = scaling(s);
    f.attack = attack;
    f.role = roleOfAttack(attack);
    f.range = attack.range;
    f.interval = Math.max(1, Math.round(attack.interval * TICK_HZ));
    f.windupTicks = Math.max(1, Math.round(attack.windup * TICK_HZ));
    f.damage = attack.damage * depthScale(sc?.damage ?? 0, s.depth) * phase.damage;
    f.speed = Math.min(COMBAT_LIMITS.maxSpeed, def.speed * phase.speed) / TICK_HZ;
    f.ai = phase.ai ?? DEFAULT_AI[f.role];
    const stats = world.stats(e);
    stats.removeSource(ENRAGE);
    for (const m of phase.enrage) stats.add({ stat: m.stat, op: m.op, value: m.value, source: ENRAGE });
    const sprite = ctx.units.get(e)?.sprite ?? null;
    if (sprite !== null) sprite.palette = api.sprites.palette(sprite.model, phase.palette ?? def.palette);
    if (!announce) return;
    if (sprite !== null) play(sprite.anim, sprite.model, 'cast', FORCE);
    ctx.scene.shake(LOOK_FX.phaseShake.amplitude, LOOK_FX.phaseShake.ticks);
    const p = ctx.payloads.bossPhase;
    p.e = e;
    p.def = b.def;
    p.index = index;
    api.events.emit('core:boss_phase', p);
  };

  const runMove = (w: World, e: number, m: BossMove, stage: 'start' | 'land'): void => {
    if (failed.has(m.move)) return;
    const fn = regs.get<BossMoveHandler>('boss_moves', m.move);
    if (fn === undefined) {
      warnOnce(c, ctx, `boss_move:${m.move}`, `boss move "${m.move}" is not loaded; it does nothing`);
      return;
    }
    const s = activeDelve(ctx)!;
    const hero = ctx.pos.get(ctx.hero);
    const p = ctx.pos.get(e)!;
    callBoss = e;
    budget = BOSS_LIMITS.maxSpawnsPerCall;
    call.stage = stage;
    call.move = m.move;
    call.params = m.params;
    call.boss = e;
    call.hero = ctx.hero;
    call.windup = Math.max(1, Math.round(m.windup * TICK_HZ));
    call.depth = s.depth;
    call.heroX = hero === undefined ? p.x : hero.x;
    call.front = leftOf(p);
    call.rng = ctx.bossRng;
    try {
      fn(w, call);
    } catch (err) {
      failed.add(m.move);
      const why = err instanceof Error ? err.message : String(err);
      warnOnce(c, ctx, `boss_move_threw:${m.move}`, `boss move "${m.move}" threw (${why}); bosses go on without it`);
      const mod = w.registries.sourceOf('boss_moves', m.move);
      if (mod === undefined || mod === api.modId || reported.has(m.move)) return;
      reported.add(m.move);
      const event: ModFailedEvent = { mod, reason: t(c, 'mods.failure_boss_move', { id: m.move, why }) };
      w.events.emit(MOD_FAILED_EVENT, event);
    }
  };

  const wake = (e: number, b: Boss, f: Fighter): void => {
    b.awake = true;
    b.intro = Math.round(ctx.config().boss.intro * TICK_HZ);
    f.aggro = true;
    const sprite = ctx.units.get(e)?.sprite ?? null;
    if (sprite !== null) {
      sprite.visible = true;
      const drop = preset(LOOK_FX.drop);
      if (drop !== undefined) tween(sprite, TWEEN_SLOT.motion, drop, 1);
      play(sprite.anim, sprite.model, 'cast', FORCE);
      burst(LOOK_FX.dust, sprite.x, SCENE_ROWS.floor);
    }
    ctx.scene.shake(LOOK_FX.enterShake.amplitude, LOOK_FX.enterShake.ticks);
    const p = ctx.payloads.bossSpawned;
    p.e = e;
    p.def = b.def;
    api.events.emit('core:boss_spawned', p);
  };

  /** Whether boss `b` may start a move now (`f` its fighter). */
  const free = (b: Boss, f: Fighter): boolean => b.awake && b.intro === 0 && b.move < 0 && f.windup < 0 && f.stunTicks === 0 && f.life > 0;

  /** The index of the first move of its phase due now and in range, or -1. */
  const dueMove = (def: BossDef, b: Boss, f: Fighter): number => {
    const n = movesIn(def, b);
    for (let i = 0; i < n; i++) {
      if (b.timers[i]! > 0) continue;
      const m = moveOf(def, b, i)!;
      if (failed.has(m.move)) continue;
      if (m.range !== undefined && f.heroGap > m.range) continue;
      return i;
    }
    return -1;
  };

  const query = ctx.bossQuery;

  const watch = (): void => {
    const hf = ctx.fighters.get(ctx.hero);
    const reach = Math.max(ctx.config().boss.entrance, hf?.range ?? 0);
    for (let k = 0; k < query.ids.length; k++) {
      const e = query.ids[k]!;
      const b = ctx.bosses.get(e)!;
      const f = ctx.fighters.get(e)!;
      if (!b.awake) {
        if (f.heroGap <= reach || f.life < f.maxLife || ctx.arena.stalled) wake(e, b, f);
        else {
          f.advance = false;
          f.strike = false;
          f.aggro = false;
          continue;
        }
      }
      if (b.intro > 0) {
        b.intro--;
        f.advance = false;
        f.strike = false;
        continue;
      }
      if (b.move >= 0) {
        f.advance = false;
        f.strike = false;
        continue;
      }
      const def = defOf(b);
      if (def !== undefined && free(b, f) && dueMove(def, b, f) >= 0) f.strike = false;
    }
  };

  /** Whether the footprints of `a` and `b` (the cells their models cover) overlap. */
  const overlaps = (a: SpriteInstance, b: SpriteInstance): boolean => {
    const ma = a.facing < 0 ? a.left : a.model;
    const mb = b.facing < 0 ? b.left : b.model;
    const ax = Math.round(a.x + a.dx) - ma.anchor.col;
    const bx = Math.round(b.x + b.dx) - mb.anchor.col;
    const ay = Math.round(a.y + a.dy) - ma.anchor.row;
    const by = Math.round(b.y + b.dy) - mb.anchor.row;
    return ax < bx + mb.w && bx < ax + ma.w && ay < by + mb.h && by < ay + ma.h;
  };

  /**
   * The wall behind an awake boss is cleared (`DungeonBackdrop.shade`) and the torches inside its footprint are
   * hidden, so nothing shows through its blank cells. Cosmetic: every tick, allocation-free.
   */
  let corpse: SpriteInstance | null = null;
  const scenery = (): void => {
    let shade: SpriteInstance | null = null;
    for (let k = 0; k < query.ids.length && shade === null; k++) {
      const e = query.ids[k]!;
      if (ctx.bosses.get(e)!.awake) shade = ctx.units.get(e)?.sprite ?? null;
    }
    // A boss that fell keeps its footprint clear while its body lies there.
    if (shade === null && corpse !== null) {
      const corpses = ctx.arena.corpses;
      for (let i = 0; i < corpses.length && shade === null; i++) if (corpses[i]!.sprite === corpse) shade = corpse;
      if (shade === null) corpse = null;
    }
    ctx.backdrop.shade = shade;
    const torch = api.sprites.model(PROP.torch);
    for (let i = 0; i < ctx.props.length; i++) {
      const prop = ctx.props[i]!;
      if (prop.model !== torch) continue;
      prop.visible = shade === null || !overlaps(prop, shade);
    }
  };


  return {
    roomEntered(s) {
      fallenCount = 0;
      corpse = null;
      const plan = s.floor.rooms[s.room];
      if (plan === undefined || plan.kind !== 'boss') return;
      ctx.bossRng = createRng(plan.seed).fork('boss');
      const dungeon = regs.get<DungeonDef>('dungeons', s.dungeon);
      const ref = dungeon === undefined ? undefined : bossOfFloor(dungeon, s.depth);
      const id = ref === undefined ? undefined : pickBoss(regs.resolve('bosses', ref), ctx.bossRng);
      const def = id === undefined ? undefined : regs.get<BossDef>('bosses', id);
      if (id === undefined || def === undefined) {
        warnOnce(c, ctx, `boss:${ref ?? s.dungeon}`, `dungeon ${s.dungeon}: ${ref === undefined ? `no boss is named for depth ${s.depth}` : `boss ${ref} is not loaded`}; its boss room is crossed without one`);
        return;
      }
      const cfg = ctx.config();
      const model = api.sprites.model(def.sprite);
      const e = world.entities.create();
      const pos = ctx.pos.add(e);
      const lo = s.roomStart + ROOM_ENTRY_CLEAR + model.w;
      const hi = s.roomEnd - cfg.doorLead - model.w;
      pos.x = Math.round(Math.max(lo, Math.min(hi, s.roomStart + (s.roomEnd - s.roomStart) * cfg.boss.at)));
      pos.w = model.w;
      const sprite = ctx.scene.add(model, api.sprites.palette(model, def.palette));
      sprite.x = pos.x;
      sprite.y = SCENE_ROWS.floor;
      sprite.facing = -1;
      sprite.layer = LAYER.unit;
      sprite.visible = false;
      const unit = ctx.units.add(e);
      unit.team = 1;
      unit.sprite = sprite;
      const f = ctx.fighters.add(e);
      const sc = scaling(s);
      f.def = id;
      f.maxLife = f.life = Math.max(1, Math.round(def.life * depthScale(sc?.life ?? 0, s.depth)));
      f.xp = def.xp * depthScale(sc?.xp ?? 0, s.depth);
      f.hitEmitter = def.hitEmitter;
      const stats = world.stats(e);
      stats.setBase(STATS.life, f.maxLife);
      if (def.armour !== undefined) stats.setBase(STATS.armour, def.armour);
      if (def.resist !== undefined) for (const type of Object.keys(def.resist) as Id[]) stats.setBase(resistStat(type), def.resist[type]!);
      const b = ctx.bosses.add(e);
      b.def = id;
      enterPhase(s, e, b, f, def, 0, false);
    },

    observe() {
      watch();
      scenery();
    },

    begin(w) {
      if (ctx.fighters.get(ctx.hero) === undefined) return;
      for (let k = 0; k < query.ids.length; k++) {
        const e = query.ids[k]!;
        const b = ctx.bosses.get(e)!;
        const f = ctx.fighters.get(e)!;
        const def = defOf(b);
        if (def === undefined || !b.awake || b.intro > 0) continue;
        const n = movesIn(def, b);
        for (let i = 0; i < n; i++) if (b.timers[i]! > 0) b.timers[i]!--;
        if (!free(b, f)) continue;
        const i = dueMove(def, b, f);
        if (i < 0) continue;
        const m = moveOf(def, b, i)!;
        const ticks = Math.max(1, Math.round(m.windup * TICK_HZ));
        b.move = i;
        b.moveTicks = ticks;
        b.timers[i] = Math.round(m.every * TICK_HZ);
        f.cooldown = Math.max(f.cooldown, ticks);
        const sprite = ctx.units.get(e)?.sprite;
        if (sprite !== null && sprite !== undefined) playWindup(sprite, m.action, ticks);
        runMove(w, e, m, 'start');
      }
    },

    land(w) {
      for (let k = 0; k < query.ids.length; k++) {
        const e = query.ids[k]!;
        const b = ctx.bosses.get(e)!;
        if (b.move < 0) continue;
        const f = ctx.fighters.get(e)!;
        const def = defOf(b);
        if (def === undefined || f.stunTicks > 0) {
          b.move = -1;
          continue;
        }
        if (--b.moveTicks > 0) continue;
        const m = moveOf(def, b, b.move);
        b.move = -1;
        if (m !== undefined) runMove(w, e, m, 'land');
      }
    },

    phases() {
      const s = activeDelve(ctx);
      if (s === undefined) return;
      for (let k = 0; k < query.ids.length; k++) {
        const e = query.ids[k]!;
        const b = ctx.bosses.get(e)!;
        const f = ctx.fighters.get(e)!;
        const def = defOf(b);
        if (def === undefined || f.life <= 0) continue;
        const to = phaseAfter(def.phases, b.phase, f.life / f.maxLife);
        for (let p = b.phase + 1; p <= to; p++) enterPhase(s, e, b, f, def, p, true);
      }
    },

    beforeDeaths() {
      const all = ctx.fighterQuery.ids;
      for (let k = 0; k < query.ids.length; k++) {
        const e = query.ids[k]!;
        if (ctx.fighters.get(e)!.life > 0) continue;
        for (let j = 0; j < all.length; j++) {
          const f = ctx.fighters.get(all[j]!)!;
          if (f.summoner === e && f.life > 0) {
            f.life = 0;
            f.lastHitBy = e;
            if (f.hidden) rose = true;
          }
        }
      }
      const sort = rose;
      rose = false;
      return sort;
    },

    fell(e, sprite, x) {
      const b = ctx.bosses.get(e);
      if (b === undefined) return false;
      fx.fall(sprite, true);
      corpse = sprite;
      if (fallenCount < fallen.length) {
        const k = fallen[fallenCount++]!;
        k.e = e;
        k.def = b.def;
        k.x = x;
      }
      return true;
    },

    settle(heroDied) {
      const s = activeDelve(ctx);
      for (let i = 0; i < fallenCount; i++) {
        const k = fallen[i]!;
        const def = regs.get<BossDef>('bosses', k.def);
        const hero = ctx.heroSave;
        const first = hero !== null && (hero.bossKills[k.def] ?? 0) === 0 && s?.bossKills.includes(k.def) !== true;
        const p = ctx.payloads.bossKilled;
        p.e = k.e;
        p.def = k.def;
        p.x = k.x;
        p.first = first;
        p.won = !heroDied;
        ctx.bossFell.def = k.def;
        ctx.bossFell.at = world.tickCount;
        ctx.bossFell.won = !heroDied;
        const name = def === undefined ? k.def : contentText(c, 'bosses', k.def, 'name', def.name);
        if (heroDied || s === undefined) {
          api.ui.notice(t(c, 'boss.fell_together', { name }));
          api.events.emit('core:boss_killed', p);
          continue;
        }
        s.bossKills.push(k.def);
        dropTable(c, BOSS_LOOT, k.x);
        if (def !== undefined) {
          dropTable(c, def.loot, k.x);
          if (first && def.firstKill !== undefined) dropTable(c, def.firstKill, k.x);
        }
        dropTable(c, MARK_LOOT.boss, k.x, ctx.marksRng);
        for (let d = 0; d < ctx.doors.length; d++) {
          const door = ctx.doors[d]!;
          play(door.anim, door.model, 'open', HOLD_OPEN);
        }
        api.events.emit('core:boss_killed', p);
      }
      fallenCount = 0;
    },
  };
}
