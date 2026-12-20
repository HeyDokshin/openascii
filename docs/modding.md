# Modding OpenASCII

A mod is a `.zip` the player drops on the game window. It can add content (enemies, upgrades, biomes,
classes, …) as JSON data, draw creatures as `.sprite` text files, change content of other mods with patches,
ship translations, and — with an
optional script — add new mechanics: systems that run every tick, effect handlers, screens, menu entries,
settings and saved data.

The base game itself is a mod: `core` (`src/mods/core/`) is built in, but it is written only against the
same SDK (`src/sdk/index.ts`) a third-party mod gets, and its data files have the same layout as a zip.
When this guide says "core's schema" or "core's events", the source of truth is that folder.

- [Quick start: the example pack](#quick-start-the-example-pack)
- [Package layout](#package-layout)
- [Manifest (`mod.json`)](#manifest-modjson)
- [Content: ids, tags, data files and patches](#content-ids-tags-data-files-and-patches)
- [Sprites](#sprites)
- [Load order and conflicts](#load-order-and-conflicts)
- [Script API](#script-api)
- [Core's public contract: components and events](#cores-public-contract-components-and-events)
- [Languages](#languages)
- [Saved data](#saved-data)
- [Trust, limits and failures](#trust-limits-and-failures)
- [SDK versioning](#sdk-versioning)
- [Registry kinds](#registry-kinds)

## Quick start: the example pack

`examples/mods/example-pack/` is a complete mod:

| File | What it shows |
| --- | --- |
| `mod.json` | a manifest that depends on `core` |
| `data/enemies/glimmerfly.json` | a new enemy that joins core's `#core:mire_swarm` tag, so the Mire's segments spawn it |
| `data/enemies/core_patches.json` | a patch of a core enemy (`core:bog_imp` carries 2 coins) |
| `data/upgrades/glimmer_dust.json` | an in-run upgrade built from core's `core:on_event` effect and the pack's own `example_pack:add_coins` |
| `main.js` | the entry script: a setting and a saved section (schemas built with `api.z`), one effect handler (`add_coins`) and one main-menu entry opening a page |
| `lang/en.json`, `lang/ru.json` | its strings (the setting's label among them), plus a Russian name for its upgrade |

Pack it and install it:

```sh
npm run pack-mod -- examples/mods/example-pack          # writes example_pack-1.0.0.zip
# or: node scripts/pack-mod.mjs <mod folder> [out.zip]
```

Run the game (`npm run dev`, or open a built `dist/index.html`), drop the zip on the window, read the
install dialog (it warns that the mod contains code), choose **Install**, then **Reload now**. The pack is
listed as loaded on the Mods screen, "Example pack" is in the main menu, Settings has a section for it
("Coin multiplier"), and glimmerflies (`f`) appear in the Mire. `tests/examples.test.ts` packs the folder with the same script and loads it through the
real loader; the e2e suite installs it by drop.

`scripts/pack-mod.mjs` zips every file of the folder except hidden files and folders (names starting with
`.`), `__MACOSX/`, `Thumbs.db` and symbolic links. It refuses a folder without `mod.json` at its top, a
`mod.json` without a string `id`, `.json` files that do not parse and `.json`, `.js` and `.mjs` files that
are not UTF-8.
The game checks everything else when the zip is installed and loaded.

## Package layout

```
mod.json              the manifest (required)
main.js               the entry script (optional; another path with "entry" in the manifest)
data/<kind>/**.json   content entries and patches of registry kind <kind>
data/tags/<kind>.json tag → ids for registry kind <kind>
lang/<locale>.json    strings: key → text
sprites/<name>.sprite         a character model <mod id>:<name> (see Sprites)
sprites/<mod>/<name>.sprite   a model that replaces mod <mod>'s <mod>:<name>
assets/**             accepted, but this release gives mods no way to read them
```

- The files may also sit inside one top-level folder (as zipping a folder makes); it is stripped.
- `__MACOSX/`, `.DS_Store` and `Thumbs.db` entries are ignored. Any other file outside this layout is
  ignored too (it still counts toward the limits).
- A `lang/` file whose name is not a locale (`en`, `pt-BR`, `zh-Hant-TW`: the pattern
  `^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$`) is skipped and reported as a problem in the install dialog.
- `mod.json`, the data files (`data/**.json`) and the `lang` files with a locale name must be UTF-8 and
  parse as JSON, and the script must be UTF-8; a `lang` file must map keys to strings. Otherwise the zip is
  refused. Other files (assets, ignored files) are not read.
- A data file directly under `data/` (no kind folder) is ignored.
- A sprite file must be UTF-8 (or the zip is refused) and at most 256 KB; a larger one, and any other file
  under `sprites/`, is skipped and reported as a problem in the install dialog. A sprite file is text: it never
  runs anything, so a zip of data and sprites only is a data-only mod.

## Manifest (`mod.json`)

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | the mod's namespace: `[a-z0-9_]+`. Every id it adds is `<id>:<name>`. Built-in ids (`core`) cannot be reused, and `__proto__`, `constructor` and `prototype` are reserved (here and as dependency or `loadAfter` ids). |
| `name` | yes | shown on the Mods screen and as its Settings section title |
| `version` | yes | `x.y.z` |
| `sdk` | yes | the SDK versions it works with, as a range: `^x.y.z`, `~x.y.z`, `>=x.y.z`, `x.y.z` (exact) or `*` |
| `dependencies` | no | mod id → range. Each must be installed, enabled, in range and loaded, or this mod is not loaded. A dependency always loads first. |
| `optionalDependencies` | no | mod id → range. When present, it loads first where possible (a preference, like `loadAfter`); when present but out of range, this mod is not loaded. |
| `loadAfter` | no | mod ids this mod should load after when they are present (a preference, never a reason to refuse) |
| `entry` | no | the script's path in the zip; default `main.js` if that file exists |
| `description`, `author` | no | shown in the install dialog, after a label and cut to a fixed length |

A mod cannot depend on itself. A mod that changes core's content should list `"dependencies": { "core": "^0.1.0" }`.

## Content: ids, tags, data files and patches

**Ids** are `namespace:name`, where the namespace is a mod id and the name is `[a-z0-9_/]+`. In a mod's
data files an unqualified name (`"glimmerfly"`) means the mod's own namespace. A mod can only add ids in its
own namespace.

**Tags** are `#namespace:name` and name a set of ids of one kind. Mechanics refer to tags, not to concrete
ids — a segment spawns "an enemy from `#core:mire_swarm`", a weapon evolves "while the hero owns an upgrade
tagged `#core:fire`" — so a mod adds to the game by adding ids to existing tags. Any mod may add ids to any
tag, its own or another mod's.

**A data file** `data/<kind>/<anything>.json` holds one entry or an array of entries. Each entry has exactly
one of `id` or `patch`:

- `{ "id": "name", …fields }` adds an entry, validated against the kind's schema (see
  [Registry kinds](#registry-kinds)). An id that already exists is an error. An entry may carry a top-level
  `"tags": ["#ns:tag", …]`: the entry joins those tags (whether or not the kind's schema also keeps the field).
- `{ "patch": "ns:name", "set": {…}, "append": {…}, "remove": {…} }` changes an existing entry of another
  mod (or the mod's own): `set` replaces top-level fields (a shallow merge), `append` adds items to the end
  of top-level array fields, `remove` takes out the items of top-level array fields that are deep-equal to
  the ones listed. No other keys are allowed. The patched entry is validated again; if it no longer fits the
  schema, the patch is an error and the entry is unchanged. A patch can only target an entry that is already
  loaded, so depend on (or `loadAfter`) the mod you patch.

**A tag file** `data/tags/<kind>.json` maps tags to ids: `{ "#core:mire_swarm": ["glimmerfly"] }`. An
unqualified tag or id means the mod's own namespace.

Entry files apply first, in sorted path order, then tag files. A problem in one entry (bad schema, unknown
kind, unknown patch target, forbidden key such as `__proto__`) is reported and skips that entry only; the
rest of the mod loads. These problems are listed under the mod on the Mods screen. The install dialog
already lists unknown kinds, unknown patch targets and entries without `id`/`patch`; schema errors show
after the reload, when the data is applied.

## Sprites

Creatures are drawn with **models**: blocks of characters, 6 wide × 4 tall by default (at most 16 × 8), with
named actions made of frames. A model is a plain text file, `sprites/<name>.sprite`, typed by hand; mod `m`'s
`sprites/imp.sprite` is the model `m:imp` (the file name must be `[a-z0-9_]+`). Core's own models live the same
way in `src/mods/core/sprites/` (`test_dummy.sprite` uses every feature below).

```
sprite imp                # its name (the id comes from the file name)
size 6 4                  # width and height; before the first action
anchor 3 3                # column and row of the feet: where the model stands
attach hand 5 1           # a fixed attachment point (a frame may move it)
priority hurt 5           # optional: this model's animation priority of an action
pair d b                  # optional: characters swapped when mirrored (besides /\ () <> [] {} db qp)

palette default           # roles: a letter, a role name, a colour (#rrggbb or #rgb)
  b body #8a6a4a
  e eyes #d05040
palette pale              # more palettes: same letters, other colours
  b body #c0b0a0
  e eyes #4050d0

action idle fps 3         # idle is required; idle and walk loop, the rest play once ('loop'/'once' overrides)
--- art
 (oo)
 /||\
  /\
--- colour
 beeb
 bbbb
  bb
action attack fps 10 hit 2
--- art
…
attach hand 5 0
event swing
```

- Art lines are padded with spaces to the width; a space draws nothing. `#` is part of the picture inside a
  block and starts a comment outside one (so the comments above are only for this guide: inside a block they
  would be drawn). Tabs count as one blank cell; control and invalid characters become blanks; a CRLF file and
  a BOM are fine.
- The colour layer (`--- colour`) is optional: one role letter per cell, `.` or a space meaning the first
  role; without it the whole frame takes the first role.
- `hit N` tags frame N with the event `hit`; `event <name>` after a frame tags that frame, and
  `attach <name> <col> <row>` after a frame moves that point for the frame. The game reacts to events (a blow
  lands on the `hit` frame).
- Standard actions: `idle`, `walk`, `attack`, `cast`, `hurt`, `die`; a creature asked for an action its model
  lacks plays `idle`. Models face right; facing left mirrors the columns, attachment points and paired
  characters, unless the file says `nomirror`.
- **Problems** are reported with the file and line (on the Mods screen, in the install dialog and in the
  Bestiary) and never stop the mod: whatever can be read is used, and a file that cannot be read as a model
  at all (no `idle`, a size over 16 × 8, …) is registered as a block of `?`, so creatures using it still show.
- **Replacing a model.** `sprites/<mod>/<name>.sprite` replaces mod `<mod>`'s model `<mod>:<name>` (a reskin);
  depend on that mod so it loads first. Unloading the replacing mod brings the original back. Like patches, a
  model replaced by more than one mod is listed as a conflict, and the last one in load order is drawn.
- **Palettes** can also be data: `data/palettes/<file>.json` entries `{ "id": "ash", "roles": { "body": "#808080" } }`
  give colours by role name, so one model serves several creatures.
- **The Bestiary** (main menu) lists every loaded model and plays its actions: ↑/↓ model, ←/→ action, P
  palette, M mirror, E effect, O attachment points, Enter pause, `.` one frame. It shows the size, frame
  n/N, the events of the frame and the problems of the file. **Dropping a single `.sprite` file** on the game
  window opens it there as a preview (with its problems and their lines) without installing or keeping it.
  With the dev server running, saving one of core's sprite files updates the Bestiary at once.
- **Draw effects** (`sprite_effects`), **tween presets** (`tweens`) and **particle emitters** (`emitters`) are
  registries too. Core adds the built-in effects `core:tint`, `core:flash`, `core:fade`, `core:dissolve`,
  `core:silhouette`, `core:scramble` and `core:recolor` (the colour of one role: param
  `recolorParam(role, 0xRRGGBB)`), and the tweens `core:lunge`, `core:knockback`, `core:bob`, `core:shake`,
  `core:drop_in` and `core:rise`. Data files add tweens and emitters (`data/tweens/`, `data/emitters/`); a
  script adds effects with `api.registries.add('sprite_effects', name, { apply, glyph?, ticks })`. Emitter
  values are bounded (`EMITTER_LIMITS`: at most 64 particles a burst, a speed of 4 cells a tick, a life of 600
  ticks, gravity ±1, 16 glyphs and 16 colours), and particle glyphs must be visible characters, so a mistaken
  value cannot stall the game.

A script uses models through `api.sprites` (see the [Script API](#script-api)): `model(id)`, `palette(model, id?)`
and `scene()`, a scene holding instances it can `play` actions on, attach models to, add effects and tweens to,
step each tick and draw.

## Load order and conflicts

When the game starts it decides which mods load, and in what order:

1. Built-in mods first. An installed mod that reuses a built-in id, or a second installed mod with an id
   already taken, is not loaded.
2. Disabled mods (Mods screen) are skipped. A mod whose `sdk` range does not include this game's SDK
   version, whose hard dependency is missing, disabled, out of range or not loaded, whose present optional
   dependency is out of range, or that is part of a dependency cycle, is not loaded; the reason is shown on
   the Mods screen.
3. The rest load in dependency order. Among mods that are ready, those whose present optional dependencies
   and `loadAfter` mods have already loaded go first, then the player's order on the Mods screen, then by id.

Each mod then loads in three steps:

1. its `lang/` strings are added (so the script can translate), and its `sprites/` models (so it can use them);
2. its script's default export runs: `(api) => void`;
3. its `data/` files are applied.

The script runs **before** the data so it can define the registry kinds and effect handlers its own data
uses. The flip side: during its entry a script cannot read its own data entries yet; read them later, in a
system, event listener or effect handler.

If the entry throws, everything the mod registered so far is removed (systems, listeners, registry entries,
screens, menu entries, its settings schema, strings) and it is reported as failed; the next mod loads.
Patches it applied to other mods' entries and tag memberships it gave to other mods' ids are not reverted.

**Conflicts.** When several mods patch the same entry, the later ones in load order win (each patch applies
to the result of the previous one). The Mods screen lists every entry patched by more than one mod, with the
mod that added it and the mods that patched it, in order.

**Changes apply by reload.** Installing, removing, enabling, disabling or reordering mods is saved at once,
but the mods running now never change: the Mods screen's "Apply changes and reload" (or the install dialog's
"Reload now") restarts the game with the new set. A run in progress is lost (runs are not resumable).

## Script API

The script is an ES module. The game imports it from a Blob URL and calls its default export with the
mod's `api`:

```js
export default function main(api) {
  api.effects.register('add_coins', (world, target, params, stacks) => { /* … */ });
  api.ui.menuEntry({ label: () => api.t('menu.about'), screen: 'example_pack:about', order: 70 });
}
```

The script receives only `api`. It cannot `import` the game's modules (`@openascii/sdk` is a module of the
game's own build, not something a Blob-URL module can resolve), so `api` carries what a built-in mod imports:

- `api.z` is the game's zod (zod 4). Build the schemas of `api.registries.define`, `api.config.define` and
  `api.save.define` with it: Settings and the save code read schemas made by this zod, and a copy of zod
  bundled into a script would make schemas they cannot read.
- `api.sdk` holds every other runtime export of the SDK module, the same objects a built-in mod imports:
  the content schemas `IdSchema`, `TagSchema`, `RefSchema` and `EffectSpecSchema`; `applyEffects`; the
  widget `box` and `menuLabel`; `createRng`; the constants `SDK_VERSION`, `TICK_HZ`, `SLOT_COUNT`,
  `MAX_NAME_LENGTH`, `DEFAULT_LANGUAGE`, `MOD_INSTALL_SCREEN`, `MOD_FAILED_EVENT`, `SPRITE_PREVIEW_SCREEN` and
  `SPRITE_SCENE_DEFAULTS`; the sprite engine's functions on scene instances `play`, `queue`, `attach`, `detach`,
  `addEffect`, `removeEffect`, `tween`, `startTween`, `currentFrame`, `recolorParam` and `fallbackModel`, its
  tables `BUILTIN_EFFECTS`, `DEFAULT_TWEENS`, `STANDARD_ACTIONS`, `SPRITE_LIMITS`, `TWEEN_SLOT` and
  `EMITTER_LIMITS`, and the schemas `PaletteDefSchema`, `EmitterDefSchema` and `TweenPresetSchema`; the app settings `DisplaySettingsSchema`,
  `DisplaySettingsDef`, `DISPLAY_SETTINGS`, `InputSettingsDef`, `INPUT_SETTINGS`, `storedDisplaySettings`
  and `applySavedBindings`; and the host functions the app itself uses (`createModHost`,
  `ensureSdkRegistries`, `createModApi`), which a mod has no use for. `api.sdk.z` is `api.z`.

The example pack defines its setting and its saved section this way:

```js
const z = api.z;
const settings = api.config.define(z.object({ coinMultiplier: z.number().int().min(1).max(5).default(1) }));
const saved = api.save.define({ version: 1, schema: z.object({ coinsPaid: z.number().int().min(0) }), migrate: {} }, () => ({
  coinsPaid: 0,
}));
```

The types of everything below are in `src/sdk/index.ts` (`ModApi`, `World`, `Screen`, …) for authors who
write their script in TypeScript and compile it to one ES module file.

Names a mod registers (`api.registries.add`, `effects.register`, `systems.add`, `ui.screen`) are qualified
with its id: `api.ui.screen('about', …)` registers `example_pack:about`. A name in another namespace is
refused. Everything a mod registers is owned by it, so it can be removed when the mod fails.

| Member | What it does |
| --- | --- |
| `modId`, `sdkVersion` | the mod's id; the game's SDK version |
| `z`, `sdk` | the game's zod; the SDK module's other exports (above) |
| `t(key, vars?)` | a string in the player's language (see [Languages](#languages)) |
| `lang.locale()`, `lang.locales()`, `lang.revision()` | the current locale; every locale some loaded mod has strings for (`en` first); a number that changes whenever the language or the strings change |
| `lang.find(key, vars?)`, `lang.lookup(locale, key)` | `find`: like `t`, but undefined when the key has no string; `lookup`: the string in one locale only, without fallback or placeholders |
| `lang.protect(prefix)` | makes this mod's keys starting with `prefix` unchangeable by other mods' language files |
| `world` | the shared `World` (below), available during the entry |
| `entities.onDestroy(fn)` | `fn(e)` runs after an entity is destroyed (and for every entity a restore ends); owned by the mod. Returns an unsubscribe. |
| `registries.define(kind, schema)` | a new registry kind; data files `data/<kind>/` then fill it. A kind name with `:` must be in the mod's namespace. |
| `registries.add(kind, name, value)` | adds `<modId>:<name>` (validated against the kind's schema) |
| `registries.get(kind, id)`, `registries.resolve(kind, idOrTag)` | an entry; the ids an id or tag stands for |
| `registries.tag(kind, tag, ids)` | adds ids to a tag |
| `events.on(type, fn)`, `events.emit(type, payload?)` | listen to and send events (see [core's events](#events)); listeners are owned by the mod |
| `systems.add(name, order, tick)` | a function `(world) => void` run every simulation tick, in ascending `order` |
| `effects.register(name, handler)` | an effect handler `(world, target, params, stacks) => void`, usable from any mod's data as `{ "effect": "<modId>:<name>", "params": … }` |
| `effects.apply(target, specs, stacks?)` | runs `[{ effect, params }]` on an entity |
| `sprites.model(id)`, `sprites.palette(model, id?)` | a model (unknown: a `?` block, warned once); its colours by role: the first palette, a palette of the model by name, or a `palettes` entry by id (shared array: do not change it) |
| `sprites.scene(opts?)` | a new scene (`{ instances?, particles?, maxInstances? }`): `add(model, palette)` gives an instance (a hidden stand-in when the pool is full), `step(rng, onEvent)` each tick, `draw(grid)` |
| `sprites.problems()`, `sprites.problemsOf(id)` | problems of the loaded sprite files, `{ file, line, message }`; those of the file a model is drawn from |
| `sprites.preview(text, file)` | parses a `.sprite` text without registering it: `{ model, problems }` (`model` null when unreadable) |
| `sprites.update(path, text)`, `sprites.revision()` | re-reads one of the mod's own sprite files (live editing); a number that changes whenever models change |
| `ui.screen(name, screen)` | a screen: `{ update(ctx, dt), draw(ctx, grid), enter?(ctx, params), exit?(ctx), resume?(ctx), opaque? }` |
| `ui.menuEntry({ label, screen, order, enabled? })` | a main-menu entry opening `screen` |
| `ui.menuEntries()` | every mod's menu entries, sorted |
| `ui.notice(text)` | a short message on the game's notice line |
| `ui.push(id, params?)`, `ui.pop()`, `ui.replace(id, params?)` | act on the screen stack |
| `config.define(schema)` | the mod's settings (once); returns a getter of the current values |
| `save.define(def, initial)` | the mod's saved section (once); returns `{ get(), set(v) }` |
| `account.*` | the player's character slots (see [Saved data](#saved-data)) |
| `files.save(name, text)`, `files.open()` | offer a download; ask the player for a text file |
| `settings.*` | read and change any mod's settings, the display settings (`'$display'`) and key bindings, as the Settings screen does |
| `mods.loaded()`, `mods.manager()` | the mods loaded so far, in load order; the installed-mod manager (the Mods screen uses it) |
| `rng(label)` | a seeded random stream of the simulation's, forked by `<modId>:<label>` |
| `log.info(...)`, `log.warn(...)` | the browser console, prefixed with the mod id |

### The World

One `World` per simulation is passed to every system tick and effect handler (and is `api.world`):

- `entities`: the entity store. `create()`, `destroy(e)`, `alive(e)`;
  `defineComponent(name, make, reset)` for a new component; `component(name)` for an existing one (also
  another mod's, by name — this is how a mod reaches core's components); `hasComponent(name)`;
  `defineQuery(...names)` returns a query whose `ids` lists the entities having all those components. Call
  `defineQuery` once (e.g. in the entry) and read `.ids` each tick. To hear about destroyed entities, use
  `api.entities.onDestroy`, which keeps the listener owned by the mod.
- `events.emit(type, payload?)` (subscribe with `api.events.on`).
- `grid`: the 80×30 character grid: `text(x, y, s, fg?, bg?)`, `set(x, y, ch, fg?, bg?)`; colours are
  `0xRRGGBB`.
- `registries.get / resolve / ids(kind)`, and `sourceOf(kind, id)`: the mod that added an entry; `stats(e)`: the entity's stats (`get(statId)`, `add(modifier)`, …),
  computed from the `stats` registry as `(base + Σflat) × (1 + Σadd_pct) × Πmul`, clamped to `min`/`max`.
- `input`, `rng`, `tickCount`.

**Systems and input.** The game runs the simulation at 60 ticks per second, and only while a run is being
played (started, not paused, not ended); in the menus no system runs. Core's systems use these orders, so a
mod can place its own between them: `core:pause_key` 50, `core:input` 100, `core:spawn` 150, `core:biome`
160, `core:scroll` 200, `core:behaviors` 250, `core:weapons` 300, `core:projectiles` 350, `core:collide`
400, `core:boss` 420, `core:pickups` 450, `core:xp` 500, `core:levelup` 550, `core:draw` 900.
Systems read key presses with `world.input.pressedTick(action)` (each press is seen by exactly one tick);
screens read them with `ctx.input.pressed(action)` (once per frame). A frame can run zero or several ticks,
so neither can stand in for the other. `held(action)` tells whether a key of the action is down. The actions are `up`,
`down`, `left`, `right`, `confirm`, `back`, `pause`, `dash`, `ability1`, `ability2`, `delete`, `export`,
`import`; the player can rebind them.

Code that runs every tick or frame should not allocate: keep queries, arrays and translated text from the
entry and reuse them (the example's page rebuilds its text only when `api.lang.revision()` changes).

**Screens and menu entries.** A screen's `update` and `draw` get `ctx = { input, stack, services }`;
`ctx.stack.pop()` closes it. `opaque: false` draws the screens beneath it first (an overlay). A menu entry's
`label` is a string or a function giving one; a function, like `enabled`, is asked each
time the main menu is shown, so `() => api.t('menu.about')` follows the player's language. Code that reads
`api.ui.menuEntries()` must handle both forms (built-in mods use the SDK's `menuLabel(entry)`). Core's entries use orders 10–60.

**Settings.** `api.config.define(schema)` takes a zod object schema whose fields all have defaults. The
values live in the account (`account.settings[<modId>]`); stored values that do not fit the schema are
read as the defaults, with a warning. The schema appears in Settings automatically, as a section named
after the mod: numbers (stepped within their bounds), booleans and enums are editable there, nested objects
show as groups, and strings and anything else are shown read-only. A field's label is the mod's string
`config.<field path>` (e.g. `config.coinsPerKill`) when it has one, else the field name made readable
(`coinsPerKill` → "Coins per kill").

## Core's public contract: components and events

### Components

Core's component stores are public by name — `api.world.entities.component('<name>')` — with the shapes
declared in `src/mods/core/run/components.ts`. Changing a name or a shape is a mod-facing change and bumps
core's version.

| Component | Fields |
| --- | --- |
| `pos` | `x` (cells, fractional while scrolling), `lane` (0 = top) |
| `hero` | `dashLeft`, `dashCharges`, `dashCd`, `invulnerable`, `laneCd` |
| `glyph` | `ch` (code point), `fg` (`0xRRGGBB`) |
| `health` | `hp` (max hp is the stat `core:max_hp`) |
| `scrolls` | marker: moved left by the biome's scroll and destroyed off screen |
| `enemy` | `def` (its `enemies` id), `speed`, `contactDamage`, `xp`, `coin`, `behavior`, `timer` (free for the behaviour) |
| `body` | `lastX` (for swept collisions) |
| `projectile` | `damage`, `speed`, `pierce`, `hostile`, `hits` |
| `pickup` | `kind` (`xp`, `coin`, `heal`), `amount` |
| `hazard` | `damage`, `spent` |
| `arsenal` | `slots`: `{ id, level, cd }[]`, the hero's weapons |
| `upgrades` | `ids`, `stacks`, `synergies`, `triggers`: the hero's in-run upgrades |
| `boss` | `def`, `maxHp`, `phase`, `sweep` |
| `run` | the current run, on one entity: `runDef`, `biomes`, `biomeIndex`, `biome`, `classId`, `seed`, `slot`, `distance`, `biomeDistance`, `stage` (`travel`, `boss`, `cleared`), `scrollScale`, `boss`, `transitionLeft`, `hero`, `level`, `xp`, `coins`, `kills`, `ended`, `paused`, `pendingLevelUps`, … |

The example pack finds the run with `defineQuery('run')` and adds to `coins`. A `behaviors` entry
`(world, enemy) => void` moves its enemy through `pos` and `enemy`.

### Events

| Event | Payload | |
| --- | --- | --- |
| `core:start_run` | `{ classId, seed, slot?, run?, biome? }` | core listens: starts a run (any mod may send it) |
| `core:run_started` | `{ classId, seed, slot, run, biome, hero }` | `hero` is the hero entity |
| `core:biome_started` | `{ biome, index }` | |
| `core:enemy_killed` | `{ enemy, id }` | `enemy` is the entity (destroyed right after), `id` its `enemies` id |
| `core:hero_damaged` | `{ amount }` | |
| `core:level_up` | `{ level }` | once per level gained; core then opens the level-up pick |
| `core:take_upgrade` | `{ id }` | core listens: gives the hero that upgrade (a stack), as if picked |
| `core:synergy_activated` | `{ id }` | |
| `core:weapon_evolved` | `{ from, to }` | weapon ids |
| `core:boss_spawned` | `{ boss, id, biome }` | `boss` is the entity |
| `core:boss_phase` | `{ boss, id, phase, behavior }` | |
| `core:boss_killed` | `{ boss, biome }` | `boss` is the `bosses` id |
| `core:pause`, `core:resume` | none | core listens: pause depth +1 / −1 (gameplay stops while it is above 0) |
| `core:run_ended` | `{ won, distance, kills, coins, level, biome, biomeIndex }` | core listens: pays the meta-currency reward and shows the summary |
| `core:run_closed` | `{ won }` | the player left the summary |
| `host:notice` | `{ by, text }` | sent by `api.ui.notice` |
| `host:save_requested` | `{ by }` | sent by `api.account.requestSave` |

`core:on_event` (an effect, below) applies effects to the hero whenever a named event fires — the example's
upgrade uses it with `core:enemy_killed`.

### Core's effects and behaviours

Effects usable from any data (`{ "effect": …, "params": … }`):

- `core:stat_mod { stat, op: "flat" | "add_pct" | "mul", value }` — one stat modifier per application.
- `core:grant_weapon { id }` — adds the weapon at level 1 unless already owned.
- `core:weapon_level { id } | { tag }` — one level to that weapon / to every owned weapon with the tag.
- `core:heal { amount: n | { pct } }` — heals, capped at max hp.
- `core:on_event { event, effects }` — for the rest of the run, applies `effects` to the hero whenever `event` fires.

Core's stats: `core:max_hp`, `core:damage`, `core:attack_rate`, `core:pickup_range`,
`core:xp_gain`, `core:luck`. Behaviours: `core:march`, `core:lane_chaser`, `core:shooter` (enemies),
`core:lane_volley`, `core:summon` (boss phases). Tags core reads: a biome's `segments` tag, the refs of
segment spawns, a boss's `summon`, weapon `evolvesTo.requires`, upgrade `requires`/`excludes`,
synergy `tag`, and `#core:xp_drops` / `#core:coin_drops` for what enemies drop.

## Languages

A mod's strings are `lang/<locale>.json` files: `{ "menu.about": "Example pack" }`. In the mod,
`api.t('menu.about')` finds its own key in the player's language, else English, else returns the key itself.
`{name}` placeholders are filled from `api.t(key, { name })`. The player picks the language in Settings
among every locale some loaded mod has strings for; the picker shows each language by its
`core:language.name` string.

- **Another mod's strings.** A key written `ns:key` is mod `ns`'s key: a mod's `lang/ru.json` may contain
  `"core:menu.play": "…"` to reword core's text, or a whole new language for core (`lang/de.json` with
  `"core:language.name": "Deutsch"` and core's keys). Later mods override earlier ones. Protected keys cannot
  be overridden: core's install-dialog strings (`core:install.*`, including the warning about scripts), the
  Mods screen's status and kind labels and failure reasons (`core:mods.status_*`, `core:mods.failure_*`,
  `core:mods.builtin`, `core:mods.script`, `core:mods.data`), and all of the app's own strings (refusals,
  failures, notices). A mod can protect its own keys with `api.lang.protect(prefix)`.
- **Content text.** Core shows the text of data entries (a class's or upgrade's `name`, a `desc`, …) in the
  player's language when the entry's mod has the string `<kind>.<name>.<field>`, e.g. the example's
  `"upgrades.glimmer_dust.name"` in `lang/ru.json`. This is core's convention for its screens, not an SDK
  function: other mods' screens can follow it with `api.lang.find('<ns>:<kind>.<name>.<field>')`.
- Text drawn every frame should be cached and rebuilt only when `api.lang.revision()` changes.

## Saved data

The account (characters, settings, installed-mod order) is stored in the browser's IndexedDB.

- **A mod's own data**: `api.save.define({ version, schema, migrate }, initial)` once, in the entry. It is
  stored as `{ v, data }` under the mod's id. When it is read, `migrate[n]` upgrades version `n` data to
  `n + 1` until it reaches `version`, then `schema` (zod) validates it. Bump `version` and add a `migrate`
  step for every change of the shape, even a new field. Data that cannot be read (a newer version, a failed
  migration) is kept unchanged — with a warning, `get()` returns `initial()` — until the mod calls `set`.
  `set(v)` updates the account in memory; `api.account.requestSave()` asks the game to write it.
- **When a mod is missing**, its section is kept as it was, and content of it in the characters (permanent
  upgrades bought from its trees, account unlocks) is set aside ("parked") instead of being deleted. When
  the mod is back, the parked content returns. A character whose class's mod is missing is kept but cannot
  play. The player sees a notice listing the missing mods.
- **Characters**: `api.account.slots()` is the live array of all character slots (any mod can read and
  change any character); `activeSlot()`, `activeSlotIndex()`, `createSlot`, `deleteSlot`, `setActiveSlot`,
  `exportSlot(index)` (JSON text, recording the mods loaded now) and `importSlot(index, json)` (into a
  free slot; content of mods that are not loaded is parked). None of them writes to storage by itself: call
  `requestSave()`.
- **Runs are not saved.** A run in progress ends with the page; only its result (meta-currency, statistics)
  is kept.

## Trust, limits and failures

**Scripts are trusted code.** A mod script runs in the page, unsandboxed, with full access to it (the
game's state, storage, the network as the page can reach it). When a dropped zip contains a script, the
install dialog says so — "This mod contains code that runs with full access to this page. Install only mods
you trust." — and its focus starts on Cancel. A data-only mod contains no code; its dialog says so and needs
no such confirmation. That verdict is drawn below a rule, in rows of its own that nothing from the zip can
take; the zip's name, author and description are cut to a fixed length and always follow a label. Mods
cannot change the dialog's text, nor the app's own messages or the Mods screen's status and kind labels.

**Sprite files never run anything.** A zip with data and `.sprite` files only gets the data-only verdict. A
sprite file is untrusted text: the parser never throws, caps the problems it lists, and refuses sizes over
16 × 8, more than 64 frames an action or 32 actions; a file it cannot read is drawn as the `?` block.

**Limits.** A zip is refused when it is over 50 MB, has more than 2000 files, or would be more than
200 MB unpacked; when an entry's path is absolute, has a drive letter, a `..` segment or a NUL; when it
has no `mod.json` (at its top or in its only folder) or the manifest is invalid; when the manifest's
`entry` is not in the zip; when `mod.json`, a data file or a `lang` file with a locale name does not parse;
or when one of those or the script is not UTF-8. The dialog
shows the reason and nothing is stored. A zip with a built-in mod's id is refused too.

**Failures.**

- A mod that cannot load (refused by the rules above, its entry throws, its stored zip cannot be read or its
  script cannot be imported) is shown as failed on the Mods screen with the reason; the game still starts.
  It is tried again at the next start.
- **Scripts are imported before any check.** At start the game imports the script of every installed,
  enabled mod first (its top-level code runs then), and only afterwards resolves dependencies, the load
  order and the SDK range. A mod refused by those checks has still run its top-level code, so keep work
  out of the top level and do it in the default export.
- **`?nomods`.** Opening the game with `?nomods` in its URL imports no installed mod's script and loads no
  installed mod, as when the stored account cannot be read; the Mods screen still lists them. Use it when a
  mod's script hangs or breaks the page at start: disable or remove it there, then open the game without
  `?nomods`. The player's mod choices are not changed by it.
- A system of an installed mod that throws during a run is removed, and that mod is unloaded for the rest of
  the session and shown as failed. So is the mod of an entity-destroyed listener (`api.entities.onDestroy`)
  that throws, and the mod of a behaviour that throws when core's `core:behaviors` runs it (the enemy marches
  from then on). A mod whose code calls another mod's code can report such a failure the same way by emitting
  `MOD_FAILED_EVENT` (`host:mod_failed`) with `{ mod, reason }`. The failed mod is not disabled: it loads
  again after the next reload. This also applies to a mod installed or removed since the game started: it
  runs until the reload.
- **What unloading removes, and what stays until the reload.** Unloading removes the mod's systems, event
  listeners and entity-destroyed listeners; the registry entries it added (and those ids from every tag);
  the tag memberships it gave to other mods' entries (unless another mod gave the same one); its screens
  from the screen registry, its menu entries, its settings section in Settings and its strings. Kept until
  the reload: registry kinds and components it defined; patches it applied to other mods' entries; entities
  alive now (also ones made from its content) and stat modifiers it added to them; and its screens already
  open on the screen stack. A mod failing while it loads is unloaded the same way.
- An effect handler that throws (or an unknown effect id) is logged once and skipped; the other effects run.
- An event listener that throws is logged; the other listeners still get the event.
- A screen that throws shows a notice; after three failed frames in a row it is closed.
- Data problems skip the entry concerned (see [Content](#content-ids-tags-data-files-and-patches)).

## SDK versioning

`SDK_VERSION` is `0.1.0`. The SDK is still in its first, unreleased version: it has grown during
development — the files (`api.files`), character export/import (`account.exportSlot`/`importSlot`), the
`lang` members and `api.t`, `api.settings`, `api.z` and `api.sdk`, `api.sprites` with the sprite registries, and menu entry labels that may be a function (`MenuLabel`,
`menuLabel()`) were all added under `0.1.0` — and it stays `0.1.0` until the first release.

After that, the version follows the same range rules as the manifest (`^0.1.0` means `>=0.1.0 <0.2.0`;
`^1.2.0` means `>=1.2.0 <2.0.0`), so that existing mods keep loading after a compatible change:

- while the SDK is `0.x`, an addition bumps the patch number (`0.1.1`) and a change that can break a mod
  bumps the minor number (`0.2.0`);
- from `1.0.0` on, an addition bumps the minor number and a breaking change the major number.

Declare the range you have tested, e.g. `"sdk": "^0.1.0"`; a mod that needs an addition declares the
version that brought it (`"sdk": "^0.1.1"`).

Core has its own version (`src/mods/core/mod.json`), separate from the SDK's; a change to its public
components or events bumps it. Depend on it with `"dependencies": { "core": "^0.1.0" }`.

## Registry kinds

The SDK defines `stats`, `effects` and the sprite engine's `sprites`, `palettes`, `emitters`, `sprite_effects`
and `tweens`; core defines the rest. A mod can define more with
`api.registries.define`. In the listings below, `?` marks an optional field, `= v` its default, `id` a
qualified id (`ns:name`), `tag` a qualified tag (`#ns:name`), and `effect` an effect spec
`{ effect: id, params?: any }`. The listings are generated from the schemas; constraints that are checked
in code (one-character `glyph`s, `#rrggbb` colours, spawns inside a segment's length, a tree's node
references) are noted here instead:

- `classes`: a playable class. `glyph` is one character; `baseStats` maps stat ids to base values;
  `tree` is its permanent-upgrade tree. `abilities` is accepted but nothing uses it yet.
- `biomes`: `scrollSpeed` in cells/second; `length` cells before the boss; `segments` is the tag of the
  segments it is built from; `palette` maps roles (`enemy`, `hazard`, `projectile`, `xp`, `coin`, `heal`,
  `boss`, …) to colours (`0xRRGGBB` numbers or `"#rrggbb"`); `difficulty` is `[start, end]`.
- `enemies`: `glyph` one character; `speed` its own leftward speed on top of the scroll; `behavior` a
  `behaviors` id.
- `weapons`: `levels[n]` are the effects applied going from level n + 1 to n + 2; `evolvesTo` turns it into
  another weapon at max level while the hero owns `requires`.
- `segments`: a piece of a biome; each spawn's `at` must be below `length`; `ref` is an id or tag of the
  spawn's `kind`.
- `upgrades`: in-run picks. `weight` × the rarity factor decides how often it is offered; `requires` /
  `excludes` are refs to owned upgrades; `effects` apply on each take with the new stack count.
- `synergies`: applied once when the hero owns `threshold` distinct upgrades carrying `tag`.
- `bosses`: `glyphs` are rows of art; `phases` pick the behaviour by remaining hp (`below` is a fraction).
- `runs`: the biomes a run goes through, in order.
- `trees`: permanent upgrades bought with meta-currency; node ids are unique and `requires` names nodes of
  the same tree.
- `stats`: a stat's `base`, and optional `min`/`max`.

<!-- schema-docs:begin (generated by scripts/gen-schema-docs.mjs; do not edit by hand) -->
#### `stats` (sdk)

```
{
  base: number
  min?: number
  max?: number
}
```

#### `effects` (sdk)

A function `(world, target, params, stacks) => void`, added by a script with `api.effects.register`; data files cannot add these.

#### `sprites` (sdk)

Models read from the mod's `sprites/<name>.sprite` files (see [Sprites](#sprites)); data files and scripts cannot add these.

#### `palettes` (sdk)

```
{
  roles: { [key: string]: string (matching /^#[0-9a-fA-F]{6}$/) }
}
```

#### `emitters` (sdk)

```
{
  glyphs?: string (min length 1) = "*"
  colors?: (string (matching /^#[0-9a-fA-F]{6}$/))[] (at least 1) = ["#c0c0c0"]
  count?: [integer (>= 0, <= 64), integer (>= 0, <= 64)] = [1,1]
  speed?: [number (>= 0, <= 4), number (>= 0, <= 4)] = [0.2,0.5]
  angle?: [number, number] = [0,360]
  gravity?: number (>= -1, <= 1) = 0
  life?: [integer (>= 1, <= 600), integer (>= 1, <= 600)] = [8,16]
  layer?: integer
}
```

#### `sprite_effects` (sdk)

An object `{ apply(code, fg, cell, t, param, role) => number, glyph?(code, cell, t, param) => number, ticks }` (`ticks` a whole number, 0 = until removed), added by a script with `api.registries.add`; data files cannot add these. Core adds the built-ins (see [Sprites](#sprites)).

#### `tweens` (sdk)

```
{
  dx: number
  dy: number
  ticks: integer (> 0)
  ease: "linear" | "out" | "in" | "inout" | "bounce"
  returnTicks?: integer (>= 0)
  shake?: number (>= 0)
  hold?: boolean
}
```

#### `classes` (core)

```
{
  name: string (min length 1)
  description?: string = ""
  glyph: string
  baseStats: { [key: string]: number }
  startingWeapons: id[]
  abilities: id[]
  tree: id
}
```

#### `biomes` (core)

```
{
  name: string (min length 1)
  scrollSpeed: number (> 0)
  length: number (> 0)
  segments: tag
  boss: id
  palette: { [key: string]: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/) }
  difficulty: [number, number]
}
```

#### `enemies` (core)

```
{
  glyph: string
  fg?: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
  hp: number (> 0)
  speed: number (>= 0)
  contactDamage: number (>= 0)
  xp: number (>= 0)
  coin: number (>= 0)
  behavior: id
  tags?: tag[]
}
```

#### `behaviors` (core)

A function `(world, enemy) => void`, added by a script with `api.registries.add`; data files cannot add these.

#### `weapons` (core)

```
{
  cooldownTicks: number (> 0)
  damage: number (>= 0)
  projectile: {
    glyph: string
    speed: number (> 0)
    pierce: integer (>= 0)
  }
  targeting: "lane" | "nearest"
  levels: effect[][]
  evolvesTo?: {
    id: id
    requires: id or tag
  }
}
```

#### `segments` (core)

```
{
  length: number (> 0)
  weight?: number (> 0) = 1
  minDifficulty?: number = 0
  spawns: ({
    at: number (>= 0)
    lane: integer (>= 0) | "any"
    ref: id or tag
    kind: "enemy" | "hazard" | "pickup"
  })[]
}
```

#### `pickups` (core)

```
{
  glyph: string
  fg?: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
  kind: "xp" | "coin" | "heal"
  amount: number (> 0)
}
```

#### `hazards` (core)

```
{
  glyph: string
  fg?: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
  contactDamage: number (>= 0)
}
```

#### `upgrades` (core)

```
{
  name: string (min length 1)
  desc: string
  rarity: "common" | "rare" | "epic"
  weight?: number (>= 0) = 1
  maxStacks?: integer (>= 1) = 1
  tags?: tag[] = []
  requires?: (id or tag)[]
  excludes?: (id or tag)[]
  requiresWeapon?: id or tag
  effects: effect[]
}
```

#### `synergies` (core)

```
{
  name: string (min length 1)
  tag: tag
  threshold: integer (>= 1)
  effects: effect[]
}
```

#### `bosses` (core)

```
{
  name: string (min length 1)
  glyphs: (string (min length 1))[] (at least 1)
  fg?: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
  hp: number (> 0)
  lane?: integer (>= 0) = 0
  lanes?: integer[] (at least 1) = [0]
  xp?: number (>= 0) = 0
  summon?: id or tag
  phases: ({
    below: number (> 0, <= 1)
    behavior: id
  })[] (at least 1)
}
```

#### `runs` (core)

```
{
  name: string (min length 1)
  biomes: id[] (at least 1)
}
```

#### `trees` (core)

```
{
  name: string (min length 1)
  nodes: ({
    id: string (matching /^[a-z0-9_]+$/)
    name: string (min length 1)
    desc: string
    cost: integer (>= 0)
    requires?: string[] = []
    effects: effect[]
    pos: [integer (>= 0), integer (>= 0)]
  })[] (at least 1)
}
```
<!-- schema-docs:end -->
