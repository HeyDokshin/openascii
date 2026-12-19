# OpenASCII ASCII Roguelike Autoscroller Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a moddable ASCII roguelike autoscroller on three.js with in-run and permanent upgrades, character slots, a main menu, drag-and-drop zip mods, and macOS/Metal support.

**Architecture:** A three.js-free, deterministic fixed-tick engine writes into a character grid buffer; a separate renderer draws that buffer as one instanced mesh. Mods see only a versioned SDK; the whole base game is a built-in mod (`core`) using that SDK, and third-party mods are zips (data + optional ES-module script) stored in IndexedDB and loaded at boot.

**Tech Stack:** TypeScript (strict), Vite, Vitest, three.js (`WebGPURenderer` + WebGL2 fallback, TSL node materials), fflate, zod, Playwright, Tauri (macOS bundle).

**Spec:** `docs/superpowers/specs/2026-12-19-ascii-roguelike-autoscroller-design.md`

## Global Constraints

- Layering: `engine` → `sdk` → `mods` → data. Files under `src/mods/**` import only `@openascii/sdk` (and their own files); never `src/engine/**`, `src/render/**`, `three`.
- Simulation code (`src/engine/**`, `src/mods/core/**` except nothing) has no `three` and no DOM imports; only `src/render/**`, `src/app/**` and `src/engine/save/idb.ts`, `src/engine/mods/store.ts` touch browser APIs.
- Content ids are `namespace:name`; tags are `#namespace:name`; namespace matches `[a-z0-9_]+`. Mechanics reference tags, never concrete ids.
- No balance numbers in systems: every tunable lives in a zod config schema with defaults (`api.config.define`).
- Defaults from the spec: grid 80×30, 5 lanes, tick 60 Hz, 6 character slots, mod zip cap 50 MB.
- Every persisted shape has a schema, a `version`, and a `migrate` chain with a test.
- Per-tick and per-frame paths do not allocate (reuse arrays/objects).
- Names, characters and art are original; do not copy an existing game.
- TypeScript `strict`, `noUnusedLocals`, `noUnusedParameters`.

## Task cycle (applies to every task)

Each task is TDD: (1) write the listed tests, (2) run `npx vitest run <test file>` and see them fail, (3) implement the listed signatures, (4) run the same command and `npx tsc --noEmit` until both pass, (5) commit with the files named in the task. The task bodies below list only what is specific: files, interfaces, and test assertions.

## Review Focus

1. **Mod zip is malformed or hostile** (not a zip, `../` paths, >50 MB, 100k entries, non-UTF-8 JSON): install is refused with a readable reason; nothing is stored. → Task 17 tests.
2. **A mod's script throws at load or inside a tick system**: that mod is disabled and reported on the Mods screen; the game still reaches the main menu / the run does not freeze. → Tasks 10 and 17 tests.
3. **Save written with a mod that is now removed**: load succeeds with a warning, unknown ids are dropped from live state, the mod's save section is preserved byte-for-byte. → Task 18 tests.
4. **Tab hidden / long frame** (dt of seconds): the loop clamps catch-up to a bounded number of ticks instead of spiralling. → Task 5 test.
5. **WebGPU unavailable or device lost**: renderer falls back to WebGL2 and the game keeps running; forced-backend setting that cannot be honoured falls back with a notice. → Task 8 test (backend selection is a pure function).

## File Structure

```
index.html, package.json, tsconfig.json, vite.config.ts, vitest.config.ts
src/engine/
  ids.ts            id/tag parsing and validation
  rng.ts            seeded RNG (sfc32), fork, weighted pick
  grid.ts           GridBuffer: glyph/fg/bg typed arrays + dirty tracking
  events.ts         typed event bus
  registry.ts       Registry<T>: entries, tags, schema, patches
  entities.ts       EntityStore: plain-data components
  loop.ts           fixed-tick accumulator, system scheduler
  stats.ts          stat computation from ordered modifiers
  input.ts          action mapping (pure) 
  sim.ts            Simulation: wires registries, events, entities, rng, systems
  save/codec.ts     versioned encode/decode + migrate chain
  save/schema.ts    AccountSave, SlotSave shapes
  save/idb.ts       IndexedDB key-value wrapper
  mods/manifest.ts  manifest schema
  mods/resolve.ts   dependency + load order resolution
  mods/data.ts      data file loading and patch ops
  mods/zip.ts       zip validation/unpack (fflate)
  mods/store.ts     installed mods in IndexedDB
  mods/loader.ts    load built-in + installed mods, isolate failures
src/sdk/index.ts    public types + createModApi(sim, modId)
src/render/
  backend.ts        pickBackend() pure selection
  atlas.ts          glyph atlas from bundled font
  gridRenderer.ts   instanced grid mesh on WebGPURenderer
src/ui/
  screens.ts        screen stack state machine
  widgets.ts        text, box, list, bar drawn into GridBuffer
src/app/main.ts     boot: storage, mods, renderer, input, screens
src/app/dropInstall.ts  window drag-and-drop → install flow
src/mods/core/
  mod.json, data/**, lang/en.json
  main.ts           registers everything below through the SDK
  run/*.ts          scroll, lanes, hero, combat, spawn, xp, offers, boss, summary
  screens/*.ts      title, mainMenu, characters, metaTree, mods, settings, levelUp, pause, summary
tests/              mirrors src/, plus tests/fixtures/mods/*
e2e/smoke.spec.ts
src-tauri/          macOS bundle
docs/modding.md, examples/mods/example-pack/
```

