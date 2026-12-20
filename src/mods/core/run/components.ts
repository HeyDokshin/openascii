import type { EffectSpec, Id } from '@openascii/sdk';
import type { PickupKind } from './defs';
import type { PlannedSegment } from './segments';

/**
 * Core's component stores are public to other mods, by name:
 * `api.world.entities.component<T>('<name>')` (`hasComponent` tests for one). Names and shapes:
 *
 * - `pos`: {@link Pos}                 - `hero`: {@link Hero}            - `glyph`: {@link Glyph}
 * - `health`: {@link Health}           - `scrolls`: {@link Scrolls}      - `run`: {@link Run}
 * - `enemy`: {@link Enemy}             - `body`: {@link Body}            - `projectile`: {@link Projectile}
 * - `pickup`: {@link Pickup}           - `hazard`: {@link Hazard}        - `arsenal`: {@link Arsenal}
 * - `upgrades`: {@link Upgrades}       - `boss`: {@link Boss}
 *
 * Hosts read `run.paused` / `run.ended` to decide whether to tick the simulation.
 * A `behaviors` entry `(w, enemy) => void` reads and moves its enemy through `pos` and `enemy`.
 * Changing a shape is a mod-facing change: bump core's version.
 */

/** World position: x in cells (fractional while scrolling), lane index (0 = top). */
export interface Pos {
  x: number;
  lane: number;
}

export interface Hero {
  /** Ticks of the current dash left; 0 = not dashing. */
  dashLeft: number;
  dashCharges: number;
  /** Ticks until the next charge returns; 0 while charges are full. */
  dashCd: number;
  invulnerable: boolean;
  /** Ticks until a held up/down switches lane again. */
  laneCd: number;
}

export interface Glyph {
  /** Unicode code point. */
  ch: number;
  /** 0xRRGGBB. */
  fg: number;
}

export interface Health {
  hp: number;
}

/** Marker: moved left by the biome's scroll speed and destroyed once off screen. */
export type Scrolls = Record<string, never>;

/** A hostile thing in the field, built from an `enemies` entry. */
export interface Enemy {
  def: Id;
  /** Own leftward speed, cells/second (on top of the biome scroll). */
  speed: number;
  contactDamage: number;
  xp: number;
  coin: number;
  behavior: Id;
  /** Free for the behaviour (ticks until its next action). */
  timer: number;
}

/** Swept collision: `core:collide` tests the span from `lastX` (x at its previous pass) to the current x. */
export interface Body {
  lastX: number;
}

export interface Projectile {
  damage: number;
  /** Cells/second; positive = right. Projectiles do not scroll. */
  speed: number;
  /** Extra hits left. */
  pierce: number;
  /** Fired by an enemy: hits the hero instead of enemies. */
  hostile: boolean;
  /** Entities already hit, so a piercing projectile hits each one once. */
  hits: number[];
}

export interface Pickup {
  kind: PickupKind;
  amount: number;
}

export interface Hazard {
  damage: number;
  /** Already hurt the hero. */
  spent: boolean;
}

export interface WeaponSlot {
  id: Id;
  level: number;
  /** Ticks until it may fire again. */
  cd: number;
}

/** The hero's weapons. */
export interface Arsenal {
  slots: WeaponSlot[];
}

/** `core:on_event`: applies `effects` to the hero each time `event` fires, for the rest of the run. */
export interface Trigger {
  event: string;
  effects: EffectSpec[];
  /** Stat modifier source the effects apply under (the upgrade or synergy that added it). */
  source: string;
}

/** The hero's in-run upgrades. `ids[i]` is owned with `stacks[i]` stacks. */
export interface Upgrades {
  ids: Id[];
  stacks: number[];
  /** Synergies already applied. */
  synergies: Id[];
  triggers: Trigger[];
}

/**
 * A boss in the field (it also has `pos`, `health`, `enemy` and `body`; its art is drawn from its
 * `bosses` entry, so it has no `glyph`). `enemy.behavior` is its current phase's behaviour.
 */
export interface Boss {
  def: Id;
  maxHp: number;
  /** Index into the def's `phases`. */
  phase: number;
  /** Free for boss behaviours (`core:lane_volley`: shots fired in the current sweep). */
  sweep: number;
}

/** `travel`: segments spawn; `boss`: the boss fight (no scrolling); `cleared`: boss down, next biome soon. */
export type RunStage = 'travel' | 'boss' | 'cleared';

/** The current run; held by a single entity so it lives in the simulation. */
export interface Run {
  /** The `runs` entry played, or `core:none` for a one-biome run. */
  runDef: Id;
  /** Biomes in play order; `biome` = `biomes[biomeIndex]`. */
  biomes: Id[];
  biomeIndex: number;
  biome: Id;
  classId: Id;
  seed: number;
  /** The character slot the run was started for (its reward goes there), or -1 for none. */
  slot: number;
  /** Cells scrolled since the run started. */
  distance: number;
  /** Cells scrolled since the current biome started; its boss comes at the biome's `length`. */
  biomeDistance: number;
  stage: RunStage;
  /** Multiplies the biome's scroll speed (0 during a boss fight). */
  scrollScale: number;
  /** The boss entity while it lives, else 0. */
  boss: number;
  /** Ticks left in the `cleared` stage. */
  transitionLeft: number;
  hero: number;
  level: number;
  /** XP toward the next level. */
  xp: number;
  coins: number;
  kills: number;
  /** Set once `core:run_ended` fired; gameplay systems then stop. */
  ended: boolean;
  /** Pause depth (`core:pause` +1, `core:resume` −1); gameplay systems stop while > 0, drawing continues. */
  paused: number;
  /** Level-ups whose upgrade has not been picked yet. */
  pendingLevelUps: number;
  /** Set by core's screens in their enter / cleared in exit. */
  levelUpOpen: boolean;
  pauseOpen: boolean;
  summaryOpen: boolean;
  /** Planned segments, in world x (distance) order. */
  plan: PlannedSegment[];
  /** Next plan entry / spawn within it that `core:spawn` has not created yet. */
  planIndex: number;
  spawnIndex: number;
}

