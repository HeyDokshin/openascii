# Auto-use, Responsive Screen, More Dungeons and a Companion — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Skills and the potion that use themselves, a canvas that fits any window and plays by touch, two more dungeons (Thornwood Barrow, Cinder Vault), and a game-controlled companion earned in the skill tree and ranked up with a rare material, Oath Marks.

**Architecture:** Every rule that decides something is a pure module under `src/mods/core/game/` (`autoUse.ts`, `companion.ts`) or a DOM-free engine/render module (`src/engine/gesture.ts`, `src/render/fit.ts`), tested in Vitest; the delve systems (`src/mods/core/delve/`) call them from the existing tick order in `attack.ts`. Touch is input mapped to the same actions as keys (`InputMap.press`/`tap`), so screens keep one code path; the DOM part (strip, portrait notice) lives in `src/app/` and reaches core only through the SDK (`api.ui.touchStrip`, `host:orientation`). The two dungeons are data plus new `.sprite` models.

**Tech Stack:** TypeScript 7 strict, Vite, Vitest, three.js (renderer only), zod, fflate, Playwright (Chromium locally; never run `playwright install`).

**Spec:** `docs/superpowers/specs/2026-12-21-autoplay-companion-design.md` (read it; `2026-12-20-auto-dungeon-crawler-design.md` still holds wherever this one does not change it). Guides: `docs/modding.md`, `docs/balance.md`, `docs/platforms.md`.

## Global Constraints