---

## Phase 1 — Engine foundation

### Task 1: Project scaffold and layer guard

**Files:** Create `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `index.html`, `src/app/main.ts` (empty boot), `tests/layers.test.ts`.

**Interfaces — Produces:** scripts `dev`, `build`, `test` (`vitest run`), `typecheck` (`tsc --noEmit`); path alias `@openascii/sdk` → `src/sdk/index.ts`. Dependencies: `three`, `fflate`, `zod`; dev: `typescript`, `vite`, `vitest`, `@playwright/test`, `fake-indexeddb`.

- [ ] Test `tests/layers.test.ts`: walk `src/mods/**/*.ts`, assert no import specifier matches `/engine\/|\/render\/|^three/`; walk `src/engine/**/*.ts`, assert none imports `three`. (Passes vacuously now; guards every later task.)
- [ ] Verify `npm run typecheck`, `npm test`, `npm run build` all exit 0. Commit.

### Task 2: Ids, tags and seeded RNG

**Files:** Create `src/engine/ids.ts`, `src/engine/rng.ts`; tests `tests/engine/ids.test.ts`, `tests/engine/rng.test.ts`.

**Interfaces — Produces:**
```ts
type Id = `${string}:${string}`; type Tag = `#${string}:${string}`;
parseId(s: string): { ns: string; name: string } | null   // ns and name: [a-z0-9_]+ (name also allows '/')
isTag(s: string): s is Tag
qualify(ns: string, s: string): Id                         // 'goblin' → 'ns:goblin'; qualified input unchanged
class Rng { constructor(seed: number); next(): number /* [0,1) */; int(maxExclusive: number): number;
            fork(label: string): Rng; pickWeighted<T>(items: readonly T[], weight: (t: T) => number): T | undefined }
```
- [ ] Tests: `parseId('core:goblin')` → `{ns:'core',name:'goblin'}`; `parseId('Core:x')`, `parseId('nocolon')` → `null`; `isTag('#core:fire')` true, `isTag('core:fire')` false; two `Rng(42)` yield identical first 100 values; `Rng(42)` ≠ `Rng(43)`; `fork('a')` is deterministic and differs from `fork('b')`; `pickWeighted([], …)` → `undefined`; zero-weight items are never picked over 1000 draws; all-zero weights → `undefined`.

### Task 3: Grid buffer

**Files:** Create `src/engine/grid.ts`; test `tests/engine/grid.test.ts`.

**Interfaces — Produces:**
```ts
class GridBuffer { readonly cols: number; readonly rows: number;
  readonly glyph: Uint32Array; readonly fg: Uint32Array; readonly bg: Uint32Array;   // code point, 0xRRGGBB
  constructor(cols = 80, rows = 30);
  set(x: number, y: number, ch: string | number, fg?: number, bg?: number): void;   // out of bounds = no-op
  text(x: number, y: number, s: string, fg?: number, bg?: number): void;            // clips at edges
  clear(ch?: number, fg?: number, bg?: number): void;
  consumeDirty(out: Uint32Array): number;  // writes dirty cell indices, returns count, resets
}
```
- [ ] Tests: defaults are 80×30; `set(-1,0,…)` and `set(80,0,…)` change nothing; `text(78,0,'abcd')` writes only `a`,`b`; setting a cell to its current value does not mark it dirty; `consumeDirty` returns each changed index once and 0 on the second call; astral code point (`'𝄞'`) stored as one cell.

### Task 4: Event bus and registries

**Files:** Create `src/engine/events.ts`, `src/engine/registry.ts`; tests alongside in `tests/engine/`.

**Interfaces — Produces:**
```ts
class EventBus { on(type: string, fn: (payload: unknown) => void, owner?: string): () => void;
                 emit(type: string, payload?: unknown): void; removeOwner(owner: string): void;
                 onError?: (owner: string | undefined, err: unknown) => void }
class Registry<T> { constructor(kind: string, schema: z.ZodType<T>);
  add(id: Id, value: unknown, source: string): void;      // validates; throws RegistryError with id + zod issues
  patch(id: Id, ops: PatchOps, source: string): void;      // { set?: Record<string, unknown>; append?: Record<string, unknown[]>; remove?: Record<string, unknown[]> }
  tag(tag: Tag, ids: Id[]): void;
  get(id: Id): T | undefined; has(id: Id): boolean; ids(): readonly Id[];
  byTag(tag: Tag): readonly Id[];                          // cached, stable order
  resolve(ref: Id | Tag): readonly Id[];
  sourcesOf(id: Id): readonly string[];                    // adding mod followed by patching mods
  freeze(): void }                                         // add/patch/tag after freeze throws
