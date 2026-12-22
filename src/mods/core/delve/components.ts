/**
 * The delve's components: core's public contract with other mods (documented in `docs/modding.md`).
 *
 * - `core:pos` — where a unit stands along the corridor: `x` the world column of its anchor, `w` its width in columns.
 * - `core:unit` — a creature in the delve: `team` 0 the hero's side (the hero, its companion, its allies), 1 the monsters'; `sprite` its scene instance
 *   (null when it has none); `engaged` set while it stands and fights instead of walking.
 * - `core:fighter` — a unit that fights (see `Fighter`): life, its attack and where it is in it, and what an `ai`
 *   entry reads (`gapAhead`, `heroGap`, `queue`, `inLine`) and decides (`advance`, `strike`) each tick.
 * - `core:delve` — the delve in progress, on one entity while a delve runs (see `DelveState`).
 * - `core:skills` — the hero's mana, skill slots and potion during a delve (see `HeroSkills`).
 * - `core:elite` — on an elite enemy: its modifiers and what they give it besides its numbers (see `Elite`).
 * - `core:boss` — on a boss (also a `core:fighter`): where it is in its fight (see `Boss`, and `boss.ts`).
 */

import type { EffectSpec, Id, SpriteInstance, WorldEntities } from '@openascii/sdk';
import type { AutoProfile } from '../game/autoUse';
import type { SkillDef } from '../game/defs';
import { SKILL_SLOTS } from '../game/hero';
import type { EnemyAttack } from '../game/defs';
import { BOSS_LIMITS } from '../game/bosses';
import type { DelveCheckpoint, Found, ItemInstance } from '../game/hero';
import type { FloorPlan } from '../game/generate';

export const POS = 'core:pos';
export const UNIT = 'core:unit';
export const DELVE = 'core:delve';
export const FIGHTER = 'core:fighter';
export const SKILLS = 'core:skills';
export const ELITE = 'core:elite';
export const BOSS = 'core:boss';

export interface Pos {
  x: number;
  w: number;
}

export interface Unit {
  team: 0 | 1;
  sprite: SpriteInstance | null;
  engaged: boolean;
}

/** How a fighter attacks: up close, by loosing a projectile, or by placing a telegraphed hazard. */
export type FighterRole = 'melee' | 'ranged' | 'caster';

/**
 * A unit that fights. Times are in ticks, distances in columns, speeds in columns per tick. Its attack runs on the
 * simulation's clock: `startAttack` sets `windup` to the attack's wind-up, it counts down one per tick and the blow
 * lands (or the projectile or hazard is loosed) on the tick it reaches 0; `cooldown` counts down to the next start.
 * Attack speed and chill change only the pace of attacks: `cooldown` is `interval` divided by attack speed and
 * lengthened by chill, never shorter than the wind-up. The wind-up itself is the attack's own (`windupTicks`) whatever
 * the attack speed or chill, so the blow always lands as its animation shows it.
 *
 * Each tick, before the `ai` runs, combat writes what it sees: `gapAhead` (columns to the unit in front, the hero
 * included), `heroGap` (columns to the hero), `queue` (place in the line toward the hero, 0 nearest), `standOff` (the
 * gap at which it has closed up: its `range` when nothing stands between it and the hero, else `queueGap`) and
 * `inLine` (it and everyone ahead of it have closed up to the hero). The `ai` then sets `advance` (walk toward the hero) and
 * `strike` (attack when allowed). Combat enforces the rules whatever the ai says: units never overlap, only the first
 * `meleeSlots` of the line strike up close, ranged attacks need the hero within `range`.
 */
