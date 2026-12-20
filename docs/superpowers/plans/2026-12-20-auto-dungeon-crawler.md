# Auto Dungeon Crawler Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the lane runner with an automatic dungeon-crawling action RPG (hub ⇄ dungeon, persistent hero, loot, skills) drawn with an ASCII sprite engine whose 6×4 character models are plain text files.

**Architecture:** A new game-independent sprite engine in `src/engine/sprites/` (parser → models → instances/animator/tweens/effects/particles → scene drawing into `GridBuffer`), exposed through the SDK. The built-in `core` mod is rewritten against the SDK: pure modules for generation, combat maths and loot under `src/mods/core/game/`, systems under `src/mods/core/delve/`, hub under `src/mods/core/hub/`. Engine, mod loader, saves, menu shell, settings, i18n stay.

**Tech Stack:** TypeScript 7 strict, Vite, Vitest, three.js (unchanged renderer), zod, fflate, Playwright (Chromium locally; never run `playwright install`).

**Spec:** `docs/superpowers/specs/2026-12-20-auto-dungeon-crawler-design.md` (read it; the earlier `2026-12-19-…-design.md` still describes engine, mods, saves and shell). Guides: `docs/modding.md`, `docs/platforms.md`.

## Global Constraints

- Layers: `engine` → `sdk` → `mods`. `src/mods/**` imports only `@openascii/sdk` and its own files; `src/engine/**` never imports `three`; only `src/engine/mods/{loader,data,store}.ts` import `src/sdk` (`tests/layers.test.ts`). `src/engine/sprites/**` imports only other engine files.
- Ids are `namespace:name`, tags `#namespace:name`; mechanics reference tags.
- No tunable number inline in systems: config schemas (`api.config.define`, zod defaults), data files, or named constants.
- Every persisted shape: schema + `version` + `migrate` + a test in `tests/save-migrations.test.ts`; any change bumps the version.
- Per-tick and per-frame code does not allocate (reuse arrays/objects, pools, cached text).
- Simulation is deterministic for a seed; all randomness through `Rng` forks; animation time advances by simulation ticks.
- Strict TS incl. `noUnusedLocals`/`noUnusedParameters`.
- All user-facing text through language files, English and Russian (`tests/core/lang.test.ts` parity).
- The grid is 80×30. Default model size 6×4; maximum 16×8.
- Build is one `dist/index.html` that runs from `file://`.
- Names, creatures, items and art are original; nothing taken from an existing game. No AI model or tool names in file contents.
- Dark-fantasy look: no neon palette, no ship/laser glyphs.
- Commit trailers exactly:
  `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>` and
  `Claude-Session: https://claude.ai/code/session_01YUZBPFfBX6ixN2HFB6Lgmd`
- Verification per task: `npx tsc --noEmit`, the task's vitest files, full `npx vitest run` and `npm run build` before commit. Tasks that change what is on screen also do a headless Chromium check with screenshots.

## Review Focus

1. A hand-typed `.sprite` file with mistakes (ragged lines, tabs, missing colour layer, unknown role letter, frame taller than declared, CRLF, BOM, non-ASCII glyphs) → a problem with file and line, a fallback block on screen, never a throw in the frame loop. (Task 1, Task 8)
2. A creature whose model, palette or action is missing or was removed by a mod unload → drawn with the fallback model/`idle`, game continues. (Task 5, Task 8, Task 13)
3. An item, skill or dungeon in a save whose mod is no longer loaded → kept aside untouched, returned when the mod is back; never crashes equip/stat code. (Task 9, Task 15)
4. Game speed 3× with many enemies and a boss: same outcome as 1× for the same seed and inputs; no lost key presses. (Task 12, Task 13)
5. Hero dies on the same tick the last enemy dies / a stair is reached / the player presses leave → exactly one outcome, no duplicate rewards or penalties. (Task 12, Task 13)

---

## Phase A — Sprite engine (`src/engine/sprites/`)

### Task 1: Sprite file parser and model

**Files:** Create `src/engine/sprites/model.ts`, `src/engine/sprites/parse.ts`; Test `tests/engine/sprites/parse.test.ts`.

**Interfaces — Produces:**
```ts
export const SPRITE_LIMITS = { defaultW: 6, defaultH: 4, maxW: 16, maxH: 8, maxFrames: 64, maxActions: 32, maxBytes: 256 * 1024 };
export const STANDARD_ACTIONS = ['idle','walk','attack','cast','hurt','die'] as const;
export interface SpriteFrame { codes: Uint32Array; roles: Uint8Array; events: readonly string[]; attach: ReadonlyMap<string,{col:number,row:number}> } // codes 0 = blank; row-major w*h
export interface SpriteAction { name: string; fps: number; loop: boolean; frames: readonly SpriteFrame[] }
export interface SpritePalette { name: string; colors: Uint32Array } // index = role index
export interface SpriteModel { name: string; w: number; h: number; anchor: {col:number,row:number}; roles: readonly {letter:string,name:string}[]; palettes: readonly SpritePalette[]; actions: ReadonlyMap<string,SpriteAction>; attach: ReadonlyMap<string,{col:number,row:number}>; mirror: boolean; pairs: ReadonlyMap<number,number> }
export interface SpriteProblem { file: string; line: number; message: string }
export function parseSprite(text: string, file: string): { model: SpriteModel | null; problems: SpriteProblem[] }
export function fallbackModel(name: string): SpriteModel // 6×4 block of '?' with a single role
```
Format exactly as in the spec's "File format": header lines `sprite`, `size W H`, `anchor C R`, `nomirror`, `pair a b`, `attach name C R`; `palette <name>` block with `letter role #rrggbb` lines; `action <name> [fps N] [loop] [hit N]` followed by frames, each `--- art` block optionally followed by `--- colour` block, then optional `attach …` / `event <name>` lines. `#` starts a comment outside art blocks. `hit N` is sugar for `event hit` on frame N (1-based). Art lines padded right/bottom with blanks; space = blank. Colour letter `.` or space inherits role 0. Missing `idle` → problem and `model: null`. Other problems are non-fatal where a sensible reading exists.