export const makePos = (): Pos => ({ x: 0, lane: 0 });
export const resetPos = (p: Pos): void => {
  p.x = 0;
  p.lane = 0;
};

export const makeHero = (): Hero => ({ dashLeft: 0, dashCharges: 0, dashCd: 0, invulnerable: false, laneCd: 0 });
export const resetHero = (h: Hero): void => {
  h.dashLeft = 0;
  h.dashCharges = 0;
  h.dashCd = 0;
  h.invulnerable = false;
  h.laneCd = 0;
};

export const makeGlyph = (): Glyph => ({ ch: 32, fg: 0xffffff });
export const resetGlyph = (g: Glyph): void => {
  g.ch = 32;
  g.fg = 0xffffff;
};

export const makeHealth = (): Health => ({ hp: 0 });
export const resetHealth = (h: Health): void => {
  h.hp = 0;
};

export const makeScrolls = (): Scrolls => ({});
export const resetScrolls = (): void => {};

export const makeEnemy = (): Enemy => ({ def: 'core:none' as Id, speed: 0, contactDamage: 0, xp: 0, coin: 0, behavior: 'core:none' as Id, timer: 0 });
export const resetEnemy = (e: Enemy): void => {
  e.def = 'core:none' as Id;
  e.speed = 0;
  e.contactDamage = 0;
  e.xp = 0;
  e.coin = 0;
  e.behavior = 'core:none' as Id;
  e.timer = 0;
};

export const makeBody = (): Body => ({ lastX: 0 });
export const resetBody = (b: Body): void => {
  b.lastX = 0;
};

export const makeProjectile = (): Projectile => ({ damage: 0, speed: 0, pierce: 0, hostile: false, hits: [] });
export const resetProjectile = (p: Projectile): void => {
  p.damage = 0;
  p.speed = 0;
  p.pierce = 0;
  p.hostile = false;
  p.hits.length = 0;
};

export const makePickup = (): Pickup => ({ kind: 'xp', amount: 0 });
export const resetPickup = (p: Pickup): void => {
  p.kind = 'xp';
  p.amount = 0;
};

export const makeHazard = (): Hazard => ({ damage: 0, spent: false });
export const resetHazard = (h: Hazard): void => {
  h.damage = 0;
  h.spent = false;
};

export const makeArsenal = (): Arsenal => ({ slots: [] });
export const resetArsenal = (a: Arsenal): void => {
  a.slots.length = 0;
};

export const makeBoss = (): Boss => ({ def: 'core:none' as Id, maxHp: 0, phase: 0, sweep: 0 });
export const resetBoss = (b: Boss): void => {
  b.def = 'core:none' as Id;
  b.maxHp = 0;
  b.phase = 0;
  b.sweep = 0;
};

export const makeRun = (): Run => ({
  runDef: 'core:none' as Id,
  biomes: [],
  biomeIndex: 0,
  biome: 'core:none' as Id,
  classId: 'core:none' as Id,
  seed: 0,
  slot: -1,
  distance: 0,
  biomeDistance: 0,
  stage: 'travel',
  scrollScale: 1,
  boss: 0,
  transitionLeft: 0,
  hero: 0,
  level: 1,
  xp: 0,
  coins: 0,
  kills: 0,
  ended: false,
  paused: 0,
  pendingLevelUps: 0,
  levelUpOpen: false,
  pauseOpen: false,
  summaryOpen: false,
  plan: [],
  planIndex: 0,
  spawnIndex: 0,
});
export const resetRun = (r: Run): void => {
  r.runDef = 'core:none' as Id;
  r.biomes.length = 0;
  r.biomeIndex = 0;
  r.biome = 'core:none' as Id;
  r.classId = 'core:none' as Id;
  r.seed = 0;
  r.slot = -1;
  r.distance = 0;
  r.biomeDistance = 0;
  r.stage = 'travel';
  r.scrollScale = 1;
  r.boss = 0;
  r.transitionLeft = 0;
  r.hero = 0;
  r.level = 1;
  r.xp = 0;
  r.coins = 0;
  r.kills = 0;
  r.ended = false;
  r.paused = 0;
  r.pendingLevelUps = 0;
  r.levelUpOpen = false;
  r.pauseOpen = false;
  r.summaryOpen = false;
  r.plan.length = 0;
  r.planIndex = 0;
  r.spawnIndex = 0;
};

export const makeUpgrades = (): Upgrades => ({ ids: [], stacks: [], synergies: [], triggers: [] });
export const resetUpgrades = (u: Upgrades): void => {
  u.ids.length = 0;
  u.stacks.length = 0;
  u.synergies.length = 0;
  u.triggers.length = 0;
};