- Layers: `engine` → `sdk` → `mods`. `src/mods/**` imports only `@openascii/sdk` and its own files; `src/engine/**` never imports `three`; only `src/engine/mods/{loader,data,store}.ts` import `src/sdk` (`tests/layers.test.ts`). `src/render/fit.ts` imports nothing from three. Core never touches the DOM: the strip and the portrait notice are the app's.
- Ids are `namespace:name`, tags `#namespace:name`; mechanics reference tags.
- No tunable number inline in systems: config schemas (`src/mods/core/config.ts`, zod defaults, shown in Settings), data files, or named constants.
- Every persisted shape: schema + `version` + `migrate` + a frozen-literal test in `tests/save-migrations.test.ts`. Exactly one `HeroSaveDef` bump per task that changes the saved shape: Task 1 → v8 (`auto`), Task 6 → v9 (`companion`). No other task changes `HeroSave`.
- Per-tick and per-frame code does not allocate (reuse arrays/objects, pools, cached text).
- Simulation is deterministic for a seed; all randomness through `Rng` forks; auto-use and the companion are part of the simulation and read input only on the tick channel (`pressedTick`).
- Strict TS incl. `noUnusedLocals`/`noUnusedParameters`.
- All user-facing text through language files, English and Russian (`tests/core/lang.test.ts` parity; app strings in `src/app/lang/`).
- The grid stays 80×30; it is scaled, never reflowed. Default model size 6×4; maximum 16×8.
- Build is one `dist/index.html` that runs from `file://`. Touch and layout add nothing the build's content security policy (`vite.config.ts`) forbids: DOM built with `createElement` + `addEventListener` (no inline `on…=` attributes), styles through `element.style` or the existing inline `<style>`, no external resource, no `fetch`.
- Names, creatures, items and art are original; nothing taken from an existing game. New art is original 6×4 ASCII models (bosses up to 16×8) that pass `tests/core/art.test.ts` and `tests/core/artRules.ts`. No AI model or tool names in file contents other than the trailers below.
- Dark-fantasy look: no neon palette (`look.ts` rules), no ship/laser glyphs.
- Formatting: no prettier config exists; never run prettier on existing files. Match the hand formatting: single quotes, long lines.
- e2e tests never depend on catching a moment between two outside looks: use `watchFrames` (in-page frame watch, `e2e/game.ts`), monotonic counters, or `expect.poll`; never one read of something that blinks or lasts a few frames; nothing seed-fragile.
- Slow checks (`tests/ci`, `e2e/ci`: balance over 40 seeds, file://, older saves) run only on GitHub (`npm run test:ci`, `npm run e2e:ci`); new slow tests go there.
- Commit trailers exactly:
  `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>` and
  `Claude-Session: https://claude.ai/code/session_01YUZBPFfBX6ixN2HFB6Lgmd`
- Verification per task: `npx tsc --noEmit`, the task's vitest files, full `npx vitest run` and `npm run build` before commit. Tasks that change what is on screen also take headless Chromium screenshots (scratchpad, not committed) and look at them.

## Review Focus

1. Auto-use with keys: a key pressed on the tick auto would also fire, auto at speed 1 vs 3, a slot whose skill is not loaded or has only unknown effects → the lower slot casts, a manual press is never swallowed or doubled, outcomes identical across speeds, an unusable slot never fires and never blinks a refusal every tick. (Task 2)
2. Window extremes: 1×1 CSS px, exactly 2× fit, 1.9× fit, DPR 3, a resize to portrait and back mid-delve → scale always finite and > 0, integer only when it keeps the share, the delve pauses on portrait and stays paused until the player resumes. (Task 3)
3. Touch edge cases: two taps in one frame, a tap and a key in the same frame, a long press, a tap no screen reads, a tap on the strip during a fork → each acts exactly once; an unread tap becomes one `confirm`, never two; a long press is never also a tap. (Task 4)
4. Companion on a crowded tick: it falls on the tick the hero falls, on the tick the last enemy falls, or while its taunt holds → exactly one `delve_end`, one `core:companion_fell`, the room cleared once, and a blow aimed at the hero lands on the hero once the companion is down. (Task 7)
5. A hero whose companion cannot be read as it was: its definition's mod is unloaded, its ranks exceed a lowered cap, its marks are exactly the cost, the sworn node is refunded → ranks kept untouched in the save, stats clamped in use, a purchase refused with a reason, never a throw; the sworn node cannot be refunded. (Task 6, Task 8)

---

### Task 1: Auto-use rules (pure) and HeroSave v8

**Files:** Create `src/mods/core/game/autoUse.ts`; Modify `src/mods/core/game/hero.ts`; Test `tests/core/auto-use.test.ts`, `tests/save-migrations.test.ts`.

**Interfaces — Consumes:** `EffectSpec`, `TICK_HZ` (SDK); `SKILL_SLOTS`, `HeroSave` (`game/hero.ts`).

**Produces:**
```ts
// game/autoUse.ts
export type AutoKind = 'attack' | 'heal' | 'support';
export interface AutoProfile { kind: AutoKind; reach: number /* columns; attack only */; holdTicks: number /* support only */ }
export interface AutoUseConfig { healBelow: number; potionBelow: number; supportReach: number; projectileReach: number }
export const AUTO_USE_DEFAULTS: Readonly<AutoUseConfig> // { healBelow: 0.5, potionBelow: 0.35, supportReach: 12, projectileReach: 30 }
export function autoProfile(effects: readonly EffectSpec[], cfg: AutoUseConfig, tickHz: number): AutoProfile
export interface AutoView { nearestGap: number /* Infinity: no enemy in the line */; lifeShare: number; holding: boolean }
export function wantsCast(p: AutoProfile, v: AutoView, cfg: AutoUseConfig): boolean
export function wantsPotion(lifeShare: number, charges: number, cfg: AutoUseConfig): boolean
export interface AutoFlags { skills: boolean[] /* length SKILL_SLOTS */; potion: boolean }
export const allAuto: () => AutoFlags      // every flag on
export function cycleAll(f: AutoFlags): boolean // any flag on → all off, else all on; returns the new state
// game/hero.ts
HeroSave.auto: AutoFlags; HeroSaveDef.version === 8; newHero().auto = allAuto()
```
Classification (one rule, used by every slot): any effect `core:damage_area` / `core:damage_target` / `core:projectile` → `attack`, `reach` = the largest `range` param of the first two, or `projectileReach` for a projectile; else every effect `core:heal` → `heal`; else `support` (buffs, shields, summons, `core:taunt`, and effects of other mods), `holdTicks` = round(largest `seconds` param × tickHz), 0 when none. `wantsCast`: attack ⇔ `nearestGap <= reach`; heal ⇔ `lifeShare < healBelow`; support ⇔ `!holding && nearestGap <= supportReach`. `wantsPotion` ⇔ `charges > 0 && lifeShare < potionBelow`. Readiness (cooldown, mana, stun, busy) is the delve's, not this module's.

- [ ] **Step 1: Write the failing tests** (`tests/core/auto-use.test.ts`):
```ts
const area = [{ effect: 'core:damage_area', params: { range: 8, damage: 1 } }];
expect(autoProfile(area, AUTO_USE_DEFAULTS, 60)).toEqual({ kind: 'attack', reach: 8, holdTicks: 0 });
expect(autoProfile([{ effect: 'core:projectile', params: { sprite: 'core:bolt', speed: 40, damage: 1 } }], AUTO_USE_DEFAULTS, 60).reach).toBe(30);
expect(autoProfile([{ effect: 'core:heal', params: { share: 0.3 } }], AUTO_USE_DEFAULTS, 60).kind).toBe('heal');
expect(autoProfile([{ effect: 'core:buff', params: { stat: 'core:armour', op: 'flat', value: 5, seconds: 6 } }, { effect: 'core:shield', params: { amount: 0.2, seconds: 4 } }], AUTO_USE_DEFAULTS, 60)).toEqual({ kind: 'support', reach: 0, holdTicks: 360 });
expect(autoProfile([{ effect: 'mod:unknown', params: {} }], AUTO_USE_DEFAULTS, 60)).toEqual({ kind: 'support', reach: 0, holdTicks: 0 });
const atk = autoProfile(area, AUTO_USE_DEFAULTS, 60);
expect(wantsCast(atk, { nearestGap: 8, lifeShare: 1, holding: false }, AUTO_USE_DEFAULTS)).toBe(true);
expect(wantsCast(atk, { nearestGap: 8.5, lifeShare: 1, holding: false }, AUTO_USE_DEFAULTS)).toBe(false);
expect(wantsCast(atk, { nearestGap: Infinity, lifeShare: 1, holding: false }, AUTO_USE_DEFAULTS)).toBe(false);
// heal: 0.49 yes, 0.5 no; support: holding → no, gap 12 → yes, gap 13 → no, no enemy → no
expect(wantsPotion(0.34, 1, AUTO_USE_DEFAULTS)).toBe(true); expect(wantsPotion(0.35, 1, AUTO_USE_DEFAULTS)).toBe(false); expect(wantsPotion(0.1, 0, AUTO_USE_DEFAULTS)).toBe(false);
const f = allAuto(); expect(cycleAll(f)).toBe(false); expect(f).toEqual({ skills: [false, false, false], potion: false });
f.skills[1] = true; expect(cycleAll(f)).toBe(false); expect(cycleAll(f)).toBe(true); expect(f).toEqual(allAuto());
```
In `tests/save-migrations.test.ts`, a new `describe('HeroSaveDef v7 → v8 (auto-use flags)')` with a v7 hero frozen as a JSON literal (copy the v6 literal's style, `"v": 7`, one bag item marked `"junk": true`): decodes to the same data plus `auto: { skills: [true, true, true], potion: true }`; a v8 hero round-trips through JSON; `auto.skills` of length 2, or a flag that is not a boolean → `SaveError` code `schema`. Update the "is at version 7" test to 8.

- [ ] **Step 2:** `npx vitest run tests/core/auto-use.test.ts tests/save-migrations.test.ts` → FAIL (module missing, version 7).
- [ ] **Step 3:** Implement `game/autoUse.ts`; add `auto` to `HeroSave`, the schema (`z.object({ skills: z.array(z.boolean()).length(SKILL_SLOTS), potion: z.boolean() })`), `newHero()`, `version: 8`, `migrate[7]: (old) => isRecord(old) ? { ...old, auto: allAuto() } : old`.
- [ ] **Step 4:** Run the two files → PASS; `npx tsc --noEmit`; full `npx vitest run` (fix tests that pin `HeroSaveDef.version` or `newHero()`'s shape); `npm run build`.
- [ ] **Step 5: Commit** `git add src/mods/core/game/autoUse.ts src/mods/core/game/hero.ts tests/core/auto-use.test.ts tests/save-migrations.test.ts <adjusted tests>` → `git commit -m "Add auto-use rules and save the auto flags with the hero"` (trailers).

### Task 2: Auto-use in the delve, HUD marks, Mentor toggles, the delve toggle key

**Files:** Modify `src/mods/core/delve/skills.ts`, `src/mods/core/delve/components.ts` (`SkillSlot`), `src/mods/core/delve/hud.ts`, `src/mods/core/hub/mentor.ts`, `src/mods/core/config.ts`, `src/engine/input.ts` (`DEFAULT_BINDINGS`), `src/mods/core/lang/{en,ru}.json` (incl. the Settings label `action.auto`); Test `tests/core/skills.test.ts`, `tests/core/mentor.test.ts`.

**Interfaces — Consumes:** Task 1 (`autoProfile`, `wantsCast`, `wantsPotion`, `cycleAll`, `HeroSave.auto`).

**Produces:**
```ts
DEFAULT_BINDINGS.auto = ['KeyT'];                    // action 'auto'
export const AUTO_ACTION = 'auto';                   // delve/skills.ts
CoreConfigSchema.autoUse: { healBelow, potionBelow, supportReach, projectileReach } // defaults AUTO_USE_DEFAULTS
SkillSlot.profile: AutoProfile; SkillSlot.hold: number // ticks its support effect still holds (set to profile.holdTicks when it lands)
// event 'core:auto_toggled' { on: boolean }
```
Rules in `createSkills().begin` (order fixed, after cooldowns and `effects.begin()`): `pressedTick('auto')` → `cycleAll(hero.auto)`, emit `core:auto_toggled`; potion: pressed → `drink` as before, else if `hero.auto.potion` and the potion is drinkable now (charges, its cooldown 0, not full) and `wantsPotion` → `drink`; then per slot in order: pressed → `start(k, i)` as before; else if `hero.auto.skills[i]` and `ready(k, i)` and `wantsCast(slot.profile, view, cfg.autoUse)` → `start(k, i)`. `ready(k, i)` is `start`'s gating without side effects (a loaded skill, not stunned, not casting, cooldown 0, mana ≥ cost, a heal-only skill not at full life): auto never calls `refuse`, so an unusable slot never blinks. `view.nearestGap` = `gapBetween(heroPos, pos of arena.order[0])` or `Infinity`; `view.lifeShare` = life / max life; `view.holding` = `slot.hold > 0`. `slot.profile` is computed in `bind` (when the slot's entry changes), `slot.hold` counts down in `begin` and is set in `land` only when the cast landed. Toggling changes the live `ctx.heroSave.auto`; it reaches storage with the hero's next write (stairs, delve end) — a delve closed mid-floor keeps the flags of its last checkpoint.

HUD: the second cell of a slot's key column (`KEY_W` = 2, now `"1 "`) shows `•` in `LOOK.torch` when that slot is auto; the potion label gets the same mark after its key. `delve.hint` gains `{k_auto} auto`. Mentor: `auto` toggles the flag of the slot holding the selected node's skill (message `mentor.auto_on` / `mentor.auto_off`, or `mentor.auto_not_slotted` when that skill is on no key); `potion` toggles the potion's flag (`mentor.potion_auto_on` / `_off`); the keys block draws the same `•`; each toggle is written with `writeHero` and saved like a slot change; `mentor.hint_keys` names both keys.

- [ ] **Step 1: Write the failing tests** in `tests/core/skills.test.ts` (use its existing boot/fight helpers): with no key pressed and every flag on, an attack skill starts on the first tick an enemy is within its reach and not before; a heal-only slot starts only below `healBelow`; a shield/buff slot does not start again while its `hold` runs, and does with no enemy within `supportReach` never; the potion is drunk once below `potionBelow` and not again within `potionCooldown`; flags off → nothing starts by itself; one `pressedTick('auto')` turns all off, a second all on, and `core:auto_toggled` carries the new state. **Review Focus 1:** (a) key `skill2` pressed on the tick auto would start slot 1 → slot 1 casts, slot 2 is refused `busy` once, and on that tick no other refusal is recorded; (b) a scripted fight with every flag on gives identical `core:skill_cast` sequences and `delve` snapshots at speed 1 and 3 for the same seed and tick count; (c) a slot holding an unloaded skill and a slot whose only effect is unknown: over 600 ticks of fight neither starts nor sets `refusedAt`. In `tests/core/mentor.test.ts`: `auto` on a node whose skill is on key 2 flips `hero.auto.skills[1]` and the stored slot's hero; on a node on no key → message `mentor.auto_not_slotted`, nothing changed; `potion` flips `hero.auto.potion`.
- [ ] **Step 2:** run them → FAIL.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** Tests pass; `tsc`; full vitest (lang parity); build; Chromium screenshots of the delve HUD with auto on and off and of the Mentor's keys block.
- [ ] **Step 5: Commit** "Let skills and the potion use themselves in a delve, with toggles at the Mentor and in the delve".

### Task 3: Fit-to-window canvas and the portrait notice

**Files:** Create `src/render/fit.ts`; Modify `src/render/gridRenderer.ts` (`resize`, new `layout()` and `cellAt`), `src/app/main.ts` (resize sources, portrait overlay), `src/app/game.ts` (`setPortrait`), `index.html` (viewport meta, CSS), `src/app/lang/{en,ru}.json`, `src/mods/core/screens/delve.ts` (pause on portrait); Test `tests/render/fit.test.ts`, `tests/app/game.test.ts`, `tests/core/delve-flow.test.ts`.

**Interfaces — Produces:**
```ts
// src/render/fit.ts (no three import)
export const FIT = Object.freeze({ minIntegerShare: 0.85 });
export interface GridFit { scale: number; offX: number; offY: number } // device px; grid drawn at gridW*scale × gridH*scale from (offX, offY)
export function fitGrid(viewW: number, viewH: number, gridW: number, gridH: number, minIntegerShare?: number): GridFit
export function cellAt(fit: GridFit, cellW: number, cellH: number, cols: number, rows: number, px: number, py: number): { col: number; row: number } | null
export const isPortrait = (w: number, h: number): boolean => h > w;
// GridRenderer
layout(): { fit: GridFit; cellW: number; cellH: number; dpr: number; viewW: number; viewH: number } // device px
cellAt(clientX: number, clientY: number): { col: number; row: number } | null
// app
Game.setPortrait(portrait: boolean): void // emits 'host:orientation' { portrait } only when it changes
```
`fitGrid`: `fit = min(viewW/gridW, viewH/gridH)` with both views clamped to at least 1; `scale = floor(fit)` when `floor(fit) >= 1 && floor(fit)/fit >= minIntegerShare`, else `fit`; offsets floor-centred. `index.html`: `<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />`; the `<style>` adds `touch-action:none; overscroll-behavior:none; user-select:none; -webkit-user-select:none; -webkit-touch-callout:none` on `html,body,#game`; the CSP anchor `<meta charset="UTF-8" />` stays first. `main.ts` re-fits on `window` `resize`, `visualViewport` `resize`, and a `matchMedia('(resolution: <dpr>dppx)')` change (re-armed with the new DPR); on each, `game.setPortrait(isPortrait(innerWidth, innerHeight))` and a `div#portrait-notice` (text `app.portrait`, en "Turn your device to play" / ru "Поверните устройство, чтобы играть") is shown over the canvas while portrait. The game keeps running underneath. Core's delve screen listens to `host:orientation`: `portrait: true` while it is the top screen and a delve is walked → push the pause screen; `portrait: false` does nothing (the player resumes).

- [ ] **Step 1: Write the failing tests.** `tests/render/fit.test.ts`, grid 80×30 cells of 10×20 (800×600): `fitGrid(1600, 1200, 800, 600).scale === 2`; `fitGrid(1520, 1140, 800, 600).scale` ≈ 1.9 (fractional: 1/1.9 < 0.85); `fitGrid(1700, 1275, 800, 600).scale === 2` (2/2.125 ≥ 0.85); `fitGrid(640, 480, 800, 600).scale === 0.8`; offsets centre the grid (`fitGrid(1000, 600, 800, 600)` → `offX 100, offY 0`); **Review Focus 2:** `fitGrid(1, 1, …)`, `fitGrid(0, 0, …)`, `fitGrid(NaN, 300, …)` → `scale` finite and > 0; a DPR-3 view (2400×1800) → 3. `cellAt` maps the first pixel to (0,0), the last pixel of the grid to (79,29), a letterbox pixel and a negative pixel to null. `tests/app/game.test.ts`: `setPortrait(true)` twice emits one `host:orientation`, then `false` one more. `tests/core/delve-flow.test.ts`: with the delve screen on top, emitting `host:orientation {portrait:true}` pushes `core:pause` and no tick runs; `{portrait:false}` leaves the pause screen on top; in the hub it pushes nothing.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** Implement; `resize()` uses `fitGrid` and keeps everything else (atlas rebuild on DPR change).
- [ ] **Step 4:** Tests pass; `tsc`; full vitest; build; Chromium screenshots at 1280×720, 1920×1080, 844×390 and 390×844 (portrait notice) and at DPR 2 (`deviceScaleFactor`).
- [ ] **Step 5: Commit** "Fit the grid to any window and ask for landscape in portrait".

### Task 4: Touch input mapped to actions, tappable rows, and the delve's touch strip

**Files:** Create `src/engine/gesture.ts`, `src/app/touch.ts`, `src/app/touchStrip.ts`, `src/mods/core/screens/taps.ts`; Modify `src/engine/input.ts`, `src/render/fit.ts` (`stripPlace`), `src/sdk/index.ts` (`api.ui.touchStrip`, `api.ui.touch`, `ModHost.touch`), `src/app/main.ts`, `src/app/game.ts`, `src/mods/core/screens/{delve,mainMenu,characters,classSelect,pause,fork,modInstall}.ts`, `src/mods/core/hub/portal.ts`, `src/mods/core/delve/hud.ts`, lang files; Test `tests/engine/input.test.ts`, `tests/engine/gesture.test.ts`, `tests/render/fit.test.ts`, `tests/core/menu.test.ts`, `tests/core/delve-flow.test.ts`.

**Interfaces — Consumes:** Task 3 (`GridFit`, `cellAt`, `GridRenderer.layout()`).

**Produces:**
```ts
// engine/input.ts (InputMap)
press(a: Action): void            // one press on both channels, nothing held (touch buttons, swipes)
tap(col: number, row: number): void // a tap on a grid cell, frame channel; the latest of a frame wins
consumeTap(): { col: number; row: number } | null
// endFrame(): a tap nobody consumed becomes one 'confirm' press on the next frame (frame channel only)
// engine/gesture.ts
export const GESTURE = Object.freeze({ tapPx: 12, swipePx: 30, longMs: 450 }); // CSS px, ms
export type Gesture = 'tap' | 'long' | 'up' | 'down' | 'left' | 'right' | 'none';
export function classifyGesture(dx: number, dy: number, ms: number, cfg?: typeof GESTURE): Gesture
// render/fit.ts
export interface StripPlace { where: 'bottom' | 'side' | 'grid'; x: number; y: number; w: number; h: number } // device px; zero-size for 'grid'
export function stripPlace(fit: GridFit, viewW: number, viewH: number, gridW: number, gridH: number, cellW: number, cellH: number): StripPlace
// sdk
export interface TouchButton { action: string; label: string }
api.ui.touchStrip(buttons: readonly TouchButton[] | null): void // the delve's strip; null removes it
api.ui.touch(): { active: boolean /* a touch happened this session */; stripPlaced: boolean /* the app shows the strip outside the grid */ }
// core screens/taps.ts
export function tappedRow(input: InputMap /* from @openascii/sdk */, x: number, y: number, w: number, rows: number): number // row index (tap consumed) or -1 (left alone)
```
Gestures (`classifyGesture`): `ms >= longMs` and movement ≤ `tapPx` → `long`; movement ≤ `tapPx` → `tap`; movement ≥ `swipePx` → the dominant axis's direction; otherwise `none`. `src/app/touch.ts` listens to `pointerdown`/`pointerup`/`pointercancel` on the canvas for `pointerType` `touch` or `pen` only: `tap` inside the grid → `input.tap(cell)`; `tap` in a letterbox → `press` of the arrow toward that side (top `up`, bottom `down`, left `left`, right `right`); a swipe → `press(direction)`; `long` → `press('back')`, never also a tap. The first touch sets `active`. `stripPlace`: `bottom` when the letterbox under the grid is at least 2 scaled cell rows tall (a row across the bottom), else `side` when a side letterbox is at least 8 scaled cell columns wide (a column on the right), else `grid`. `src/app/touchStrip.ts` renders a `div#touch-strip` of `button[data-action]` there (label text, the game's font family by name), each `pointerdown` → `input.press(action)` with `preventDefault`; shown only while a strip is set, touch is `active`, and the place is not `grid`. Core's delve screen sets the strip on `enter`/`resume` — `skill1..3` (labels: the slot's icon), `potion`, `speed`, `bag`, `pause`, `auto` (labels from `touch.*` lang keys) — and clears it on `exit` and when another screen covers it. When `touch().active && !touch().stripPlaced`, the HUD draws the same buttons over its hint row (`PANEL.top + PANEL.h - 2`), evenly spaced, and the delve screen maps a tap on that row with `tappedRow`-style cell ranges to `input.press(action)`. Row taps (tap = move the cursor there and confirm): main menu and play list, characters, class select, pause, fork/stairs/offer options (the labelled choices), portal, the mod install dialog's buttons. Other screens work by swipe + the unread-tap `confirm`.

