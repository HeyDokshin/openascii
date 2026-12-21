# OpenASCII — ASCII roguelike autoscroller: design

> **Superseded for the game.** The game sections of this spec (the lane runner: runs, lanes, upgrades, its content)
> describe the first version and no longer match the game. The game is now an automatic dungeon crawler, designed
> in [2026-12-20-auto-dungeon-crawler-design.md](2026-12-20-auto-dungeon-crawler-design.md). The engine, mod
> loading, SDK, trust model and platform sections still apply where that spec does not replace them; the modding
> guide ([docs/modding.md](../../modding.md)) is the reference for what is built.

Date: 2026-12-19. Status: approved in conversation (approach + design); items marked
**[call]** are the designer's choices, not explicit user decisions.

Amended 2026-12-20 to match what was built: the mod loading order, the script API surface, the limits, and
a list of what is [not in this release](#not-in-this-release).

## Intent

A 2D roguelike in ASCII style, rendered with three.js, where the world scrolls on its
own. It has a deep upgrade system, several character slots, a main menu, and is built so
that a player can install a mod by dragging a zip onto the running game. The point of
the architecture is that the community (or the author) can add content and mechanics
without touching the engine.

## Goals

- Playable autoscrolling run loop: biomes, enemies, a boss per biome, permadeath per run.
- Two-layer upgrade system: in-run picks and permanent between-run progression.
- Multiple independent character slots (create / select / delete).
- Main menu that ties it together: Play, Characters, Upgrades, Mods, Settings.
- Mods: drag-and-drop a `.zip` containing data plus an optional script; enable, disable,
  reorder and remove from a Mods screen, no rebuild.
- The base game ships as a built-in mod (`core`) that uses the same API as third-party
  mods. If `core` needs something the mod API lacks, the API grows.
- Runs well on macOS: Metal-backed rendering in Safari and Chrome, plus a native
  macOS app bundle.

## Non-goals

- Multiplayer, leaderboards, accounts, cloud saves.
- A mod marketplace or in-game mod browser (install is local drag-and-drop only).
- Mobile/touch controls in the first release.
- A security sandbox for mod scripts (see Mod trust).

## Anti-goals

- Base-game content that reaches into engine internals a mod could not reach.
- Mechanics that reference concrete content ids instead of tags.
- Names, characters, art or levels copied from an existing game. Everything is original.
- A broken or silently corrupted save when a mod is removed.

## The game

The screen is a grid of character cells (default 80×30 **[call]**). The hero stands in
the left third and advances automatically; the world scrolls right-to-left at a speed
set by the biome. The play field is a set of horizontal lanes (default 5 **[call]**).

- **Player input:** move up/down between lanes, dash (short invulnerable hop), and up to
  two active abilities on cooldown. Basic attacks fire automatically at the nearest
  valid target. Keyboard first; gamepad as a later milestone.
- **Run structure:** a run is a sequence of biomes. Each biome is a stream of generated
  segments (enemy waves, hazards, pickups, an occasional shop/shrine cell), ending in a
  boss. Beating the last biome wins the run; HP reaching 0 ends it.
- **Rewards:** enemies drop XP and run-currency. Finishing or dying converts run results
  into meta-currency for the active character slot.
- **Determinism:** the simulation runs on a fixed tick (60 Hz **[call]**) from a seeded
  RNG, so a seed + input log reproduces a run. This is what makes it testable.

```
 HP ███████░░  LV 4   ✦ 120            BIOME: MIRE 37%
 ·  ·   ^      g        ·    ♣       ·     D
 @ →        g      $         ·   ♣
 ·     ·        ^       g        ·      ·
 [1] Volley 2.1s   [2] Ward ready        dash ●●○
```

## Upgrade system

Everything below is data in registries; mechanics refer to tags (`#core:fire`), not ids.

1. **In-run upgrades.** On level-up the player picks 1 of 3 offers. An upgrade is a list
   of *effects* (stat modifiers, granted weapon/ability, on-event triggers) plus tags,
   rarity, max stacks and prerequisites. Offers are rolled by weight, filtered by
   prerequisites and exclusions.
2. **Synergies.** Holding N upgrades sharing a tag unlocks a bonus effect
   (declared as data: tag, threshold, effects).
3. **Weapons and abilities.** Each has upgrade levels and may evolve into another entry
   when a declared condition holds.
4. **Meta progression.** Between runs, the active character spends meta-currency on a
   permanent upgrade tree (nodes with cost, prerequisites, effects). Trees are per class;
   a small shared set of account-wide unlocks (new classes, new upgrade pools) sits
   beside it.
5. **Stats** are a registry too: a stat has a base value and is computed from ordered
   modifiers (flat → additive % → multiplicative), so mods can add stats and modifiers
   without engine changes.

Effects are implemented by *effect handlers* registered by id (`core:stat_mod`,
`core:grant_weapon`, `core:weapon_level`, `core:heal`, `core:on_event`). Data-only mods compose
existing handlers; scripted mods can register new ones.

## Character slots

A fixed number of slots (default 6 **[call]**). Each slot stores: name, class id,
meta-currency, purchased tree nodes and per-slot statistics (aggregates: runs, wins, kills, best
distance; there is no history of individual runs).
Account-wide data (shared unlocks, settings, installed mods) lives outside the slots.
Slots are created, selected and deleted from the Characters screen; delete asks for
confirmation.

## Main menu and screens

Screens are a small state machine rendered into the same character grid, so the whole
UI stays ASCII:

`Title → Main menu → { Play (slot select → class/loadout → run) | Characters | Upgrades
(meta tree) | Mods | Settings | Credits }`, plus in-run `Pause`, `Level-up pick`,
`Run summary`.

Mods can register additional menu entries and screens through the UI registry.
Settings: key bindings, renderer backend (auto / WebGPU / WebGL2), reduced motion, language,
and every mod's config schema. Grid scale / font, colour theme and volume are **not in this
release** (see below).

## Architecture

Layers, each importing only from the one(s) before it:

`engine` → `sdk` → `mods` (built-in `core` and installed mods) → content data.

- **engine** — fixed-tick loop, seeded RNG, entity store (plain data components),
  event bus, registries, grid buffer, input mapping, save codec, mod loader. No
  three.js imports in simulation code.
- **render** — reads the grid buffer (glyph, fg, bg per cell) and draws it with
  three.js. Sits beside the engine; the simulation never calls it.
- **sdk** — the single public, versioned API surface (`@openascii/sdk`) that mods get:
  `registries`, `events`, `systems`, `effects`, `ui`, `config`, `save`, `rng`, `log`, plus
  `world` (entities, grid, input, stats), `t` / `lang` (strings), `account` (character slots,
  export/import), `files`, `settings` and `mods`. Mods never import engine modules. A zip mod's
  script receives only the `api` object, which carries what a built-in mod imports: `api.z` is the
  game's zod (schemas for `registries.define`, `config.define` and `save.define` must be built with it
  so Settings and the save code can read them) and `api.sdk` holds every other runtime export of the
  SDK module (id/tag/ref/effect schemas, `box`, `menuLabel`, `createRng`, constants, …).
  `SDK_VERSION` stays `0.1.0` until the first release; everything added during development is
  part of `0.1.0`.