class Registries { define<T>(kind: string, schema: z.ZodType<T>): Registry<T>; get<T>(kind: string): Registry<T>; kinds(): string[] }
```
- [ ] Tests: listener throwing does not stop later listeners and calls `onError` with its owner; `removeOwner` drops only that owner's listeners; `add` with invalid value throws naming the id; duplicate `add` throws; `patch` on missing id throws; `patch` result is re-validated against the schema; `append` then `remove` on a list field; `byTag` returns same array instance on repeat calls and a new one after `tag()`; `resolve('#x:y')` on unknown tag → `[]`; `sourcesOf` lists `['core','othermod']` after a patch; mutation after `freeze()` throws.

### Task 5: Entities, fixed-tick loop, simulation harness

**Files:** Create `src/engine/entities.ts`, `src/engine/loop.ts`, `src/engine/sim.ts`, `tests/harness.ts`; tests `tests/engine/loop.test.ts`, `tests/engine/entities.test.ts`.

**Interfaces — Produces:**
```ts
class EntityStore { create(): number; destroy(e: number): void; alive(e: number): boolean;
  defineComponent<T>(name: string, make: () => T): ComponentStore<T>;     // pooled
  query(...names: string[]): readonly number[];                          // cached until membership changes
  snapshot(): unknown; restore(s: unknown): void }
interface ComponentStore<T> { add(e: number): T; get(e: number): T | undefined; has(e: number): boolean; remove(e: number): void }
interface System { id: Id; order: number; owner: string; tick(sim: Simulation): void }
const TICK_HZ = 60; const MAX_CATCHUP_TICKS = 5;
class FixedLoop { constructor(step: () => void); advance(dtSeconds: number): number /* ticks run */; alpha: number }
class Simulation { readonly registries: Registries; readonly events: EventBus; readonly entities: EntityStore;
  readonly rng: Rng; tickCount: number; readonly grid: GridBuffer;
  constructor(opts: { seed: number });
  addSystem(s: System): void; removeOwner(owner: string): void; tick(): void;
  onSystemError?: (s: System, err: unknown) => void }                    // erroring system is removed, tick continues
// tests/harness.ts
runTicks(sim: Simulation, n: number, inputs?: Record<number, string[]>): void
```
- [ ] Tests: `advance(1/60)` runs 1 tick; `advance(10)` runs exactly `MAX_CATCHUP_TICKS` and leaves no backlog (Review Focus 4); `advance(0.004)` four times runs 1 tick total; systems run in `order` then registration order; a system that throws is removed, reported via `onSystemError`, and later systems still run that tick (Review Focus 2); destroyed entity leaves all queries; `snapshot`→`restore` round-trips component data; two sims with same seed and same systems produce equal snapshots after 600 ticks.

### Task 6: Stats

**Files:** Create `src/engine/stats.ts`; test `tests/engine/stats.test.ts`.

**Interfaces — Produces:**
```ts
type ModOp = 'flat' | 'add_pct' | 'mul';
interface StatDef { base: number; min?: number; max?: number }            // zod: StatDefSchema
interface Modifier { stat: Id; op: ModOp; value: number; source: string }
class StatBlock { constructor(defs: Registry<StatDef>);
  add(m: Modifier): void; removeSource(source: string): void;
  get(stat: Id): number }       // (base + Σflat) × (1 + Σadd_pct) × Πmul, clamped; cached, invalidated on change
```
- [ ] Tests: base 10, flat +5, add_pct +0.5 and +0.5, mul ×2 → `60`; clamp to `max`; `removeSource` restores previous value; unknown stat → `0`; `get` twice without change does not recompute (spy on registry `get`).

### Task 7: Save codec, storage, account and slots

**Files:** Create `src/engine/save/codec.ts`, `schema.ts`, `idb.ts`; tests `tests/engine/save-codec.test.ts`, `tests/save-migrations.test.ts`.

**Interfaces — Produces:**
```ts
interface Versioned<T> { version: number; schema: z.ZodType<T>; migrate: Record<number, (old: any) => any> }  // key = from-version
encode<T>(def: Versioned<T>, value: T): { v: number; data: T }
decode<T>(def: Versioned<T>, raw: unknown): T          // runs migrate chain; throws SaveError on gap, future version, or schema failure
interface SlotSave { name: string; classId: Id; metaCurrency: number; treeNodes: Id[];
                     stats: { runs: number; wins: number; bestDistance: number; kills: number } }
interface AccountSave { slots: (SlotSave | null)[] /* length 6 */; activeSlot: number | null; unlocks: Id[];
  settings: Record<string, unknown>;
  mods: { order: string[]; disabled: string[] };
  writtenWith: Record<string, string>;                 // mod id → version
  modData: Record<string, { v: number; data: unknown }> }
const AccountSaveDef: Versioned<AccountSave>;           // version 1
newAccount(): AccountSave
interface KV { get(key: string): Promise<unknown>; set(key: string, v: unknown): Promise<void>; del(key: string): Promise<void>; keys(prefix: string): Promise<string[]> }
openKV(dbName?: string): Promise<KV>                   // IndexedDB; tests use fake-indexeddb
loadAccount(kv: KV): Promise<AccountSave>; saveAccount(kv: KV, a: AccountSave): Promise<void>
createSlot(a: AccountSave, index: number, name: string, classId: Id): void   // throws if occupied or index ∉ 0..5
deleteSlot(a: AccountSave, index: number): void                              // clears activeSlot if it pointed here
```
- [ ] Tests: `decode(encode(x))` deep-equals `x`; a def at version 3 with migrations 1→2→3 upgrades a v1 payload; missing migration step throws; payload version > def version throws; `newAccount().slots.length === 6`; `loadAccount` on empty KV returns `newAccount()`; create/delete slot rules above; corrupt stored value → `loadAccount` rejects with `SaveError` and does not overwrite the stored value.

## Phase 2 — Rendering, input, UI shell

### Task 8: Renderer (WebGPU on Metal, WebGL2 fallback)

**Files:** Create `src/render/backend.ts`, `atlas.ts`, `gridRenderer.ts`, `src/assets/font/` (one bundled open-licence monospace font, inlined by Vite); test `tests/render/backend.test.ts`.

**Interfaces — Produces:**
```ts
type BackendPref = 'auto' | 'webgpu' | 'webgl2';
pickBackend(pref: BackendPref, caps: { webgpu: boolean; webgl2: boolean }): { backend: 'webgpu' | 'webgl2' | null; notice?: string }
buildAtlas(fontFamily: string, cellPx: number): Promise<{ texture: THREE.Texture; indexOf(codePoint: number): number; cols: number; rows: number }>
   // glyphs are rasterised lazily on first use into free atlas slots; unknown/full → index of '?'