export interface Fighter {
  /** The `enemies` entry (the `companions` entry for the hero's companion); '' for the hero. */
  def: Id;
  /** The `ai` entry it runs; '' for the hero and its companion. */
  ai: Id;
  role: FighterRole;
  life: number;
  maxLife: number;
  /** The enemy's attack data (null for the hero, whose attack is its class's). */
  attack: EnemyAttack | null;
  /** Damage of a blow after depth (enemies; the hero's comes from its stats). */
  damage: number;
  /** Columns from which it attacks (melee: the gap to its target). */
  range: number;
  /** Ticks from one attack to the next at attack speed 1 and unchilled; ticks of the wind-up, at any attack speed or chill. */
  interval: number;
  windupTicks: number;
  speed: number;
  /** Experience its death gives. */
  xp: number;
  /** The emitter its hits raise. */
  hitEmitter: Id;
  /** Ticks until it may start an attack. */
  cooldown: number;
  /** Ticks until the blow of the attack in progress lands; -1 when not attacking. */
  windup: number;
  /** Who the attack in progress is aimed at. */
  target: number;
  /** Who hurt it last (reported when it dies). */
  lastHitBy: number;
  /** It has noticed the hero and comes at it. */
  aggro: boolean;
  /** Written by combat before the ai runs. */
  gapAhead: number;
  heroGap: number;
  queue: number;
  standOff: number;
  inLine: boolean;
  /** Written by the ai. */
  advance: boolean;
  strike: boolean;
  /** Poison: damage per second and ticks left. */
  poisonDps: number;
  poisonTicks: number;
  /** Chill: share (0..1) taken off its speed and attack pace, and ticks left. */
  chill: number;
  chillTicks: number;
  /** Shield: damage it absorbs before life, and ticks left. */
  shield: number;
  shieldTicks: number;
  /** Stun: ticks left of standing helpless (no step, no attack, no skill). */
  stunTicks: number;
  /** The boss it falls with: the one that summoned it, or its parent (0: none). */
  summoner: number;
  /** It did not come with the room: a boss's summoned enemy or what a splitter left. It gives no xp and drops nothing. */
  summoned: boolean;
  /** It lies in wait (`core:lurker`): unseen, out of the line, in nobody's way and never struck, but a monster of the room. */
  hidden: boolean;
  /** Its death leaves smaller ones (`core:splitter`; not those it left). */
  canSplit: boolean;
  /** The step its behaviour is in (0: none), and that step's ticks (`behaviours.ts`). */
  mode: number;
  modeTicks: number;
  /** Columns per tick it moves at instead of its `speed` while it rushes (`core:charger`); 0: it does not. */
  rush: number;
  /** What the damage of its next blow is multiplied by; 1 once that has landed. */
  firstBlow: number;
}

/**
 * An elite enemy's modifiers (`enemy_modifiers` ids, `mods[0..count)`) and what they give it besides the numbers
 * already in its `core:fighter` (life, damage, speed, ward) and its stats.
 */
export interface Elite {
  mods: Id[];
  count: number;
  /** Share of the damage its blows deal that it regains as life. */
  leech: number;
  /** Effects its blows put on whom they damage: its attack's own and its modifiers', or null for none. */
  cast: readonly EffectSpec[] | null;
  /** Its aura's sprite (pinned at its feet), or null. */
  aura: SpriteInstance | null;
}

/**
 * A boss's fight (`bosses` entry `def`, see `boss.ts`). It waits unseen (`awake` false) until the hero comes near,
 * then enters and stands for `intro` ticks; then it fights in phase `phase` of its data. `move` is the index of the
 * move of the phase winding up (the phase's `summon` counts as the move after its `moves`; -1: none), landing when
 * `moveTicks` runs out; `timers[i]` counts the ticks until move `i` may start again.
 */
export interface Boss {
  def: Id;
  awake: boolean;
  intro: number;
  phase: number;
  move: number;
  moveTicks: number;
  readonly timers: number[];
}

/** Why a key was refused (the HUD blinks it): '' none yet. */
export type Refusal = '' | 'empty' | 'cooldown' | 'mana' | 'busy' | 'stunned' | 'full';

/** One of the hero's skill slots in a delve. */
export interface SkillSlot {
  /** The skill slotted (from the hero's save), loaded or not; null when the slot is empty. */
  id: Id | null;
  /** Its entry as loaded, or null (not loaded: the key does nothing); the effects at the hero's rank. */
  def: SkillDef | null;
  effects: readonly EffectSpec[];
  /** Every effect of it is a heal: it is not cast at full life. */
  healOnly: boolean;
  /**
   * When it may use itself (`game/autoUse.ts`), from its effects whose handlers are loaded; null when it has none (no
   * skill, or only unknown effects): such a slot never uses itself.
   */
  profile: AutoProfile | null;
  /** Ticks its support effect still holds (its profile's `holdTicks` from when it last landed). */
  hold: number;
  /** Ticks until it may be cast again, and the whole cooldown last started (for the HUD). */
  cooldown: number;
  cooldownTotal: number;
  /** The tick its key was last refused, and why. */
  refusedAt: number;
  refusal: Refusal;
}

