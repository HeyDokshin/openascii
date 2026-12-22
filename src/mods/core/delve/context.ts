/**
 * What the delve's systems and screens share for one simulation: core's settings, the component stores and queries,
 * the sprite scene with its backdrop, the hero being played, and the requests to hold the simulation. Created once by
 * core's entry and found again from any `Core` of the same simulation (`delveContext`).
 *
 * Speed: the simulation runs at the chosen game speed (`speeds[speedIndex]` of core's settings) only while a delve is
 * being walked and nothing holds it, and no choice is pending (a fork, the stairs, a feature's offer); otherwise at 0. A hold is a `core:pause` (sent by every screen that opens over the
 * delve: the fork, the pause screen, core's install dialog and the Bestiary) until its `core:resume`.
 */

import { createRng, type ComponentStore, type EffectSpec, type Id, type Modifier, type Query, type Rng, type SpriteInstance, type SpriteScene, type World } from '@openascii/sdk';
import type { CoreConfig } from '../config';
import type { Core } from '../core';
import type { DelveEndReason, Found } from '../game/checkpoint';
import { ownsAll, usableSpeed, type Owned } from '../game/conveniences';
import type { ClassDef } from '../game/defs';
import { ELITE_LIMITS } from '../game/elites';
import type { HeroSave } from '../game/hero';
import type { ClassTree } from '../game/progression';
import { Arena } from './arena';
import { DungeonBackdrop } from './backdrop';
import { FloorLoot } from './drops';
import { BOSS, DELVE, ELITE, FIGHTER, POS, UNIT, type Boss, type DelveState, type Elite, type Fighter, type Pos, type Unit } from './components';

/** The scene's pool: the hero, two rooms' props, a room's enemies, their projectiles, hazards and falling dead. */
const SCENE_SIZE = Object.freeze({ instances: 96, particles: 384 });

/** Event payloads, reused: listeners must copy what they keep. */
export interface DelvePayloads {
  start: { slot: number; dungeon: string; depth: number; seed: number };
  room: { index: number; kind: string };
  fork: { doors: string[] };
  door: { door: number };
  floor: { depth: number };
  hit: { src: number; dst: number; amount: number; type: string; crit: boolean; blocked: boolean };
  /** `summoned`: a boss's summoned enemy or one a splitter left (it gives no xp and drops nothing); `boss`: a boss (`def` is a `bosses` id). */
  killed: { e: number; def: string; by: number; x: number; summoned: boolean; boss: boolean };
  heroDied: { by: number };
  feature: { feature: string; x: number };
  bossSpawned: { e: number; def: string };
  bossPhase: { e: number; def: string; index: number };
  /** `won`: the hero lived through the tick (its spoils drop and the kill is kept); `first`: this hero had not slain it before. */
  bossKilled: { e: number; def: string; x: number; first: boolean; won: boolean };
  /** The hero reached `level` (`levels` at once). */
  levelUp: { level: number; levels: number };
}

/** Blessings and curses the hero can carry at once (`features.ts`). */
export const BLESSING_SLOTS = 8;

/**
 * A blessing or curse on the hero (`features.ts`): the feature it came from, its stat changes (`mods[0..count)`,
 * held on the hero's stats under `source` while `active`), and the ticks it has left (-1: the rest of the delve).
 */
export interface Blessing {
  active: boolean;
  feature: Id;
  curse: boolean;
  ticks: number;
  readonly source: string;
  readonly mods: Modifier[];
  count: number;
}

/** What the player is offered at a feature: features to choose between, then "pass by" when `pass`. */
export interface FeatureOffer {
  options: Id[];
  pass: boolean;
}

/** How a delve ended (the payload of `core:delve_end`). */
export interface DelveEnd {
  reason: DelveEndReason;
  dungeon: Id;
  /** The depth reached, and the one the delve started from. */
  depth: number;
  startDepth: number;
  kept: Found;
  lost: Found;
  /** Foes slain, levels the hero gained, the bosses slain and kept (one id per kill), and the simulation ticks it took. */
  kills: number;
  levels: number;
  bosses: Id[];
  ticks: number;
}