class GridRenderer { static create(canvas: HTMLCanvasElement, grid: GridBuffer, pref: BackendPref): Promise<GridRenderer>;
  readonly backend: 'webgpu' | 'webgl2'; draw(): void; resize(): void; dispose(): void }
```
Approach: `WebGPURenderer` from `three/webgpu` with `forceWebGL: backend === 'webgl2'`; one `InstancedMesh` of `cols×rows` quads with instanced attributes `glyphIndex`, `fg`, `bg`, a TSL `NodeMaterial` sampling the atlas; `draw()` calls `grid.consumeDirty` into a preallocated `Uint32Array` and rewrites only those instances; orthographic camera, integer-scaled to the canvas with letterboxing; on `device.lost` recreate with `'webgl2'`.

- [ ] Tests (`pickBackend` only; the rest is covered by e2e Task 20): `('auto',{webgpu:true,webgl2:true})` → `webgpu`; `('auto',{webgpu:false,webgl2:true})` → `webgl2`, no notice; `('webgpu',{webgpu:false,webgl2:true})` → `webgl2` with a notice (Review Focus 5); `('webgl2',{webgpu:true,webgl2:false})` → `webgpu` with a notice; neither → `backend: null`.
- [ ] Manual check: `npm run dev`, a test pattern of all printable ASCII plus `█░♣✦` renders crisp at 1× and 2× device pixel ratio. Commit.

### Task 9: Input mapping, screen stack, widgets

**Files:** Create `src/engine/input.ts`, `src/ui/screens.ts`, `src/ui/widgets.ts`; tests `tests/engine/input.test.ts`, `tests/ui/screens.test.ts`, `tests/ui/widgets.test.ts`.

**Interfaces — Produces:**
```ts
type Action = string;   // 'up','down','left','right','confirm','back','dash','ability1','ability2','pause'
class InputMap { constructor(bindings: Record<Action, string[]>);         // KeyboardEvent.code values
  keyDown(code: string): void; keyUp(code: string): void;
  held(a: Action): boolean; pressed(a: Action): boolean;                  // pressed = edge since last endFrame
  endFrame(): void; rebind(a: Action, codes: string[]): void }
const DEFAULT_BINDINGS: Record<Action, string[]>   // arrows + WASD, Enter/Space confirm, Escape back/pause, ShiftLeft dash, KeyJ/KeyK abilities
interface Screen { id: Id; enter?(ctx: ScreenCtx, params?: unknown): void; update(ctx: ScreenCtx, dt: number): void;
                   draw(ctx: ScreenCtx, g: GridBuffer): void; exit?(ctx: ScreenCtx): void; opaque?: boolean }
class ScreenStack { constructor(screens: Registry<Screen>, ctx: ScreenCtx);
  push(id: Id, params?: unknown): void; pop(): void; replace(id: Id, params?: unknown): void;
  top(): Id | undefined; update(dt: number): void; draw(g: GridBuffer): void }   // draws from the topmost opaque screen up; only top updates
// widgets
box(g, x, y, w, h, title?): void; bar(g, x, y, w, frac, fg?): void;
class MenuList { constructor(items: { label: string; id: string; disabled?: boolean }[]);
  move(delta: number): void; selected(): string; draw(g, x, y, w): void }        // skips disabled, wraps
```
- [ ] Tests: `pressed` true only on the frame of keyDown; two codes bound to one action; `rebind` takes effect; `pop` on a one-screen stack is a no-op; `push` unknown id throws; non-opaque top screen draws the one beneath it first; `MenuList.move` skips disabled items and wraps; `bar` with `frac` 0, 0.5, 1 and out-of-range values (clamped).

## Phase 3 — SDK and mod loading

### Task 10: SDK surface and built-in mod loading

**Files:** Create `src/sdk/index.ts`, `src/engine/mods/manifest.ts`, `resolve.ts`, `loader.ts`; tests `tests/engine/mods/manifest.test.ts`, `resolve.test.ts`, `loader.test.ts`.

**Interfaces — Produces:**
```ts
const SDK_VERSION = '0.1.0';
interface ModManifest { id: string; name: string; version: string; sdk: string;
  dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>;
  loadAfter?: string[]; entry?: string; description?: string; author?: string }