/**
 * The hero's part in a fight, on the hero during a delve. `mana` is its current mana (its `core:mana` stat is the
 * most); `casting` the slot whose skill winds up (-1: none), landing when `windup` runs out like an attack's.
 */
export interface HeroSkills {
  mana: number;
  slots: SkillSlot[];
  casting: number;
  windup: number;
  /** Potion charges left in this delve, ticks until the next may be drunk, and the last refusal. */
  potions: number;
  potionCooldown: number;
  potionRefusedAt: number;
  potionRefusal: Refusal;
}

/**
 * - `walk`: the hero walks on (and stops when a monster is within the engage range).
 * - `fight`: the room's monsters are not all dead yet; the hero does not leave the room.
 * - `fork`: the hero waits at the room's doors for the player's choice (the simulation is held).
 * - `stairs`: the hero waits at the stairs: descend or return to the hub (held too).
 * - `offer`: the hero stands at the room's feature and the player chooses what to do with it (held too).
 * - `use`: the hero stands at the room's feature while it acts (`useTicks`); the fight's clock runs.
 * - `dying`: the hero fell; its death plays, nothing else happens. The outcome (`died`) is already settled and written.
 * - `ended`: the delve is over (`core:delve_end` was sent); the delve screen closes.
 */
export type DelvePhase = 'walk' | 'fight' | 'fork' | 'stairs' | 'offer' | 'use' | 'dying' | 'ended';

/** The room's feature: none (or scenery), still ahead of the hero, or done with (used or passed by). */
export type FeatureStep = 'none' | 'ahead' | 'done';

export interface DelveState {
  /** The character slot the hero belongs to. */
  slot: number;
  dungeon: Id;
  depth: number;
  /** The delve's seed: every floor is generated from it and the depth. */
  seed: number;
  floor: FloorPlan;
  /** Steps of this floor (rooms on any path through it) and the step the hero is on, from 1. */
  steps: number;
  step: number;
  /** Index of the room the hero is in (`floor.rooms`). */
  room: number;
  /** World columns the room spans: `[roomStart, roomEnd)`. */
  roomStart: number;
  roomEnd: number;
  /** Where the hero stops to wait for a choice (a fork or the stairs); Infinity when it walks through. */
  stopAt: number;
  /** The room the hero walks into next (-1: none chosen yet), through the door at world column `doorX`. */
  next: number;
  doorX: number;
  phase: DelvePhase;
  /**
   * The room's feature (`room_features`; '' none), where its prop stands (world column), whether the hero still has
   * it ahead (it then stops at `stopAt` before it, and the room's own stop waits in `roomStop`), and the ticks left
   * of its use.
   */
  feature: Id | '';
  featureX: number;
  featureStep: FeatureStep;
  roomStop: number;
  useTicks: number;
  /** Whether `core:room_cleared` was sent for this room (once per room: see `clearRoom` in `flow.ts`). */
  roomCleared: boolean;
  /** Everything found since the delve began (what of it is already in the hero: `checkpoint.banked`). */
  found: Found;
  /**
   * The items picked up since the delve began, in order (`found.items` counts them); they are in the hero (bag or
   * worn). The first `checkpoint.banked.items` are banked; a delve that ends `closed` takes the others back out.
   */
  foundItems: ItemInstance[];
  /** Bosses slain (won: the hero lived) since the last stairs room, banked into the hero there (`bankBossKills`). */
  bossKills: Id[];
  /** Stairs rooms reached during this delve. */
  stairsReached: number;
  /** For the summary (`DelveEnd`): the depth it started from, the tick and the hero's level then, foes slain, and the bosses banked (one id per kill). */
  startDepth: number;
  startTick: number;
  startLevel: number;
  kills: number;
  bossesBanked: Id[];
  /** The last checkpoint written (also in the hero's save), or null before the first stairs. */
  checkpoint: DelveCheckpoint | null;
}

