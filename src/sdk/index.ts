/**
 * @openascii/sdk — the one public, versioned API every mod (the built-in `core` included)
 * is written against. Mods import only this module; they never import engine code.
 */

import { z } from 'zod';
import type { ComponentStore, EntityStore, Query } from '../engine/entities';
import type { GridBuffer } from '../engine/grid';
import { isTag, parseId, qualify, type Id, type Tag } from '../engine/ids';
import type { InputMap } from '../engine/input';
import { TICK_HZ } from '../engine/loop';
import { EffectSpecSchema, applyEffects, type EffectSpec } from '../engine/mods/data';
import type { LoadedMod } from '../engine/mods/loader';
import type { ModManifest } from '../engine/mods/manifest';
import { Registry } from '../engine/registry';
import { Rng } from '../engine/rng';
import { decode, encode, type Versioned } from '../engine/save/codec';
import type { AccountSave, SlotSave } from '../engine/save/schema';
import type { Simulation } from '../engine/sim';
import { StatBlock, StatDefSchema, type Modifier, type StatDef } from '../engine/stats';
import type { Screen, ScreenCtx, ScreenStack } from '../ui/screens';
import { box } from '../ui/widgets';

export const SDK_VERSION = '0.1.0';

/** `box(g, x, y, w, h, title?, fg?)`: a light-line frame for mod screens. */
export { z, EffectSpecSchema, applyEffects, TICK_HZ, box };
export type { EffectSpec };
export type {
  ComponentStore,
  EntityStore,
  GridBuffer,
  Id,
  InputMap,
  LoadedMod,
  ModManifest,
  Modifier,
  Query,
  Rng,
  Screen,
  ScreenCtx,
  SlotSave,
  StatBlock,
  Tag,
  Versioned,
};

/** A qualified content id (`namespace:name`), for mods' own registry and config schemas. */
export const IdSchema = z.custom<Id>((v) => typeof v === 'string' && parseId(v) !== null, 'must be a qualified id like "namespace:name"');

/** A qualified tag (`#namespace:name`). */
export const TagSchema = z.custom<Tag>((v) => typeof v === 'string' && isTag(v), 'must be a qualified tag like "#namespace:name"');

/** A reference to content: one id, or a tag naming a set of ids (resolve it with `registries.resolve`). */
export const RefSchema = z.custom<Id | Tag>(
  (v) => typeof v === 'string' && (parseId(v) !== null || isTag(v)),
  'must be a qualified id ("namespace:name") or tag ("#namespace:name")',
);

/** A seeded Rng independent of the simulation's own stream (e.g. one per run, from the run's seed). */
export function createRng(seed: number): Rng {
  return new Rng(seed);
}

/** Read-only registry access for systems and effect handlers. Unknown kinds read as empty. */
export interface RegistryView {
  get<T>(kind: string, id: Id): T | undefined;
  resolve(kind: string, ref: Id | Tag): readonly Id[];
  /** Every id of `kind`, in registration order. */
  ids(kind: string): readonly Id[];
}

/** Systems may emit; subscribing goes through `api.events.on` so listeners stay owned by their mod. */
export interface WorldEvents {
  emit(type: string, payload?: unknown): void;
}

/** One shared object per simulation, passed to every system tick and effect handler. */
export interface World {
  readonly entities: EntityStore;
  readonly events: WorldEvents;
  readonly grid: GridBuffer;
  readonly tickCount: number;
  readonly input: InputMap;
  readonly rng: Rng;
  readonly registries: RegistryView;
  /** The entity's StatBlock, created on first use against the `stats` registry; dropped when the entity is destroyed. */
  stats(e: number): StatBlock;
}

export type EffectHandler = (w: World, target: number, params: unknown, stacks: number) => void;

export interface ModApi {
  readonly modId: string;
  readonly sdkVersion: string;
  /** The shared World, available during the mod's entry (e.g. for `world.entities.defineComponent`). */
  readonly world: World;
  registries: {
    define<T>(kind: string, schema: z.ZodType<T>): void;
    add(kind: string, name: string, value: unknown): void;
    get<T>(kind: string, id: Id): T | undefined;
    resolve(kind: string, ref: Id | Tag): readonly Id[];
    tag(kind: string, tag: Tag, ids: Id[]): void;
  };
  events: { on(type: string, fn: (p: any) => void): void; emit(type: string, p?: unknown): void };
  systems: { add(name: string, order: number, tick: (w: World) => void): void };
  effects: {
    register(name: string, handler: EffectHandler): void;
    /** Runs data-declared effects on `target` against the shared World; `stacks` defaults to 1. */
    apply(target: number, specs: readonly EffectSpec[], stacks?: number): void;
  };
  ui: {
    screen(name: string, s: Omit<Screen, 'id'>): void;
    menuEntry(e: { label: string; screen: Id; order: number }): void;
    /**
     * Act on the app's screen stack (`host.stack`); each returns whether there was a stack.
     * Without one they do nothing (the first call logs a warning). `pop` never pops the last screen.
     */
    push(id: Id, params?: unknown): boolean;
    pop(): boolean;
    replace(id: Id, params?: unknown): boolean;
  };
  /** Getter reads current values; the schema is shown in Settings. */
  config: { define<T>(schema: z.ZodType<T>): () => T };
  save: { define<T>(def: Versioned<T>, initial: () => T): { get(): T; set(v: T): void } };
  /** The player's character slots (mod sections live in `save`). */
  account: {
    /** The live active slot object (changes to it are saved with the account), or null when none is active. */
    activeSlot(): SlotSave | null;
    /** Asks the host to write the account to storage: emits `host:save_requested` `{ by: modId }`. */
    requestSave(): void;
  };
  rng(label: string): Rng;
  log: { info(...a: unknown[]): void; warn(...a: unknown[]): void };
}