export interface DelveContext {
  readonly config: () => CoreConfig;
  readonly pos: ComponentStore<Pos>;
  readonly units: ComponentStore<Unit>;
  readonly delves: ComponentStore<DelveState>;
  readonly fighters: ComponentStore<Fighter>;
  readonly elites: ComponentStore<Elite>;
  readonly bosses: ComponentStore<Boss>;
  /** Every boss in play (`core:boss`, `core:fighter`). */
  readonly bossQuery: Query;
  /** What a boss's fight draws (its tag's pick, its summons): forked from its room's seed, used by nothing else. */
  bossRng: Rng;
  /** The last boss slain, and the tick it fell (the HUD shows its fall for a while; cosmetic), or '' for none. */
  bossFell: { def: Id | ''; at: number; won: boolean };
  readonly delveQuery: Query;
  /** Every unit (`core:unit` with `core:pos`). */
  readonly unitQuery: Query;
  /** Every fighting unit (`core:fighter`, `core:unit`, `core:pos`). */
  readonly fighterQuery: Query;
  /** The fight's pools: enemies waiting to enter, projectiles, hazards, the falling dead. */
  readonly arena: Arena;
  /** The hero's class's own attack, and the attack it fights with: its weapon's when it wears one (`gear.ts`). */
  classAttack: ClassDef['attack'] | null;
  heroAttack: ClassDef['attack'] | null;
  /** The worn weapon's damage roll (each blow rolls within `[min, max]` of `type`), or null. */
  heroWeapon: { type: Id; min: number; max: number } | null;
  /** Effects the worn uniques and the tree put on whoever the hero's blow damages, or null. */
  heroOnHit: readonly EffectSpec[] | null;
  /** The hero's class, and its tree (`game/progression.ts`), for the delve in progress. */
  heroClass: ClassDef | null;
  tree: ClassTree | null;
  /** Effects the tree puts on whoever the hero's blow damages (`onHit`), and on the hero on every kill (`onKill`). */
  treeOnHit: readonly EffectSpec[];
  heroOnKill: readonly EffectSpec[];
  /** The models of the worn gear, pinned to the hero's sprite. */
  gear: SpriteInstance[];
  /** What lies on the floor of the room, and the Rng of drops (forked from the delve's seed, used by nothing else). */
  readonly loot: FloorLoot;
  lootRng: Rng;
  /** The Rng of Oath Mark rolls (`MARK_LOOT`): its own fork of the delve's seed, so marks never move another drop. */
  marksRng: Rng;
  /** The fight's rolls (block, crit): forked from the delve's seed, used by nothing else. */
  rolls: Rng;
  /** While the hero's death plays (`dying`): the ticks left of it, and the outcome already settled. */
  dyingTicks: number;
  deathEnd: DelveEnd | null;
  /** How the last delve ended, for the town's summary of it (taken, and cleared, by the hub when it is back on top). */
  lastEnd: DelveEnd | null;
  readonly scene: SpriteScene;
  readonly backdrop: DungeonBackdrop;
  /** Cosmetic randomness (screen shake, particles): forked from the delve's seed, never the simulation's Rng. */
  fx: Rng;
  /** The hero's entity, 0 when there is none. */
  hero: number;
  /** The hero's sworn companion's entity while it is in play (`companion.ts`), else 0. */
  companion: number;
  /**
   * A taunt (`core:taunt`, cast by the companion): while `ticks` runs and fighter `e` lives, a blow aimed at the hero
   * lands on `e` instead (`deal` in `attack.ts`). `e` 0 and `ticks` 0: none.
   */
  readonly guard: { e: number; ticks: number };
  /** The hero being played, as decoded from its slot at the start (written back at checkpoints and at the end). */
  heroSave: HeroSave | null;
  /** Open `core:pause` requests. */
  holds: number;
  /** Index into `config().speeds` of the speed chosen with the speed key (kept between delves). */
  speedIndex: number;
  /** The props (doors, stairs, torches) of the room the hero is in and of the one before it. */
  props: SpriteInstance[];
  previousProps: SpriteInstance[];
  /** The doors of the room the hero is in, in door order, and their world columns. */
  doors: SpriteInstance[];
  doorXs: number[];
  /** The prop of the room's feature (also in `props`), or null; what the player is offered there; the blessings pool. */
  featureProp: SpriteInstance | null;
  readonly offer: FeatureOffer;
  readonly blessings: readonly Blessing[];
  /** Whether the fork screen is open, and the option its cursor is on (the delve screen marks that door). */
  choiceOpen: boolean;
  choiceCursor: number;
  readonly payloads: DelvePayloads;
}

const contexts = new WeakMap<World, DelveContext>();

