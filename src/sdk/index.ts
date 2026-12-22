/**
 * @openascii/sdk — the one public, versioned API every mod (the built-in `core` included)
 * is written against. Mods import only this module; they never import engine code.
 */

import { z } from 'zod';
import type { ComponentStore, EntityStore, Query } from '../engine/entities';
import type { GridBuffer } from '../engine/grid';
import { isTag, parseId, qualify, type Id, type Tag } from '../engine/ids';
import { I18n, qualifyKey, type I18nVars } from '../engine/i18n';
import { DEFAULT_BINDINGS, type InputMap } from '../engine/input';
import { TICK_HZ } from '../engine/loop';
import { EffectSpecSchema, applyEffects, type EffectSpec } from '../engine/mods/data';
import type { LoadedMod } from '../engine/mods/loader';
import type { ModManifest } from '../engine/mods/manifest';
import { defineSpriteRegistries, spriteProblems, spriteProblemsOf, spriteRevision, updateSprite, SPRITE_KINDS } from '../engine/mods/sprites';
import { Registry, UNSAFE_KEYS } from '../engine/registry';
import { Rng } from '../engine/rng';
import { SaveError, decode, encode, type SaveErrorCode, type Versioned } from '../engine/save/codec';
import {
  MAX_NAME_LENGTH,
  SLOT_COUNT,
  createSlot,
  deleteSlot,
  exportSlot,
  importSlot,
  newAccount,
  reconcileAccount,
  setActiveSlot,
  writtenWithOf,
  type AccountSave,
  type SlotSave,
} from '../engine/save/schema';
import type { Simulation } from '../engine/sim';
import {
  BUILTIN_EFFECTS,
  DEFAULT_TWEENS,
  EMITTER_LIMITS,
  EmitterDefSchema,
  PaletteDefSchema,
  SPRITE_LIMITS,
  STANDARD_ACTIONS,
  SpriteScene,
  TWEEN_LIMITS,
  TWEEN_SLOT,
  TweenPresetSchema,
  addEffect,
  attach,
  currentFrame,
  detach,
  fallbackModel,
  parseSprite,
  play,
  queue,
  recolorParam,
  removeEffect,
  resolvePalette,
  startTween,
  tween,
  type AnimState,
  type Backdrop,
  type Cell,
  type ClipRect,
  type EmitterDef,
  type PaletteDef,
  type SpriteAction,
  type SpriteEffectDef,
  type SpriteFrame,
  type SpriteInstance,
  type SpriteModel,
  type SpriteProblem,
  type TweenPreset,
} from '../engine/sprites/index';
import { StatBlock, StatDefSchema, type Modifier, type StatDef } from '../engine/stats';
import type { Screen, ScreenCtx, ScreenStack } from '../ui/screens';
import { box } from '../ui/widgets';

export const SDK_VERSION = '0.1.2';

/** `box(g, x, y, w, h, title?, fg?)`: a light-line frame for mod screens. */
export { z, EffectSpecSchema, applyEffects, TICK_HZ, box, SLOT_COUNT, MAX_NAME_LENGTH };
/**
 * Versioned persisted values: `encode(def, value)` gives `{ v, data }`; `decode(def, stored)` migrates and validates it,
 * throwing a `SaveError` (codes `malformed`, `future`, `gap`, `schema`) when it cannot be read. For data a mod keeps
 * outside its `save` section, e.g. core's hero in `SlotSave.hero`.
 */
export { encode, decode, SaveError };
export type { SaveErrorCode };
export type { EffectSpec };
/** The sprite engine: animation, attachments, effects and tweens on scene instances (see `api.sprites`). */
export {
  play,
  queue,
  attach,
  detach,
  addEffect,
  removeEffect,
  tween,
  startTween,
  currentFrame,
  recolorParam,
  fallbackModel,
  BUILTIN_EFFECTS,
  DEFAULT_TWEENS,
  STANDARD_ACTIONS,
  SPRITE_LIMITS,
  TWEEN_SLOT,
  TWEEN_LIMITS,
  EMITTER_LIMITS,
  PaletteDefSchema,
  EmitterDefSchema,
  TweenPresetSchema,
};
export type {
  AnimState,
  Backdrop,
  Cell,
  ClipRect,
  EmitterDef,
  PaletteDef,
  SpriteAction,
  SpriteEffectDef,
  SpriteFrame,
  SpriteInstance,
  SpriteModel,
  SpriteProblem,
  SpriteScene,
  TweenPreset,
};
export type {
  ComponentStore,
  GridBuffer,
  I18n,
  I18nVars,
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

/** The language the game starts in when none is chosen. */
export const DEFAULT_LANGUAGE = 'en';

/**
 * App-level display preferences, stored versioned (`DisplaySettingsDef`, `{ v, data }`) under
 * `account.settings.$display` and edited through `api.settings.get/set('$display', …)`.
 * The app reads them at boot (a backend change applies on reload); `language` (a locale of the
 * loaded mods' `lang/<locale>.json`) applies as soon as it is set.
 */
export const DisplaySettingsSchema = z.object({
  backend: z.enum(['auto', 'webgpu', 'webgl2']).default('auto'),
  reducedMotion: z.boolean().default(false),
  language: z.string().min(1).default(DEFAULT_LANGUAGE),
});
export type DisplaySettings = z.infer<typeof DisplaySettingsSchema>;

/** Persisted shape of `account.settings.$display`. v1 had no `language`. Frozen: every mod shares it through the SDK. */
export const DisplaySettingsDef: Versioned<DisplaySettings> = Object.freeze({
  version: 2,
  schema: DisplaySettingsSchema,
  migrate: Object.freeze({ 1: (o: object) => ({ ...o, language: DEFAULT_LANGUAGE }) }),
});

/** `account.settings` key of the display preferences. */
export const DISPLAY_SETTINGS = '$display';
/** `account.settings` key of the saved key bindings (action → key codes). */
export const INPUT_SETTINGS = '$input';

/** An action's key codes: at least one, so no action can be left without a key. */
const CodesSchema = z.array(z.string().min(1)).min(1);

/** Persisted shape of `account.settings.$input`: action → key codes. Frozen, like `DisplaySettingsDef`. */
export const InputSettingsDef: Versioned<Record<string, string[]>> = Object.freeze({
  version: 1,
  schema: z.record(z.string(), CodesSchema),
  migrate: Object.freeze({}),
});

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const isGroup = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `over` read over the stored settings `raw`: inside a group of settings, what `over` does not name stays. */
function overlay(raw: unknown, over: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(raw as object | undefined) };
  for (const [key, value] of Object.entries(over)) {
    const was = out[key];
    out[key] = isGroup(was) && isGroup(value) ? { ...was, ...value } : value;
  }
  return out;
}