- [ ] **Step 1: Write the failing tests.** `tests/engine/input.test.ts`: `press('potion')` is seen once on `pressed` and once on `pressedTick`, not `held`; `tap` then `consumeTap` returns the cell once; **Review Focus 3:** two taps in one frame → only the latest is returned; a tap left unread → after `endFrame`, `pressed('confirm')` is true for exactly one frame and `pressedTick('confirm')` is false; a tap that was consumed gives no confirm; a tap plus `keyDown('Digit1')` in the same frame → `skill1` once and the tap once. `tests/engine/gesture.test.ts`: `(0,0,100)` tap, `(5,5,500)` long, `(40,10,120)` right, `(-10,-60,120)` up, `(20,0,120)` none. `tests/render/fit.test.ts`: `stripPlace` for a 844×390 landscape phone at DPR 3 (side), a 1024×1366 tall tablet in landscape-turned 1366×1024 (bottom), and a window exactly the grid's aspect (grid). `tests/core/menu.test.ts`: a tap on the main menu's third row moves the cursor there and opens that entry; a tap on a disabled row does nothing and is consumed. `tests/core/delve-flow.test.ts`: at a fork, a tap on the second option takes the second door; with `touch().active` and no placed strip, a tap on the potion's cell of the hint row drinks the potion on the next tick, once; the strip set on enter is `null` after the delve screen exits.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** Implement. `ModHost.touch` is null in tests and headless (`api.ui.touch()` → `{ active: false, stripPlaced: false }`); `game.ts` wires the app's implementation.
- [ ] **Step 4:** Tests pass; `tsc`; full vitest; build; Chromium with `hasTouch: true` at 844×390 and 1280×720: screenshots of the strip in the side letterbox and of the grid fallback (window at the grid's aspect); in DevTools console no `securitypolicyviolation` while tapping (listen on `document`).
- [ ] **Step 5: Commit** "Play by touch: taps, swipes and an on-screen strip in the delve".

### Task 5: Oath Marks — the material, its drops, and where it shows

**Files:** Modify `src/mods/core/data/materials/core.json`, `src/mods/core/data/loot_tables/core.json`, `src/mods/core/game/loot.ts` (`chancePerDepth`), `src/mods/core/delve/loot.ts` (`dropTable` rng parameter, `MARK_LOOT`, the foe roll), `src/mods/core/delve/elites.ts` (`eliteLoot`), `src/mods/core/delve/boss.ts` (boss win), `src/mods/core/delve/context.ts` (`marksRng`), lang files; Test `tests/core/loot.test.ts`, `tests/core/delve-loot.test.ts`, `tests/core/checkpoint.test.ts`, `tests/core/hub.test.ts`.

**Interfaces — Produces:**
```ts
// materials: { id: 'oath_mark', name: 'Oath Mark', icon: '¤', color: '#d8b45a' }
LootTableDefSchema.chancePerDepth: number (0..1, default 0) // chance at depth d = min(1, chance × (1 + chancePerDepth × (d − 1)))
export const MARK_LOOT = Object.freeze({ foe: 'core:marks_foe' as Id, elite: 'core:marks_elite' as Id, boss: 'core:marks_boss' as Id }); // delve/loot.ts
export function dropTable(c: Core, ref: Id | Tag, x: number, rng?: Rng): void // default ctx.lootRng
DelveContext.marksRng: Rng // forked from the delve seed with its own label, reset at delve_start; used only by MARK_LOOT rolls
```
Tables (starting values; Task 11 tunes): `marks_foe` chance 0.015, chancePerDepth 0.05, one entry `core:oath_mark` [1,1]; `marks_elite` chance 0.4, chancePerDepth 0.03, [1,1]; `marks_boss` chance 1, [3,5]. Rolls: every `core:killed` that is not summoned and not a boss rolls `marks_foe` (elites included); `eliteLoot` also rolls `marks_elite`; a boss won rolls `marks_boss` after its other drops. All three with `ctx.marksRng`, so every drop sequence that exists today is unchanged for its seed. Picked up, found, banked, kept and lost exactly as other materials (nothing new in `settleDelve`); the summary and the hub already list materials by id. No vendor or smith service names `core:oath_mark`: it is spent only in Task 8.

- [ ] **Step 1: Write the failing tests.** `tests/core/loot.test.ts`: a table of chance 0.2 and `chancePerDepth` 0.05 drops at the rate 0.2 at depth 1 and 0.4 at depth 21 (10 000 rolls, ±0.02), chance capped at 1; `chancePerDepth` −0.1 or 1.5 refused. `tests/core/delve-loot.test.ts`: a won boss always drops 3–5 Oath Marks (seeds 1..20); a fallen hero's boss drops none; an elite drops marks in roughly 0.4 of 400 seeded kills (±0.07); for a fixed seed the sequence of non-mark drops of a scripted room is identical with and without the three `marks_*` tables loaded. `tests/core/checkpoint.test.ts`: dying with 7 marks found keeps `7 − floor(7 × 0.5)` by the existing rule, leaving by the stairs keeps all. `tests/core/hub.test.ts`: the hub and the summary show "Oath Mark" with its amount after a delve that found some.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** pass; `tsc`; full vitest (the loot table count pinned anywhere); build; screenshot of a summary with marks.
- [ ] **Step 5: Commit** "Add Oath Marks: rare drops from foes, elites and bosses".

### Task 6: Companion rules (pure), the sworn node, HeroSave v9

**Files:** Create `src/mods/core/game/companion.ts`, `src/mods/core/data/companions/core.json`; Modify `src/mods/core/game/progression.ts` (grant, refund refusal), `src/mods/core/game/defs.ts` (`core:taunt` params), `src/mods/core/game/hero.ts`, `src/mods/core/core.ts` (`define('companions', …)`), `scripts/schema-kinds.ts`, `src/mods/core/hub/heroSlot.ts` (recruit on load), `src/mods/core/data/skill_trees/{warden,hexwright}.json`, lang files; Test `tests/core/companion.test.ts`, `tests/core/progression.test.ts`, `tests/save-migrations.test.ts`.

**Interfaces — Consumes:** `EnemyAttackSchema`, `SKILL_EFFECT_PARAMS`, `hasNumericParam`, `scaleSpecs`, `ClassTree`, `rankOf`, `purse` / `PURSE_MAX`.

**Produces:**
```ts
export const OATH_MARK = 'core:oath_mark' as Id;
export const COMPANION_LINES = ['vigour', 'arms', 'ability'] as const; export type CompanionLine = (typeof COMPANION_LINES)[number];
export const COMPANION_LIMITS = Object.freeze({ maxRank: 20, maxGrowth: 1, maxPerRank: 1, maxCostBase: 1000, maxCostGrowth: 3 });
const CostCurveSchema = z.object({ base: number 1..maxCostBase, growth: number 1..maxCostGrowth });
export const CompanionDefSchema = z.object({
  name, desc (default ''), sprite: IdSchema, palette?: string, life: number, armour?: number, resist?: StatValues,
  attack: EnemyAttackSchema, hitEmitter: IdSchema (default core:blood),
  growth: { life: number, damage: number },               // share added per hero level above 1
  ranks: { vigour: { max, perRank, cost: CostCurve }, arms: { max, perRank, cost: CostCurve }, ability: { max, cost: CostCurve } },
  ability: { name, desc, cooldown: seconds, reach: columns, effects: EffectSpec[] (1..SKILL_LIMITS.maxEffects, core params checked as skills'), perRank: Record<string, number> (keys must name numeric params) },
});
export type CompanionDef = z.infer<typeof CompanionDefSchema>;
export interface CompanionSave { id: Id | null; vigour: number; arms: number; ability: number }
export const newCompanion = (): CompanionSave // { id: null, vigour: 0, arms: 0, ability: 0 }
export interface CompanionStats { life: number; damage: number; abilityRank: number; abilityEffects: readonly EffectSpec[] }
export function companionStats(def: CompanionDef, heroLevel: number, save: CompanionSave): CompanionStats
export function rankCost(def: CompanionDef, line: CompanionLine, rank: number): number // ceil(base × growth^rank), rank = the current rank
export type CompanionRefusal = 'none' | 'unknown' | 'maxed' | 'marks';
export function canBuyRank(h: HeroSave, def: CompanionDef | undefined, line: CompanionLine): CompanionRefusal | null
export function buyRank(h: HeroSave, def: CompanionDef | undefined, line: CompanionLine): CompanionRefusal | null // spends marks, +1 rank
export function recruitFromTree(h: HeroSave, tree: ClassTree): boolean // a taken node granting a companion sets h.companion.id once; true if it did
// progression.ts
GrantsSchema.companion?: Id   // a grant on its own (the "grants nothing" check counts it)
export type RefundRefusal = 'unknown' | 'none' | 'required' | 'gold' | 'sworn'; // refundRank refuses any node whose grants.companion is set
// hero.ts
HeroSave.companion: CompanionSave; HeroSaveDef.version === 9
// defs.ts
SKILL_EFFECT_PARAMS['core:taunt'] = z.object({ seconds })  // handler arrives in Task 7
```
`companionStats`: ranks clamped to `0..def.ranks.<line>.max` and `heroLevel` to ≥ 1 when read (the save is never rewritten by it); `life = def.life × (1 + growth.life × (level − 1)) × (1 + vigour.perRank × vigour)`; `damage = def.attack.damage × (1 + growth.damage × (level − 1)) × (1 + arms.perRank × arms)`; `abilityRank` = clamped ability rank; `abilityEffects = abilityRank >= 1 ? scaleSpecs(def.ability.effects, def.ability.perRank, abilityRank − 1) : []`. A save whose `id` names a definition that is not loaded keeps its ranks untouched (like a slotted skill of an unloaded mod) and gets `'unknown'` from `canBuyRank`. The sworn node is permanent: refunding it is refused (`'sworn'`, Mentor text `mentor.refund_sworn`), and `recruitFromTree` never clears `id`.

Data (starting values; Task 11 tunes): `core:shieldbearer` — name "Sworn Shieldbearer", sprite `core:shieldbearer`, life 60, armour 40, melee `{ damage 5, type core:physical, interval 1.2, range 3, windup 0.35 }`, growth `{ life 0.15, damage 0.1 }`, ranks vigour `{ max 10, perRank 0.12, cost { base 3, growth 1.3 } }`, arms `{ max 10, perRank 0.10, cost { 3, 1.3 } }`, ability `{ max 5, cost { 5, 1.5 } }`, ability "Hold the Line": cooldown 12, reach 12, effects `[core:taunt {seconds 3}, core:shield {amount 0.25, seconds 3}]`, perRank `{ seconds: 0.5, amount: 0.05 }`. `core:lantern_archer` — "Sworn Lantern-Archer", sprite `core:lantern_archer`, life 40, ranged `{ damage 4, type core:physical, interval 1.4, range 30, windup 0.35, projectile { sprite core:arrow, speed 45 } }`, same growth and rank curves, ability "Lantern Volley": cooldown 10, reach 30, effects `[core:projectile { sprite core:arrow, speed 50, count 3, damage 0.8 }]`, perRank `{ damage: 0.15 }`. Tree nodes: `core:warden_sworn` (pos [5,3], max 1, minLevel 4, requires `core:warden_whetstone`, grants `{ companion: core:lantern_archer }`) and `core:hexwright_sworn` (pos [5,3], max 1, minLevel 4, requires `core:hexwright_letters`, grants `{ companion: core:shieldbearer }`), names "Sworn Companion" with a line saying who answers.

- [ ] **Step 1: Write the failing tests.** `tests/core/companion.test.ts`: both core defs load with no data errors; `companionStats(shieldbearer, 1, newCompanion())` → life 60, damage 5, abilityRank 0, no effects; level 5 vigour 2 arms 3 → life `60 × 1.6 × 1.24`, damage `5 × 1.4 × 1.3`; ability 3 → taunt seconds 4, shield amount 0.35; `rankCost(def, 'vigour', 0) === 3`, `rank 1 → 4`, `rank 9 → ceil(3 × 1.3^9)`; `buyRank` with exactly 3 marks → ok, vigour 1, the material at 0 is gone after a JSON round trip of `HeroSaveDef`; 2 marks → `'marks'`, nothing changed; at max → `'maxed'`; `id` null → `'none'`. **Review Focus 5:** a hero with `{ id: 'other:pal', vigour: 4 }` and `other:pal` not loaded → `canBuyRank` `'unknown'`, `readHero(encode(HeroSaveDef, h))` keeps the block exactly; a def whose `vigour.max` is lowered to 2 with a saved rank 4 → `companionStats` uses 2, `buyRank` `'maxed'`, the save still says 4. `recruitFromTree`: taking `core:warden_sworn` sets `core:lantern_archer`, a second call returns false. A def with `perRank` naming no param, or an ability effect out of `SKILL_EFFECT_PARAMS` bounds, is refused at load. `tests/core/progression.test.ts`: `refundRank` of a sworn node → `'sworn'`; a node with only `{ companion }` passes the grants check. `tests/save-migrations.test.ts`: `describe('HeroSaveDef v8 → v9 (companion)')` — a v8 hero frozen as a JSON literal (with `"auto": { "skills": [true, false, true], "potion": false }`) decodes to itself plus `companion: { id: null, vigour: 0, arms: 0, ability: 0 }`; a v9 hero round-trips; a negative or fractional rank, or an id that is not qualified → `SaveError(schema)`. Version test → 9.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement; `loadSlotHero` calls `recruitFromTree` after `reconcileTree` and stores the hero when it changed. **Step 4:** pass; `tsc`; full vitest; `npm run schema-docs` (the `companions` kind appears in `docs/modding.md`'s generated section); build.
- [ ] **Step 5: Commit** "Add companion rules, the Sworn Companion node and the saved companion".

### Task 7: The companion in the delve

**Files:** Create `src/mods/core/delve/companion.ts`, `src/mods/core/sprites/{shieldbearer,lantern_archer}.sprite`; Modify `src/mods/core/delve/attack.ts` (`Combat.companion`, the redirect in `deal`, step hooks), `src/mods/core/delve/context.ts` (`companion`, `guard`), `src/mods/core/delve/projectiles.ts` (hazards strike the companion), `src/mods/core/delve/skillEffects.ts` (allies line up behind the companion), `src/mods/core/delve/hud.ts` (companion line), `src/mods/core/config.ts`, `src/mods/core/index.ts` (`devHero`), `src/app/main.ts` (`companion=` dev param), `src/mods/core/main.ts` (call `createCompanion(c, combat)` after `createSkills`), lang files; Test `tests/core/companion-delve.test.ts`, `tests/core/art.test.ts`.

**Interfaces — Consumes:** Task 6 (`CompanionDef`, `companionStats`, `HeroSave.companion`); `Combat`, `Fighter`, `fireProjectile`, `placeHazard`, `gapBetween`, `leftOf`, `playWindup`, `stepStatus`.

**Produces:**
```ts
export interface CompanionPart {
  begin(w: World): void;   // step 2, after player.begin: keep behind the hero, cooldowns, start an attack or the ability, taunt counts down
  land(w: World): void;    // step 4, after player.land: its blow or ability lands
  status(): void;          // step 5: its poison pulses, chill/stun/shield count down
  deaths(): void;          // step 6, after the enemies' deaths and before the hero's
}
Combat.companion: CompanionPart | null;
export function createCompanion(c: Core, combat: Combat): void;
DelveContext.companion: number;                 // its entity while it is in play, else 0
DelveContext.guard: { e: number; ticks: number } // set by core:taunt
CoreConfigSchema.companion: { gap: 1, downRooms: 1, returnLife: 1 } // columns behind the hero; rooms it stays down; share of life it returns with
// events: 'core:companion_joined' { e, def }, 'core:companion_fell' { e, by }, 'core:companion_returned' { e }
export const devHero = (level: number, gold = 0, companion: Id | null = null) => … // ?debug&delve=…&companion=<id> recruits it
```
Rules: on `core:delve_start`, a hero whose `companion.id` is loaded gets one unit — `core:pos`, `core:unit` (team 0), `core:fighter` (life from `companionStats` at the hero's level, its `attack`, `damage`, role from its attack like an enemy's, `windupTicks`/`interval` from seconds), stats (armour, resist, crit like an enemy's) — standing `gap` columns behind the hero's left edge; an id that is not loaded is warned once and nothing joins. It is not in `arena.order` (team 0). Each tick in `begin` it is placed behind the hero (walk/idle animation as allies), and allies line up behind it instead of the hero. It attacks the nearest enemy (`arena.order[0]`) within its attack's range of the hero's front, by the combat rules (wind-up, cooldown, `deal` for melee, `fireProjectile` team 0 for ranged); its ability, when `abilityRank >= 1`, off its own cooldown and with an enemy within `ability.reach` of the hero's front, winds up like a skill (`cast` animation) and runs `abilityEffects` through the `effects` registry with the companion as caster (unknown effect: warned once, skipped; a throwing effect: warned, its mod reported with `host:mod_failed`, the cast ends). `core:taunt` (registered here): cast by the companion, sets `ctx.guard = { e: caster, ticks: seconds }`; cast by anyone else, does nothing. In `deal`, a blow whose `dst` is the hero lands on `guard.e` instead while `guard.ticks > 0` and that companion's fighter is alive. Hazards of team 1 strike the companion when it stands within their width (as well as the hero). It can be stunned, poisoned and chilled like any fighter. At 0 life in `deaths`: `die` animation, entity destroyed, `ctx.companion = 0`, guard cleared, `core:companion_fell` (`by` = last hit); no xp, no loot, never `core:killed`, never ends the delve. On the `downRooms`-th `core:room_entered` after it fell it returns at `returnLife` of its max life (`core:companion_returned`). `core:level_up` raises its max life keeping its share. Hero xp from its kills: as from any kill (`s.found.xp`); hero on-kill effects only when the hero struck. HUD: on the potion row from column 18, the companion's name (at most 14 cells, ellipsis) and an 8-cell life bar in `LOOK.moss`, or the name dim with `companion.down` while it is out; nothing when the hero has none.

Models: `shieldbearer.sprite` (a squat figure behind a tower shield) and `lantern_archer.sprite` (a hooded archer with a lantern at the belt), 6×4, actions idle, walk, attack, cast, hurt, die, points `head` and `feet`, `hit` on attack and cast, original art; added to `tests/core/art.test.ts` as a `COMPANIONS` list in `creatures`.

- [ ] **Step 1: Write the failing tests** (`tests/core/companion-delve.test.ts`, boot helpers as in `combat.test.ts`): a recruited hero's delve has one `core:companion_joined` and the unit `gap` columns behind the hero after it walks 30 columns; a hero without one, or whose id is unloaded, has none (one warning); a summoned ally stands behind the companion; the archer looses a projectile at an enemy within 30 columns of the hero's front and none when the enemy is at 31; ability rank 0 → no volley, rank 1 → three arrows after its wind-up, again only after 10 s; the shieldbearer's taunt: during its 3 s, a melee blow, a projectile and a boss move aimed at the hero reduce the companion's life and not the hero's; a hazard over the companion hurts it; at 0 life it falls, does not return in the same room, returns at full life on entering the next room; a level-up mid-delve raises its max life; the same seed with the companion at speed 1 and 3 gives identical snapshots. **Review Focus 4:** (a) companion and hero reach 0 on the same tick → exactly one `core:delve_end` (`died`) and one `core:companion_fell`; (b) companion falls on the tick the last enemy falls → `core:room_cleared` once and the companion returns next room; (c) the taunt still has ticks but the companion has fallen → the next blow aimed at the hero lands on the hero. `tests/core/art.test.ts`: the two models in the art set, rules pass.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** pass; `tsc`; full vitest; build; Chromium screenshots via `?debug&delve=core:crypt&depth=1&companion=core:lantern_archer` and `&class=core:hexwright&companion=core:shieldbearer` mid-fight, and the Bestiary for both models.
- [ ] **Step 5: Commit** "The companion walks with the hero, fights, taunts or looses volleys, falls and returns".

### Task 8: The companion at the Mentor

**Files:** Create `src/mods/core/hub/companion.ts`; Modify `src/mods/core/hub/mentor.ts` (open it), `src/mods/core/screens/ids.ts`, `src/mods/core/main.ts` (`api.ui.screen('companion', …)` beside the Mentor's), `src/engine/input.ts` (`DEFAULT_BINDINGS.companion = ['KeyC']`), lang files (incl. `action.companion`); Test `tests/core/companion-sheet.test.ts`.

**Interfaces — Consumes:** Task 6 (`canBuyRank`, `buyRank`, `rankCost`, `companionStats`, `COMPANION_LINES`, `OATH_MARK`); Task 4 (`tappedRow`); `writeHero`, `loadSlotHero`.

**Produces:** `COMPANION_SCREEN = 'core:companion'`; Mentor key `companion` pushes it. The sheet (framed, 80×30): the companion's name and model playing `idle` (a small `SpriteScene` like the Mentor's portrait), its level (the hero's), life and damage now, its ability's name and description with its rank; three rows — Vigour, Arms and the ability — each `rank/max`, what the next rank gives (`+12% life`, `+10% damage`, the ability's scaled params at the next rank), and its cost in Oath Marks; the marks the hero holds. ↑/↓ (or a row tap) select a line, `confirm` buys (`buyRank`; written with `writeHero` and saved at once), the message line says what happened or why not (`companion.refused_marks`, `_maxed`, `_unknown`); `back` returns to the Mentor. A hero with no companion sees how to recruit one (the sworn node's name); one whose companion is not loaded sees its id, its saved ranks, and that it returns when its mod does. Text built on open, after a purchase and on a language change; drawing allocates nothing.

- [ ] **Step 1: Write the failing tests:** from the Mentor, `companion` opens the sheet; with 7 marks and vigour 0, `confirm` on Vigour → vigour 1, marks 4, the slot's stored hero has both; `confirm` again → vigour 2 (cost 4), marks 0; again → message `companion.refused_marks`, nothing changed; ↓↓ then `confirm` buys the ability line at its own cost; at max → `companion.refused_maxed`; no companion → the recruit text, `confirm` does nothing; **Review Focus 5:** an unloaded companion id → the sheet opens, shows the saved ranks, `confirm` refuses with `companion.refused_unknown`, and the stored hero is byte-identical afterwards; a tap on the Arms row selects and buys it.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** pass; `tsc`; full vitest (lang parity, Settings lists the new action); build; Chromium screenshots of the sheet for both companions and for "none".
- [ ] **Step 5: Commit** "Show the companion's sheet at the Mentor and buy its ranks with Oath Marks".

### Task 9: Thornwood Barrow

**Files:** Modify `src/mods/core/data/dungeons/core.json`, `data/backdrops/core.json`, `data/palettes/core.json`, `data/loot_tables/core.json`, `data/bosses/core.json`, lang files; Create `src/mods/core/data/enemies/thornwood.json`, `src/mods/core/data/rooms/thornwood_barrow.json`, `src/mods/core/sprites/{briar_hound,bramble_crawler,thorn_witch,mossback,thorn_regent}.sprite`; Test `tests/core/art.test.ts`, `tests/core/generate.test.ts`, `tests/core/boss.test.ts`, `tests/core/hub.test.ts`, `tests/core/dungeons.test.ts` (new).

**Interfaces — Consumes:** existing schemas only (`DungeonDefSchema`, `EnemyDefSchema`, `RoomDefSchema`, `BossDefSchema`, `BackdropDefSchema`, `LootTableDefSchema`); boss moves `core:sweep`, `core:slam`, `core:spit`, `core:barrage`; effects `core:poison`.

**Produces (content, ids fixed):** dungeon `core:thornwood_barrow` "Thornwood Barrow" — rooms `#core:thornwood_rooms`, bosses `[core:thorn_regent, core:barrow_mother]`, `bossEvery` 5, floorRooms [6, 8], backdrop `core:thornwood_trees`, palette `core:moss`, `unlock { dungeon: core:sunken_mine, depth: 5 }`. Enemies (tags `#core:thornwood`, `#core:enemies`): `briar_hound` (new model; fast melee, short interval: the bleeding pressure is many quick physical blows — no new status effect), `bramble_crawler` (new; melee, `cast` `core:poison`), `thorn_witch` (new; caster, poison-typed hazard), `mossback` (new; heavy melee, armour), `thicket_rats` (model `rat_pack`, palette `core:moss`; melee with poison), `barrow_archer` (model `skeleton_archer`, palette `core:moss`; ranged). Base numbers set so depth 1 here is about the Sunken Mine's depth 4 for the same hero; loot `core:foe_thornwood` (tilt: more `#core:jewellery` and `core:bone_dust`, `ilvlBonus` +1). Bosses: `thorn_regent` model 12×8 (new); `core:thorn_regent` (depth 5: sweep, summons `#core:thornwood`, poison spit) and `core:barrow_mother` (depth 10: same model in a recolour palette of the model, plus a `core:barrage` move), loot `core:boss_thornwood`. 12 room templates covering every room kind the other dungeons use (fight, elite, shrine, treasure, cursed, rest, stairs, boss). Palette `core:moss` gives every base role (art test rule); backdrop dimmer than any creature body. Names in lang files (en, ru).

- [ ] **Step 1: Write the failing tests:** `art.test.ts` — the five models join the art set (`ENEMIES` + `BOSSES` `thorn_regent: [12, 8]`), palettes list gains `core:moss`; `generate.test.ts` — `DUNGEONS` gains `core:thornwood_barrow` and every rule holds over its 500 seeds × depths 1..12; `boss.test.ts` — both bosses load with no data errors and each phase fires once on overkill; `hub.test.ts` — the portal does not list Thornwood Barrow until `unlocked['core:sunken_mine'] >= 5`, then does; `dungeons.test.ts` — every enemy and boss of the dungeon resolves its sprite and palette with no fallback, every room's packs resolve to at least one enemy, and `playDelve({ cls, hero: <level 12 hero>, dungeon: 'core:thornwood_barrow', seed, policy: { stopAfter: 1 } })` (from `tests/core/bot.ts`) reaches the stairs of depth 1 for seeds 1–3 for both classes.
- [ ] **Step 2:** run → FAIL. **Step 3:** draw the models (6×4 creatures with idle, walk, attack or cast, hurt, die; points `head`/`feet`), write the data. **Step 4:** pass; `tsc`; full vitest; build; Chromium screenshots of the Bestiary for each new model, a Thornwood room mid-fight (`?debug&delve=core:thornwood_barrow&depth=1&level=12`), and each boss (`depth=5`, `depth=10`); look at them and fix what does not read.
- [ ] **Step 5: Commit** "Add Thornwood Barrow: briar beasts, a thorn regent and their woods".

### Task 10: Cinder Vault

**Files, Interfaces, Steps:** as Task 9, with `src/mods/core/data/enemies/cinder.json`, `data/rooms/cinder_vault.json`, `sprites/{cinder_golem,slag_hurler,ember_adept,forge_mite,crucible_tyrant}.sprite`.

**Produces (content, ids fixed):** dungeon `core:cinder_vault` "Cinder Vault" — rooms `#core:cinder_rooms`, bosses `[core:crucible_tyrant, core:ashen_forgemaster]`, backdrop `core:cinder_halls`, palette `core:cinder`, `unlock { dungeon: core:thornwood_barrow, depth: 5 }`. Enemies (tags `#core:cinder`, `#core:enemies`): `cinder_golem` (new; heavy melee, fire resist), `slag_hurler` (new; ranged, fire, projectile `core:bolt`), `ember_adept` (new; caster, wide fire hazards — the ground-hazard pressure), `forge_mite` (new; fast swarm melee), `scorched_brute` (model `brute`, palette `core:ember`; burst melee with a long wind-up), `ash_cultist` (model `cultist`, palette `core:cinder`; caster). Base numbers about Thornwood's depth 4; loot `core:foe_cinder` (tilt: more `#core:heavy` and `core:ember_shard`, `ilvlBonus` +2). Bosses: `crucible_tyrant` model 14×8 (new); `core:crucible_tyrant` (depth 5: slam, hazards, enrage) and `core:ashen_forgemaster` (depth 10: recolour, plus a `core:barrage` move), loot `core:boss_cinder`. 12 room templates. Palette `core:cinder`.

- [ ] Steps 1–5 as Task 9 (tests name `core:cinder_vault`, the unlock after Thornwood depth 5, `BOSSES` `crucible_tyrant: [14, 8]`, palettes gain `core:cinder`; `playDelve` with a level-16 hero clears depth 1 for seeds 1–3). Commit "Add Cinder Vault: constructs, fire casters and the crucible tyrant".

### Task 11: Balance — the bot learns auto-use and the companion; the new dungeons measured and tuned

**Files:** Modify `tests/core/bot.ts`, `tests/core/balance.test.ts`, `tests/ci/balance.test.ts`, `scripts/playtest.mjs`, `docs/balance.md`; data under `src/mods/core/data/**` and `config.ts` defaults only as tuning needs (no code changes for tuning).

**Interfaces — Consumes:** everything above; `playDelve` already takes `dungeon`.

**Produces:**
```ts
BotPolicy.auto: boolean // the hero's auto flags for the delve: sharp/casual false (they press keys, as measured so far), hands_off true (auto on, no keys)
export const DUNGEON_CHAIN = ['core:crypt', 'core:sunken_mine', 'core:thornwood_barrow', 'core:cinder_vault'] as const satisfies readonly Id[];
export interface ChainReport { cls: Id; seed: number; perDungeon: { dungeon: Id; entryCleared: boolean; bossDelve: number | null; marksAtFirstBoss: number }[] }
export function chainCampaign(cls: Id, seed: number, maxDelvesEach: number, bossDepth: number, policy?: Partial<BotPolicy>): ChainReport
// hubVisit also buys companion ranks: the cheapest affordable line first (ties: vigour, arms, ability); the tree's round-robin takes the sworn node like any other
// Summary gains: marksPerDelve (median), firstRankAffordableAtFirstBoss (share of runs)
```
`chainCampaign`: plays the crypt as `campaign` does until its depth-5 boss falls, then each next dungeon from depth 1 (`entryCleared`: its first delve cleared depth 1), until that dungeon's boss falls or `maxDelvesEach` delves pass. `playtest.mjs` gains `--dungeon <id>` and `--chain`, printing per-dungeon rows.

CI targets (`tests/ci/balance.test.ts`): the existing crypt targets stay exactly as they are (with the companion now recruited by the replayed hero); `hands_off` now runs with auto on and must still clear depth 1 in ≥ 90% (unchanged threshold). New: over 12 seeds per class (`CHAIN_SEEDS = 12`), each new dungeon's first delve clears depth 1 in ≥ 75% (`ENTRY_CLEARS`), and its depth-5 boss first falls by delve 2–12 in the median (`NEW_BOSS_DELVE`); the first companion rank is affordable at the hub after the first crypt boss kill in ≥ 90% of runs (`FIRST_RANK_AT_BOSS`); all ranks of a companion cost at least 40 delves of median marks (`ALL_RANKS_DELVES`). Each constant named with the spec line it comes from; a miss is retuned in data, not widened.

- [ ] **Step 1:** Write the failing fast tests in `tests/core/balance.test.ts`: `hands_off` sets every auto flag and presses nothing, and a delve of it casts at least one skill (`core:skill_cast` counted); `casual` sets them all off; `hubVisit` with 10 marks and a recruited companion buys vigour then arms (3 + 3) and leaves 4; `chainCampaign(core:warden, 1, 2, 5)` returns one entry per reached dungeon with consistent fields. Add the CI assertions.
- [ ] **Step 2:** fast tests FAIL; then implement the bot.
- [ ] **Step 3:** Run `node scripts/playtest.mjs` (crypt, both classes) and `node scripts/playtest.mjs --chain --seeds 12`; tune data (enemy numbers of the new dungeons, mark chances, companion numbers and costs) until every target holds; this is the one task where the slow measurement runs locally, through the playtest script, because tuning needs it — `npm run test:ci` itself still runs only on GitHub.
- [ ] **Step 4:** Record in `docs/balance.md`: the auto-use player, the companion, the new rows per dungeon (time per floor, entry clear rate, boss delve, marks per delve, delves to all ranks), what was tuned and why, and plainly that no human has played the new content. Full vitest, `tsc`, build.
- [ ] **Step 5: Commit** "Teach the balance bot auto-use and the companion, and tune the new dungeons".

### Task 12: Docs, the example mod, and end-to-end checks

**Files:** Modify `docs/modding.md` (auto-use and the `autoUse` config, the `companions` kind with a worked example, `grants.companion`, `core:taunt`, `chancePerDepth`, `MARK_LOOT`, the new events `core:auto_toggled` / `core:companion_*`, `Combat.companion` and `ctx.guard` in the public components list, touch: `api.ui.touchStrip` / `api.ui.touch`, `host:orientation`, `InputMap.press`/`tap`), `README.md` (four dungeons, the companion, Oath Marks, auto-use, touch, controls incl. `T` and `C`), `docs/platforms.md` (touch tested only in desktop Chromium's emulation; real phones and tablets, iOS Safari's viewport and Android's back gesture unverified), `src/app/main.ts` (debug hook additions), `e2e/game.ts`, `e2e/smoke.spec.ts`, new `e2e/play.spec.ts`; check `examples/mods/example-pack/**` with `tests/examples.test.ts`; Test `tests/docs.test.ts`.

**Interfaces — Produces:**
```ts
DebugHook.eventCount(name: string): number   // counts sim events of that name from the first call on (subscribes lazily)
DebugHook.cellCenter(col: number, row: number): { x: number; y: number } | null // CSS px of a grid cell's centre
// e2e/game.ts
export async function tapCell(page: Page, col: number, row: number): Promise<void> // page.touchscreen.tap at cellCenter
export async function countOf(page: Page, event: string): Promise<number>
```
e2e (each uses counters, `watchFrames` or `expect.poll`; none reads a single frame of something brief):
- auto-use: `?debug&delve=core:crypt&depth=1&class=core:hexwright&turbo=4` — `countOf('core:skill_cast')` polled to > 0 with no key pressed; press `t`, record the count, poll `core:hit` to rise by 20 more while `core:skill_cast` stays the same; press `t` again and poll it to rise.
- touch: a `hasTouch` context at 844×390 — on the main menu, `tapCell` on the "Play" row's cell (found from the grid text) opens Play; in a dev delve, a first tap makes `#touch-strip` visible (`expect(locator).toBeVisible()`), tapping its `pause` button gives screen `core:pause`; no `securitypolicyviolation` event fired (listener installed before boot); at 390×844 `#portrait-notice` is visible and a dev delve's screen polls to `core:pause`.
- companion: `?debug&delve=core:crypt&depth=1&companion=core:lantern_archer&turbo=4` — `countOf('core:companion_joined')` is 1, `watchFrames(/Lantern-Archer/)` sees the HUD line, `walkFloorAndReturn` ends on the summary.
- new dungeon: `?debug&delve=core:thornwood_barrow&depth=1&level=12&turbo=4` — `watchFrames(/Thornwood Barrow/)`, `countOf('core:killed')` polls above 0, `walkFloorAndReturn` reaches the summary.

- [ ] **Step 1:** Update `tests/docs.test.ts` pins first (new kinds and events documented) → FAIL; write the e2e specs.
- [ ] **Step 2:** Implement the debug hook and helpers; write the docs; `npm run schema-docs`; `npx vitest run tests/examples.test.ts tests/docs.test.ts` → PASS (the example pack needs no change; if a schema change broke it, fix the pack, not the test).
- [ ] **Step 3:** Full verification: `npx tsc --noEmit`, `npx vitest run`, `npm run build`, `npm run e2e -- --project=chromium --trace off` three times in a row, all green.
- [ ] **Step 4: Commit** "Document auto-use, touch, the new dungeons and the companion, and check them end to end".

---

## Milestones

| After task | What runs |
|---|---|
| 2 | A delve plays itself with skills and potion; auto toggled in the delve and at the Mentor |
| 4 | The game fits any landscape window and plays by touch alone |
| 8 | The companion is earned in the tree, fights beside the hero and is ranked up with Oath Marks |
| 10 | Four dungeons in a chain |
| 12 | Balance measured, docs and e2e updated |