- **core mod** — all base content and mechanics, registered through the SDK.

Pure modules (grid, RNG, stat computation, offer rolling, segment generation, save
codec, manifest/dependency resolution, zip validation) are kept free of DOM and
three.js and unit-tested.

**Tech [call]:** TypeScript (strict), Vite, Vitest, three.js, `fflate` for zip, `zod`
for schema validation, Playwright for a small end-to-end smoke suite.

## Rendering and macOS / Metal

**[call]** — the user asked for "macOS/Metal support"; this is how it is interpreted:

- The renderer uses three.js `WebGPURenderer`, which runs on Metal on macOS
  (Safari and Chrome), and falls back to its WebGL2 backend automatically where WebGPU
  is unavailable (WebGL on macOS is also Metal-backed through ANGLE). A setting forces
  either backend.
- The grid is one instanced quad mesh: per-instance glyph index, foreground and
  background colour, sampled from a glyph atlas generated at startup from a bundled
  monospace font. The grid tracks changed cells on the CPU, so only they are rewritten in the
  instance arrays, and a frame with changes re-uploads those attributes whole; no per-frame
  allocation. Materials are written with three.js node materials (TSL) so the same
  shader runs on both backends.
- A native macOS app is produced with Tauri (WKWebView → Metal), universal binary
  (Apple Silicon + Intel). It wraps the same web build; drag-and-drop of zips works on
  the window. Signing/notarisation is left to release time.