function hostLog(host: ModHost, id: string, level: 'info' | 'warn', args: unknown[]): void {
  if (host.log) host.log(id, level, args);
  else if (level === 'warn') console.warn(`[${id}]`, ...args);
  else console.info(`[${id}]`, ...args);
}

/** Per account: the stored value of each app setting already warned about, so one bad value warns once. */
const warnedSettings = new WeakMap<AccountSave, Map<string, unknown>>();

/**
 * Decodes the app setting stored under `account.settings[key]` with `def`. Absent or unreadable: `undefined`
 * (an unreadable value warns once and is left as stored, until the player changes that setting).
 */
function readAppSetting<T>(host: ModHost, key: string, def: Versioned<T>): T | undefined {
  const raw = host.account.settings[key];
  if (raw === undefined) return undefined;
  try {
    return decode(def, raw);
  } catch (err) {
    let warned = warnedSettings.get(host.account);
    if (warned === undefined) warnedSettings.set(host.account, (warned = new Map()));
    if (!warned.has(key) || warned.get(key) !== raw) {
      warned.set(key, raw);
      hostLog(host, 'app', 'warn', [`stored ${key} settings cannot be read (${message(err)}); using defaults`]);
    }
    return undefined;
  }
}

/** The display preferences stored in `account`, or the defaults when there are none or they cannot be read. */
export function storedDisplaySettings(account: AccountSave): DisplaySettings {
  try {
    if (account.settings[DISPLAY_SETTINGS] !== undefined) return decode(DisplaySettingsDef, account.settings[DISPLAY_SETTINGS]);
  } catch {
    // Unreadable: the defaults apply (the Settings screen warns about it).
  }
  return DisplaySettingsSchema.parse({});
}

/** Applies the key bindings saved under `account.settings.$input` to `host.input` (known actions only). */
export function applySavedBindings(host: ModHost): void {
  const saved = readAppSetting(host, INPUT_SETTINGS, InputSettingsDef);
  if (saved === undefined) return;
  const known = host.input.bindings();
  for (const [action, codes] of Object.entries(saved)) if (action in known) host.input.rebind(action, codes);
}

/** A loaded mod as listed to other mods (`api.mods.loaded()`). */
export interface ModInfo {
  readonly id: string;
  readonly version: string;
  readonly name: string;
  readonly builtIn: boolean;
}

/** One mod as the Mods screen lists it (`ModManager.list`). */
export interface ModListing {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly builtIn: boolean;
  /** False when the player disabled it (built-in mods are always enabled). */
  readonly enabled: boolean;
  readonly hasScript: boolean;
  /**
   * `loaded`: running now. `failed`: refused or failed at load, or unloaded after its code threw.
   * `disabled`: turned off. `pending`: installed, updated or enabled since the game started (a reload loads it).
   */
  readonly status: 'loaded' | 'failed' | 'disabled' | 'pending';
  /** Why it failed, then problems in its data files. */
  readonly errors: readonly string[];
}

/** A registry entry patched by more than one mod: the later mods in load order win. */
export interface ModConflict {
  readonly kind: string;
  readonly id: Id;
  /** The mod that added it, then every mod that patched it, in load order. */
  readonly sources: readonly string[];
}