parseManifest(raw: unknown): ModManifest                 // zod; id /^[a-z0-9_]+$/, semver version, semver range sdk
resolveOrder(mods: ModManifest[], userOrder: string[], disabled: string[], sdkVersion: string):
  { order: string[]; rejected: { id: string; reason: string }[] }
  // rejects: sdk range mismatch, missing/unsatisfied dependency (transitively), dependency cycle (all members)
  // order: topological; ties broken by loadAfter, then userOrder, then id
interface ModApi { readonly modId: string; readonly sdkVersion: string;
  registries: { define<T>(kind: string, schema: z.ZodType<T>): void; add(kind: string, name: string, value: unknown): void;
                get<T>(kind: string, id: Id): T | undefined; resolve(kind: string, ref: Id | Tag): readonly Id[]; tag(kind: string, tag: Tag, ids: Id[]): void };
  events: { on(type: string, fn: (p: any) => void): void; emit(type: string, p?: unknown): void };
  systems: { add(name: string, order: number, tick: (w: World) => void): void };
  effects: { register(name: string, handler: EffectHandler): void };
  ui: { screen(name: string, s: Omit<Screen,'id'>): void; menuEntry(e: { label: string; screen: Id; order: number }): void };
  config: { define<T>(schema: z.ZodType<T>): () => T };       // getter reads current values; shown in Settings
  save: { define<T>(def: Versioned<T>, initial: () => T): { get(): T; set(v: T): void } };
  rng(label: string): Rng; log: { info(...a: unknown[]): void; warn(...a: unknown[]): void } }
type World = Pick<Simulation, 'entities' | 'events' | 'grid' | 'tickCount'> & { input: InputMap; stats(e: number): StatBlock }
type EffectHandler = (w: World, target: number, params: unknown, stacks: number) => void
type ModEntry = (api: ModApi) => void
createModApi(sim: Simulation, host: ModHost, modId: string): ModApi   // unqualified names are qualified with modId; everything registered is owned by modId
interface LoadedMod { manifest: ModManifest; data: Record<string, unknown>; entry?: ModEntry; builtIn: boolean }
loadMods(sim: Simulation, host: ModHost, mods: LoadedMod[], account: AccountSave):
  { loaded: string[]; failed: { id: string; reason: string }[] }
  // per mod: data first (Task 11), then entry(api); on throw: removeOwner(modId) from systems/events/registries, record failure, continue
```
`three` is not re-exported; `zod` is re-exported from the SDK as `z`.

- [ ] Tests: manifest with id `Bad-Id` rejected; `sdk: '^9.0.0'` rejected by `resolveOrder` with a reason naming both versions; A→B→A cycle rejects both and still loads unrelated C; missing dependency rejects dependant; disabled mods are not ordered and reject their hard dependants; optional dependency absent is fine; `loadAfter` honoured; entry that throws → listed in `failed`, its systems and registry entries are gone, later mods load (Review Focus 2); a mod calling `registries.add('enemies','goblin',…)` creates `modid:goblin`.

### Task 11: Data files, patches, effects pipeline

**Files:** Create `src/engine/mods/data.ts`; modify `loader.ts`; test `tests/engine/mods/data.test.ts`.

**Interfaces — Produces:**
```ts
// data/<kind>/<anything>.json  →  one entry object or an array of them
// entry: { "id": "goblin", ...fields }  |  { "patch": "core:goblin", "set"?, "append"?, "remove"? }
// data/tags/<kind>.json → { "#core:beasts": ["core:goblin", "wolf"] }
applyData(regs: Registries, modId: string, files: Record<string, unknown>): { errors: { file: string; message: string }[] }
interface EffectSpec { effect: Id; params?: unknown }       // zod: EffectSpecSchema, exported from the SDK
applyEffects(w: World, target: number, specs: readonly EffectSpec[], stacks: number, handlers: Registry<EffectHandler>): void
  // unknown effect id: logged once per id, skipped