- Verification: Playwright WebKit smoke test in CI; manual check on a real Mac for
  WebGPU and the Tauri bundle, since CI containers have no Metal device. As of this release
  neither has been done: the WebGPU/Metal path has never run and the macOS app has never been
  built or launched on a Mac (`docs/platforms.md` keeps the checklist). Only the WebGL2 path in
  headless Chromium is verified.

## Mods

**Package:** a `.zip` whose root holds:

```
mod.json            manifest (required)
data/**/*.json      content: enemies, upgrades, biomes, classes, weapons, trees, ...
lang/<locale>.json  strings (optional)
assets/**           accepted, but nothing reads them in this release
main.js             ES module script (optional)
```

**Manifest:** `id` (namespace, `[a-z0-9_]+`), `name`, `version` (semver), `sdk`
(semver range of the SDK API it targets), `dependencies` / `optionalDependencies`
(id → range), `loadAfter`, `entry` (script path, optional), `description`, `author`.

**Content ids** are `namespace:name`; tags are `#namespace:name`. A data file may add an
entry, add entries to a tag, or patch an existing entry from another mod (explicit
`"patch": "core:bog_imp"` with `set` (shallow merge), `append` and `remove` (list) operations).
An added entry may carry a top-level `tags` list. Later mods in load order win; conflicts
(entries patched by several mods) are listed on the Mods screen.

**Install flow:** drop zip anywhere on the game → unzip in memory → validate the zip and
the manifest, and check the data against the content loaded now (unknown kinds, unknown
patch targets, entries without `id`/`patch`) → show a summary (what it adds and patches,
whether it contains a script) → on confirm, store the zip in IndexedDB. Entries are checked
against their registry schemas when the mod loads; schema errors are then listed on the
Mods screen. Changes to the mod set apply by reloading the game to the main menu
(no hot-swap mid-run) **[call]**. There is no file picker on the Mods screen in this
release: install is by drag-and-drop only.

**Loading:** resolve dependencies and order (built-in mods first; then topological over
hard dependencies, preferring mods whose optional dependencies and `loadAfter` targets
have loaded, then user order, then id), check SDK range. Then, per mod: add its `lang/`
strings, import `main.js` from a Blob URL and call its default export `(api) => void`,
and only then apply its `data/` files — the script runs first so it can define the
registry kinds and effect handlers its own data uses (it cannot read its own data during
its entry). A mod that fails to validate or throws during load is unloaded (everything it
registered is removed) and reported as failed with its error on the Mods screen; the game
still starts. It is not disabled: it is tried again at the next start. A system of an
installed mod that throws mid-run unloads that mod until the next reload; so does an
entity-destroyed listener it registered (`api.entities.onDestroy`), or a behaviour of it
that throws when core runs it (core reports it with `host:mod_failed`). Unloading removes
the mod's systems, event and entity-destroyed listeners, the registry entries it added (and
those ids from every tag), the tag memberships it gave to other mods' entries, its screens
in the screen registry, menu entries, settings section and strings. Until the reload it
leaves its registry kinds and components, its patches to other mods' entries, entities
alive now with stat modifiers it added, and its screens already open on the stack.

**Script API:** the `api` object is the SDK scoped to that mod (its namespace, its
config, its save section). Scripts can register systems (ordered tick functions),
effect handlers, event listeners, registry kinds and entries, UI screens/menu entries,
and config schemas with defaults (which appear automatically in Settings; numbers,
booleans and enums are editable there, strings are shown read-only). Systems read input
with `pressedTick` inside ticks; screens read `pressed` per frame. Third-party mods reach
core's components by name (`world.entities.component(name)`); core's component names
and shapes and its events (`core:start_run`, `core:run_ended`, `core:level_up`,
`core:enemy_killed`, `core:boss_killed`, `core:weapon_evolved`, `core:pause` /
`core:resume`, `core:take_upgrade`, …) are its public contract, listed in
`docs/modding.md`.

