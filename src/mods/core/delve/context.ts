/**
 * What the delve's systems and screens share for one simulation: core's settings, the component stores and queries,
 * the sprite scene with its backdrop, the hero being played, and the requests to hold the simulation. Created once by
 * core's entry and found again from any `Core` of the same simulation (`delveContext`).
 *
 * Speed: the simulation runs at the chosen game speed (`speeds[speedIndex]` of core's settings) only while a delve is
 * being walked and nothing holds it; otherwise at 0. A hold is a `core:pause` (sent by every screen that opens over the
 * delve: the fork, the pause screen, core's install dialog and the Bestiary) until its `core:resume`.
 */

import { createRng, type ComponentStore, type Query, type Rng, type SpriteInstance, type SpriteScene, type World } from '@openascii/sdk';
import type { CoreConfig } from '../config';
import type { Core } from '../core';
import type { HeroSave } from '../game/hero';
import { DungeonBackdrop } from './backdrop';
import { DELVE, POS, UNIT, type DelveState, type Pos, type Unit } from './components';

/** The scene's pool: the hero, a room's props and the next room's, with room for later creatures. */
const SCENE_SIZE = Object.freeze({ instances: 48, particles: 256 });

/** Event payloads, reused: listeners must copy what they keep. */
export interface DelvePayloads {
  start: { slot: number; dungeon: string; depth: number; seed: number };
  room: { index: number; kind: string };
  fork: { doors: string[] };
  door: { door: number };
  floor: { depth: number };
}

export interface DelveContext {
  readonly config: () => CoreConfig;
  readonly pos: ComponentStore<Pos>;
  readonly units: ComponentStore<Unit>;
  readonly delves: ComponentStore<DelveState>;
  readonly delveQuery: Query;
  /** Every unit (`core:unit` with `core:pos`). */
  readonly unitQuery: Query;
  readonly scene: SpriteScene;
  readonly backdrop: DungeonBackdrop;
  /** Cosmetic randomness (screen shake, particles): forked from the delve's seed, never the simulation's Rng. */
  fx: Rng;
  /** The hero's entity, 0 when there is none. */
  hero: number;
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
    scene: c.api.sprites.scene(SCENE_SIZE),
    backdrop: new DungeonBackdrop(),
    fx: createRng(0),
    hero: 0,
    heroSave: null,
    holds: 0,
    speedIndex: 0,
    props: [],
    previousProps: [],
    doors: [],
    doorXs: [],
    choiceOpen: false,
    choiceCursor: 0,
    payloads: {
      start: { slot: 0, dungeon: '', depth: 0, seed: 0 },
      room: { index: 0, kind: '' },
      fork: { doors: [] },
      door: { door: 0 },
      floor: { depth: 0 },
    },
  };
  ctx.scene.backdrop = ctx.backdrop;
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

/** The chosen game speed, kept within the speeds the settings list now. */
export function chosenSpeed(ctx: DelveContext): number {
  const speeds = ctx.config().speeds;
  if (ctx.speedIndex >= speeds.length) ctx.speedIndex = 0;
  return speeds[ctx.speedIndex]!;
}

/** Sets the simulation's speed: the chosen speed while a delve is walked and nothing holds it, else 0. */
export function applySpeed(c: Core, ctx: DelveContext): void {
  const s = activeDelve(ctx);
  const running = s !== undefined && ctx.holds === 0 && s.phase !== 'fork' && s.phase !== 'stairs';
  c.api.time.setSpeed(running ? chosenSpeed(ctx) : 0);
}