const newPos = (): Pos => ({ x: 0, w: 0 });
const resetPos = (p: Pos): void => {
  p.x = 0;
  p.w = 0;
};
const newUnit = (): Unit => ({ team: 0, sprite: null, engaged: false });
const resetUnit = (u: Unit): void => {
  u.team = 0;
  u.sprite = null;
  u.engaged = false;
};
const newFighter = (): Fighter => ({
  def: '' as Id,
  ai: '' as Id,
  role: 'melee',
  life: 0,
  maxLife: 0,
  attack: null,
  damage: 0,
  range: 0,
  interval: 0,
  windupTicks: 0,
  speed: 0,
  xp: 0,
  hitEmitter: '' as Id,
  cooldown: 0,
  windup: -1,
  target: 0,
  lastHitBy: 0,
  aggro: false,
  gapAhead: 0,
  heroGap: 0,
  queue: 0,
  standOff: 0,
  inLine: false,
  advance: false,
  strike: false,
  poisonDps: 0,
  poisonTicks: 0,
  chill: 0,
  chillTicks: 0,
  shield: 0,
  shieldTicks: 0,
  stunTicks: 0,
  summoner: 0,
  summoned: false,
  hidden: false,
  canSplit: false,
  mode: 0,
  modeTicks: 0,
  rush: 0,
  firstBlow: 1,
});
/** A fresh fighter's values, copied over a reused one (no allocation). */
const FIGHTER_DEFAULTS: Readonly<Fighter> = Object.freeze(newFighter());
const resetFighter = (f: Fighter): void => {
  Object.assign(f, FIGHTER_DEFAULTS);
};
const newDelve = (): DelveState => ({
  slot: 0,
  dungeon: '' as Id,
  depth: 1,
  seed: 0,
  floor: { depth: 1, rooms: [], start: 0, problems: [] },
  steps: 0,
  step: 0,
  room: 0,
  roomStart: 0,
  roomEnd: 0,
  stopAt: Infinity,
  next: -1,
  doorX: 0,
  phase: 'walk',
  feature: '',
  featureX: 0,
  featureStep: 'none',
  roomStop: Infinity,
  useTicks: 0,
  roomCleared: false,
  found: { gold: 0, materials: {}, items: 0, xp: 0 },
  foundItems: [],
  bossKills: [],
  stairsReached: 0,
  checkpoint: null,
  startDepth: 1,
  startTick: 0,
  startLevel: 1,
  kills: 0,
  bossesBanked: [],
});
const resetDelve = (d: DelveState): void => {
  Object.assign(d, newDelve());
};

const resetSlot = (k: SkillSlot): void => {
  k.id = null;
  k.def = null;
  k.effects = NO_EFFECTS;
  k.healOnly = false;
  k.profile = null;
  k.hold = 0;
  k.cooldown = 0;
  k.cooldownTotal = 0;
  k.refusedAt = -Infinity;
  k.refusal = '';
};
const NO_EFFECTS: readonly EffectSpec[] = Object.freeze([]);
const newSkills = (): HeroSkills => {
  const slots: SkillSlot[] = [];
  for (let i = 0; i < SKILL_SLOTS; i++) {
    const k = {} as SkillSlot;
    resetSlot(k);
    slots.push(k);
  }
  return { mana: 0, slots, casting: -1, windup: -1, potions: 0, potionCooldown: 0, potionRefusedAt: -Infinity, potionRefusal: '' };
};
const resetSkills = (k: HeroSkills): void => {
  k.mana = 0;
  for (const s of k.slots) resetSlot(s);
  k.casting = -1;
  k.windup = -1;
  k.potions = 0;
  k.potionCooldown = 0;
  k.potionRefusedAt = -Infinity;
  k.potionRefusal = '';
};

const newElite = (): Elite => ({ mods: [], count: 0, leech: 0, cast: null, aura: null });
const resetElite = (k: Elite): void => {
  k.mods.length = 0;
  k.count = 0;
  k.leech = 0;
  k.cast = null;
  k.aura = null;
};

const newBoss = (): Boss => ({ def: '' as Id, awake: false, intro: 0, phase: 0, move: -1, moveTicks: 0, timers: Array<number>(BOSS_LIMITS.maxMoves + 1).fill(0) });
const resetBoss = (b: Boss): void => {
  b.def = '' as Id;
  b.awake = false;
  b.intro = 0;
  b.phase = 0;
  b.move = -1;
  b.moveTicks = 0;
  b.timers.fill(0);
};

/** Defines the seven components on the shared entity store (once per simulation). */
export function defineDelveComponents(entities: WorldEntities): void {
  entities.defineComponent(POS, newPos, resetPos);
  entities.defineComponent(UNIT, newUnit, resetUnit);
  entities.defineComponent(FIGHTER, newFighter, resetFighter);
  entities.defineComponent(DELVE, newDelve, resetDelve);
  entities.defineComponent(SKILLS, newSkills, resetSkills);
  entities.defineComponent(ELITE, newElite, resetElite);
  entities.defineComponent(BOSS, newBoss, resetBoss);
}