/** A dropped zip, read and summarised, waiting for the player to confirm (the `core:mod_install` screen's params). */
export interface ModInstallOffer {
  /** The zip's file name. */
  readonly file: string;
  readonly manifest: ModManifest;
  /** Content kind → number of entries it adds. */
  readonly adds: Readonly<Record<string, number>>;
  /** Other mods' entries it patches. */
  readonly patches: readonly Id[];
  /** It contains a script, which runs unsandboxed: installing it needs explicit trust. */
  readonly hasScript: boolean;
  /** Problems found against the content loaded now (unknown kinds, unknown patch targets, malformed entries). */
  readonly problems: readonly string[];
  /** Version of the installed mod with the same id that this replaces. */
  readonly replaces?: string;
  /** Why it cannot be installed at all (e.g. it reuses a built-in mod's id). */
  readonly refused?: string;
}

/**
 * Event a mod emits when code of another mod that it called failed (e.g. a mod running other mods' handlers
 * when one throws); the app unloads mod `mod` for the session, as for a throwing system. Payload: `ModFailedEvent`.
 */
export const MOD_FAILED_EVENT = 'host:mod_failed';

export interface ModFailedEvent {
  /** The failed mod's id. */
  readonly mod: string;
  /** Why, in the player's language (shown on the Mods screen). */
  readonly reason: string;
}

/** The screen the app opens with a `ModInstallOffer` when a zip is dropped on the game. */
export const MOD_INSTALL_SCREEN = 'core:mod_install' as Id;

/** The screen the app opens with a `SpritePreview` when a single `.sprite` file is dropped on the game. */
export const SPRITE_PREVIEW_SCREEN = 'core:bestiary' as Id;

/** A dropped `.sprite` file to show (`SPRITE_PREVIEW_SCREEN`'s params): it is only previewed, never installed or kept. */
export interface SpritePreview {
  readonly preview: { readonly file: string; readonly text: string };
}

/**
 * Bounds of the game speed (`api.time.setSpeed`): the app runs `speed` simulation ticks per 1/60 s step, so a speed
 * changes how fast the game plays, never what happens in it. 0 stops the simulation.
 */
export const SPEED_LIMITS = Object.freeze({ max: 4 });

/** Pool and particle sizes of `api.sprites.scene()` when not given. */
export const SPRITE_SCENE_DEFAULTS = Object.freeze({ instances: 64, particles: 256 });

/** The sprite engine as a mod sees it (`api.sprites`). */
export interface SpriteApi {
  /** Model `id` (`<mod>:<sprite file name>`); unknown: a `?` block, warned once per id. */
  model(id: Id): SpriteModel;
  /**
   * Colours by role index for `model`: its first palette; or, with `id`, its own palette of that name or a
   * `palettes` entry (`namespace:name`, colours by role name over the first palette). Unknown: the first palette,
   * warned once. The array is shared and cached: do not change it.
   */
  palette(model: SpriteModel, id?: Id | string): Uint32Array;
  /** A new scene (instance pool, particles, camera) stepping at the simulation's tick rate. */
  scene(opts?: { instances?: number; particles?: number; maxInstances?: number }): SpriteScene;
  /** Problems in every loaded sprite file (file = its path in its mod, line 1-based). */
  problems(): readonly SpriteProblem[];
  /** Problems of the file sprite `id` is drawn from now. */
  problemsOf(id: Id): readonly SpriteProblem[];
  /** Parses a `.sprite` text without registering it (e.g. a dropped file); `model` is null when it cannot be read. */
  preview(text: string, file: string): { model: SpriteModel | null; problems: SpriteProblem[] };
  /**
   * Re-reads this mod's sprite file `path` (`sprites/<name>.sprite`) from `text` and replaces its model (live
   * editing); instances already drawing the old model keep it. Returns the file's problems.
   */
  update(path: string, text: string): readonly SpriteProblem[];
  /** Changes whenever models are loaded, updated or removed (rebuild lists when it does). */
  revision(): number;
}

/**
 * Installed-mod management, provided by the app (`api.mods.manager()`). Changes are written to the account
 * and storage at once but apply on reload (`reload()`): the mods running now never change.
 */
export interface ModManager {
  /** Built-in mods first, then installed mods in the player's order. */
  list(): readonly ModListing[];
  /** Entries patched by more than one mod, among the content loaded now. */
  conflicts(): readonly ModConflict[];
  /** Enables or disables an installed mod; built-in mods cannot be disabled. Saves. */
  setEnabled(id: string, enabled: boolean): void;
  /** Moves an installed mod `delta` places in the player's order. Saves. */
  move(id: string, delta: number): void;
  /** Deletes an installed mod's zip from storage and forgets it. Saves. */
  remove(id: string): Promise<void>;
  /** Stores the offered zip (replacing a mod with the same id) and adds it to the order, enabled. Saves. */
  install(offer: ModInstallOffer): Promise<void>;
  /** Whether the mod set differs from the one the game started with. */
  changed(): boolean;
  /** Reloads the game once pending saves are written, applying the mod set. */
  reload(): void;
}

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
  /** The mod that added entry `id` of `kind` (e.g. to report which mod's behaviour failed); undefined if there is none. */
  sourceOf(kind: string, id: Id): string | undefined;
}

/**
 * The shared entity store as systems see it. Listening for destroyed entities goes through
 * `api.entities.onDestroy`, so the listener stays owned by its mod.
 */
export type WorldEntities = Pick<EntityStore, 'create' | 'destroy' | 'alive' | 'defineComponent' | 'component' | 'hasComponent' | 'defineQuery' | 'query'>;

