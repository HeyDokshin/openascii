# Self-playing Delves, Bought Conveniences, Livelier Foes and a Layered Scene — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A delve that runs from the Portal to a death and on again without a key, three cheap conveniences bought at the Mentor, eight enemies on six new behaviours, and far / middle / near layers in every dungeon and in the town.

**Architecture:** Every rule that decides something is a pure module under `src/mods/core/game/` (`doors.ts`, `conveniences.ts`, `portal.ts`); the choice screens and the summary share one small countdown helper that turns the screen's real time into 60 Hz ticks. The new behaviours register in the existing `ai` registry and share one combat part, `delve/behaviours.ts`, called from the fixed tick order of `delve/attack.ts`. The far and near layers are data on a `backdrops` entry, drawn by hashing world cells; the engine's scene gains one optional front-draw hook.

**Tech Stack:** TypeScript 7 strict, Vite, Vitest, three.js (renderer only), zod, fflate, Playwright (Chromium locally; never run `playwright install`).

**Spec:** `docs/superpowers/specs/2026-12-22-autoplay-depth-design.md` (read it; the 2026-12-20 and 2026-12-21 designs still hold wherever it does not change them). Guides: `docs/modding.md`, `docs/balance.md`.

## Global Constraints

- Layers: `engine` → `sdk` → `mods`. `src/mods/**` imports only `@openascii/sdk` and its own files; a missing extension point is added to the SDK first (`tests/layers.test.ts`).
- Ids are `namespace:name`, tags `#namespace:name`; mechanics reference tags.
- No tunable number inline in systems: config schema (`src/mods/core/config.ts`, zod defaults, shown in Settings), data files, or named constants for purely cosmetic values.
- The simulation is deterministic at 60 Hz and identical at 1×, 3× and undrawn; all its randomness goes through `Rng` forks. Countdowns and layers use no random stream.
- Per-tick and per-frame code does not allocate (reuse arrays and objects, pools, cached text).
- Every persisted shape: schema + `version` + `migrate` + a frozen-literal test in `tests/save-migrations.test.ts`. `HeroSave` changes exactly once: Task 4 → v10.
- Strict TS incl. `noUnusedLocals` / `noUnusedParameters`.
- All user-facing text in English and Russian (`tests/core/lang.test.ts` parity); every line fits 78 cells of the 80×30 grid in both.
- The build is one `dist/index.html` that runs from `file://` under the existing content security policy.
- Names, creatures and art are original; nothing is taken from an existing game. Models are 6×4 and pass `tests/core/art.test.ts` and `tests/core/artRules.ts`; the palette stays muted (`look.ts`, no neon). No AI model or tool names in file contents other than the trailers below.
- Never run prettier. Match the hand formatting: single quotes, long lines.
- During a task: only `npx tsc --noEmit` and `npx vitest run <touched files>`. At the end of the task: full `npx vitest run`, `npm run build`, `npm run e2e -- --project=chromium --trace off`. Slow checks (`npm run test:ci`, `npm run e2e:ci`) run only in Task 9.
- e2e never reads something transient once: `expect.poll`, `watchFrames` or counters that only grow (`countOf`).
- Tasks that change what is on screen also take headless Chromium screenshots (into the scratchpad, not committed) and look at them.
- Every commit message ends with exactly:
  `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>` and
  `Claude-Session: https://claude.ai/code/session_01YUZBPFfBX6ixN2HFB6Lgmd`

## Review Focus

1. **Something else happens while a countdown runs:** a 144 Hz display, a 4 s frame after a hidden tab, the pause menu or the bag opened over it, a key or tap on the very update it ends → it lasts its seconds, never jumps to the end, holds under an overlay, and the choice is taken exactly once. (Task 2)
2. **A hero that dies again and again unattended:** full bag, full purse, a newest dungeon it cannot survive, a dungeon whose mod is gone, an always-open mod dungeon → every retry starts one delve at depth 1, a retry that cannot start leaves the hero in the town with a notice, and a mod's dungeon does not capture the retry. (Task 3)
3. **A hero without conveniences meeting state left by another:** `speedIndex` at 3× from the previous character, auto flags on in the save but not owned, a config with other speeds → it runs at an owned speed, nothing casts itself, no throw. (Task 4)
4. **Behaviours on a crowded tick:** a bomber's burst and the hero's death, a splitter as the last enemy, a boss-summoned splitter, a full hazard pool, a lurker alone in a room, a stunned charger → one `core:killed` per creature, the room ends exactly once and only when the children are dead, nothing waits for ever. (Tasks 5, 6)
5. **The near layer over things that matter:** hazard marks on row 19, loot, a boss dropping in through the top rows, blessings on row 1, the boss bar on row 2 → none is covered in any dungeon at any camera position. (Task 8)

---

### Task 1: The best door and the best option

**Files:** Create `src/mods/core/game/doors.ts`; Modify `src/mods/core/config.ts`, `src/mods/core/game/features.ts` (option schema), `src/mods/core/data/room_features/core.json`, `tests/core/bot.ts`, `scripts/playtest.mjs` (`--policy auto_doors`); Test `tests/core/doors.test.ts` (new), `tests/core/balance.test.ts`.

**Interfaces — Consumes:** `ROOM_KINDS`, the plan's `Door` (`game/generate.ts`), `RoomFeatureDef`.

**Produces:**
```ts
// game/doors.ts
export interface DoorConfig { doorOrder: readonly string[]; rest: { lifeBelow: number; chargesBelow: number } }
export const DOOR_DEFAULTS: Readonly<DoorConfig> // doorOrder ['stairs','treasure','shrine','rest','elite','fight'], rest { lifeBelow: 0.6, chargesBelow: 1 }
export interface DoorHero { lifeShare: number; charges: number }
export const needsRest: (h: DoorHero, cfg: DoorConfig) => boolean // lifeShare < lifeBelow || charges < chargesBelow
export function bestDoor(doors: readonly { kind: string }[], h: DoorHero, cfg: DoorConfig): number // index; 0 for one door
export function bestOffer(options: readonly { auto?: boolean }[], pass: boolean): number // the index in the list as the screen shows it; `options.length` is Pass by
// config.ts: CoreConfigSchema gains
fork: { seconds: number /* 0..60, default 3 */ }; doorOrder: string[]; rest: { lifeBelow: 0.6, chargesBelow: 1 }
// game/features.ts: RoomFeatureDefSchema gains auto: z.boolean().optional()
// tests/core/bot.ts
POLICIES.auto_doors // as `casual`, but doors come from bestDoor
POLICIES.first_door // as `casual`, but always door 0: the comparison Task 9 measures against
```
Ranking: a door's rank is its kind's place in `doorOrder`. Rest not needed: `rest` moves to right after `fight` (to the end of the list if `fight` is not in it). Rest needed: `rest` keeps its place, and if `elite` stands before `fight` those two swap. Kinds not in the list rank last. The lowest rank wins; a tie keeps the fork's order. `bestDoor` allocates nothing.