/** Creates the delve context of `c`'s simulation; `config` reads core's settings. */
export function createDelveContext(c: Core, config: () => CoreConfig): DelveContext {
  const world = c.api.world;
  const entities = world.entities;
  const ctx: DelveContext = {
    config,
    pos: entities.component<Pos>(POS),
    units: entities.component<Unit>(UNIT),
    delves: entities.component<DelveState>(DELVE),
    delveQuery: entities.defineQuery(DELVE),
    unitQuery: entities.defineQuery(UNIT, POS),
    fighters: entities.component<Fighter>(FIGHTER),
    elites: entities.component<Elite>(ELITE),
    bosses: entities.component<Boss>(BOSS),
    bossQuery: entities.defineQuery(BOSS, FIGHTER),
    bossRng: createRng(0),
    bossFell: { def: '', at: 0, won: false },
    fighterQuery: entities.defineQuery(FIGHTER, UNIT, POS),
    arena: new Arena(),
    classAttack: null,
    heroAttack: null,
    heroWeapon: null,
    heroOnHit: null,
    heroClass: null,
    tree: null,
    treeOnHit: [],
    heroOnKill: [],
    gear: [],
    loot: new FloorLoot(),
    lootRng: createRng(0),
    marksRng: createRng(0),
    rolls: createRng(0),
    dyingTicks: 0,
    deathEnd: null,
    lastEnd: null,
    scene: c.api.sprites.scene(SCENE_SIZE),
    backdrop: new DungeonBackdrop(),
    fx: createRng(0),
    hero: 0,
    companion: 0,
    guard: { e: 0, ticks: 0 },
    heroSave: null,
    holds: 0,
    speedIndex: 0,
    props: [],
    previousProps: [],
    doors: [],
    doorXs: [],
    featureProp: null,
    offer: { options: [], pass: false },
    blessings: Array.from({ length: BLESSING_SLOTS }, (_, i) => ({
      active: false,
      feature: '' as Id,
      curse: false,
      ticks: 0,
      source: `core:blessing_${i}`,
      mods: Array.from({ length: ELITE_LIMITS.maxStatMods }, () => ({ stat: '' as Id, op: 'flat' as const, value: 0, source: `core:blessing_${i}` })),
      count: 0,
    })),
    choiceOpen: false,
    choiceCursor: 0,
    payloads: {
      start: { slot: 0, dungeon: '', depth: 0, seed: 0 },
      room: { index: 0, kind: '' },
      fork: { doors: [] },
      door: { door: 0 },
      floor: { depth: 0 },
      hit: { src: 0, dst: 0, amount: 0, type: '', crit: false, blocked: false },
      killed: { e: 0, def: '', by: 0, x: 0, summoned: false, boss: false },
      heroDied: { by: 0 },
      feature: { feature: '', x: 0 },
      bossSpawned: { e: 0, def: '' },
      bossPhase: { e: 0, def: '', index: 0 },
      bossKilled: { e: 0, def: '', x: 0, first: false, won: false },
      levelUp: { level: 0, levels: 0 },
    },
  };
  ctx.scene.backdrop = ctx.backdrop;
  ctx.backdrop.overlay = ctx.loot;
  contexts.set(world, ctx);
  return ctx;
}

/** The delve context of `c`'s simulation (core's entry created it). */
export function delveContext(c: Core): DelveContext {
  const ctx = contexts.get(c.api.world);
  if (ctx === undefined) throw new Error('core: the delve context is not set up');
  return ctx;
}

/** The delve in progress (phase `ended` included until it is torn down), or undefined. */
export function currentDelve(ctx: DelveContext): DelveState | undefined {
  const e = ctx.delveQuery.ids[0];
  return e === undefined ? undefined : ctx.delves.get(e);
}

/** The delve being walked: in progress and not ended. */
export function activeDelve(ctx: DelveContext): DelveState | undefined {
  const s = currentDelve(ctx);
  return s !== undefined && s.phase !== 'ended' ? s : undefined;
}

/** With no hero being played there is nothing to hold a speed back from. */
const EVERYTHING: Readonly<Owned> = Object.freeze(ownsAll());

/** What the hero being played has bought. */
export const ownedBy = (ctx: DelveContext): Owned => ctx.heroSave?.conveniences ?? EVERYTHING;

/**
 * The index of the speed in play: the one chosen with the speed key, kept within the speeds the settings list now, or
 * the nearest the hero owns (the choice itself is kept for a hero that owns it).
 */
export function speedInPlay(ctx: DelveContext): number {
  const speeds = ctx.config().speeds;
  if (ctx.speedIndex >= speeds.length) ctx.speedIndex = 0;
  return usableSpeed(speeds, ctx.speedIndex, ownedBy(ctx));
}

/** The game speed in play. */
export const chosenSpeed = (ctx: DelveContext): number => ctx.config().speeds[speedInPlay(ctx)]!;

/** Phases in which the hero waits for the player's choice (the fork screen); the simulation is held. */
export const choosing = (s: DelveState): boolean => s.phase === 'fork' || s.phase === 'stairs' || s.phase === 'offer';

/** Sets the simulation's speed: the chosen speed while a delve is walked and nothing holds it, else 0. */
export function applySpeed(c: Core, ctx: DelveContext): void {
  const s = activeDelve(ctx);
  const running = s !== undefined && ctx.holds === 0 && !choosing(s);
  c.api.time.setSpeed(running ? chosenSpeed(ctx) : 0);
}

/**
 * The column the hero's side lines up behind: the left edge of the companion where it stands behind the hero (`gap`
 * columns from the hero's left edge), or the hero's own left edge when it has none in play. Allies line up behind it.
 */
export function rearEdge(ctx: DelveContext, hero: Pos): number {
  const cp = ctx.companion === 0 ? undefined : ctx.pos.get(ctx.companion);
  const left = hero.x - (hero.w >> 1);
  return cp === undefined ? left : left - ctx.config().companion.gap - cp.w;
}

/** Warns once per key for this simulation. */
const warned = new WeakMap<DelveContext, Set<string>>();
export function warnOnce(c: Core, ctx: DelveContext, key: string, message: string): void {
  let set = warned.get(ctx);
  if (set === undefined) warned.set(ctx, (set = new Set()));
  if (set.has(key)) return;
  set.add(key);
  c.api.log.warn(message);
}