**Mod trust [call]:** mod scripts run in the page, unsandboxed — they are trusted code
with full access to the page, as in most moddable games. The install dialog says so
plainly whenever a zip contains a script and asks for confirmation (focus on Cancel);
data-only mods are labelled as such and need no trust confirmation. The verdict (trust
warning, data-only line or refusal) has rows of its own that the zip's content cannot
take; the zip's name, author and description are length-capped and follow fixed labels.
Mods cannot change the dialog's text (its strings are protected from other mods' language
files). Opening the game with `?nomods` loads no installed mod and imports no script, so
one that breaks the game at start can be removed. A real sandbox is a non-goal.

**Limits:** zip at most 50 MB, at most 2000 entries, at most 200 MB unpacked; no
absolute paths, drive letters, `..` segments or NUL in entry names; JSON and script
files must be UTF-8.

**Languages:** `lang/<locale>.json` (locale names like `en`, `pt-BR`); `api.t` looks a key
up in the player's language, then English. A mod may override another mod's strings with
`ns:key` keys, except protected keys (core's install/trust strings and Mods-screen status
labels, and all of the app's strings). Core
shows data entries' text translated through the `<kind>.<name>.<field>` keys of the
entry's mod — a core convention, not an SDK function.

## Saves

- Storage: IndexedDB (saves, installed mod zips), with JSON export/import of a slot.
- Every persisted shape has a schema, a `version` and a `migrate` chain, with tests.
  Mods own a namespaced section in the save with their own version and migration.
- A save records the mod ids and versions it was written with. Loading with a mod
  missing warns, keeps that mod's section untouched (so re-installing restores it), and
  moves unknown content ids out of the live state into parked lists rather than failing;
  they return when the mod does. A character whose class is missing is kept but cannot
  play. `writtenWith` is rewritten on each save, so a missing mod's version is forgotten
  once the account is saved without it.
- Mod save sections go through `api.save` (version + migrate). `api.account.slots()`
  exposes the live slots of all characters to every mod.
- Runs are not resumable across reloads in the first release **[call]**; only meta
  progress persists.

## Not in this release

Parts of this design that were not built, so the release does not claim them:

- **Settings:** colour theme, grid scale / font, and volume (there is no audio system). The
  "theme hooks" named in the plan's Task 19 title were not built.
- **Active abilities:** classes have an `abilities` field and two ability keys are bound,
  but no ability exists and nothing uses the field.
- **Shop / shrine cells** in biome segments.
- **Account-wide unlocks:** the save has an `unlocks` list (parked like other content), but
  no content grants or reads unlocks.
- **Run history:** a character keeps aggregate statistics (runs, wins, kills, best
  distance), not a history of runs.
- **Resumable runs** (as planned: runs are not resumable).
- **Installing from a file picker** (drag-and-drop only), and mod `assets/` (accepted in a
  zip, read by nothing).
- **Gamepad** (a later milestone, as planned).
- **macOS verification:** the WebGPU/Metal path and the macOS Tauri bundle have not been
  run on a real Mac (see `docs/platforms.md`).

## Testing

- Vitest for all pure modules and for systems via a headless simulation harness
  (seed + scripted input → asserted state).
- Mod loader tests with fixture zips: valid, bad manifest, cyclic dependencies, SDK
  mismatch, throwing script, patch conflicts.
- Save migration tests per version bump.
- Playwright smoke: boot to main menu, start a run, install a fixture mod by drop,
  on Chromium and WebKit.

## Approaches considered

1. **Runtime zip mods, data + optional script (chosen by the user).** Best for players;
   costs a manifest, load ordering, a versioned SDK and a trust prompt.
2. **Mods as folders in `mods/` compiled into the build.** Simpler and type-checked, but
   only developers can install mods.
3. **Data-only mods.** Safe and simple, but no new mechanics from mods.

Chosen: 1, with the base game itself shipped as a mod so the API is proven by real use.

## Left to the builder

Exact content (enemy roster, upgrade list, biome themes, class kits), balance numbers
(all in config schemas, none hard-coded in systems), glyph/palette choices, audio,
and the precise SDK method names — provided the layering and the rules above hold.