- [ ] **Step 1: Write failing tests** — the spec's skeleton example parses to w 6, h 4, 2 idle frames, roles b/e/w, `attack` with `hit 2` giving `events ['hit']` on frame index 1; padding; `.` inherits; each Review Focus 1 input (tabs, CRLF, BOM, ragged, too tall → problem with correct line, still a model; unknown role letter → problem; size 17×4 → problem + null; >`maxBytes` → null; no `idle` → null); `parseSprite` never throws on 200 seeded random byte strings; `fallbackModel` has `idle`.
- [ ] **Step 2:** run, see fail. **Step 3:** implement. **Step 4:** pass. **Step 5:** commit.

### Task 2: Mirroring and palettes

**Files:** Create `src/engine/sprites/mirror.ts`, `src/engine/sprites/palette.ts`; Test `tests/engine/sprites/mirror.test.ts`.

**Interfaces — Consumes** Task 1 types. **Produces:**
```ts
export const DEFAULT_PAIRS: readonly [string,string][] // / \  ( )  < >  [ ]  { }  d b  q p
export function mirrorModel(m: SpriteModel): SpriteModel // precomputed left-facing copy: columns reversed, paired code points swapped, anchor and attach columns mirrored; identity when m.mirror === false
export const PaletteDefSchema // zod: { roles: Record<roleName, '#rrggbb'> }  (data/palettes/*.json)
export function resolvePalette(m: SpriteModel, named: string | undefined, def: PaletteDef | undefined): Uint32Array // by role index; unknown roles keep the model's first palette colour
```
- [ ] Tests: mirror twice = original; `/` ↔ `\`; model-declared `pair`; `nomirror`; attach point col `c` → `w-1-c`; palette override by role name, missing role falls back; then implement, pass, commit.

### Task 3: Animator

**Files:** Create `src/engine/sprites/animator.ts`; Test `tests/engine/sprites/animator.test.ts`.

**Produces:**
```ts
export const ACTION_PRIORITY: Readonly<Record<string, number>> // die 4, hurt 3, attack 2, cast 2, walk 1, idle 0; unknown 1
export interface AnimState { action: string; frame: number; ticksInFrame: number; speed: number; queued: string | null; fallback: string; done: boolean }
export function newAnimState(): AnimState
export function play(s: AnimState, m: SpriteModel, action: string, opts?: { force?: boolean; fallback?: string }): boolean // false when refused by priority; missing action → 'idle'
export function queue(s: AnimState, action: string): void
export function stepAnim(s: AnimState, m: SpriteModel, tickHz: number, onEvent: (name: string) => void): void // advances one simulation tick
```
Frame duration = `tickHz / (fps × speed)` ticks, accumulated without drift. A one-shot ending plays `queued`, else `fallback`; `die` ends with `done = true` holding its last frame. Events of a frame fire once on entering it.

- [ ] Tests: loop wraps; one-shot returns to idle; `hit` event fires exactly once on frame 2 and on the right tick at fps 10 / 60 Hz; speed 2 halves durations; priority (walk cannot interrupt attack, hurt can, `force` can); queue; missing action → idle; `die` holds; `stepAnim` does not allocate (assert via a stable object identity + no closures created: pass the same `onEvent`). Implement, pass, commit.

### Task 4: Tweens

**Files:** Create `src/engine/sprites/tween.ts`; Test `tests/engine/sprites/tween.test.ts`.

**Produces:**
```ts
export const TweenPresetSchema // zod: { dx: number; dy: number; ticks: int>0; ease: 'linear'|'out'|'in'|'inout'|'bounce'; returnTicks?: int>=0; shake?: number }
export type TweenPreset = z.infer<typeof TweenPresetSchema>
export const DEFAULT_TWEENS: Readonly<Record<string, TweenPreset>> // lunge, knockback, bob, shake, dropIn, rise
export interface TweenSlot { preset: TweenPreset | null; t: number; dir: 1 | -1 }
export function startTween(slot: TweenSlot, preset: TweenPreset, dir: 1 | -1): void
export function stepTween(slot: TweenSlot, out: { dx: number; dy: number }, rngShake: () => number): void // writes offset; clears slot when finished
```
- [ ] Tests: lunge goes out and returns to 0,0; dir −1 mirrors dx; shake bounded by amplitude and deterministic with a seeded source; finished slot yields 0,0. Implement, pass, commit.

### Task 5: Instances, attachments, effects, drawing

**Files:** Create `src/engine/sprites/instance.ts`, `src/engine/sprites/effects.ts`, `src/engine/sprites/draw.ts`; Test `tests/engine/sprites/draw.test.ts`.

**Consumes:** Tasks 1–4; `GridBuffer` (`src/engine/grid.ts`, `put(x,y,code,fg,bg?)` — check the real signature).

**Produces:**
```ts
export const SPRITE_INSTANCE_LIMITS = { maxAttachments: 4, maxEffects: 4 };
export interface SpriteEffectDef { apply(code: number, fg: number, cellIndex: number, t: number, param: number): number /* returns fg, or -1 to skip the cell */; ticks: number }
export const BUILTIN_EFFECTS: Readonly<Record<string, SpriteEffectDef>> // tint, flash, fade, dissolve, silhouette, scramble
export interface SpriteInstance { model: SpriteModel; left: SpriteModel; palette: Uint32Array; x: number; y: number; facing: 1 | -1; layer: number; visible: boolean; anim: AnimState; tweens: TweenSlot[]; attachments: Attachment[]; effects: ActiveEffect[]; }
export interface Attachment { point: string; inst: SpriteInstance; behind: boolean }
export class SpritePool { constructor(capacity: number); acquire(model: SpriteModel, palette: Uint32Array): SpriteInstance; release(i: SpriteInstance): void; readonly live: number }
export function attach(base: SpriteInstance, point: string, child: SpriteInstance, behind?: boolean): boolean
export function addEffect(i: SpriteInstance, def: SpriteEffectDef, param: number): void
export function stepInstance(i: SpriteInstance, tickHz: number, onEvent: (i: SpriteInstance, name: string) => void, shake: () => number): void // anim, tweens, effects, attachments
export function drawInstance(g: GridBuffer, i: SpriteInstance, camX: number, clip: { x0: number; y0: number; x1: number; y1: number }): void
```
Placement: the anchor cell of the current frame sits at `(round(x + dx) − camX, round(y + dy))`. Blank cells (code 0) are not written. Attachment position = base's attach point for the current frame (frame-level overrides model-level; mirrored when facing −1); a missing point → attachment not drawn. Effects run in order; `dissolve` hides cells in an order fixed by cell index hash so it is deterministic.

- [ ] Tests: draws only non-blank cells; anchor placement; clipping at all four edges; facing −1 uses mirrored art; attachment follows a per-frame hand point through `attack` and mirrors; attachment `behind` is overdrawn by base; flash changes fg for its duration then expires; dissolve reaches fully hidden by its last tick; pool reuse returns a reset instance and `acquire` beyond capacity returns the fallback-safe behaviour you document (grow once, warn once); missing model action → idle (Review Focus 2). Implement, pass, commit.

### Task 6: Particles and floating text

**Files:** Create `src/engine/sprites/particles.ts`; Test `tests/engine/sprites/particles.test.ts`.

**Produces:**
```ts
export const EmitterDefSchema // zod: { glyphs: string; colors: '#rrggbb'[]; count: [min,max]; speed: [min,max]; angle: [deg,deg]; gravity: number; life: [minTicks,maxTicks]; layer?: number }
export class ParticleSystem { constructor(capacity: number); emit(def: EmitterDef, x: number, y: number, rng: Rng): void; text(s: string, x: number, y: number, fg: number, ticks: number): void; step(): void; draw(g: GridBuffer, camX: number, clip: Clip): void; readonly live: number; clear(): void }
```
Structure-of-arrays storage; when full, the oldest particle is replaced. Floating text rises one row per configured ticks and fades by colour ramp; text strings are pre-split to code points on `text()` (allowed to allocate there, not in `step`/`draw`).

- [ ] Tests: count within range; gravity bends trajectory; life expiry; capacity replacement; deterministic for a seed; text rises and expires. Implement, pass, commit.

### Task 7: Scene

**Files:** Create `src/engine/sprites/scene.ts`, `src/engine/sprites/index.ts` (barrel); Test `tests/engine/sprites/scene.test.ts`.

**Produces:**
```ts
export interface Backdrop { draw(g: GridBuffer, camX: number, clip: Clip): void }
export class SpriteScene {
  constructor(opts: { instances: number; particles: number; tickHz: number });
  readonly particles: ParticleSystem; camX: number; clip: Clip; backdrop: Backdrop | null;
  add(model: SpriteModel, palette: Uint32Array): SpriteInstance; remove(i: SpriteInstance): void;
  step(rng: Rng, onEvent: (i: SpriteInstance, name: string) => void): void;
  draw(g: GridBuffer): void; // backdrop, instances sorted by layer then y, particles
  clear(): void;
}
```
Sorting uses an insertion sort over a persistent array (nearly sorted frame to frame).

- [ ] Tests: draw order by layer then y; camera offset; removed instance not drawn and returned to pool; `clear`; a scene with 40 instances (each 2 attachments) and 200 particles: `step`+`draw` 600 times under a generous time bound and with no growth of pool/array capacities (capacity fields unchanged). Implement, pass, commit.

### Task 8: Sprites in mods, SDK, and the Bestiary

**Files:** Modify `src/engine/mods/zip.ts` (accept `sprites/*.sprite` as text, same path/size rules, listed in `ModPackage.sprites: {path,text}[]`), `src/engine/mods/loader.ts` (parse, register, collect problems into `dataErrors`), `src/sdk/index.ts` (registries `sprites`, `palettes`, `emitters`, `sprite_effects`, `tweens`; `api.sprites`), `src/mods/core/index.ts` (glob `./sprites/*.sprite` as raw text), `src/app/dropInstall.ts` + `src/app/main.ts` (a dropped single `.sprite` file → preview, never installed); Create `src/mods/core/screens/bestiary.ts`, `src/mods/core/sprites/{fallback,test_dummy}.sprite`; Tests `tests/engine/mods/sprites.test.ts`, `tests/core/bestiary.test.ts`; update `docs/modding.md` generated section via `npm run schema-docs`.

**Produces (SDK):**
```ts
api.sprites: {
  model(id: Id): SpriteModel;               // fallback model when unknown; warns once per id
  palette(model: SpriteModel, id?: Id | string): Uint32Array;
  scene(opts?: { instances?: number; particles?: number }): SpriteScene;
  problems(): readonly SpriteProblem[];
  preview(text: string, file: string): { model: SpriteModel | null; problems: SpriteProblem[] }; // not registered
}
// also exported from the SDK module and present in api.sdk: play, queue, attach, addEffect, startTween, BUILTIN_EFFECTS, DEFAULT_TWEENS, STANDARD_ACTIONS, SPRITE_LIMITS
```
Sprite id = `<modId>:<file name without extension>`. A later mod's sprite with the same id replaces it (reported as a conflict like data). Unloading a mod removes its sprites; instances already using them keep drawing their model until released.

**Bestiary** (`core:bestiary`, main-menu entry, order between Mods and Settings): list of models on the left; right pane plays the selected model at grid scale; keys: up/down model, left/right action, `p` palette, `m` mirror, `e` cycle effect, `.` step one frame while paused, confirm toggles pause; shows w×h, frame n/N, events of the current frame, attachment points (toggle), and parse problems for the selected model. Dev server: `import.meta.hot` re-parses edited core sprites and the viewer updates without reload.

- [ ] **Steps:** failing tests — zip with `sprites/a.sprite` loads and `api.sprites.model('m:a')` returns it; a broken sprite → `dataErrors` entry with file and line + fallback model (Review Focus 1); `sprites/../x`, 17×9 model, oversized file rejected per rules; unload removes; id replacement by a later mod; trust dialog unchanged for data+sprites-only zips (no script → no trust line); Bestiary: navigating changes model/action, shows problems, step-frame works, dropped-file preview appears and is not in the registry. Implement; headless Chromium screenshot of the Bestiary; full verification; commit.

---

## Phase B — The game

File layout for core (replaces `src/mods/core/run/`, `meta/`, `data/*`, and the run-related screens):

```
src/mods/core/
  game/        pure, no world access: defs.ts (zod schemas for every kind), stats.ts, damage.ts,
               generate.ts, loot.ts, items.ts, progression.ts, hero.ts (HeroSave helpers)
  delve/       systems + state: context.ts, components.ts, start.ts, walk.ts, ai.ts, attack.ts,
               projectiles.ts, skills.ts, loot.ts, features.ts, boss.ts, flow.ts, hud.ts, backdrop.ts
  hub/         hub.ts (scene screen), smith.ts, alchemist.ts, mentor.ts, stash.ts, heroScreen.ts,
               portal.ts, summary.ts
  screens/     shell screens kept: title, mainMenu, characters, classSelect, settings, schemaForm,
               mods, modInstall, credits, pause, text, frame, bestiary; new: bag.ts, fork.ts
  data/<kind>/*.json, sprites/*.sprite, lang/{en,ru}.json
```

### Task 9: Remove the runner; hero save; skeleton to an empty hub

**Files:** Delete `src/mods/core/run/**`, `src/mods/core/meta/**`, `src/mods/core/screens/{levelUp,summary,metaTree,run}.ts`, `src/mods/core/data/**`, runner tests under `tests/core/` (`combat, offers, run-flow, run-movement, segments, upgrades, xp, metaTree, third-party, arena`), runner e2e cases; Modify `src/engine/save/schema.ts`, `src/mods/core/main.ts`, `screens/{characters,classSelect,mainMenu,menus}.ts`, `src/app/main.ts` (dev params), `tests/core/boot.ts`, `tests/save-migrations.test.ts`, `examples/**` + `tests/examples.test.ts` (reduce the example pack to what still loads; it is rewritten in Task 20), `e2e/*.spec.ts`; Create `src/mods/core/game/{defs,hero,stats}.ts`, `src/mods/core/hub/hub.ts`, `data/{classes,stats,damage_types}/*.json`; Tests `tests/core/hero-save.test.ts`.

**Produces:**
```ts
// engine: AccountSaveDef version 3. SlotSave becomes
export interface SlotSave { name: string; classId: Id; hero: unknown /* owned by core via Versioned */; parked: unknown[]; counters: Record<string, number>; createdAt: number }
export interface AccountSave { /* existing fields */ stash: unknown[]; parkedStash: unknown[] }
// core game/hero.ts
export const HeroSaveDef: Versioned<HeroSave> // version 1
export interface HeroSave { level: number; xp: number; gold: number; materials: Record<Id, number>; skillPoints: number; tree: Record<Id, number>; skillSlots: (Id | null)[]; equipped: Partial<Record<EquipSlot, ItemInstance>>; bag: (ItemInstance | null)[]; potion: { heal: number; charges: number }; unlocked: Record<Id /*dungeon*/, number /*deepest depth*/>; }
export type EquipSlot = 'weapon'|'offhand'|'helm'|'armour'|'amulet'|'ring1'|'ring2'
export interface ItemInstance { base: Id; ilvl: number; rarity: 'common'|'magic'|'rare'|'unique'; unique?: Id; affixes: { id: Id; rolls: number[] }[]; upgrade: number }
export function newHero(classId: Id, cls: ClassDef): HeroSave
// registries defined by core now: classes, stats, damage_types (others arrive with their tasks)
```
Migration 2→3 (spec "Migration"): each used slot keeps `name`; `classId` = `core:warden` (the default melee class id); `hero` = `newHero` with `gold = min(coins, MIGRATED_GOLD_CAP)` where `MIGRATED_GOLD_CAP = 500`; old tree/unlocks/counters dropped; `stash: []`. Starter classes: `core:warden` (melee) and `core:hexwright` (caster) — names original; base stats in data. Damage types: physical, fire, cold, poison, shadow. Stats: life, mana, mana_regen, damage (per type), attack_speed, armour, resist (per type), crit_chance, crit_mult, block, life_on_hit, move_speed, find_gold, find_items, cooldown_rate.

Hub at this stage: a framed screen titled with the hero's name/class/level and one working post, "Leave to menu". `core:start_run` and all runner events are gone; `core:hub` is where "Play" leads after slot/class selection.

- [ ] **Steps:** failing tests — v2 account with two used slots migrates as specified (name kept, gold capped, class warden, stash empty), v1→v2→v3 chain, garbage → `SaveError`; `newHero` shape; reconcile parks a slot whose class is unknown (existing rule) ; boot → title → menu → create character → hub; tests/layers still pass; lang parity. Remove runner code, implement, update e2e to the new boot flow, full verification, commit.

### Task 10: Starter art set and look

**Files:** Create `src/mods/core/sprites/*.sprite` — heroes `warden`, `hexwright` (all six actions; attach points `hand`, `head`, `back`); enemies `corpse`, `skeleton`, `skeleton_archer`, `bat_swarm`, `cultist`, `rat_pack`, `slime`, `ghost`, `brute`, `mimic` (at least idle, walk, attack or cast, hurt, die); bosses `gravelord` (12×8), `deep_maw` (14×8); hub `smith`, `alchemist`, `mentor`, `stash_chest`, `portal`; attachments `sword`, `staff`, `shield`, `bow`, `helm`, `aura_elite`; projectiles/props `arrow`, `bolt`, `door`, `stairs`, `torch`, `shrine`, `chest`; Create `data/palettes/*.json` (base palette roles + at least two recolours used by enemies, e.g. frost skeleton, plague corpse), `data/emitters/*.json` (hit_spark, blood, dust, embers, magic), `src/mods/core/look.ts` (named colour constants for UI/backdrop: bone, rust, moss, torch, blood, magic, shadow); Test `tests/core/art.test.ts`.

- [ ] **Steps:** tests — every `.sprite` in core parses with zero problems; every required action exists per category above; every `attack`/`cast` has a `hit` event; heroes define `hand`/`head`; all models mirror without unpaired characters among the default pairs (assert mirrored twice equals original); every palette role referenced exists; no colour constant in `look.ts` is a saturated neon (assert HSV saturation×value below a named threshold except `blood` and `magic`). Draw the set (original designs; readable silhouettes at 6×4; walk = 2–4 frames, attack = 3–5 with wind-up, die = 3–5 collapsing). Headless Chromium screenshots of the Bestiary for each model saved to the scratchpad; look at them and fix unreadable ones. Commit.

### Task 11: Dungeon generation (pure)

**Files:** Create `src/mods/core/game/generate.ts`, `data/dungeons/{crypt,sunken_mine}.json`, `data/rooms/*.json`, `data/room_features/*.json`, extend `game/defs.ts`; Test `tests/core/generate.test.ts`.

**Produces:**
```ts
export const DungeonDefSchema // { name; rooms: Tag; bossEvery: int (default 5); bosses: Ref[]; floorRooms: [min,max]; scaling: { life: number; damage: number; ilvlPerDepth: number; xp: number }; backdrop: Id; palette?: Id }
export const RoomDefSchema    // { kind: 'fight'|'elite'|'shrine'|'treasure'|'cursed'|'rest'|'stairs'|'boss'; width: int (columns, 60..240); packs?: { enemies: Ref|Tag; count: [min,max]; at: [fromFrac,toFrac] }[]; feature?: Ref; weight: number; minDepth?: int }
export interface RoomPlan { def: Id; kind: RoomKind; seed: number; doors: DoorPlan[] } // doors lead to next rooms
export interface DoorPlan { label: RoomKind; room: number /* index into FloorPlan.rooms */ }
export interface FloorPlan { depth: number; rooms: RoomPlan[]; start: number }
export function generateFloor(dungeon: DungeonDef, depth: number, rooms: readonly [Id, RoomDef][], rng: Rng): FloorPlan
```
Rules: a floor is a directed graph of `floorRooms` steps; every non-final step offers 2–3 doors with distinct kinds where the pool allows; the last step is `stairs`, or `boss` when `depth % bossEvery === 0` (then stairs after it); at most one `rest` and one `treasure` per floor; `minDepth` respected; every room reachable; same seed → same plan.

- [ ] **Steps:** tests for each rule over 500 seeds × depths 1..12 for both dungeons, determinism, an empty/too-small pool → falls back to a plain fight room without throwing. Implement, data (12 templates per dungeon), commit.

### Task 12: Delve skeleton — walk, rooms, forks, stairs, checkpoints, speed

**Files:** Create `src/mods/core/delve/{context,components,start,walk,flow,hud,backdrop}.ts`, `screens/{fork,pause}.ts` (pause adapted), `data/backdrops/*.json`; Modify `hub/hub.ts` (temporary "Enter crypt" post), `src/app/game.ts` (speed multiplier → ticks per frame), `src/sdk/index.ts` (`api.time.setSpeed(n)`, `api.time.speed()`); Tests `tests/core/delve-flow.test.ts`, `tests/app/speed.test.ts`.

**Produces:**
```ts
// events: 'core:delve_start' {slot, dungeon, depth, seed}, 'core:room_entered' {index, kind}, 'core:room_cleared', 'core:fork' {doors}, 'core:door_chosen' {door}, 'core:floor_done' {depth}, 'core:delve_end' {reason: 'left'|'died'|'closed', depth, kept, lost}
// components (public contract, documented): 'core:pos' {x: number; w: number}, 'core:unit' {team: 0|1; sprite: SpriteInstance|null; engaged: boolean}, 'core:delve' (singleton: dungeon, depth, floor: FloorPlan, room, phase: 'walk'|'fight'|'fork'|'stairs'|'ended', found: {gold, materials, items, xp}, checkpoint: {...})
// config (core): heroScreenX 18, walkSpeed (cols/s), engageRange, speeds [1,2,3], deathLossShare 0.5
```
Flow: start → room 0 → hero walks right (camera follows; backdrop scrolls) → at the room's end: if doors > 1 open the fork screen (pauses sim), else continue → stairs room opens "Descend / Return to hub" → return emits `delve_end left`. Game saves the hero at every stairs room (checkpoint). Closing mid-floor (Task 9 boot) restores the checkpoint. Speed key cycles `speeds`; the app runs N ticks per frame-step, input tick channel cleared after each tick (existing two-channel rule). HUD: life/mana bars, depth, gold found, speed indicator, skill slot placeholders. Dev: `?delve=<dungeon>&depth=N&seed=S` under `?debug`.

- [ ] **Steps:** tests — a scripted delve with empty rooms reaches stairs, choosing doors by index; checkpoint written at stairs and `unlocked[dungeon]` raised on first reach; leave returns to hub with found gold added; same seed + inputs at speed 1 and 3 give identical `delve` snapshots at the same tick count (Review Focus 4); a key pressed during a 3-tick frame acts once; pause stops ticks. Implement; Chromium screenshot of a walking hero in a room and of the fork screen; commit.

### Task 13: Combat — enemies approach and attack

**Files:** Create `src/mods/core/game/damage.ts`, `delve/{ai,attack,projectiles}.ts`, `data/enemies/*.json`, `data/ai/…` (if data-driven parameters), extend defs; Tests `tests/core/damage.test.ts`, `tests/core/combat.test.ts`.

**Produces:**
```ts
export const EnemyDefSchema // { name; sprite: Id; palette?: Id; tags?: Tag[]; life; ai: Id ('core:melee'|'core:ranged'|'core:caster'|…); attack: { damage: number; type: Id; interval: number /*s*/; range: number /*cols*/; windup: number /*s*/; projectile?: { sprite: Id; speed: number } ; cast?: EffectSpec[] }; speed: number; xp: number; loot?: Ref; resist?: Record<Id, number>; armour?: number }
export function resolveHit(att: HitInput, def: DefenceInput, rng: Rng): HitResult // pure: crit, block, armour (physical), resist by type, min 1 unless blocked; { amount, crit, blocked }
// registry kind 'ai': (w: World, e: number) => void, extension point (isolated with try/catch → host:mod_failed, as behaviours were)
// events: 'core:hit' {src, dst, amount, type, crit, blocked}, 'core:killed' {e, def, by}, 'core:hero_died'
// config: meleeSlots 2, queueGap 1, maxEnemiesOnScreen 8
```
Rules (spec "Combat model"): enemies spawn from the room's packs at their positions; melee advance until adjacent to the hero or to the unit ahead; only the first `meleeSlots` strike; ranged stop at range and fire travelling projectiles; casters place telegraphed ground hazards (warn N ticks, then damage) or buff allies. Damage lands on the attacker's `hit` frame event; the animator's attack duration is scaled so the wind-up matches `windup`. The hero auto-attacks the nearest enemy in weapon range, stops walking while any enemy is within `engageRange`. On hit: `hurt` anim, flash effect, knockback tween (small), blood/spark emitter, floating damage number. On death: `die` anim with dissolve, then entity removed. Hero death → `core:hero_died` → `delve_end died` with `deathLossShare` applied to found gold/materials (items and xp kept).

- [ ] **Steps:** tests — `resolveHit` table (armour, resist incl. >100% clamp, crit, block, min 1); melee queue never exceeds `meleeSlots` strikers and units never overlap; ranged projectile travels and hits or misses a dead target harmlessly; caster telegraph warns before damage; hero stops, fights, resumes; enemy with missing sprite/ai uses fallback and still fights (Review Focus 2); hero and last enemy dying on the same tick → exactly one `delve_end died`, no room clear reward (Review Focus 5); throwing third-party `ai` is isolated and its mod unloaded; determinism across speeds with a full room. Implement with 10 starter enemies in data; Chromium screenshots mid-fight; commit.

### Task 14: Skills, mana, potion

**Files:** Create `delve/skills.ts`, `data/skills/*.json`, extend defs and HUD; Tests `tests/core/skills.test.ts`.

**Produces:**
```ts
export const SkillDefSchema // { name; desc; class?: Ref|Tag; cost: number; cooldown: number /*s*/; anim: 'attack'|'cast'; effects: EffectSpec[]; ranks?: { perRank: Record<string, number> }; icon: string /* 1–2 glyphs */ }
// effect handlers registered by core (extension point 'effects'): core:damage_area {range, damage, type}, core:damage_target, core:shield {amount, seconds}, core:heal, core:buff {stat, op, value, seconds}, core:summon {enemy/ally def, count, seconds}, core:projectile, core:stun {seconds}
// input actions: skill1..skill3 (keys 1,2,3), potion (q), speed (tab), bag (b)
```
Six active skills per class (original names), using the handlers above. A skill fires on its animation's `hit` event; refused with a HUD blink when on cooldown or short of mana. Mana regenerates by stat. Potion: heals `hero.potion.heal` share of max life, `charges` per delve.

- [ ] **Steps:** tests — each handler; cooldown and mana gating; rank scaling; potion charges; skill press during a fork/pause ignored; unknown effect id warns once and is skipped. Implement; commit.

### Task 15: Loot, items, equipment, bag

**Files:** Create `src/mods/core/game/{items,loot}.ts`, `delve/loot.ts`, `screens/bag.ts`, `hub/heroScreen.ts`, `data/{items,affixes,uniques,loot_tables,materials}/*.json`; Modify `game/hero.ts`, `engine/save/schema.ts` only if the parked shape needs it (then bump); Tests `tests/core/items.test.ts`, `tests/core/loot.test.ts`.

**Produces:**
```ts
export const ItemBaseSchema // { name; slot: 'weapon'|'offhand'|'helm'|'armour'|'amulet'|'ring'; twoHanded?: boolean; implicit: ModifierSpec[]; tags?: Tag[]; sprite?: Id /* attachment model */; weapon?: { damage: [min,max]; type: Id; interval: number; range: number } }
export const AffixDefSchema // { name; kind: 'prefix'|'suffix'; slots: string[]; tags?: Tag[]; minIlvl: int; weight: number; mods: { stat: Id; op: ModOp; range: [min,max] }[] }
export const UniqueDefSchema // { name; base: Ref; minIlvl; mods: ModifierSpec[]; flavour: string }
export function rollItem(ctx: LootCtx, ilvl: number, rng: Rng): ItemInstance // rarity by weights + find_items; magic 1–2 affixes, rare 3–4, never duplicate affix
export function itemModifiers(it: ItemInstance, regs): Modifier[] | null // null when base/affix missing (parked)
export function equip(h: HeroSave, bagIndex: number, regs): EquipResult // two-handed blocks off-hand; swaps into bag; refuses when bag full
export function applyEquipment(stats: StatBlock, h: HeroSave, regs): void // source 'equip:<slot>'
export const BAG_SIZE = 24
```
Drops: gold piles and items appear as small props where the enemy died, collected when the hero walks over them; bag full → item left behind with a notice. Equipped weapon/off-hand/helm show on the hero as attachments. Items referencing a missing base/affix/unique are moved to `slot.parked` / `account.parkedStash` at reconcile and restored when resolvable (Review Focus 3). Content: 18 bases, 30 affixes, 8 uniques, materials (2–3 kinds).

- [ ] **Steps:** tests — roll determinism, affix eligibility by slot/ilvl, rarity counts, no duplicates; modifiers applied and removed on unequip; two-handed rule; bag full; parked item round-trip when its mod is unloaded then back; item compare text. Implement bag/hero screens; screenshot; commit.

### Task 16: Room features and elites

**Files:** Create `delve/features.ts`, `data/enemy_modifiers/*.json`, fill `data/room_features/*.json`; Tests `tests/core/features.test.ts`.

**Produces:** registry kind `room_features` with handler extension point `(w, room) => void`; core features: `shrine_might`, `shrine_ward`, `shrine_fortune` (timed buffs, also refill one potion charge), `chest` (loot roll), `cursed_chest` (better loot + spawns an elite pack), `rest` (heal share of life/mana). `EnemyModifierSchema { name; mods: ModifierSpec[]; effects?: EffectSpec[] (on death / on hit); aura: Id; palette?: Id; nameAffix: string }`; six modifiers (e.g. swift, shielded, volatile (explodes on death), vampiric, frostbound, many). Elite = base enemy + 1–2 modifiers, scaled life, guaranteed drop, aura attachment.

- [ ] Tests for each feature and modifier, elite composition, a throwing third-party feature handler isolated. Implement; commit.

### Task 17: Bosses

**Files:** Create `delve/boss.ts`, `data/bosses/*.json`; Tests `tests/core/boss.test.ts`.

**Produces:** `BossDefSchema { name; sprite; life; phases: { below: number /*life frac*/; ai: Id; attack: …; summon?: { enemies: Ref|Tag; count; every: number }; enrage?: ModifierSpec[] }[]; loot: Ref; xp }`; events `core:boss_spawned`, `core:boss_phase {index}`, `core:boss_killed`. Boss room: boss enters with `dropIn`, HUD boss life bar with name, phase switch plays `cast` + shake; boss kill guarantees a rare-or-better drop and opens stairs. Two bosses: Gravelord (crypt: summons skeletons, sweeping melee), Deep Maw (mine: ranged spit, enrage).

- [ ] Tests: phase thresholds each fire once even on overkill; summons capped by `maxEnemiesOnScreen`; kill → stairs; determinism. Implement; screenshot; commit.

### Task 18: Progression — experience, levels, skill trees, depth scaling

**Files:** Create `src/mods/core/game/progression.ts`, `hub/mentor.ts`, `data/skill_trees/*.json`; Tests `tests/core/progression.test.ts`.

**Produces:**
```ts
export function xpForLevel(level: number, cfg): number; export function grantXp(h: HeroSave, amount: number, cls: ClassDef, cfg): { levels: number }
export const SkillTreeSchema // { class: Ref; nodes: { id; name; desc; pos: [col,row]; max: int; requires?: Id[]; minLevel?: int; grants: ({ skill: Ref } | { mods: ModifierSpec[] }) }[] }
export function canRank(h, tree, nodeId): Refusal | null; export function rankUp(h, tree, nodeId): void; export function respecCost(h, cfg): number
export function scaleEnemy(def: EnemyDef, dungeon: DungeonDef, depth: number): ScaledEnemy // life, damage, xp by dungeon.scaling; ilvl = 1 + depth*ilvlPerDepth
```
About 20 nodes per class incl. the six actives; node requirement cycles rejected at load with a problem. Mentor screen: tree canvas with cursor, rank up, assign unlocked actives to the three slots, respec for gold. Level-up during a delve: floating "LEVEL UP", life/mana refilled.

- [ ] Tests: xp curve monotonic; level grants point; requires/minLevel/max; cycle rejection; respec refunds; slot assignment rules; scaling monotonic in depth. Implement; screenshot; commit.

### Task 19: The hub

**Files:** Modify `hub/hub.ts`; Create `hub/{smith,alchemist,stash,portal,summary}.ts`, `data/vendors/*.json`; Tests `tests/core/hub.test.ts`, `tests/core/smith.test.ts`.

**Produces:** registry kind `vendors` `{ name; sprite; palette?; screen: Id; order: number; x?: number }` — mods can add a post. Hub scene: backdrop (ground line, buildings, torches), hero idle/walking to the selected post, vendor models with `idle`; left/right moves the cursor (hero walks there), confirm opens the post's screen, back returns to menu. Smith: upgrade item (`upgrade+1`, cost curve in config, scales implicit/weapon damage), reroll one chosen affix (materials), salvage (item → materials by rarity). Alchemist: potion heal/charges ranks; tonics (one-delve buffs) as data. Stash: 48 cells, account-wide, move between bag and stash. Portal: list unlocked dungeons (second dungeon unlocks at crypt depth 5) and starting depths (every checkpointed depth). Summary screen shown on return/death: depth, kills, items found, gold kept/lost.

- [ ] Tests: each transaction (cost paid, refusal when short, result); stash shared across slots; portal lists; vendor from a test mod appears and opens; summary numbers match `delve_end`. Implement; screenshots of hub and each post; commit.

### Task 20: Mods, docs, e2e

**Files:** Rewrite `examples/mods/example-pack/**` (a new enemy with its own `.sprite` and palette, a unique item, a patch to a core enemy, a script adding one skill effect and a hub vendor post with a config field and a save section), `tests/examples.test.ts`, `scripts/pack-mod.mjs` (include `.sprite`), `docs/modding.md` (sprite format reference with a complete worked example, sprite engine API, all new kinds and events and public components, extension points `ai`/`effects`/`room_features`/`vendors`), `README.md` (what the game is, controls, content volume, what is unverified), `docs/platforms.md` (still-unverified list), mark the old spec as superseded for the game sections; `e2e/*.spec.ts`: boot → create character → hub → delve → fight seen (enemy count drops, hero life changes) → fork → stairs → return → gold persisted after reload; equip an item; install example pack by drop and meet its enemy via `?debug` delve; Bestiary shows a dropped `.sprite`; Russian fits.

- [ ] Steps: update tests first where they pin docs (`tests/docs.test.ts`), implement, `npm run schema-docs`, full verification incl. `npm run e2e -- --project=chromium --trace off` three times; commit.

### Task 21: Balance bot and first tuning pass

**Files:** Create `tests/core/bot.ts` (headless driver: plays a delve with a simple policy — use skills off cooldown when enemies are in range, potion below a life threshold, prefer fight/treasure doors, leave at stairs when potion is empty and life < threshold), `scripts/playtest.mjs` (runs N seeds per class/dungeon through vitest's node environment or a small tsx entry, prints a table: time per floor, depth reached, death causes, level and gear ilvl by depth, gold/hour), `docs/balance.md` (the numbers and what was tuned); Test `tests/core/balance.test.ts`.

Targets (from the spec's pace decision; assert with tolerances over 40 seeds per class): a floor takes 60–120 s at 1×; a fresh level-1 hero with starter gear clears crypt depth 1 in ≥ 90% of seeds and dies before depth 5 in ≥ 70%; a hero replayed with accumulated progress (bot returns to hub, auto-equips best ilvl, ranks tree round-robin) first kills the depth-5 boss between delve 3 and delve 10 in the median; no room leaves the bot with nothing to press for more than 10 s on average (anti-goal "idle screen").

- [ ] Steps: write the bot and the assertions, run, tune data (not code) until they hold, record results in `docs/balance.md` stating plainly that no human has played it; commit.

---

## Milestones

| After task | What runs |
|---|---|
| 8 | Bestiary shows animated models from `.sprite` files; mods can ship sprites |
| 13 | Hero walks a generated dungeon and fights enemies that attack back |
| 19 | Full loop: hub ⇄ dungeon with loot, skills, bosses, persistent hero |
| 21 | Example mod, docs, e2e, bot-tuned balance |