export type ModEntry = (api: ModApi) => void;

export interface MenuEntry {
  label: string;
  screen: Id;
  order: number;
  owner: string;
}

/** What the app shares with every mod's api besides the simulation. */
export interface ModHost {
  screens: Registry<Screen>;
  /** Kept sorted by order, then insertion. */
  menuEntries: MenuEntry[];
  input: InputMap;
  /** Config values live in `account.settings[modId]`; mod save sections in `account.modData[modId]`. */
  account: AccountSave;
  /** modId → config schema, for the Settings screen. */
  configSchemas: Map<string, z.ZodType<unknown>>;
  /** The app's screen stack, over `screens`; `api.ui.push/pop/replace` act on it. */
  stack?: ScreenStack;
  /** Default: console. */
  log?: (modId: string, level: 'info' | 'warn', args: unknown[]) => void;
}

const ScreenSchema = z.custom<Screen>(
  (v) =>
    typeof v === 'object' &&
    v !== null &&
    typeof (v as Screen).update === 'function' &&
    typeof (v as Screen).draw === 'function',
  'a screen needs update() and draw()',
);

const EffectHandlerSchema = z.custom<EffectHandler>((v) => typeof v === 'function', 'an effect handler must be a function');

export function createModHost(account: AccountSave, input: InputMap): ModHost {
  return { screens: new Registry<Screen>('screens', ScreenSchema), menuEntries: [], input, account, configSchemas: new Map() };
}

/** Defines the registries the SDK itself relies on (`stats`, `effects`) if absent. Idempotent. */
export function ensureSdkRegistries(sim: Simulation): void {
  if (!sim.registries.has('stats')) sim.registries.define('stats', StatDefSchema);
  if (!sim.registries.has('effects')) sim.registries.define('effects', EffectHandlerSchema);
}

const EMPTY: readonly Id[] = Object.freeze([]);
const worlds = new WeakMap<Simulation, World>();