```
- [ ] Tests: file for an undefined kind → error naming file and kind, other files still applied; unqualified id is namespaced with the mod id; patch from mod B onto `core:goblin` changes the value and `sourcesOf` shows B; patch that fails schema is reported and leaves the entry unchanged; tags file mixes qualified and unqualified ids; `applyEffects` with an unknown effect id does not throw and runs the remaining specs.

## Phase 4 — The game (`core` mod)

All files in this phase are under `src/mods/core/` and import only `@openascii/sdk`. Tests live in `tests/core/` and drive a `Simulation` with `core` loaded through `loadMods` (helper `tests/core/boot.ts` → `bootCore(seed): { sim, api, input }`).

### Task 12: Run skeleton — lanes, hero, scrolling, dash

**Files:** Create `mod.json`, `main.ts`, `run/config.ts`, `run/components.ts`, `run/scroll.ts`, `run/hero.ts`, `run/draw.ts`, `data/stats/base.json`, `data/classes/wanderer.json`; test `tests/core/run-movement.test.ts`.

**Interfaces — Produces:**
```ts
// run/config.ts — api.config.define; defaults: lanes 5, heroColumn 12, laneSwitchTicks 6, dashTicks 12, dashCooldownTicks 90, dashCharges 2
// components: 'pos' {x: number; lane: number}, 'hero' {dashLeft: number; dashCharges: number; dashCd: number; invulnerable: boolean},
//             'glyph' {ch: number; fg: number}, 'health' {hp: number}, 'scrolls' {}
// registries: 'stats' (StatDef), 'classes' { name: string; glyph: string; baseStats: Record<Id, number>; startingWeapons: Id[]; abilities: Id[]; tree: Id }
startRun(w: World, opts: { classId: Id; seed: number; slot: number }): void     // emits 'core:run_started'
// systems (order): core:input 100, core:scroll 200, core:draw 900
// stats defined: core:max_hp, core:move_speed, core:damage, core:attack_rate, core:pickup_range, core:xp_gain, core:luck
```
World x is in cells; everything with `scrolls` moves left by `biome.scrollSpeed / 60` per tick; entities with `x < -2` are destroyed.

- [ ] Tests: hero starts in the middle lane at `heroColumn`; `up` at lane 0 stays at 0; holding `down` moves one lane per `laneSwitchTicks`; dash sets `invulnerable` for `dashTicks` and consumes a charge; a third dash with 0 charges does nothing; charge returns after `dashCooldownTicks`; a `scrolls` entity at x=40 with scrollSpeed 6 is at x=34 after 60 ticks and is destroyed after passing `x < -2`.

### Task 13: Segments, enemies, auto-attack, pickups, XP

**Files:** Create `run/segments.ts` (pure), `run/spawn.ts`, `run/combat.ts`, `run/pickups.ts`, `run/xp.ts`, `data/enemies/*.json`, `data/weapons/*.json`, `data/segments/*.json`, `data/biomes/mire.json`; tests `tests/core/segments.test.ts`, `combat.test.ts`, `xp.test.ts`.

**Interfaces — Produces:**
```ts
// registries: 'enemies' { glyph; hp; speed; contactDamage; xp; coin; behavior: Id; tags? },
//   'behaviors' (script-registered: (w, e) => void; core ships core:march, core:lane_chaser, core:shooter),
//   'weapons' { cooldownTicks; damage; projectile: { glyph; speed; pierce }; targeting: 'lane' | 'nearest'; levels: EffectSpec[][]; evolvesTo?: { id: Id; requires: Tag | Id } },
//   'segments' { length: number; weight: number; minDifficulty: number; spawns: { at: number; lane: number | 'any'; ref: Id | Tag; kind: 'enemy' | 'hazard' | 'pickup' }[] },
//   'biomes' { name; scrollSpeed; length: number; segments: Tag; boss: Id; palette: Record<string, number>; difficulty: [number, number] }
planSegments(biome: Biome, segs: Registry<Segment>, rng: Rng): { id: Id; startX: number }[]   // fills biome.length, respects minDifficulty ramp, never repeats a segment twice in a row when ≥2 qualify
xpForLevel(level: number, cfg: XpConfig): number      // cfg defaults: base 5, growth 1.25, rounded
// events: 'core:enemy_killed' {enemy, id}, 'core:hero_damaged' {amount}, 'core:level_up' {level}, 'core:run_ended' {won, distance, kills, coins}
```
- [ ] Tests: `planSegments` is deterministic per seed, covers `[0, biome.length)` without gaps, and returns `[]` (not a hang) when the tag resolves to no segments; a `lane`-targeting weapon fires only at enemies in the hero's lane; projectile with `pierce: 1` hits two enemies; enemy at 0 hp emits `core:enemy_killed` once and drops xp; contact damage is skipped while `invulnerable`; hero hp ≤ 0 emits `core:run_ended` with `won:false` exactly once; collecting xp past the threshold emits `core:level_up` and carries the remainder; `xpForLevel(1) === 5`, `xpForLevel(2) === 6`.

### Task 14: In-run upgrades, synergies, evolutions, level-up screen

**Files:** Create `run/offers.ts` (pure), `run/upgrades.ts`, `run/effects.ts`, `screens/levelUp.ts`, `data/upgrades/*.json`, `data/synergies/*.json`; tests `tests/core/offers.test.ts`, `upgrades.test.ts`.

**Interfaces — Produces:**
```ts
// registries: 'upgrades' { name; desc; rarity: 'common'|'rare'|'epic'; weight: number; maxStacks: number; tags: Tag[];
//                          requires?: (Id|Tag)[]; excludes?: (Id|Tag)[]; effects: EffectSpec[] },
//   'synergies' { tag: Tag; threshold: number; effects: EffectSpec[]; name: string }
rollOffers(pool: Registry<Upgrade>, owned: ReadonlyMap<Id, number>, rng: Rng, count: number, luck: number): Id[]
  // excludes maxed, unmet requires, excluded; no duplicates; fewer than count if pool is short; luck scales rare/epic weight
takeUpgrade(w: World, hero: number, id: Id): void      // applies effects with stacks, re-evaluates synergies and weapon evolutions
// effect handlers: core:stat_mod {stat, op, value}, core:grant_weapon {id}, core:weapon_level {id|tag}, core:heal {amount}, core:on_event {event, effects}
// config: offerCount 3
```
- [ ] Tests: `rollOffers` never returns a maxed upgrade or one whose `requires` is unmet; returns 2 when only 2 are eligible and `[]` when none are; same seed → same offers; taking a `core:stat_mod` upgrade twice stacks; holding `threshold` upgrades sharing a tag applies the synergy once, not again on a further pick; weapon evolves when its `requires` is owned and the old weapon is removed; level-up screen pauses simulation ticks while open and resumes after a pick; with an empty offer list the screen is skipped and the hero is healed by the configured fallback amount.

### Task 15: Biome progression, boss, run summary, meta-currency

**Files:** Create `run/biome.ts`, `run/boss.ts`, `run/summary.ts`, `screens/summary.ts`, `screens/pause.ts`, `data/bosses/*.json`, second biome data; test `tests/core/run-flow.test.ts`.

**Interfaces — Produces:**
```ts
// registries: 'bosses' { name; glyphs: string[] /* multi-cell art rows */; hp; phases: { below: number; behavior: Id }[] }, 'runs' { biomes: Id[] }
// while a boss is alive scrolling stops; on boss death the next biome starts, or 'core:run_ended' {won:true}
metaReward(result: { won: boolean; distance: number; kills: number; coins: number }, cfg: RewardConfig): number
  // defaults: perDistance 0.1, perKill 1, perCoin 0.5, winBonus 100; floor