/** Systems may emit; subscribing goes through `api.events.on` so listeners stay owned by their mod. */
export interface WorldEvents {
  emit(type: string, payload?: unknown): void;
}

/** One shared object per simulation, passed to every system tick and effect handler. */
export interface World {
  readonly entities: WorldEntities;
  readonly events: WorldEvents;
  readonly grid: GridBuffer;
  readonly tickCount: number;
  /** Systems read presses with `input.pressedTick` (seen by exactly one tick); `input.pressed` is the screens' per-frame channel. */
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
  /**
   * The game's zod (the SDK module's `z`). A script that cannot import the SDK builds the schemas of
   * `registries.define`, `config.define` and `save.define` with it, so the game (e.g. Settings) can read them.
   */
  readonly z: typeof z;
  /** Every runtime export of the SDK module (`api.sdk.IdSchema`, `api.sdk.box`, …), for scripts that cannot import it. */
  readonly sdk: SdkExports;
  /**
   * `key` in the player's language (else English) from the loaded mods' `lang/<locale>.json`, with `{name}`
   * placeholders filled from `vars`. A key is this mod's own (`menu.play` → its `lang` key `menu.play`), or
   * `ns:key` for mod `ns`'s. Missing everywhere: `key` itself. Text drawn every frame should be cached and
   * rebuilt only when `lang.revision()` changes.
   */
  t(key: string, vars?: I18nVars): string;
  lang: {
    /** The current language (a locale such as `en`); the player picks it in Settings (`$display.language`). */
    locale(): string;
    /** Every locale some loaded mod has strings for, `en` first (a new array). */
    locales(): readonly string[];
    /** Changes whenever the language or the loaded strings change. */
    revision(): number;
    /** Like `t`, but undefined when the key has no string (e.g. a translation of text kept in a data file). */
    find(key: string, vars?: I18nVars): string | undefined;
    /** `key` in `locale` only, without fallback or placeholders (e.g. a language's name for itself). */
    lookup(locale: string, key: string): string | undefined;
    /**
     * Protects this mod's keys starting with `prefix` (e.g. `install.`): other mods' `lang` files can no longer
     * change them, in any language (one this mod has no string for shows its English). For text a player must be
     * able to trust, such as a warning. `prefix` names this mod's own keys, so it cannot contain `:`.
     */
    protect(prefix: string): void;
  };
  /** The shared World, available during the mod's entry (e.g. for `world.entities.defineComponent`). */
  readonly world: World;
  entities: {
    /**
     * `fn` runs after an entity is destroyed (and for every entity a restore ends). Owned by this mod: removed
     * when the mod is unloaded; one that throws is removed and its mod fails. Returns an unsubscribe.
     */
    onDestroy(fn: (e: number) => void): () => void;
  };
  registries: {
    define<T>(kind: string, schema: z.ZodType<T>): void;
    add(kind: string, name: string, value: unknown): void;
    get<T>(kind: string, id: Id): T | undefined;
    resolve(kind: string, ref: Id | Tag): readonly Id[];
    tag(kind: string, tag: Tag, ids: Id[]): void;
  };
  events: { on(type: string, fn: (p: any) => void): void; emit(type: string, p?: unknown): void };
  systems: { add(name: string, order: number, tick: (w: World) => void): void };
  /**
   * How fast the simulation runs, shared by every mod (`host.speed`): the app runs `speed()` ticks per 1/60 s step,
   * reading it before each tick, so a system that stops it stops the rest of that frame. 0 (the default) runs no tick:
   * menus and the hub do not need the simulation. Speed never changes outcomes, only how fast they come.
   */
  time: {
    /** A whole number from 0 (stopped) to `SPEED_LIMITS.max`; throws for anything else. */
    setSpeed(n: number): void;
    speed(): number;
  };
  /** Sprite models, palettes and scenes (registries `sprites`, `palettes`, `emitters`, `sprite_effects`, `tweens`). */
  sprites: SpriteApi;
  effects: {
    register(name: string, handler: EffectHandler): void;
    /** Runs data-declared effects on `target` against the shared World; `stacks` defaults to 1. */
    apply(target: number, specs: readonly EffectSpec[], stacks?: number): void;
  };
  ui: {
    screen(name: string, s: Omit<Screen, 'id'>): void;
    /**
     * A main-menu entry opening `screen`; `enabled` (default: always) is asked each time the menu is shown, and so is
     * `label` when it is a function (e.g. `() => api.t('menu.play')`, so the entry follows the language).
     */
    menuEntry(e: { label: MenuLabel; screen: Id; order: number; enabled?: () => boolean }): void;
    /** Every mod's menu entries, sorted by order, then registration. */
    menuEntries(): readonly MenuEntry[];
    /** Shows a short non-blocking message to the player: emits `host:notice` `{ by: modId, text }`. */
    notice(text: string): void;
    /**
     * Act on the app's screen stack (`host.stack`); each returns whether there was a stack.
     * Without one they do nothing (the first call logs a warning). `pop` never pops the last screen.
     */
    push(id: Id, params?: unknown): boolean;
    pop(): boolean;
    replace(id: Id, params?: unknown): boolean;
    /** Id of the screen on top of the stack; undefined when there is no stack or it is empty. */
    top(): Id | undefined;
    /**
     * The on-screen buttons the app shows in a letterbox beside the grid while the screen on top now stays on top and
     * the player plays by touch (each presses its action, as its key would); null removes them. Core's delve sets them.
     * Does nothing where the app has no touch (tests, headless runs).
     */
    touchStrip(buttons: readonly TouchButton[] | null): void;
    /**
     * Touch as the app sees it now: `active` once the player touched the game this session, `stripPlaced` while a
     * letterbox has room for the strip (when it has none, a screen may draw its buttons itself). Both false without
     * touch. The object is reused: read it at once.
     */
    touch(): TouchState;
  };
  /** Getter reads current values; the schema is shown in Settings. */
  config: { define<T>(schema: z.ZodType<T>): () => T };
  save: { define<T>(def: Versioned<T>, initial: () => T): { get(): T; set(v: T): void } };
  /** The player's character slots (mod sections live in `save`). */
  account: {
    /** The live active slot object (changes to it are saved with the account), or null when none is active. */
    activeSlot(): SlotSave | null;
    /** Index of the active slot, or null. */
    activeSlotIndex(): number | null;
    /** The live slot array (`SLOT_COUNT` entries, null = free). */
    slots(): readonly (SlotSave | null)[];
    /**
     * Creates a character in free slot `index` (name trimmed, 1..MAX_NAME_LENGTH chars, created now, `hero` null: not
     * played yet) and makes it active. Throws on an occupied or out-of-range slot or a bad name. Does not save: call
     * `requestSave()`.
     */
    createSlot(index: number, name: string, classId: Id): void;
    /** Empties slot `index`; clears the active slot if it was that one. Does not save. */
    deleteSlot(index: number): void;
    /** Makes a non-empty slot active, or none with null. Does not save. */
    setActiveSlot(index: number | null): void;
    /**
     * The account's shared stash, owned by the game's mod (core): its two live arrays and nothing else of the account.
     * `stash` holds the game's items (each its own versioned value); `parkedStash` the entries the game's mod set aside
     * because it cannot read them now (their content's mod is not loaded), which it moves back when it can. The game's
     * mod sets aside every entry it cannot read as one of its items, so other mods should not store their own there.
     * Changes are saved with the account. Does not save.
     */
    stash(): { stash: unknown[]; parkedStash: unknown[] };
    /** Asks the host to write the account to storage: emits `host:save_requested` `{ by: modId }`. */
    requestSave(): void;
    /**
     * Character `index` as JSON text for a file (versioned, with the mods loaded now). Throws on an empty
     * or out-of-range slot.
     */
    exportSlot(index: number): string;
    /**
     * Puts the character exported in `json` into free slot `index` (the active slot does not change), with
     * its content of mods that are not loaded set aside. Returns warnings about such content. Throws when
     * the text is not a readable export or the slot is not free; the slot is then unchanged. Does not save.
     */
    importSlot(index: number, json: string): readonly string[];
  };
  /** The player's files, through the app; each throws when the app provides none (e.g. tests, dev runs). */
  files: {
    /** Offers `text` to the player as a file named `name` (a download). */
    save(name: string, text: string): void;
    /** Asks the player to pick a text file; resolves with its text, or null when they cancel. */
    open(): Promise<string | null>;
  };
  /** Settings of every mod and of the app, as the Settings screen edits them. */
  settings: {
    /** Mod id → its config schema (from `config.define`). */
    schemas(): ReadonlyMap<string, z.ZodType<unknown>>;
    /** Current values (defaults filled in) of a mod's config, or of `'$display'`. Throws for an unknown id. */
    get(id: string): unknown;
    /** Validates `values` with that schema and replaces `account.settings[id]`; throws if invalid. Does not save. */
    set(id: string, values: unknown): void;
    /** A copy of the current key bindings (action → key codes). */
    bindings(): Record<string, string[]>;
    /** A copy of the default key bindings. */
    defaultBindings(): Record<string, string[]>;
    /** Rebinds a known action on the live input map and records it under `account.settings.$input`; throws for an unknown action or an empty list. Does not save. */
    rebind(action: string, codes: string[]): void;
  };
  mods: {
    /** The mods loaded so far, in load order. */
    loaded(): readonly ModInfo[];
    /** Installing, enabling, ordering and removing mods; null when the app provides none (e.g. tests, dev runs). */
    manager(): ModManager | null;
  };
  rng(label: string): Rng;
  log: { info(...a: unknown[]): void; warn(...a: unknown[]): void };
}