function worldFor(sim: Simulation, host: ModHost): World {
  const existing = worlds.get(sim);
  if (existing) return existing;
  ensureSdkRegistries(sim);
  const statDefs = sim.registries.get<StatDef>('stats');
  const blocks = new Map<number, StatBlock>();
  sim.entities.onDestroy((e) => blocks.delete(e));
  const world: World = {
    entities: sim.entities,
    events: { emit: (type, payload) => sim.events.emit(type, payload) },
    grid: sim.grid,
    get tickCount() {
      return sim.tickCount;
    },
    input: host.input,
    rng: sim.rng,
    registries: {
      get: <T>(kind: string, id: Id) => (sim.registries.has(kind) ? sim.registries.get<T>(kind).get(id) : undefined),
      resolve: (kind, ref) => (sim.registries.has(kind) ? sim.registries.get(kind).resolve(ref) : EMPTY),
      ids: (kind) => (sim.registries.has(kind) ? sim.registries.get(kind).ids() : EMPTY),
    },
    stats(e) {
      let b = blocks.get(e);
      if (b === undefined) {
        if (!sim.entities.alive(e)) throw new Error(`stats: entity ${e} is not alive`);
        b = new StatBlock(statDefs);
        blocks.set(e, b);
      }
      return b;
    },
  };
  worlds.set(sim, world);
  return world;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * The api handed to one mod. Unqualified names are qualified with `modId`; names in
 * another namespace are refused. Everything registered is owned by `modId`, so the
 * loader can remove it (`sim.removeOwner`, `Registries.removeSource`).
 */
export function createModApi(sim: Simulation, host: ModHost, modId: string): ModApi {
  if (!/^[a-z0-9_]+$/.test(modId)) throw new Error(`invalid mod id "${modId}"`);
  ensureSdkRegistries(sim);

  const own = (name: string): Id => {
    const id = qualify(modId, name);
    const parsed = parseId(id);
    if (!parsed) throw new Error(`mod "${modId}": invalid name "${name}"`);
    if (parsed.ns !== modId) throw new Error(`mod "${modId}" cannot register "${name}" outside its own namespace`);
    return id;
  };
  const emit = (level: 'info' | 'warn', args: unknown[]): void => {
    if (host.log) host.log(modId, level, args);
    else if (level === 'warn') console.warn(`[${modId}]`, ...args);
    else console.info(`[${modId}]`, ...args);
  };

  const systemIds = new Set<Id>();
  const world = worldFor(sim, host);
  let configDefined = false;
  let saveDefined = false;
  let warnedNoStack = false;
  const stack = (): ScreenStack | undefined => {
    if (host.stack === undefined && !warnedNoStack) {
      warnedNoStack = true;
      emit('warn', ['no screen stack is attached; screen changes are ignored']);
    }
    return host.stack;
  };

  return {
    modId,
    sdkVersion: SDK_VERSION,
    world,
    registries: {
      define(kind, schema) {
        if (kind.includes(':')) own(kind);
        sim.registries.define(kind, schema);
      },
      add(kind, name, value) {
        sim.registries.get(kind).add(own(name), value, modId);
      },
      get: <T>(kind: string, id: Id) => (sim.registries.has(kind) ? sim.registries.get<T>(kind).get(id) : undefined),
      resolve: (kind, ref) => (sim.registries.has(kind) ? sim.registries.get(kind).resolve(ref) : EMPTY),
      tag(kind, tag, ids) {
        sim.registries.get(kind).tag(tag, ids);
      },
    },
    events: {
      on(type, fn) {
        sim.events.on(type, fn, modId);
      },
      emit(type, p) {
        sim.events.emit(type, p);
      },
    },
    systems: {
      add(name, order, tick) {
        const id = own(name);
        if (systemIds.has(id)) throw new Error(`system "${id}" already added`);
        systemIds.add(id);
        sim.addSystem({ id, order, owner: modId, tick: () => tick(world) });
      },
    },
    effects: {
      register(name, handler) {
        sim.registries.get<EffectHandler>('effects').add(own(name), handler, modId);
      },
      apply(target, specs, stacks = 1) {
        applyEffects(world, target, specs, stacks, sim.registries.get<EffectHandler>('effects'));
      },
    },
    ui: {
      screen(name, s) {
        const screen = s as Screen;
        screen.id = own(name);
        host.screens.add(screen.id, screen, modId);
      },
      menuEntry(e) {
        const list = host.menuEntries;
        let i = list.length;
        while (i > 0 && list[i - 1]!.order > e.order) i--;
        list.splice(i, 0, { label: e.label, screen: e.screen, order: e.order, owner: modId });
      },
      push(id, params) {
        const st = stack();
        st?.push(id, params);
        return st !== undefined;
      },
      pop() {
        const st = stack();
        st?.pop();
        return st !== undefined;
      },
      replace(id, params) {
        const st = stack();
        st?.replace(id, params);
        return st !== undefined;
      },
    },
    config: {
      define<T>(schema: z.ZodType<T>) {
        if (configDefined) throw new Error(`mod "${modId}" already defined its config schema`);
        const read = (raw: unknown): T => {
          const r = schema.safeParse(raw ?? {});
          if (r.success) return r.data;
          emit('warn', [`stored settings are invalid, using defaults: ${r.error.message}`]);
          return schema.parse({});
        };
        let raw = host.account.settings[modId];
        let current = read(raw);
        configDefined = true;
        host.configSchemas.set(modId, schema);
        return () => {
          const now = host.account.settings[modId];
          if (now !== raw) {
            raw = now;
            current = read(now);
          }
          return current;
        };
      },
    },
    save: {
      define<T>(def: Versioned<T>, initial: () => T) {
        if (saveDefined) throw new Error(`mod "${modId}" already defined its save section`);
        saveDefined = true;
        const stored = host.account.modData[modId];
        let value: T;
        if (stored === undefined) value = initial();
        else {
          try {
            value = decode(def, stored);
          } catch (err) {
            emit('warn', [`save section could not be read (${message(err)}); it is kept unchanged until this mod saves`]);
            value = initial();
          }
        }
        return {
          get: () => value,
          set(v: T) {
            value = v;
            host.account.modData[modId] = encode(def, v);
          },
        };
      },
    },
    account: {
      activeSlot() {
        const i = host.account.activeSlot;
        return i === null ? null : (host.account.slots[i] ?? null);
      },
      requestSave() {
        sim.events.emit('host:save_requested', { by: modId });
      },
    },
    rng: (label) => sim.rng.fork(`${modId}:${label}`),
    log: {
      info: (...a) => emit('info', a),
      warn: (...a) => emit('warn', a),
    },
  };
}