applyRunResult(slot: SlotSave, result: RunResult, reward: number): void     // runs++, wins, bestDistance, kills, metaCurrency
```
- [ ] Tests: reaching `biome.length` spawns the boss and stops scroll; boss phase switches when hp fraction drops below `below`; killing the last boss ends the run with `won:true`; `metaReward({won:false,distance:500,kills:20,coins:10})` → `75`; `applyRunResult` updates `bestDistance` only when larger; pause screen stops ticks and `back` resumes; quitting from pause counts as a loss and still pays the reward.

## Phase 5 — Menus, slots, meta progression

### Task 16: Main menu, characters, meta tree, settings

**Files:** Create `screens/title.ts`, `mainMenu.ts`, `characters.ts`, `metaTree.ts`, `settings.ts`, `credits.ts`, `data/trees/wanderer.json`, `lang/en.json`; modify `src/app/main.ts` (boot → title); tests `tests/core/menu.test.ts`, `metaTree.test.ts`.

**Interfaces — Produces:**
```ts
// registries: 'trees' { nodes: { id: string; name; desc; cost: number; requires: string[]; effects: EffectSpec[]; pos: [number, number] }[] }
// main menu entries (order): Play 10, Characters 20, Upgrades 30, Mods 40, Settings 50, Credits 60 — all added via api.ui.menuEntry
canBuy(tree: Tree, slot: SlotSave, nodeId: string): { ok: boolean; reason?: 'owned' | 'cost' | 'requires' }
buyNode(tree: Tree, slot: SlotSave, nodeId: string): void          // throws if !canBuy
// startRun applies the slot's owned tree nodes' effects to the hero before tick 0
// settings screen: one section per mod config schema (number, boolean, enum, string fields), key rebinding, renderer backend, reduced motion; persists to AccountSave.settings
```
- [ ] Tests: Play with no slots routes to Characters; Play/Upgrades are disabled entries until a slot is active; creating a slot in the first free index with a name and class sets it active; delete requires a second confirm and clears `activeSlot`; a 7th slot cannot be created; `canBuy` reasons for each case; buying deducts cost and persists after `saveAccount`→`loadAccount`; a hero started from a slot owning a `+10 core:max_hp` node has 10 more max hp; a menu entry registered by a second test mod appears in order; changing a config value in settings is visible through that mod's config getter.

## Phase 6 — Installable mods

### Task 17: Zip install, mod store, drag-and-drop, Mods screen

**Files:** Create `src/engine/mods/zip.ts`, `store.ts`, `src/app/dropInstall.ts`, `src/mods/core/screens/mods.ts`; modify `src/app/main.ts`, `loader.ts`; fixtures `tests/fixtures/mods/` (built in test setup with fflate: `valid-data`, `valid-script`, `bad-manifest`, `traversal`, `throws-on-load`, `not-a-zip`); tests `tests/engine/mods/zip.test.ts`, `store.test.ts`, `tests/core/mods-screen.test.ts`.

**Interfaces — Produces:**
```ts
const ZIP_LIMITS = { maxBytes: 50 * 1024 * 1024, maxEntries: 2000, maxUnpackedBytes: 200 * 1024 * 1024 };
interface ModPackage { manifest: ModManifest; data: Record<string, unknown>; lang: Record<string, Record<string, string>>;
                       assets: Record<string, Uint8Array>; script?: string; hasScript: boolean }
readModZip(bytes: Uint8Array): ModPackage        // throws ModZipError(code: 'not_zip'|'too_large'|'too_many_entries'|'unsafe_path'|'no_manifest'|'bad_manifest'|'bad_json'|'bad_encoding', detail)
  // a single top-level folder wrapping everything is accepted and stripped
describePackage(p: ModPackage, regs: Registries): { adds: Record<string, number>; patches: Id[]; hasScript: boolean; problems: string[] }
interface ModStore { list(): Promise<ModManifest[]>; put(bytes: Uint8Array): Promise<ModManifest>;   // replaces same id
                     get(id: string): Promise<Uint8Array | undefined>; remove(id: string): Promise<void> }