export type ModEntry = (api: ModApi) => void;

/** A menu entry's text, or a function giving it in the current language. */
export type MenuLabel = string | (() => string);

/** The text of a menu entry's label now. */
export const menuLabel = (e: { label: MenuLabel }): string => (typeof e.label === 'function' ? e.label() : e.label);

export interface MenuEntry {
  label: MenuLabel;
  screen: Id;
  order: number;
  owner: string;
  /** Asked when the menu is shown; absent = always enabled. */
  enabled?: () => boolean;
}

/** A button of the touch strip (`api.ui.touchStrip`): the action it presses (as its key would) and its text. */
export interface TouchButton {
  action: string;
  label: string;
}

/** `api.ui.touch()`: whether the player has touched the game, and whether the app shows the strip beside the grid. */
export interface TouchState {
  readonly active: boolean;
  readonly stripPlaced: boolean;
}

/** Touch, as the app provides it (`api.ui.touchStrip`, `api.ui.touch`). */
export interface HostTouch {
  /** Sets the strip (null removes it); it is shown only while `owner` (the screen on top when it was set) is on top. */
  setStrip(buttons: readonly TouchButton[] | null, owner: Id | undefined): void;
  active(): boolean;
  stripPlaced(): boolean;
}

/** The player's files, as the app provides them (`api.files`). */
export interface HostFiles {
  save(name: string, text: string): void;
  open(): Promise<string | null>;
}