`bestOffer`: the first option with `auto: true`; otherwise Pass by when there is one (`pass`), otherwise option 0. The spec's "else the first option" would open a cursed chest, and Pass by is not a data entry that could carry the mark; this rule gives the spec's stated result (cursed chest → Pass by). Data: `auto: true` on `treasure_chest` and `shrine_might` (the shrine's first blessing); `cursed_chest` unmarked. A plain chest is still used at once with no question, as today.

- [ ] **Step 1: Write the failing tests** (`tests/core/doors.test.ts`), with `well = { lifeShare: 1, charges: 2 }`, `hurt = { lifeShare: 0.59, charges: 2 }`, `kinds(...k)` making doors:
  - "takes the first kind of the order": `bestDoor(kinds('fight','shrine','treasure'), well, DOOR_DEFAULTS)` is 2; `('elite','stairs')` → 1; `('fight','elite')` → 1.
  - "rest is best only when needed": `('rest','fight')` well → 1, hurt → 0; `('fight','rest')` with `{ lifeShare: 1, charges: 0 }` → 1; life exactly 0.6 with one charge is not needed; `('rest','shrine')` hurt → 1 (a shrine still precedes it).
  - "a hurt hero is not sent to the elites": `('elite','fight')` hurt → 1.
  - "unlisted kinds are last, in the fork's order": `('cursed','rest')` well → 1; `('mod:maze','cursed')` → 0.
  - "a tie keeps the fork's order": `('fight','fight')` → 0.
  - "an edited order": order `['fight','rest']`, `('treasure','fight')` → 1; an empty order → 0.
  - "offers": `bestOffer([{}, { auto: true }], true)` 1; `bestOffer([{}], true)` 1 (Pass by); `bestOffer([{}, {}], false)` 0; and from core's data: `blessing_shrine` → `shrine_might`, `cursed_chest` → Pass by.
  - "config": `CoreConfigSchema.parse({})` has `fork.seconds` 3 and `DOOR_DEFAULTS`; `fork.seconds: -1` is refused.
  - `balance.test.ts`: "auto_doors takes the best door at every fork of a delve" — records each choice of one seeded delve and compares it to `bestDoor`; existing policies' pinned results are unchanged.
- [ ] **Step 2:** `npx vitest run tests/core/doors.test.ts tests/core/balance.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement; labels for the new settings in both languages; check that the Settings screen shows `doorOrder` (a list is read-only there) without an error.
- [ ] **Step 4:** Same command → PASS; end-of-task checks.
- [ ] **Step 5: Commit** "Name the best door of a fork and the best option of an offer".

---

### Task 2: Forks and offers decide themselves

**Files:** Create `src/mods/core/screens/countdown.ts`; Modify `src/mods/core/screens/fork.ts`, `src/mods/core/lang/{en,ru}.json`, `src/app/main.ts` (dev parameter), `tests/core/boot.ts`, `e2e/game.ts`; Test `tests/core/fork.test.ts` (new), `tests/core/features.test.ts`.

**Interfaces — Consumes:** Task 1's `bestDoor`, `bestOffer`, `config().fork.seconds`; `ctx.choiceCursor`, `chooseDoor` / `chooseOffer` / `descend`.

**Produces:**
```ts
// screens/countdown.ts
export interface Countdown {
  start(seconds: number): void;   // 0: off
  stop(): void;
  step(dt: number): boolean;      // true once: on the update in which it ends (it is stopped then)
  left(): number;                 // whole seconds to show, rounded up; 0 when it is not running
}
export const MAX_STEP_TICKS = 15; // the most one update may count
export function createCountdown(): Countdown
// e2e/game.ts: boot() adds `&countdowns=0` unless its query names `countdowns=`
```
**What "fixed updates" means here:** the screen stack is updated once per *rendered* frame with real time, not at 60 Hz. `step` therefore accumulates `dt` and counts whole ticks of `1 / TICK_HZ`, at most `MAX_STEP_TICKS` per update, so the count is right at any refresh rate and a tab coming back does not finish it. `turbo` and the delve's speed do not reach screens. Only the top screen is updated, so an overlay (pause, bag, the portrait pause) holds the count with no extra code.

**Fork screen rules.** On `enter`: options as today; the cursor starts on `bestDoor` (fork), Descend (stairs), `bestOffer` (offer); then `start(config.fork.seconds)`. The hero's state for `bestDoor` is read from `ctx.fighters` / the skills component on `enter` only. Order in `update`: pause and bag first (they return); then cursor keys, which `stop()` the count even when the cursor is at an edge and does not move; then tap; then confirm; and only if nothing was chosen, `step(dt)`, which on `true` takes the highlighted option by the same path as confirm. A tap on an option takes it at once; a tap elsewhere does nothing and does not stop the count; a swipe is a cursor key. The countdown line (`fork.countdown`, "Going on in {n}…") stands in the box's free row above the hint; its text is rebuilt only when `left()` changes. Update the file's header comment (it says an asked feature starts on Pass by).

**Test fixture:** `bootCore` puts `fork: { seconds: 0 }` (and, from Task 3, `death: { retrySeconds: 0 }`) under the settings a test passes, so only a test about countdowns has one.
**Dev parameter:** `?debug&countdowns=0` sets the same two values on the loaded account's `core` settings in memory before the game is created (documented with the others in the header of `src/app/main.ts`). Without `?debug` it is ignored.

- [ ] **Step 1: Write the failing tests** (`tests/core/fork.test.ts`; `at(hz, seconds)` updates the top screen that many times with `1 / hz`):
  - "a fork takes the best door after three seconds": doors fight, treasure → the cursor is 1 on enter; at 60 Hz, after 179 updates `core:fork` is still up, on the 180th the delve is on top and the next room is the treasure room.
  - "it lasts as long at 144 Hz and at 3×": 431 updates of 1/144 s leave it up, 433 end it; the same with `ctx.speedIndex` at 3×.
  - "one long frame does not end it": a single `update(4)` leaves the fork up with `left()` 3.
  - "pause and the bag hold it": after 60 updates, open the pause menu, 600 updates, close it → still up after 119 more, gone after 120; the same for the bag.
  - "a cursor key stops it for this fork": press right, 600 updates → still up and the line is gone; the next fork counts again. Pressing left at the left edge stops it too.
  - "Enter takes the highlighted door at once"; "Enter on the update the count ends takes one door": `core:room_entered` rises by exactly 1.
  - "at the stairs it descends": depth rises by 1. "A shrine gives its first blessing", "a cursed chest is passed by": no guardian spawns and the chest stays closed.
  - "a tap on a door takes that door"; "a tap beside the box changes nothing and the count goes on".
  - "seconds 0 waits": 1000 updates change nothing and no countdown line is drawn.
  - "both languages fit": the line with 60 seconds is ≤ the box's inner width in en and ru.
- [ ] **Step 2:** `npx vitest run tests/core/fork.test.ts` → FAIL.
- [ ] **Step 3:** Implement the helper, the screen, the fixture default, the dev parameter and `boot`'s default.
- [ ] **Step 4:** `npx vitest run tests/core/fork.test.ts tests/core/features.test.ts tests/core/delve-flow.test.ts tests/core/lang.test.ts` → PASS. Screenshots of a fork, the stairs and an offer. End-of-task checks.
- [ ] **Step 5: Commit** "Let forks and offers go on by themselves after three seconds".

---

### Task 3: Death takes nothing and the hero goes back in

**Files:** Modify `src/mods/core/config.ts`, `src/mods/core/game/portal.ts`, `src/mods/core/hub/summary.ts`, `src/mods/core/hub/hub.ts`, `src/mods/core/lang/{en,ru}.json`, `tests/core/boot.ts`; Test `tests/core/retry.test.ts` (new), `tests/core/hub.test.ts`, `tests/core/delve-flow.test.ts`, `tests/core/checkpoint.test.ts`.

**Interfaces — Consumes:** `createCountdown` (Task 2); `portalDungeons(regs, h)`; `startDelve(c, { dungeon, depth })`; `ctx.lastEnd`.

**Produces:**
```ts
// config.ts
deathLossShare // default 0 (was 0.5)
death: { retrySeconds: number /* 0..60, default 5 */ }
// game/portal.ts
export function retryDungeon(regs: Registries, h: HeroSave, diedIn: Id): Id
```
**`retryDungeon`:** the last entry of `portalDungeons` that is `open` and either names an `unlock` or is `diedIn`; `diedIn` when there is none. Taken literally, "the last open dungeon in the Portal's order" would send every hero to any mod dungeon that is open from the start (the example pack's is); this rule keeps the spec's intent, "the newest dungeon the hero has opened".

**Summary rules.** Only for `lastEnd.reason === 'died'` with `retrySeconds > 0`: on `enter` the count starts and the target is worked out from the slot's hero as saved (the depth reached in this delve has been recorded by then). The line `summary.retry` is "Into the {dungeon}, depth 1, in {n}…"; the hint becomes `summary.hint_retry` ("{k_confirm} go in now   {k_back} to the town"). At the end of the count, or on Enter / a tap after `SUMMARY_GUARD`, the summary closes and `startDelve(c, { dungeon, depth: 1 })` runs once. Back closes to the town and starts nothing; other keys do nothing. If `startDelve` returns false the hero is in the town with its notice. With `retrySeconds` 0, and for `left` and `closed`, the screen is as today. `summary.died_rule` is shown only when `deathLossShare > 0`; a loss line appears only when something was lost (a full purse can still turn gold away).

- [ ] **Step 1: Write the failing tests:**
  - `delve-flow.test.ts`: "a death keeps all gold, materials and Oath Marks found": `lastEnd.lost` is all zero and the slot has everything in `kept`; with `deathLossShare: 0.5` set, today's numbers.
  - `retry.test.ts`, `retryDungeon`: a new hero dead in the crypt → `core:crypt`; crypt depth 5 reached → `core:sunken_mine` even when it died in the crypt; all open → `core:cinder_vault`; with an always-open mod dungeon registered last, a crypt hero who died in the crypt → `core:crypt`, one who died in the mod's → the mod's.
  - "after five seconds the hero is at depth 1 of the newest dungeon": 299 updates of 1/60 leave the summary up; on the 300th `core:delve` is on top, `core:delve_start` rose by 1, and the delve has depth 1, dungeon `core:sunken_mine`, full life.
  - "Enter goes in at once, but not within the guard": Enter at 0.5 s does nothing, at 0.8 s starts exactly one delve.
  - "Esc goes to the town": 1000 further updates start nothing. "Another key does not cancel": arrow and bag keys at 1 s, the delve still starts at 5 s.
  - "Enter on the update the count ends starts one delve".
  - "a dungeon that is gone": the target's mod unloaded → the town is on top, one notice, nothing thrown.
  - "fifty deaths in a row": a level-1 hero with a full bag and a full purse, retried 50 times undrawn → 50 `core:delve_start`, bag and purse unchanged or grown, no warning.
  - "leaving alive or abandoning has no countdown"; "retrySeconds 0 waits".
  - "no loss line and no rule when nothing is lost", in both languages; every line ≤ 78 cells with the longest dungeon name.
- [ ] **Step 2:** `npx vitest run tests/core/retry.test.ts tests/core/delve-flow.test.ts` → FAIL.
- [ ] **Step 3:** Implement; re-pin tests that asserted the half loss by default (they now set the share).
- [ ] **Step 4:** The four test files → PASS; screenshot of a death's summary; end-of-task checks.
- [ ] **Step 5: Commit** "Take nothing on death and send the hero back in after five seconds".

---

### Task 4: Conveniences bought at the Mentor (HeroSave v10)

**Files:** Create `src/mods/core/game/conveniences.ts`, `src/mods/core/hub/training.ts`; Modify `src/mods/core/config.ts`, `src/mods/core/game/hero.ts`, `src/mods/core/hub/mentor.ts`, `src/mods/core/main.ts`, `src/mods/core/index.ts` (`devHero`), `src/app/main.ts` (`devDelveAccount`), `src/mods/core/delve/{context,flow,skills,hud}.ts`, `src/mods/core/lang/{en,ru}.json`, `tests/core/bot.ts`; Test `tests/core/conveniences.test.ts` (new), `tests/save-migrations.test.ts`, `tests/core/{mentor,skills,hero-save}.test.ts`.

**Interfaces — Consumes:** `AutoFlags`, `allAuto` (`game/autoUse.ts`); the companion sheet's pattern (`hub/companion.ts`).

**Produces:**
```ts
// game/conveniences.ts
export type Convenience = 'speed2' | 'speed3' | 'autoUse';
export const CONVENIENCES: readonly Convenience[] // in the order shown
export type Owned = Record<Convenience, boolean>;
export const ownsAll: () => Owned; export const ownsNone: () => Owned;
export type BuyRefusal = 'owned' | 'needs_speed2' | 'gold';
export function whyNotBuy(h: HeroSave, what: Convenience, prices: Record<Convenience, number>): BuyRefusal | null
export function buyConvenience(h: HeroSave, what: Convenience, prices: Record<Convenience, number>): BuyRefusal | null // null: bought, gold taken
export function ownsSpeed(o: Owned, speed: number): boolean // ≤ 1 always; ≤ 2 speed2; above 2 speed3
export function nextSpeed(speeds: readonly number[], index: number, o: Owned): number // the next owned index, wrapping; `index` when it is the only one
export function usableSpeed(speeds: readonly number[], index: number, o: Owned): number // `index` if owned, else the highest owned one below it, else the lowest listed
// config.ts
conveniences: { speed2: 40, speed3: 120, autoUse: 60 } // gold, integers ≥ 0
// game/hero.ts
HeroSave.conveniences: Owned; HeroSaveDef.version === 10
// hub/training.ts
export const TRAINING_SCREEN = 'core:training';
```
**Save.** `migrate[9]` adds `ownsAll()` and leaves the auto flags as they are, so every hero saved before this keeps speed and auto-use. `newHero()` has `ownsNone()` and every auto flag off (add `noAuto()` to `game/autoUse.ts`). The earlier steps that build on `newHero()` must still end with everything owned and auto on: step 7 sets auto, step 9 sets the purchases.

**Buying.** The Mentor's own screen has no free block, so the purchases have a sheet of their own, opened from the Mentor by the `speed` key and by a tap on its line in the free rows 23–25 from column 34; it is built like the companion sheet: three rows (name, what it does, price or "learned" or the reason it cannot be bought), Confirm or a tap buys, Back returns. Names: Quick step / Быстрый шаг, Quicker step / Скорый шаг, Trained hands / Набитая рука. Buying Trained hands also turns every auto flag on: a purchase that visibly does nothing would read as broken. A purchase requests a save, as a companion rank does.

**Gating.** Speed: the key uses `nextSpeed`; when it has nowhere to go, nothing changes and no notice is sent; `chosenSpeed` goes through `usableSpeed`, so an index left by another character is never an unowned speed. Auto: `skills.ts` treats the flags as off while `autoUse` is not owned (both the potion and the slots), the delve's `auto` key and the Mentor's T and Q answer with the notice `convenience.need_auto` ("The Mentor teaches hands to act on their own") and change nothing; the HUD's auto marks are hidden. HUD hint: the string stays one line; the span of the speed part is found once, when the text is built, and drawn dim while the hero owns only 1×.

**Dev and bot heroes.** `devHero` owns everything with auto on, and `devDelveAccount` always writes it (today a level-1 dev hero has no stored hero at all, so it would be a new one). The bot: `bootHero` heroes own everything unless a run asks for `ownsNone`; `hubVisit` buys what it can afford in the order speed2, autoUse, speed3 before companion ranks. The test helper `keysOnly` keeps meaning "owned, all flags off".

- [ ] **Step 1: Write the failing tests:**
  - `save-migrations.test.ts`: a frozen v9 literal → v10 with `conveniences: { speed2: true, speed3: true, autoUse: true }` and every other field equal, auto flags mixed as stored; the v1, v6 and runner-era literals end with all owned and `auto: allAuto()`; a non-boolean purchase is a `SaveError('schema')`; version 11 is refused.
  - `hero-save.test.ts`: `newHero()` owns nothing and has all auto flags off; `encode(HeroSaveDef, newHero()).v` is 10.
  - `conveniences.test.ts`, rules: prices 40/120/60 by default; with 39 gold `whyNotBuy(h, 'speed2')` is `'gold'`, with exactly 40 it is bought and gold is 0; `speed3` before `speed2` → `'needs_speed2'` and no gold taken; twice → `'owned'`; `nextSpeed([1,2,3], 0, none)` 0; with speed2 0→1→0; with all 0→1→2→0; `nextSpeed([1.5, 4], …)` for a hero with none stays put; `usableSpeed([1,2,3], 2, none)` 0; `usableSpeed([2,3], 1, none)` 0.
  - in a delve: "a hero without Quick step stays at 1×": five presses, `chosenSpeed` 1, the HUD's `speed` hint is dim, no notice; "an index left at 3× by another character runs at 1×".
  - "auto flags do nothing until Trained hands is owned": flags on and not owned, 600 ticks beside an enemy → `core:skill_cast` 0; the auto key sends the notice and leaves the flags; owned → casts.
  - sheet: opened by key and by tap; buying Trained hands turns all flags on and requests a save; every row fits in both languages.
  - "a level-1 dev hero owns everything" (`devHero(1)`).
- [ ] **Step 2:** `npx vitest run tests/core/conveniences.test.ts tests/save-migrations.test.ts` → FAIL.
- [ ] **Step 3:** Implement. Tests that relied on a new hero casting by itself or changing speed get a hero that owns it. In `e2e/`, the auto-use test uses a dev hero and stays as it is.
- [ ] **Step 4:** All the task's test files and `tests/core/companion-delve.test.ts` → PASS; screenshots of the Mentor, the sheet and a new hero's HUD; end-of-task checks.
- [ ] **Step 5: Commit** "Sell faster speeds and auto-use at the Mentor".

---

### Task 5: Combat support for behaviours; bomber, splitter, lurker

**Files:** Create `src/mods/core/delve/behaviours.ts`; Modify `src/mods/core/game/defs.ts`, `src/mods/core/delve/{components,ai,attack,boss,spawn,walk,context}.ts`, `src/mods/core/main.ts`; Test `tests/core/behaviours.test.ts` (new), `tests/core/{combat,boss}.test.ts`.

**Interfaces — Consumes:** `coreAis()`, `spawnEnemy`, `placeHazard(c, ctx, src, team, x, width, warn, hit)`, `deal`, `deaths(s)`, the boss's `awake` / unseen handling.

**Produces:**
```ts
// game/defs.ts — EnemyDefSchema.behaviour?: every field optional, defaults as given; seconds and columns
charge?: { from: 24, windup: 0.9, speed: 60, recover: 2.5 }
burst?: { width: 9, warn: 0.6, damage: 1.5 /* × the attack's */ }
guard?: { share: 0.5 }
mend?: { every: 5, share: 0.2, below: 0.8, range: 30, keep: 16 }
split?: { count: 2, life: 0.4, damage: 0.5, sprite?: Id }
lurk?: { reach: 7, damage: 2 /* × the first blow */, windup: 0.5 }
// delve/components.ts — Fighter gains (primitives only, reset through FIGHTER_DEFAULTS)
hidden: boolean; summoned: boolean; canSplit: boolean; mode: number /* the behaviour's step */; modeTicks: number; firstBlow: number /* multiplier of the next blow, 1 */
// delve/behaviours.ts
export interface Behaviours {
  observe(w: World): void;                                              // after the ais, before moveLine: counts steps, reveals lurkers
  damage(src: Entity, dst: Entity, amount: number, dir: 1 | -1): number // inside `deal`, after resistances and before the shield (Task 6: warder)
  dying(s: DelveState, e: Entity): void                                 // inside `deaths`, before the entity is destroyed: burst, split
}
export function createBehaviours(c: Core, combat: Combat): Behaviours  // set as combat.behaviours
// ais registered by coreAis(): 'core:bomber' | 'core:splitter' | 'core:lurker'
```
An `ai` stays what it is, a step that only sets `advance` and `strike`, so mods can use the six names and their own ais as before; what an ai cannot do goes through `behaviours.ts`, keyed on the enemy's `ai` id with its `behaviour` numbers. No new SDK surface: the registry and the core schema are enough.

**Rules.**
- **Bomber:** walks in like `core:melee` but never strikes; once the gap is within its attack's range it plays its `attack` wind-up (the attack's `windup`) and then its life is set to 0. Its death, from any cause, places one hazard at its column before it is destroyed: `burst.width`, `burst.warn`, `burst.damage` × its scaled damage, its damage type, striking only the hero's side. The hit is copied when the hazard is placed; nothing refers to the dead entity afterwards. It is an ordinary kill: xp, loot and marks once. A stun stops the wind-up.
- **Splitter:** fights like `core:melee`. On death with `canSplit`, `split.count` children of the same enemy appear beside its column, inside the room: `life` and `damage` shares of the parent's own maximum and damage, `split.sprite` when given, `canSplit` false, `summoned` true, `xp` 0, `summoner` equal to the parent's. They are created in the same tick as the death, before the room is checked for being over. Children beyond the enemies-on-screen cap wait like any other spawn; elite modifiers are not inherited.
- **Lurker:** starts `hidden`: sprite invisible, not in the fight's line, not a target, takes no damage, does not stop the hero or its companion, and does not block its allies; it still keeps the room from ending. It rises when the hero is within `lurk.reach`, or when it is the only kind of enemy left in the room and the hero stands still, or when the stall guard fires. Rising: visible, dust burst, `hidden` false, put into the line at its column (moved right to the first free column if someone stands there), and its first attack uses `lurk.windup` and `lurk.damage`. After that it is `core:melee`.
- **`summoned`** replaces "`summoner !== 0`" as what `core:killed` reports; a boss's summons set both. An entity id can be reused, so a child of a dead parent must not be marked by the parent's id. A boss-summoned splitter's children fall with that boss.
- Order in `deaths(s)`: `behaviours.dying` runs once per dead creature, before `core:killed`.

- [ ] **Step 1: Write the failing tests** (`tests/core/behaviours.test.ts`, on the arena fixture of `combat.test.ts`):
  - bomber: "bursts where it falls": killed at column x → one hazard centred on x, the hero in it is hurt once by `1.5 ×` its damage, one `core:killed` with `summoned: false`. "Bursts on reaching the hero": untouched, it dies by itself after its wind-up, xp is paid once. "A burst that kills the hero as the last enemy falls": one `core:delve_end`, reason `died`. "Nine bombers at once" with a hazard pool of 8: eight hazards, nine kills, no throw. Stunned during the wind-up: alive afterwards.
  - splitter: "leaves two that do not split": 3 `core:killed` in all, `summoned` false, true, true; loot and marks rolls exactly 1; xp once. "The room is not over while a child lives": `core:room_cleared` fires once, after the last child. "Summoned by a boss": all children die with the boss. "At the cap of enemies on screen": both children appear in the end. "An elite splitter": children carry no modifiers.
  - lurker: "unseen and untouched until near": at gap 8 the sprite is invisible, an area skill does 0 to it and the hero keeps walking; at gap 7 it is visible. "Its first blow is heavy": 2 × the damage, the second 1 ×. "Alone in a room it comes out": the room ends within 60 s simulated. "An ally behind it walks past", then it rises without overlapping anyone.
  - "same at any speed": one seeded room holding all three → the same event log at 1×, 3× and undrawn.
  - `boss.test.ts`: a boss's summons still report `summoned: true` and still fall with it.
- [ ] **Step 2:** `npx vitest run tests/core/behaviours.test.ts` → FAIL.
- [ ] **Step 3:** Implement. No allocation in `observe`, `damage` or `dying` beyond the spawn itself.
- [ ] **Step 4:** `npx vitest run tests/core/{behaviours,combat,boss,companion-delve,skills}.test.ts` → PASS with no existing expectation changed; end-of-task checks.
- [ ] **Step 5: Commit** "Teach foes to burst, split and lie in wait".

---

### Task 6: Charger, warder, mender

**Files:** Modify `src/mods/core/delve/{behaviours,ai,attack,walk}.ts`, `src/mods/core/main.ts`; Test `tests/core/behaviours.test.ts`.

**Interfaces — Consumes:** Task 5's `Behaviours`, `behaviour.{charge,guard,mend}`, `Fighter.mode` / `modeTicks`.

**Produces:** the ais `core:charger`, `core:warder`, `core:mender`.

**Rules.**
- **Charger** (`mode`: stand → wind up → rush → recover): closes to `charge.from` columns and stands. With the hero that near and nobody of its own side between them it plays its `cast` for `charge.windup`, then moves at `charge.speed` until its attack's range, where its blow lands on that tick through `deal`; then it stands for `charge.recover` and starts over, striking like `core:melee` if the hero is beside it. It passes through no one: whoever steps between ends the rush there with no blow, and it recovers. A stun ends a wind-up or a rush, into recovery. The rush uses the same movement limits as `moveLine` (never past the hero, never into another unit), and the hero's own walk stops for a rushing charger as for an advancing enemy.
- **Warder:** `core:melee`, but it advances first and does not queue behind others of its side. While at least one unhidden warder lives, a blow from its front (from the hero's side, `dir` +1) on another enemy standing behind it is multiplied by `1 - guard.share`; several warders do not add up (the largest share counts). Not reduced: blows on a warder itself, on bosses, poison, and blows from behind it. The victim shows a `core:ward` burst.
- **Mender:** stays `mend.keep` columns from the hero and never strikes unless it is the last enemy (then `core:melee`). Every `mend.every` seconds it looks for the ally with the lowest share of life under `mend.below` within `mend.range`, never a boss, never itself, never a hidden one; ties go to the one nearest the hero. It plays its `cast` for the attack's `windup`, then that ally gains `mend.share` of its maximum life, not above it, with a `core:mend` burst. With no one to heal the timer waits at zero. A stun during the cast loses that heal and starts the timer again; an ally that died meanwhile gets nothing.

- [ ] **Step 1: Write the failing tests:**
  - charger: "stands off, winds up, rushes, recovers": its positions stay put for `0.9 s` of wind-up, the gap then closes at 60 columns/s, exactly one `core:hit` on the hero on the tick of arrival, no second blow for 2.5 s. "Someone between": it does not start; an ally stepping in ends the rush with no hit and no overlap. "Stunned in the rush": no blow. "The hero walking towards it": still one blow, never past the hero.
  - warder: a blow of 100 on an enemy behind it does 50, on the warder 100, on a boss behind it 100; two warders → 50; after the warder dies → 100; poison is not reduced.
  - mender: allies at 70 % and 40 % → the second goes to 60 %; an ally at 95 % is left alone; never above the maximum; a boss at 10 % is not healed; "last one left it fights": the room ends; stunned in the cast → no heal.
  - "heals pay nothing": killing a healed enemy gives its xp once.
  - "warder and mender with a hands-off hero": a room of both ends within the time limit of the existing fight tests for a level-appropriate hero.
  - "same at any speed", with all six kinds in one seeded room.
- [ ] **Step 2:** `npx vitest run tests/core/behaviours.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npx vitest run tests/core/{behaviours,combat,boss,companion-delve,skills}.test.ts` → PASS; end-of-task checks.
- [ ] **Step 5: Commit** "Teach foes to charge, guard and mend".

---

### Task 7: Eight new enemies

**Files:** Create eight models and one small one in `src/mods/core/sprites/`; Modify `src/mods/core/data/enemies/{crypt,mine,thornwood,cinder}.json`, `src/mods/core/data/rooms/{crypt,sunken_mine,thornwood_barrow,cinder_vault}.json`, palettes if needed, `src/mods/core/lang/{en,ru}.json`; Test `tests/core/{art,dungeons,generate,bestiary}.test.ts`.

**Interfaces — Consumes:** the six ais and `behaviour` (Tasks 5, 6); the sprite format and art rules (`docs/modding.md` "Sprites", `tests/core/artRules.ts`).

**Produces** (names and looks are a proposal the implementer may better; the ais and dungeons are fixed so that all six behaviours are used):

| Dungeon | Id | Name (en / ru) | ai | Reads as |
|---|---|---|---|---|
| Ashen Crypt | `core:grave_clutcher` | Grave Clutcher / Могильный хват | `core:lurker` | long arms and a head out of a grave mound |
| Ashen Crypt | `core:lidbearer` | Lidbearer / Крышконосец | `core:warder` | a bent dead man behind a stone coffin lid |
| Sunken Mine | `core:shaft_tusker` | Shaft Tusker / Штольневый секач | `core:charger` | low, head down, tusks forward |
| Sunken Mine | `core:powder_wretch` | Powder Wretch / Пороховой бедолага | `core:bomber` | a thin body under a strapped keg, fuse lit |
| Thornwood Barrow | `core:burr_knot` | Burr Knot / Репейный ком | `core:splitter` | a rolling tangle of hooks; its children use `burr_knot_small` |
| Thornwood Barrow | `core:sap_tender` | Sap Tender / Смоляная знахарка | `core:mender` | a stooped figure with a dripping bowl |
| Cinder Vault | `core:kiln_ram` | Kiln Ram / Горновой таран | `core:charger` | an iron head on short legs, glowing behind |
| Cinder Vault | `core:slag_bloat` | Slag Bloat / Шлаковик | `core:bomber` | a swollen crust with light in its cracks |

- Numbers start from the same dungeon's existing enemies: a warder about its toughest, a mender and a bomber below its median life, everything else near the median; damage and xp within the dungeon's present range. Task 9 fits them.
- Tags: each dungeon gets one new tag of its own (`#core:crypt_schemers`, `#core:mine_schemers`, `#core:thornwood_schemers`, `#core:cinder_schemers`) plus `#core:enemies`. **None carries a tag that existing rooms or boss summons use** (`#core:undead`, `#core:thornwood`, …): that would change depth 1.
- Rooms: two new `fight` templates per dungeon with `minDepth: 2`, weight 2 or 3, mixing one new kind with the dungeon's old packs. A warder's pack stands in front of the pack it guards, a mender's behind; at most one mender and two bombers in a pack.
- Every model has `idle` (moving), `walk`, `attack`, `hurt`, `die`, and `cast` for charger, mender and lurker (its rising); the wind-up frames must show what is coming.
- Every registered model appears in the Bestiary by itself; the small burr is listed there too.

- [ ] **Step 1: Write the failing tests:**
  - `art.test.ts`: the nine names join the exact list and pass every art rule.
  - `dungeons.test.ts`: "each dungeon has two new enemies on new behaviours": per dungeon exactly the table's ids and ais, model and palette with no stand-in, name in both languages, own loot table; all six ais are used; no one of them carries a tag named by a room with `minDepth` < 2 or by a boss's summon.
  - `generate.test.ts`: "depth 1 is unchanged": for seeds 1–20 in all four dungeons the depth-1 plan equals a digest recorded from the parent commit before the data is touched; "deeper floors meet them": over seeds 1–40 at depth 3 every new enemy is drawn at least once in its dungeon.
  - "a floor with each new room can be walked": for each new template, a level-appropriate hero (1 at the crypt's depth 2, 8, 14, 18) plays it to its door.
- [ ] **Step 2:** `npx vitest run tests/core/{art,dungeons,generate}.test.ts` → FAIL.
- [ ] **Step 3:** Draw the models, add data and texts. Re-pin tests that fix floors below depth 1, each with its reason in the commit body.
- [ ] **Step 4:** The four files → PASS; Bestiary screenshots of every model's wind-up and one fight per dungeon; end-of-task checks.
- [ ] **Step 5: Commit** "Add two new foes to each dungeon".

---

### Task 8: Far and near layers, in the dungeons and the town

**Files:** Create `src/mods/core/delve/layers.ts`; Modify `src/engine/sprites/scene.ts`, `src/sdk/index.ts` (types only), `src/mods/core/game/defs.ts`, `src/mods/core/delve/{backdrop,hud}.ts`, `src/mods/core/hub/{town,hub}.ts`, `src/mods/core/data/backdrops/core.json`; Test `tests/engine/sprites/scene.test.ts`, `tests/core/layers.test.ts` (new), `tests/core/{dungeons,hub}.test.ts`.

**Interfaces — Consumes:** `Backdrop.draw(g, camX, clip)`, `cellHash`, `SCENE_ROWS { top: 1, bottom: 23, floor: 18 }`, `NUMBER_TOP` 3, `$display.reducedMotion`.

**Produces:**
```ts
// engine/sprites/scene.ts, exported by the SDK
export interface Backdrop {
  draw(g: GridBuffer, camX: number, clip: ClipRect): void;
  drawFront?(g: GridBuffer, camX: number, clip: ClipRect, taken: (col: number, row: number) => boolean): void; // after instances and particles
}
// game/defs.ts
export const LayerSchema // { glyphs: string[] (1..8 motifs, each 1..6 lines of ≤ 12 cells, a space is see-through), density: 0..1, color, rows: [number, number][], scroll: number }
BackdropDefSchema.far?: Layer /* scroll 0..1 */; .near?: Layer /* scroll 1..3 */
// delve/layers.ts
export interface LayerPainter { use(def: Layer | undefined, seed: number): void; draw(g: GridBuffer, camX: number, clip: ClipRect, still: boolean, taken?: (col: number, row: number) => boolean): void }
export function createLayer(): LayerPainter
// hub/town.ts
export const TOWN_LAYERS: Readonly<{ far: Layer; near: Layer }>
```
**Scene.** `taken` says whether an instance or a particle (a floating number is one) wrote that cell this frame. The scene keeps one `Uint8Array` of the clip's size for it, cleared and filled only while the backdrop has `drawFront`; without the hook nothing changes, pixel for pixel. The callback is made once.

**Layers.** World is cut into slots of the widest motif + 2 columns; a hash of (slot, layer, seed) decides whether a slot holds a motif, which one, and its offset, so a motif is always whole. A layer's camera is `round(camX × scroll)`, and `camX` itself when `still` (reduced motion, read when a scene starts and when it is resumed). No allocation while drawing.

- `far` is drawn before the walls' marks, ceiling, torches and floor, only in rows 3–17, and gives way to a boss's cleared footprint (`shade`) as the wall does.
- `near` is allowed in rows 20–23 and 1–2 only (the schema refuses others): row 19 is where hazard marks lie. It skips `taken` cells and loot cells; row 1 is skipped while the hero has blessings and row 2 while a boss's bar is shown. The HUD panel is drawn after the scene as before.

**Data.** `far` dimmer than the wall colour, `near` darker than the ground marks, density of `near` ≤ 0.35 of its slots. `crypt_walls`: arches and hanging chains; pillar bases and bones. `mine_walls`: shafts and beams; rails and rubble. `thornwood_trees`: trunks and canopy; roots and grass. `cinder_halls`: furnace mouths and pipes; slag and grates. Town: a skyline of roofs and a tower behind the posts (rows above the roofs), a low fence and grass before the street (row 22 below the labels' cells, 23); it must not cover a post, a label, the hero or a prompt.

- [ ] **Step 1: Write the failing tests:**
  - `scene.test.ts`: "drawFront comes last and knows what is taken": call order draw → instances → particles → drawFront; `taken` true on a sprite's drawn cells and on a floating text's, false on its see-through cells and elsewhere; "a backdrop without it draws the same grid as before"; 1000 draws make no new array or closure (same `taken` reference).
  - `layers.test.ts`: "scrolls at its share": moving the camera 40 columns moves a `scroll: 0.5` motif 20 and a `1.5` one 60; with `still` both move 40. "The same seed draws the same", another seed does not. "Motifs are whole" at the left and right edge as the camera moves by 1.
  - "the near layer never covers the fight": for each of the four dungeons, over 400 camera columns with a hero, eight enemies, a hazard mark, loot, a floating number, blessings and a boss dropping in with its bar shown: every cell those drew is unchanged by `drawFront`, and rows 3–19 are untouched.
  - "a backdrop without far and near is drawn as before": grid equal to a digest from the parent commit for the example pack's backdrop.
  - `dungeons.test.ts`: all four have both layers, all eight differ; `far` is dimmer than the wall, no colour breaks the palette rule.
  - `near` with rows `[19, 21]` or scroll 0.5 is refused by the schema.
  - `hub.test.ts`: every post, label, prompt and the hero's cells are the same with and without the town's layers.
- [ ] **Step 2:** `npx vitest run tests/engine/sprites/scene.test.ts tests/core/layers.test.ts` → FAIL.
- [ ] **Step 3:** Implement the hook, then the painter, then the data, then the town.
- [ ] **Step 4:** The five files and `tests/layers.test.ts` → PASS. Screenshots: each dungeon walking, fighting and with a boss; the town; look at each for depth, noise and readability, and lower the densities where the fight is harder to read. End-of-task checks.
- [ ] **Step 5: Commit** "Give the dungeons and the town a background and a foreground".

---

### Task 9: Balance, docs, end-to-end checks and versions

**Files:** Modify `tests/core/bot.ts`, `scripts/playtest.mjs`, `tests/ci/{balance,chain}.test.ts`, enemy / room / config numbers where a target misses, `docs/{balance,modding}.md`, `README.md`, `e2e/{play,smoke,mods}.spec.ts`, `e2e/ci/play.spec.ts`, `src/mods/core/mod.json`, `src/sdk/index.ts`, `examples/mods/example-pack/{mod.json,data/backdrops/hollow.json}`; Test `tests/docs.test.ts`, `tests/examples.test.ts`, `tests/engine/mods/loader.test.ts`, `tests/save-migrations.test.ts`.

**Interfaces — Consumes:** everything above. **Produces:** SDK `0.1.2` (the front-draw hook), core `0.2.2` with `"sdk": "^0.1.2"`, example pack `1.2.0` with far and near on its backdrop, `"sdk": "^0.1.2"` and `"core": "^0.2.2"`.

**Balance.** Measured on seeds 1–40 per class as before, and written into `docs/balance.md` as a third pass:
- gold: the delve after which a hero that starts with nothing owns Quick step, Trained hands and all three. Target: all three by the hub visit after delve 3 in the median, the first after delve 1. New assertion in `tests/ci/balance.test.ts`.
- doors: `auto_doors` against `first_door`: share of delves survived to the stairs of depth 5, and mean depth reached. Target: `auto_doors` is not worse on either. New assertion.
- a new hero whose player presses nothing and has bought nothing clears depth 1 in at least 90 % of seeds (`hands_off` measures a hero that owns auto-use; this is the first delve a player really has). New assertion.
- the existing targets of the crypt and of the chain, with the new enemies in the packs. A miss is fixed in the new enemies' and rooms' data first; a target moves only with its reason written down; no tolerance is widened.

**Docs.** `modding.md`: the six ais and the `behaviour` fields, `auto` on a room feature, `far` / `near` with the hollow's as the worked example, `drawFront`, `Fighter.hidden` and `summoned`, HeroSave v10, `fork` / `doorOrder` / `rest` / `death` / `conveniences` settings and the new `deathLossShare` default, `?countdowns=0`, the version notes; `npm run schema-docs` for the generated part. `README.md`: the delve goes on by itself, what the Mentor sells. No doc says any more that a fall costs half.

**e2e** (chromium suite; real countdowns only where named):
- "a fork goes on by itself": `boot(page, '&delve=core:crypt&depth=1&seed=1&turbo=8&countdowns=1')`, no key pressed; `watchFrames(/Going on in [1-3]…/)` sees the line, and `countOf('core:room_entered')` polls to ≥ 3.
- "a fallen hero goes back in": `&delve=core:cinder_vault&depth=8&level=1&turbo=8&countdowns=1`, no key pressed; `watchFrames(/depth 1, in [1-5]…/)`; `countOf('core:delve_start')` polls to ≥ 2, then the grid polls to show depth 1.
- "Quick step is bought at the Mentor": a dev hero owns everything, so this imports a character file with 100 gold and nothing owned; walks to the Mentor, opens the sheet, buys; the grid polls to show 60 gold and "learned", also after a reload.
- `mods.spec.ts`: the example pack's new version in the file name and the dialog.

- [ ] **Step 1:** Update the version and docs pins (`loader`, `save-migrations`, `docs`, `examples` tests) → FAIL; write the bot measures, the ci assertions and the e2e tests.
- [ ] **Step 2:** `node scripts/playtest.mjs --policy auto_doors`, `--policy first_door`, `--policy casual`, `--policy hands_off`, and `--chain`; tune; repeat on seeds 41–80 once; write the tables, with the old numbers beside the new.
- [ ] **Step 3:** Docs, versions, example pack; `npx vitest run tests/docs.test.ts tests/examples.test.ts tests/engine/mods/loader.test.ts tests/save-migrations.test.ts` → PASS.
- [ ] **Step 4:** Full checks: `npx tsc --noEmit`, `npx vitest run`, `npm run build`, `npm run e2e -- --project=chromium --trace off` three times in a row, then `npm run test:ci` and `npm run e2e:ci` once (Chromium projects locally; other browsers run on GitHub).
- [ ] **Step 5:** Screenshots for the pull request (scratchpad): a fork counting, a death's summary, the Mentor's sheet, each dungeon, the town.
- [ ] **Step 6: Commit** "Measure the balance again, document the new systems and check them end to end".

---

## Milestones

| After task | What runs |
|---|---|
| 2 | A delve goes from room to room by itself, taking the best door |
| 3 | A fallen hero keeps everything and is back at depth 1 of its newest dungeon in five seconds |
| 4 | New heroes buy speed and auto-use; existing heroes keep them |
| 7 | Every dungeon has two foes that fight in a new way, from depth 2 on |
| 8 | Three layers in the dungeons and the town |
| 9 | Balance measured, docs, versions and e2e up to date |