openModStore(kv: KV): ModStore
importScript(source: string): Promise<ModEntry>   // Blob URL + dynamic import, default export; URL revoked after import
```
Flow: `dropInstall` listens for `dragover`/`drop` on `window` → `readModZip` → push `core:mod_install` dialog showing `describePackage` output; when `hasScript`, the dialog shows the fixed line "This mod contains code that runs with full access to this page. Install only mods you trust." and defaults focus to Cancel → on confirm `store.put`, add to `account.mods.order`, prompt "Reload to apply". Mods screen: list with version, enabled toggle, move up/down, remove, load errors and patch conflicts (`sourcesOf` length > 2); "Apply" reloads the page.

- [ ] Tests (Review Focus 1): each fixture maps to its error code; an entry named `../x.json` or an absolute path → `unsafe_path`; bytes over `maxBytes` → `too_large` without unpacking; data file with invalid UTF-8 → `bad_encoding`; wrapped single-folder zip loads; `describePackage` counts adds per kind and lists problems for unknown kinds; `store.put` twice with the same id keeps one entry at the newer version; `remove` deletes bytes. Loader: `throws-on-load` fixture ends in `failed`, the menu still boots (Review Focus 2); disabled mod is not loaded; a data-only fixture adding an enemy to `#core:mire_enemies` makes it eligible for spawning.

### Task 18: Saves across mod changes, slot export/import

**Files:** Modify `src/engine/save/schema.ts`, `src/engine/mods/loader.ts`, `screens/characters.ts`; test `tests/engine/save-mods.test.ts`.

**Interfaces — Produces:**
```ts
reconcileAccount(a: AccountSave, loaded: { id: string; version: string }[], regs: Registries):
  { warnings: string[] }     // drops unknown ids from slots[].treeNodes and unlocks in the live copy; a slot whose classId is unknown is kept but flagged unplayable
exportSlot(a: AccountSave, index: number): string             // JSON incl. writtenWith
importSlot(a: AccountSave, index: number, json: string): void // decode through the codec; throws SaveError
```
`saveAccount` writes `writtenWith` from the loaded mod list and leaves `modData` sections of mods that are not loaded untouched.

- [ ] Tests (Review Focus 3): account saved with mod X's tree node and `modData.x`, then loaded without X → warning naming X, node absent from live state, `modData.x` byte-identical after a save; re-adding X restores its section through its own `migrate`; slot with a missing class shows as unplayable and cannot start a run; export→import round-trips; importing garbage throws and leaves the target slot unchanged.

## Phase 7 — Platform and shipping

### Task 19: Localisation and theme hooks

**Files:** Create `src/engine/i18n.ts`; modify `src/sdk/index.ts` (`api.t(key, vars?)`), core screens to use it; test `tests/engine/i18n.test.ts`.

**Interfaces — Produces:** `class I18n { add(locale: string, modId: string, table: Record<string,string>): void; t(key: string, vars?: Record<string, string|number>): string; setLocale(l: string): void }` — keys are `modid.key`; missing key returns the key; fallback locale `en`; later mods may override earlier keys.

- [ ] Tests: interpolation `{n}`; fallback to `en`; missing key echoes key; override order.

### Task 20: macOS bundle, e2e smoke, CI

**Files:** Create `src-tauri/` (Tauri v2, `tauri.conf.json`: product `OpenASCII`, identifier `dev.openascii.game`, window 1280×720, `dragDropEnabled: false` so HTML5 drop reaches the page, target `universal-apple-darwin`), `e2e/smoke.spec.ts`, `playwright.config.ts` (projects `chromium`, `webkit`), `.github/workflows/ci.yml` (ubuntu: typecheck, vitest, build, Playwright; macos-latest: `tauri build` and upload the `.app`).

**Interfaces — Produces:** scripts `e2e`, `tauri:build`. `window.__openascii = { backend, screen(), tick() }` exposed only when `import.meta.env.MODE !== 'production'` or `?debug` is present, for e2e.

- [ ] e2e: boot → `screen()` is `core:title`; Enter → `core:main_menu`; create a slot, start a run, `tick()` increases, backend is `webgpu` or `webgl2`; drop `valid-data.zip` (via `DataTransfer` in `page.evaluate`) → install dialog → confirm → after reload the mod is listed as enabled.
- [ ] Manual on a Mac (cannot run in CI containers): Safari and Chrome report `backend === 'webgpu'`; forcing WebGL2 in Settings works; the Tauri `.app` launches, renders, and accepts a dropped zip. Record the result in `docs/platforms.md`. Commit.

### Task 21: Example mod and modding guide

**Files:** Create `examples/mods/example-pack/` (`mod.json`, one enemy, one upgrade, one patch of a `core` enemy, `main.js` registering one effect handler and one menu entry), `scripts/pack-mod.mjs` (zips a folder), `docs/modding.md`, update `README.md`; test `tests/examples.test.ts`.

- [ ] Test: zip `examples/mods/example-pack` in memory, `readModZip` succeeds, `loadMods` with `core` + example reports it `loaded`, its enemy id resolves, its effect handler is registered.
- [ ] `docs/modding.md` covers: package layout, manifest fields, every registry kind with its schema (generated section from the zod schemas via `scripts/gen-schema-docs.mjs`), patch ops, tags, script API, load order and conflicts, the trust model, SDK versioning. Commit.

---

## Milestones

| After task | What runs |
|---|---|
| 9 | Grid on screen via WebGPU/WebGL2, keyboard-driven screen stack |
| 13 | Playable endless lane run with enemies and XP |
| 16 | Full loop: menu → slot → run → boss → summary → permanent upgrades |
| 18 | Drag-and-drop mods with safe saves |
| 21 | macOS app, CI, example mod and docs |