/** What the app shares with every mod's api besides the simulation. */
export interface ModHost {
  screens: Registry<Screen>;
  /** Kept sorted by order, then insertion. */
  menuEntries: MenuEntry[];
  input: InputMap;
  /** Config values live in `account.settings[modId]`; mod save sections in `account.modData[modId]`. */
  account: AccountSave;
  /**
   * modId → values its config getter reads over the stored ones (a debug URL parameter); in a group of settings only
   * the values named are read over. Never written to the account.
   */
  configOverrides?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** modId → config schema, for the Settings screen. */
  configSchemas: Map<string, z.ZodType<unknown>>;
  /** Every loaded mod's strings (`api.t`); its locale follows `$display.language`. */
  i18n: I18n;
  /** Mods loaded so far, in load order (kept by the loader). */
  mods: ModInfo[];
  /** The app's screen stack, over `screens`; `api.ui.push/pop/replace` act on it. */
  stack?: ScreenStack;
  /** Installed-mod management (`api.mods.manager()`). */
  manager?: ModManager;
  /** The player's files (`api.files`). */
  files?: HostFiles;
  /** Touch input and the touch strip (`api.ui.touchStrip`, `api.ui.touch`); absent or null without touch (tests, headless). */
  touch?: HostTouch | null;
  /** Simulation ticks per 1/60 s step (`api.time`); 0 runs none. */
  speed: number;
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

/** A host for `account`, in the language stored in its `$display` settings. */
export function createModHost(account: AccountSave, input: InputMap): ModHost {
  const i18n = new I18n();
  i18n.setLocale(storedDisplaySettings(account).language);
  return { screens: new Registry<Screen>('screens', ScreenSchema), menuEntries: [], input, account, configSchemas: new Map(), mods: [], i18n, speed: 0 };
}

/**
 * Defines the registries the SDK itself relies on (`stats`, `effects`, and the sprite engine's `sprites`, `palettes`,
 * `emitters`, `sprite_effects`, `tweens`) if absent. Idempotent.
 */
export function ensureSdkRegistries(sim: Simulation): void {
  if (!sim.registries.has('stats')) sim.registries.define('stats', StatDefSchema);
  if (!sim.registries.has('effects')) sim.registries.define('effects', EffectHandlerSchema);
  defineSpriteRegistries(sim.registries);
}

/** Palettes resolved per model, by palette name or id ('' = the first); a `palettes` entry is re-read when it changes. */
const paletteCache = new WeakMap<SpriteModel, Map<string, { def: PaletteDef | undefined; colors: Uint32Array }>>();

/** `api.sprites` for mod `modId`; warnings go to `warn`. */
function spriteApi(sim: Simulation, modId: string, warn: (message: string) => void): SpriteApi {
  const regs = sim.registries;
  const models = regs.get<SpriteModel>(SPRITE_KINDS.sprites);
  const palettes = regs.get<PaletteDef>(SPRITE_KINDS.palettes);
  const fallbacks = new Map<Id, SpriteModel>();
  const warned = new Set<string>();
  const warnOnce = (key: string, message: string): void => {
    if (warned.has(key)) return;
    warned.add(key);
    warn(message);
  };
  return {
    model(id) {
      const m = models.get(id);
      if (m !== undefined) return m;
      let f = fallbacks.get(id);
      if (f === undefined) {
        fallbacks.set(id, (f = fallbackModel(id)));
        warnOnce(`model:${id}`, `unknown sprite "${id}"; it is drawn as a block of "?"`);
      }
      return f;
    },
    palette(model, id) {
      const key = id ?? '';
      let byKey = paletteCache.get(model);
      if (byKey === undefined) paletteCache.set(model, (byKey = new Map()));
      const isEntry = key.includes(':');
      const def = isEntry ? palettes.get(key as Id) : undefined;
      const hit = byKey.get(key);
      if (hit !== undefined && hit.def === def) return hit.colors;
      if (isEntry && def === undefined) warnOnce(`palette:${key}`, `unknown palette "${key}"; using the model's first palette`);
      else if (!isEntry && key !== '' && !model.palettes.some((p) => p.name === key))
        warnOnce(`palette:${model.name}:${key}`, `sprite "${model.name}" has no palette "${key}"; using its first palette`);
      const colors = resolvePalette(model, isEntry ? undefined : key || undefined, def);
      byKey.set(key, { def, colors });
      return colors;
    },
    scene(opts) {
      return new SpriteScene({
        instances: opts?.instances ?? SPRITE_SCENE_DEFAULTS.instances,
        particles: opts?.particles ?? SPRITE_SCENE_DEFAULTS.particles,
        tickHz: TICK_HZ,
        ...(opts?.maxInstances !== undefined ? { maxInstances: opts.maxInstances } : {}),
        warn,
      });
    },
    problems: () => spriteProblems(regs),
    problemsOf: (id) => spriteProblemsOf(regs, id),
    preview: (text, file) => parseSprite(text, file),
    update: (path, text) => updateSprite(regs, modId, { path, text }),
    revision: () => spriteRevision(regs),
  };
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
  const store = sim.entities;
  const entities: WorldEntities = {
    create: () => store.create(),
    destroy: (e) => store.destroy(e),
    alive: (e) => store.alive(e),
    defineComponent: (name, make, reset) => store.defineComponent(name, make, reset),
    component: (name) => store.component(name),
    hasComponent: (name) => store.hasComponent(name),
    defineQuery: (...names) => store.defineQuery(...names),
    query: (...names) => store.query(...names),
  };
  const world: World = {
    entities,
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
      sourceOf: (kind, id) => (sim.registries.has(kind) ? sim.registries.get(kind).sourcesOf(id)[0] : undefined),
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

/** The config schema `api.settings` validates mod `id`'s settings with. */
function configSchema(host: ModHost, id: string): z.ZodType<unknown> {
  const schema = host.configSchemas.get(id);
  if (schema === undefined) throw new Error(`settings: no settings named "${id}"`);
  return schema;
}

/**
 * The api handed to one mod. Unqualified names are qualified with `modId`; names in
 * another namespace are refused. Everything registered is owned by `modId`, so the
 * loader can remove it (`sim.removeOwner`, `Registries.removeSource`).
 */
export function createModApi(sim: Simulation, host: ModHost, modId: string): ModApi {
  if (!/^[a-z0-9_]+$/.test(modId)) throw new Error(`invalid mod id "${modId}"`);
  // Mod ids key plain objects (`account.settings`, `account.modData`, `writtenWith`).
  if (UNSAFE_KEYS.has(modId)) throw new Error(`mod id "${modId}" is reserved`);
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
  const touchState = { active: false, stripPlaced: false };
  const stack = (): ScreenStack | undefined => {
    if (host.stack === undefined && !warnedNoStack) {
      warnedNoStack = true;
      emit('warn', ['no screen stack is attached; screen changes are ignored']);
    }
    return host.stack;
  };

  const i18n = host.i18n;
  return {
    modId,
    sdkVersion: SDK_VERSION,
    z,
    sdk: SDK_EXPORTS,
    t: (key, vars) => i18n.find(qualifyKey(modId, key), vars) ?? key,
    lang: {
      locale: () => i18n.locale,
      locales: () => i18n.locales(),
      revision: () => i18n.revision,
      find: (key, vars) => i18n.find(qualifyKey(modId, key), vars),
      lookup: (locale, key) => i18n.lookup(locale, qualifyKey(modId, key)),
      protect(prefix) {
        if (prefix.includes(':')) throw new Error(`lang.protect("${prefix}"): a mod protects only its own keys, so the prefix cannot contain ":"`);
        i18n.protect(modId, `${modId}.${prefix}`);
      },
    },
    world,
    entities: {
      onDestroy: (fn) => sim.entities.onDestroy(fn, modId),
    },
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
        sim.registries.get(kind).tag(tag, ids, modId);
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
    time: {
      setSpeed(n) {
        if (!Number.isInteger(n) || n < 0 || n > SPEED_LIMITS.max) throw new Error(`time.setSpeed: the speed must be a whole number from 0 to ${SPEED_LIMITS.max}, not ${n}`);
        host.speed = n;
      },
      speed: () => host.speed,
    },
    sprites: spriteApi(sim, modId, (m) => emit('warn', [m])),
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
        const entry: MenuEntry = { label: e.label, screen: e.screen, order: e.order, owner: modId };
        if (e.enabled !== undefined) entry.enabled = e.enabled;
        list.splice(i, 0, entry);
      },
      menuEntries: () => host.menuEntries,
      notice(text) {
        sim.events.emit('host:notice', { by: modId, text });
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
      top: () => stack()?.top(),
      touchStrip(buttons) {
        host.touch?.setStrip(buttons, host.stack?.top());
      },
      touch() {
        const t = host.touch;
        touchState.active = t?.active() ?? false;
        touchState.stripPlaced = t?.stripPlaced() ?? false;
        return touchState;
      },
    },
    config: {
      define<T>(schema: z.ZodType<T>) {
        if (configDefined) throw new Error(`mod "${modId}" already defined its config schema`);
        const read = (raw: unknown): T => {
          const over = host.configOverrides?.[modId];
          const r = schema.safeParse(over === undefined ? (raw ?? {}) : overlay(raw, over));
          if (r.success) return r.data;
          emit('warn', [`stored settings are invalid, using defaults: ${r.error.message}`]);
          return schema.parse(over ?? {});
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
            // Checked here, so a value the account cannot hold fails this call, not every later save.
            const r = def.schema.safeParse(v);
            if (!r.success) throw new Error(`save.set: the value does not match the save section's schema: ${r.error.message}`);
            let copy: T;
            try {
              copy = structuredClone(r.data);
            } catch (err) {
              throw new Error(`save.set: the value cannot be stored (${message(err)})`);
            }
            value = r.data;
            host.account.modData[modId] = encode(def, copy);
          },
        };
      },
    },
    account: {
      activeSlot() {
        const i = host.account.activeSlot;
        return i === null ? null : (host.account.slots[i] ?? null);
      },
      activeSlotIndex: () => host.account.activeSlot,
      slots: () => host.account.slots,
      createSlot: (index, name, classId) => createSlot(host.account, index, name, classId, Date.now()),
      deleteSlot: (index) => deleteSlot(host.account, index),
      setActiveSlot: (index) => setActiveSlot(host.account, index),
      stash: () => ({ stash: host.account.stash, parkedStash: host.account.parkedStash }),
      requestSave() {
        sim.events.emit('host:save_requested', { by: modId });
      },
      exportSlot: (index) => exportSlot({ ...host.account, writtenWith: writtenWithOf(host.mods) }, index),
      importSlot(index, json) {
        importSlot(host.account, index, json);
        // Only the new character is fitted to the loaded content, so the rest of the account is not reported again.
        const view = newAccount();
        view.slots[index] = host.account.slots[index]!;
        return reconcileAccount(view, host.mods, sim.registries).warnings;
      },
    },
    files: {
      save(name, text) {
        if (host.files === undefined) throw new Error('files are not available here');
        host.files.save(name, text);
      },
      open() {
        if (host.files === undefined) return Promise.reject(new Error('files are not available here'));
        return host.files.open();
      },
    },
    settings: {
      schemas: () => host.configSchemas,
      get(id) {
        if (id === DISPLAY_SETTINGS) return readAppSetting(host, id, DisplaySettingsDef) ?? DisplaySettingsSchema.parse({});
        const schema = configSchema(host, id);
        const r = schema.safeParse(host.account.settings[id] ?? {});
        return r.success ? r.data : schema.parse({});
      },
      set(id, values) {
        if (id === DISPLAY_SETTINGS) {
          const display = DisplaySettingsSchema.parse(values);
          host.account.settings[id] = encode(DisplaySettingsDef, display);
          i18n.setLocale(display.language);
        } else host.account.settings[id] = configSchema(host, id).parse(values);
      },
      bindings: () => host.input.bindings(),
      defaultBindings() {
        const out: Record<string, string[]> = {};
        for (const [a, codes] of Object.entries(DEFAULT_BINDINGS)) out[a] = [...codes];
        return out;
      },
      rebind(action, codes) {
        if (!(action in host.input.bindings())) throw new Error(`rebind: unknown action "${action}"`);
        host.input.rebind(action, CodesSchema.parse(codes));
        const all = Object.entries(host.input.bindings()).filter(([, c]) => c.length > 0);
        host.account.settings[INPUT_SETTINGS] = encode(InputSettingsDef, Object.fromEntries(all));
      },
    },
    mods: {
      loaded: () => host.mods,
      manager: () => host.manager ?? null,
    },
    rng: (label) => sim.rng.fork(`${modId}:${label}`),
    log: {
      info: (...a) => emit('info', a),
      warn: (...a) => emit('warn', a),
    },
  };
}

/** The SDK module's runtime exports, given to every mod as `api.sdk`. Add each new export here too. */
const SDK_EXPORTS = Object.freeze({
  SDK_VERSION,
  z,
  EffectSpecSchema,
  applyEffects,
  TICK_HZ,
  box,
  SLOT_COUNT,
  MAX_NAME_LENGTH,
  encode,
  decode,
  SaveError,
  IdSchema,
  TagSchema,
  RefSchema,
  DEFAULT_LANGUAGE,
  DisplaySettingsSchema,
  DisplaySettingsDef,
  DISPLAY_SETTINGS,
  INPUT_SETTINGS,
  InputSettingsDef,
  storedDisplaySettings,
  applySavedBindings,
  MOD_INSTALL_SCREEN,
  MOD_FAILED_EVENT,
  SPRITE_PREVIEW_SCREEN,
  SPRITE_SCENE_DEFAULTS,
  SPEED_LIMITS,
  play,
  queue,
  attach,
  detach,
  addEffect,
  removeEffect,
  tween,
  startTween,
  currentFrame,
  recolorParam,
  fallbackModel,
  BUILTIN_EFFECTS,
  DEFAULT_TWEENS,
  STANDARD_ACTIONS,
  SPRITE_LIMITS,
  TWEEN_SLOT,
  TWEEN_LIMITS,
  EMITTER_LIMITS,
  PaletteDefSchema,
  EmitterDefSchema,
  TweenPresetSchema,
  createRng,
  menuLabel,
  createModHost,
  ensureSdkRegistries,
  createModApi,
});

/** The type of `api.sdk`. */
export type SdkExports = typeof SDK_EXPORTS;
