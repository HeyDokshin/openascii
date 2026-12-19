# OpenASCII — ASCII roguelike autoscroller: design

Date: 2026-12-19. Status: approved in conversation (approach + design); items marked
**[call]** are the designer's choices, not explicit user decisions.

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
`core:spawn_projectile`, …). Data-only mods compose existing handlers; scripted mods can
register new ones.

## Character slots

A fixed number of slots (default 6 **[call]**). Each slot stores: name, class id,
meta-currency, purchased tree nodes, per-slot statistics and run history summary.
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
Settings: key bindings, grid scale / font, colour theme, volume, renderer backend
(auto / WebGPU / WebGL2), reduced motion.

## Architecture

Layers, each importing only from the one(s) before it:

`engine` → `sdk` → `mods` (built-in `core` and installed mods) → content data.

- **engine** — fixed-tick loop, seeded RNG, entity store (plain data components),
  event bus, registries, grid buffer, input mapping, save codec, mod loader. No
  three.js imports in simulation code.
- **render** — reads the grid buffer (glyph, fg, bg per cell) and draws it with
  three.js. Sits beside the engine; the simulation never calls it.
- **sdk** — the single public, versioned API surface (`@openascii/sdk`) that mods get:
  `registries`, `events`, `systems`, `effects`, `ui`, `config`, `save`, `rng`, `log`.
  Mods never import engine modules.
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
  monospace font. Only changed cells update their instance attributes; no per-frame
  allocation. Materials are written with three.js node materials (TSL) so the same
  shader runs on both backends.
- A native macOS app is produced with Tauri (WKWebView → Metal), universal binary
  (Apple Silicon + Intel). It wraps the same web build; drag-and-drop of zips works on
  the window. Signing/notarisation is left to release time.
- Verification: Playwright WebKit smoke test in CI; manual check on a real Mac for
  WebGPU and the Tauri bundle, since CI containers have no Metal device.

## Mods

**Package:** a `.zip` whose root holds:

```
mod.json            manifest (required)
data/**/*.json      content: enemies, upgrades, biomes, classes, weapons, trees, ...
lang/<locale>.json  strings (optional)
assets/**           fonts / palettes / sounds (optional)
main.js             ES module script (optional)
```

**Manifest:** `id` (namespace, `[a-z0-9_]+`), `name`, `version` (semver), `sdk`
(semver range of the SDK API it targets), `dependencies` / `optionalDependencies`
(id → range), `loadAfter`, `entry` (script path, optional), `description`, `author`.

**Content ids** are `namespace:name`; tags are `#namespace:name`. A data file may add an
entry, add entries to a tag, or patch an existing entry from another mod (explicit
`"patch": "core:goblin"` with a shallow-merge / list-append operation set). Later mods
in load order win; conflicts are listed on the Mods screen.

**Install flow:** drop zip anywhere on the game (or pick a file on the Mods screen) →
unzip in memory → validate manifest and every data file against registry schemas →
show a summary (what it adds, whether it contains a script) → on confirm, store the zip
in IndexedDB. Changes to the mod set apply by reloading the game to the main menu
(no hot-swap mid-run) **[call]**.

**Loading:** resolve dependencies and order (topological, then `loadAfter`, then user
order), check SDK range, load data into registries, then import `main.js` from a Blob
URL and call its default export `(api) => void`. A mod that fails to validate or throws
during load is disabled with its error shown on the Mods screen; the game still starts.

**Script API:** the `api` object is the SDK scoped to that mod (its namespace, its
config, its save section). Scripts can register systems (ordered tick functions),
effect handlers, event listeners, generators, UI screens/menu entries, and config
schemas with defaults (which appear automatically in Settings).

**Mod trust [call]:** mod scripts run in the page, unsandboxed — they are trusted code,
as in most moddable games. The install dialog says so plainly whenever a zip contains a
script, and data-only mods are labelled as such. A real sandbox is a non-goal.

**Limits:** zip size cap (default 50 MB), entry count cap, no path traversal, text
files must be UTF-8.

## Saves

- Storage: IndexedDB (saves, installed mod zips), with JSON export/import of a slot.
- Every persisted shape has a schema, a `version` and a `migrate` chain, with tests.
  Mods own a namespaced section in the save with their own version and migration.
- A save records the mod ids and versions it was written with. Loading with a mod
  missing warns, keeps that mod's section untouched (so re-installing restores it), and
  drops unknown content ids from the live state rather than failing.
- Runs are not resumable across reloads in the first release **[call]**; only meta
  progress persists.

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
