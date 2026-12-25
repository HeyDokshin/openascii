# Modding OpenASCII

OpenASCII is an automatic dungeon crawler drawn in characters: a hero goes down into dungeons from a town, walks
and fights by themself, and comes back with loot to spend. A mod is a `.zip` the player drops on the game window. It
can add content of every kind the game has (dungeons and their rooms, monsters and elites, bosses, items, affixes and
uniques, loot tables, skills and skill trees, hero classes, town vendors, ...) as JSON data, draw creatures as
`.sprite` text files, change content of other mods with patches, ship translations, and — with an optional script —
add new mechanics: skill effects, monster behaviours, room features, screens, settings and saved data.

The base game itself is a mod: `core` (`src/mods/core/`) is built in, but it is written only against the same SDK
(`src/sdk/index.ts`) a third-party mod gets, and its data files have the same layout as a zip. When this guide says
"core's schema" or "core's events", the source of truth is that folder.

- [Your first mod in ten minutes](#your-first-mod-in-ten-minutes)
- [The example pack](#the-example-pack)
- [Package layout](#package-layout)
- [Manifest (`mod.json`)](#manifest-modjson)
- [Content: ids, tags, data files and patches](#content-ids-tags-data-files-and-patches)
- [Sprites: the `.sprite` format and the Bestiary](#sprites)
- [Load order and conflicts](#load-order-and-conflicts)
- [Script API](#script-api)
- [Core's public contract: content, saves and events](#cores-public-contract-content-saves-and-events)
- [Worked examples: every kind](#worked-examples-every-kind)
- [Languages](#languages)
- [Saved data](#saved-data)
- [When a mod is removed](#when-a-mod-is-removed)
- [Trust, limits and failures](#trust-limits-and-failures)
- [Debug URL parameters](#debug-url-parameters)
- [SDK versioning](#sdk-versioning)
- [Registry kinds](#registry-kinds)

## Your first mod in ten minutes

This walk-through makes `examples/mods/first-mod/`: a new monster, the Cinder Hound, with its own model, prowling the
Ashen Crypt. It needs no code, only a text editor and a way to make a zip.

**1. A folder and a manifest.** Make a folder `first-mod/` with `mod.json`. The `id` is your namespace: every id
your mod adds is `first_mod:<name>`. The hound uses core's damage types and the crypt's room pool, so the mod depends
on core (`^0.2.0`: core's version since the dungeon crawler).

```json file=examples/mods/first-mod/mod.json
{
  "id": "first_mod",
  "name": "My First Mod: Cinder Hound",
  "version": "1.0.0",
  "sdk": "^0.1.0",
  "dependencies": { "core": "^0.2.0" },
  "description": "The ten-minute mod of the modding guide: a new creature with its own model, prowling the Ashen Crypt. Data only.",
  "author": "OpenASCII"
}
```

**2. Draw the creature.** A model is a text file, `sprites/<name>.sprite`: a block of characters 6 wide and 4 tall,
with actions made of frames and a colour layer naming a role per cell (the full format is under
[Sprites](#sprites)). A monster needs `idle`, `walk`, `attack` (with the `hit`
frame where its bite lands), `hurt` and `die`, and the attachment points `head` and `feet`. Name its roles with
core's role names (`body`, `shade`, `eye`, ...) so core's palettes can recolour it; the second palette here is the
recolour the hound uses.

```sprite file=examples/mods/first-mod/sprites/cinder_hound.sprite
# A cinder hound: a lean grave-dog with ash in its coat and coals for eyes. Drawn facing right.
sprite cinder_hound
size 6 4
anchor 2 3
attach head 4 1
attach feet 2 3

palette default
  b body  #8a8276
  s shade #4e4a44
  e eye   #d0703a

palette embers
  b body  #8c6a52
  s shade #4e3a2e
  e eye   #e0a040

action idle fps 3
--- art
   ^
~__(o>
 |  |
 d  b
--- colour
   b
sbbbeb
 s  s
 s  s
--- art
   ^
~__(o=
 |  |
 d  b
--- colour
   b
sbbbeb
 s  s
 s  s

action walk fps 6
--- art
   ^
~__(o>
 |  |
 d  b
--- colour
   b
sbbbeb
 s  s
 s  s
event step
--- art
   ^
~__(o>
 \  /
  db
--- colour
   b
sbbbeb
 s  s
  ss
event step

action attack fps 10 hit 3
--- art

   ^
~__(o>
 d  b
--- colour

   b
sbbbeb
 s  s
attach head 4 2
--- art
    ^
 ~__(o
  / \
--- colour
    b
 sbbbe
  s s
attach head 5 1
--- art
    ^
 ~__(=
 /  \
--- colour
    b
 sbbbe
 s  s
attach head 5 1
--- art
   ^
~__(o>
 |  |
 d  b
--- colour
   b
sbbbeb
 s  s
 s  s

action hurt fps 8
--- art
   ^
~__(x>
 |  |
 d  b
--- colour
   b
sbbbeb
 s  s
 s  s

action die fps 6
--- art
   ^
~__(x>
 /  \
 d  b
--- colour
   b
sbbbeb
 s  s
 s  s
--- art

   ^
~__(x>
 d  b
--- colour

   b
sbbbeb
 s  s
attach head 4 2
--- art


   ^
~__(x>
--- colour


   b
sbbbeb
attach head 4 3
--- art



~_._x_
--- colour



sbsbes
attach head 4 3
```

**3. Look at it before you install anything.** Start the game (`npm run dev`, or open a built `dist/index.html`)
and drop the `.sprite` file itself on the window: the Bestiary opens it as a preview, nothing installed or kept. ↑/↓
picks the model, ←/→ the action, P the palette, M mirrors it (facing left), `.` steps a frame, Enter pauses; problems
in the file are listed with their line. Edit, save, drop again until it looks right.

**4. Make it a monster.** `data/enemies/cinder_hound.json` is an `enemies` entry. Its `tags` put it in core's tag
`#core:undead`, the tag the Ashen Crypt's rooms draw their monsters from, so the crypt's fights now include it; its
`palette` picks the model's second palette.

```json file=examples/mods/first-mod/data/enemies/cinder_hound.json
[
  {
    "id": "cinder_hound",
    "tags": ["#core:undead", "#core:enemies"],
    "name": "Cinder Hound",
    "sprite": "first_mod:cinder_hound",
    "palette": "embers",
    "life": 16,
    "attack": { "damage": 3, "type": "core:fire", "interval": 1.4, "range": 1, "windup": 0.3 },
    "speed": 10,
    "xp": 5,
    "hitEmitter": "core:embers",
    "loot": "core:foe"
  }
]
```

**5. Name it in every language.** The data's `name` is the English text; a language file gives a translation by the
key `<kind>.<name>.<field>`:

```json file=examples/mods/first-mod/lang/ru.json
{ "enemies.cinder_hound.name": "Пепельный пёс" }
```

**6. Zip it and drop it on the game.** `npm run pack-mod -- examples/mods/first-mod` writes `first_mod-1.0.0.zip`
(any zip of the folder's contents, or of the folder itself, works too). Drop the zip on the game window. The install
dialog lists what the mod adds and says **Data only: this mod contains no code**; choose **Install**, then **Reload
now**. The Mods screen lists the mod as loaded. If something in the data is wrong, the Mods screen lists the problem
under the mod, with its file.

**7. Meet it.** Play, take the Portal to the Ashen Crypt, and the hound turns up among the crypt's undead. To go
straight there, open the game with `?debug&delve=core:crypt&depth=1` (a throwaway hero, never saved, with your
installed mods; see [Debug URL parameters](#debug-url-parameters)).

From here, the example pack shows every other kind of content.

## The example pack

`examples/mods/example-pack/` (id `example_pack`) is a small but complete content mod: **Moth Hollow**, a dungeon of
lantern moths. Copy from it. `tests/examples.test.ts` packs it with the pack script and loads it through the real
loader, and `e2e/mods.spec.ts` installs it by dropping the zip on the game; every JSON, `.sprite` and script snippet
of this guide marked with its file is checked against these files by `tests/docs.test.ts`.

| File | What it adds |
| --- | --- |
| `mod.json` | the manifest, depending on core |
| `sprites/lantern_moth.sprite` | the moth's model (two palettes); `sprites/lamplighter.sprite` the Lamplighter's |
| `data/palettes/ashen_wings.json` | a recolour by role name (the elite's) |
| `data/enemies/moths.json` | two monsters on one model (the second in its `dusk` palette, ranged) |
| `data/enemies/patches.json`, `data/tags/enemies.json` | a patch to core's bat swarm, and the bats added to the pack's own tag |
| `data/enemy_modifiers/kindled.json` | an elite modifier |
| `data/emitters/moth_dust.json` | the particles a moth sheds when hit |
| `data/backdrops/hollow.json`, `data/dungeons/hollow.json`, `data/rooms/hollow.json` | the dungeon (in the Portal from the start), its walls and its four room templates |
| `data/room_features/lamp.json` | a lamp the hero may trim for a blessing (core's `core:bless` handler) |
| `data/items/lamps.json`, `data/affixes/wick.json`, `data/uniques/last_ember.json` | an off-hand base, a suffix and a unique |
| `data/materials/moth_dust.json`, `data/loot_tables/moths.json` | a material; the moths' drops, the Lamplighter's wares and an entry appended to core's chest table |
| `data/tonics/wick_oil.json` | a tonic the Alchemist sells (it joins `#core:tonics`) |
| `data/skills/flare.json`, `data/skill_trees/warden.json` | a Warden skill and the tree node that teaches it |
| `data/vendors/lamplighter.json` | a post in the town, selling the lamp |
| `data/companions/moth_familiar.json` | a companion a hero may swear to (the pack adds no tree node for it) |
| `main.js` | the script: the skill's effect, a setting, a saved tally of moths slain, and the Lamplighter's screen |
| `lang/en.json`, `lang/ru.json` | every name and line, in English and Russian |

`examples/mods/first-mod/` is the data-only mod of the walk-through above.

Pack and install it as in the walk-through: `npm run pack-mod -- examples/mods/example-pack`, drop the zip, read the
dialog (it warns that the mod contains code), **Install**, **Reload now**. The Lamplighter stands in the town, Moth
Hollow is in the Portal, Settings has a section for the pack ("Flare dazzle"), and a Warden can learn Lantern Flare at
the Mentor.

`scripts/pack-mod.mjs` zips every file of the folder except hidden files and folders (names starting with
`.`), `__MACOSX/`, `Thumbs.db` and symbolic links. It refuses a folder without `mod.json` at its top, a
`mod.json` without a string `id`, `.json` files that do not parse and `.json`, `.js`, `.mjs` and `.sprite` files that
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

A mod cannot depend on itself. A mod that uses or changes core's content should list `"dependencies": { "core": "^0.2.0" }`
(core is `0.2.0` since it became the dungeon crawler; a mod written for the lane runner's `^0.1.0` is not loaded).

## Content: ids, tags, data files and patches

**Ids** are `namespace:name`, where the namespace is a mod id and the name is `[a-z0-9_/]+`. In a mod's
data files an unqualified name (`"frost"`) means the mod's own namespace. A mod can only add ids in its
own namespace.

**Tags** are `#namespace:name` and name a set of ids of one kind. Mechanics refer to tags, not to concrete
ids — "an enemy from `#core:crypt_melee`" rather than one enemy — so a mod adds to the game by adding ids to
existing tags. Any mod may add ids to any tag, its own or another mod's.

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

**A tag file** `data/tags/<kind>.json` maps tags to ids: `{ "#core:crypt_melee": ["ghoul"] }`. An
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
  palette, M mirror, F effect, O attachment points, Enter pause, `.` one frame. It shows the size, frame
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

**A complete model.** The example pack's lantern moth, exactly as shipped: a creature that hovers (its bottom row
stays empty), two palettes (the dusk moth is the same model in `dusk`), the points `head` and `feet`, a `hit` frame
with a wind-up before it and a recovery after it, and a death that ends in a remnant on the floor. Its comments sit
after `action` lines and between blocks, never inside one.

```sprite file=examples/mods/example-pack/sprites/lantern_moth.sprite
# A lantern moth of the Hollow: dusty wings round a glowing belly, drawn to the hero's torch. It hovers, so its
# bottom row stays empty until it falls. Drawn facing right; a space is see-through. Every glyph mirrors cleanly
# (`\` and `/` swap, `<` and `>` swap, the rest look the same flipped), so it can face left too.
sprite lantern_moth
size 6 4
anchor 3 3
attach head 3 1
attach feet 3 3

# Roles use core's names (body, shade, eye, glow), so any `palettes` entry recolours it by name.
palette default
  b body  #9a9078
  s shade #5c5648
  e eye   #c86a3a
  g glow  #d8a048

palette dusk
  b body  #7c7488
  s shade #4a4656
  e eye   #b0a0d8
  g glow  #9c8cc8

action idle fps 4
# Wings up, then level: the idle flutter.
--- art
\\  //
 \oo/
  **
--- colour
bs  sb
 beeb
  gg
--- art

-=oo=-
 /**\
--- colour

sbeebs
 bggb

action walk fps 8
--- art
\\  //
 \oo/
  **
--- colour
bs  sb
 beeb
  gg
--- art

-=oo=-
 /**\
--- colour

sbeebs
 bggb

action attack fps 8 hit 3
# Two frames of rearing up, the dart forward on the third (`hit 3`: the sting lands there), then back.
# (A comment sits here, between `action` and `--- art`: inside an art or colour block, `#` is drawn.)
--- art
\\  //
\\oo//
  **
--- colour
bs  sb
bbeebb
  gg
--- art
 \  /
 =oo=
 /**\
--- colour
 s  s
 beeb
 bggb
--- art
  \\//
  =oo>
  *+*
--- colour
  bssb
  beeg
  ggg
attach head 4 1
--- art
\\  //
 \oo/
  **
--- colour
bs  sb
 beeb
  gg

action hurt fps 8
--- art
 \  /
 -oo-
  **
--- colour
 s  s
 beeb
  gg
--- art
\\  //
 \oo/
  **
--- colour
bs  sb
 beeb
  gg

action die fps 6
# It falls: the wings crumple, the light goes out, and the husk lies on the floor.
--- art
 \  /
 -xx-
  **
--- colour
 s  s
 bssb
  gg
--- art

 \xx/
  *.
--- colour

 bssb
  gs
--- art


 \xx/
  ..
--- colour


 bssb
  ss
attach head 3 2
--- art



 _.*._
--- colour



 sbgbs
attach head 3 3
```

**The Bestiary is the artist's tool.** Draw with the game open: drop the `.sprite` file on the window and the
Bestiary previews it (nothing installed), with its problems and their lines. Step through every action (←/→) a frame
at a time (`.`), mirror it (M) to see it face left, try each palette (P) and core's draw effects on it (F: tint,
flash, fade, dissolve, ...), and show the attachment points (O) to check where a weapon or the elite aura will sit.
The core art rules the tests hold core's models to (`tests/core/artRules.ts`: frame counts, `hit` placement, glyphs
that mirror, emoticon-free faces) are a good checklist; the example pack's tests apply them to its models too.

**Core's models and their conventions.** Core ships the starter art in `src/mods/core/sprites/`: the heroes
`warden` and `hexwright`; the enemies `corpse`, `skeleton`, `skeleton_archer`, `bat_swarm`, `cultist`, `rat_pack`,
`slime`, `ghost`, `brute`, `mimic`, `briar_hound`, `bramble_crawler`, `thorn_witch`, `mossback`, `cinder_golem`, `slag_hurler`,
`ember_adept`, `forge_mite`, `grave_clutcher`, `lidbearer`, `shaft_tusker`, `powder_wretch`, `burr_knot` (what it splits into is
`burr_knot_small`), `sap_tender`, `kiln_ram` and `slag_bloat`; the summoned allies `shade` and `wisp`; the companions `shieldbearer` and
`lantern_archer` (creatures with both `attack` and `cast`: the cast is their ability); the bosses `gravelord` (12 × 8), `deep_maw` (14 × 8), `thorn_regent` (12 × 8) and `crucible_tyrant` (14 × 8); the hub's `smith`,
`alchemist`, `mentor`, `stash_chest` and `portal`; the attachments `sword`, `staff`, `shield`, `bow`, `helm` and
`aura_elite`; and `arrow`, `bolt`, `hazard_mark` (one column of a hazard's mark on the ground, laid across its
width), `door`, `stairs`, `torch`, `shrine` and `chest`. A model meant to work with them
follows the same conventions:

- **Role names** come from one list, so a `palettes` entry recolours any model: `body`, `shade`, `cloth`, `metal`,
  `wood`, `weapon`, `eye`, `glow`, `accent`, `blood`. Core's entries are `core:base` (the plain colour of each
  role) and the recolours `core:frost`, `core:glacial`, `core:plague`, `core:ember`, `core:gilded`, `core:moss` and `core:cinder`. Keep `body`, `shade`,
  `cloth`, `metal`, `wood` and `weapon` muted; only `eye`, `glow`, `accent` and `blood` may be strong.
- **Points**: a hero has `hand` (the weapon's grip), `offhand`, `head` and `back` in every frame; every other
  creature has `head` (status marks) and `feet` (the elite aura). Move them in the frames where the body moves, so
  what is pinned there follows the swing and the fall.
- **Held items** (`sword`, `staff`, `bow`, ...) have the hero's actions with the same number of frames and fps, and
  are played alongside it, so the blade is drawn in the pose of the arm; an action the item lacks shows its `idle`.
  Where the hero's action has `hit`, the item's has the event `swing` instead (an item never has `hit`): events of
  an attachment reach the game with the attachment's instance, and only the body's `hit` lands the blow.
- **Reading at a glance**: idle has two frames or more and moves; walk has 2–4 frames; attack and cast have 3–5,
  with at least one wind-up frame before the `hit` frame and one recovery frame after it; die has 3–5 frames and
  ends in a remnant on the floor (nothing in the top half of the last frame). A creature that hovers keeps its
  bottom row empty.
- **Mirroring**: a model that mirrors uses only glyphs that look the same flipped (`|`, `-`, `_`, `=`, `.`, `'`,
  `o`, `^`, `v`, ...), small marks and fills whose lean does not show (`,`, `~`, `%`, `@`, `u`), and its pairs
  (`/` `\`, `(` `)`, `<` `>`, `[` `]`, `{` `}`, `d` `b`, `q` `p`, plus its own `pair` lines). The backtick has no
  partner, so core's art does not use it. A model with no facing (the chests) says `nomirror`.
- **Emitters** for effects: `core:hit_spark`, `core:blood`, `core:dust`, `core:embers` and `core:magic`
  (`data/emitters/`).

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
"Reload now") restarts the game with the new set.

## Script API

The script is an ES module. The game imports it from a Blob URL and calls its default export with the
mod's `api`:

```js file=examples/mods/example-pack/main.js
export default function main(api) {
  const z = api.z;
  const { box } = api.sdk;
```

The script receives only `api`. It cannot `import` the game's modules (`@openascii/sdk` is a module of the
game's own build, not something a Blob-URL module can resolve), so `api` carries what a built-in mod imports:

- `api.z` is the game's zod (zod 4). Build the schemas of `api.registries.define`, `api.config.define` and
  `api.save.define` with it: Settings and the save code read schemas made by this zod, and a copy of zod
  bundled into a script would make schemas they cannot read.
- `api.sdk` holds every other runtime export of the SDK module, the same objects a built-in mod imports:
  the content schemas `IdSchema`, `TagSchema`, `RefSchema` and `EffectSpecSchema`; `applyEffects`; the
  widget `box` and `menuLabel`; `createRng`; the versioned-data codec `encode`, `decode` and its error
  `SaveError` (for data kept outside a `save` section, see [Saved data](#saved-data)); the constants `SDK_VERSION`, `TICK_HZ`, `SLOT_COUNT`,
  `MAX_NAME_LENGTH`, `DEFAULT_LANGUAGE`, `MOD_INSTALL_SCREEN`, `MOD_FAILED_EVENT`, `SPRITE_PREVIEW_SCREEN`,
  `SPRITE_SCENE_DEFAULTS` and `SPEED_LIMITS`; the sprite engine's functions on scene instances `play`, `queue`, `attach`, `detach`,
  `addEffect`, `removeEffect`, `tween`, `startTween`, `currentFrame`, `recolorParam` and `fallbackModel`, its
  tables `BUILTIN_EFFECTS`, `DEFAULT_TWEENS`, `STANDARD_ACTIONS`, `SPRITE_LIMITS`, `TWEEN_SLOT`, `TWEEN_LIMITS` and
  `EMITTER_LIMITS`, and the schemas `PaletteDefSchema`, `EmitterDefSchema` and `TweenPresetSchema`; the app settings `DisplaySettingsSchema`,
  `DisplaySettingsDef`, `DISPLAY_SETTINGS`, `InputSettingsDef`, `INPUT_SETTINGS`, `storedDisplaySettings`
  and `applySavedBindings`; and the host functions the app itself uses (`createModHost`,
  `ensureSdkRegistries`, `createModApi`), which a mod has no use for. `api.sdk.z` is `api.z`.

The example pack's script (`examples/mods/example-pack/main.js`) shows each part. Its setting and saved section:

```js file=examples/mods/example-pack/main.js
  // A setting: Settings shows it under the pack's name, labelled by the string `config.glare` from `lang/`.
  const settings = api.config.define(z.object({ glare: z.number().min(0.5).max(3).default(1) }));

  // Saved with the account. Any change of this shape bumps `version` and adds a `migrate` step from the old one.
  const saved = api.save.define({ version: 1, schema: z.object({ moths: z.number().int().min(0) }), migrate: {} }, () => ({ moths: 0 }));
```

Core's components, reached by name, a query made once in the entry, and how core measures a range:

```js file=examples/mods/example-pack/main.js
  // Core's components, reached by name (core loads first: the pack depends on it). The query is made once.
  const entities = api.world.entities;
  const pos = entities.component('core:pos');
  const units = entities.component('core:unit');
  const fighters = entities.defineQuery('core:unit', 'core:pos', 'core:fighter');
  // Columns between two units' edges, as core measures every range: `core:pos` is `{ x, w }`, `x` the column of the
  // unit's anchor (its middle) and `w` its width.
  const left = (p) => p.x - (p.w >> 1);
  const gap = (a, b) => (b.x >= a.x ? left(b) - (left(a) + a.w) : left(a) - (left(b) + b.w));
```

A skill effect (the pack's `data/skills/flare.json` casts `example_pack:flare`). A skill's effects run with the hero
as `target`, and `params` already carry the skill's rank. **Params objects are read once and cached by core** (per
object), so treat every `params` object as frozen: never change one after handing it to `api.effects.apply`, make a
new object for new values instead (the pack keeps one list per stun length):

```js file=examples/mods/example-pack/main.js
  // The stun to cast, one list per length. Core reads an effect's params once per params object, so a params object
  // is never changed after it is handed over: a new length gets a new object (there are only a few: ranks × setting).
  const stuns = new Map();
  const stunFor = (seconds) => {
    let list = stuns.get(seconds);
    if (list === undefined) stuns.set(seconds, (list = [{ effect: 'core:stun', params: { seconds } }]));
    return list;
  };

  // The skill effect: every monster within `range` columns of the caster is stunned with core's own `core:stun`.
  // A skill's effects run with the hero as `target`; `params` already carry the skill's rank (`ranks.perRank`).
  api.effects.register('flare', (_world, target, params) => {
    const from = pos.get(target);
    if (from === undefined) return;
    const range = typeof params.range === 'number' ? params.range : 0;
    const stun = stunFor((typeof params.seconds === 'number' ? params.seconds : 0) * settings().glare);
    for (const e of fighters.ids) {
      const unit = units.get(e);
      const at = pos.get(e);
      if (unit !== undefined && at !== undefined && unit.team === 1 && gap(from, at) <= range) api.effects.apply(e, stun);
    }
  });
```

An event listener (the payload is reused from one event to the next: read it at once) and a screen, drawn over the
town (`opaque: false`), that opens core's shop on the pack's vendor:

```js file=examples/mods/example-pack/main.js
  // Moths slain, counted from core's event. Its payload is reused from one kill to the next: read it at once.
  let moths = null;
  api.events.on('core:killed', (p) => {
    moths ??= new Set(api.registries.resolve('enemies', '#example_pack:moths'));
    if (!p.summoned && moths.has(p.def)) saved.set({ moths: saved.get().moths + 1 });
  });
  // …
  api.ui.screen('lamplighter', {
    opaque: false,
    enter() {
      time = 0;
    },
    update(ctx, dt) {
      time += dt;
      if (ctx.input.pressed('back')) ctx.stack.pop();
      else if (ctx.input.pressed('confirm')) ctx.stack.push(SHOP, { vendor: VENDOR });
    },
    draw(_ctx, g) {
      for (let y = BOX.y; y < BOX.y + BOX.h; y++) for (let x = BOX.x; x < BOX.x + BOX.w; x++) g.set(x, y, ' ', TEXT_FG, BG);
      const all = text();
      box(g, BOX.x, BOX.y, BOX.w, BOX.h);
      g.text(BOX.x + 2, BOX.y, titles[Math.floor(time / FLICKER) % 2], COUNT_FG);
      for (let i = 0; i < all.length; i++) g.text(BOX.x + 3, BOX.y + 2 + i * 3, all[i][0], all[i][1]);
    },
  });
```

The types of everything below are in `src/sdk/index.ts` (`ModApi`, `World`, `Screen`, …) for authors who
write their script in TypeScript and compile it to one ES module file.

Names a mod registers (`api.registries.add`, `effects.register`, `systems.add`, `ui.screen`) are qualified
with its id: `api.ui.screen('lamplighter', …)` registers `example_pack:lamplighter`. A name in another namespace is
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
| `time.setSpeed(n)`, `time.speed()` | the game speed, shared by every mod: the app runs `n` ticks per 1/60 s step (a whole number from 0 to `SPEED_LIMITS.max`; 0 runs none). Core sets it during a delve. |
| `effects.register(name, handler)` | an effect handler `(world, target, params, stacks) => void`, usable from any mod's data as `{ "effect": "<modId>:<name>", "params": … }` |
| `effects.apply(target, specs, stacks?)` | runs `[{ effect, params }]` on an entity |
| `sprites.model(id)`, `sprites.palette(model, id?)` | a model (unknown: a `?` block, warned once); its colours by role: the first palette, a palette of the model by name, or a `palettes` entry by id (shared array: do not change it) |
| `sprites.scene(opts?)` | a new scene (`{ instances?, particles?, maxInstances? }`): `add(model, palette)` gives an instance (a hidden stand-in when the pool is full), `step(rng, onEvent)` each tick, `draw(grid)`; its `backdrop` is `{ draw(grid, camX, clip), drawFront?(grid, camX, clip, taken) }`: `draw` behind every sprite, `drawFront` after the sprites and particles, where `taken(col, row)` says whether one of them wrote that cell this frame (leave those alone; it holds only during the call) |
| `sprites.problems()`, `sprites.problemsOf(id)` | problems of the loaded sprite files, `{ file, line, message }`; those of the file a model is drawn from |
| `sprites.preview(text, file)` | parses a `.sprite` text without registering it: `{ model, problems }` (`model` null when unreadable) |
| `sprites.update(path, text)`, `sprites.revision()` | re-reads one of the mod's own sprite files (live editing); a number that changes whenever models change |
| `ui.screen(name, screen)` | a screen: `{ update(ctx, dt), draw(ctx, grid), enter?(ctx, params), exit?(ctx), resume?(ctx), opaque? }` |
| `ui.menuEntry({ label, screen, order, enabled? })` | a main-menu entry opening `screen` |
| `ui.menuEntries()` | every mod's menu entries, sorted |
| `ui.notice(text)` | a short message on the game's notice line (one row: keep it under 78 characters; notices sent together are shown in turn) |
| `ui.push(id, params?)`, `ui.pop()`, `ui.replace(id, params?)`, `ui.top()` | act on the screen stack; the id of the screen on top |
| `ui.touchStrip(buttons \| null)` | on-screen buttons `{ action, label }` the app shows beside the grid while the player plays by touch and the screen on top now is on top (each presses its action, as its key would); kept per screen, so a screen sets them once it is on top and gets them back when it is on top again; null removes them. A screen that sets none gets the app's menu strip (Back, the arrows, OK). Core's delve, town, bag, Mentor and Characters set their own |
| `ui.touch()` | `{ active, stripPlaced }`: the player has touched the game this session; the app has room for the strip beside the grid (when not, a screen may draw the buttons itself). Both false without touch |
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

**Systems and input.** The simulation runs in fixed steps of 1/60 s, each running as many ticks as the game
speed (`api.time`): 0 in the menus and the hub, where no system runs; 1×, 2× or 3× during a delve (the player's
speed key), 0 again while a screen holds it (a fork, the pause screen). The speed is read before every tick, so a
system that stops the simulation stops the rest of that frame, and one rendered frame runs at most 15 ticks (a
longer stall is dropped). Speed never changes what happens, only how fast: the same seed and the same presses at
the same ticks give the same delve at any speed, so systems must count in ticks, never in frames or real time.
A seed reproduces a floor and a fight only with the same mods installed, enabled and in the same order: another set
adds rooms, enemies or loot to what the seed draws from (or registers them in another order), so the same seed gives
another delve.
Systems read key presses with `world.input.pressedTick(action)` (each press is seen by exactly one tick, however
many a frame runs; a press made while the simulation is stopped is seen by none); screens read them with
`ctx.input.pressed(action)` (once per frame). A frame can run zero or several ticks, so neither can stand in for
the other. `held(action)` tells whether a key of the action is down. The actions are `up`, `down`, `left`,
`right`, `confirm`, `back`, `pause`, `speed`, `skill1`, `skill2`, `skill3`, `potion`, `auto`, `companion`, `bag`, `junk`, `delete`, `export`, `import` and the Bestiary's `sprite_palette`,
`sprite_mirror`, `sprite_effect`, `sprite_step`, `sprite_points`; the player can rebind them.

**Touch.** The app maps touch to the same actions, so a screen written for keys plays by touch as it is: a swipe
presses the arrow action of its direction, a long press `back`, a button of the touch strip its own action, each one
`InputMap.press(action)`: a press on both channels (`pressed` for the frame, `pressedTick` for the next tick) with
nothing held. A tap on the grid is `InputMap.tap(col, row)`, on the frame channel only: a screen reads it with
`ctx.input.peekTap()` (left unread) or `ctx.input.consumeTap()` (now read), `{ col, row }` or null (the object is
reused: read it at once), to act on the row tapped. A tap no screen read in its frame becomes one `confirm` on the
next frame (never a tick's), so a screen of one choice needs nothing for touch. A screen where a stray `confirm` would
spend or commit something the player did not point at consumes every tap it does not act on (core's delve, fork,
pause, Mentor, companion sheet, bag, shops and stash do). The mouse is not mapped. `api.ui.touch()` says whether the
player plays by touch and whether the app placed the strip beside the grid; `api.ui.touchStrip(buttons)` sets the
strip's buttons (see the table below); `host:orientation` says when the window turns to portrait or back.

Code that runs every tick or frame should not allocate: keep queries, arrays and translated text from the
entry and reuse them (the Lamplighter's screen rebuilds its text only when `api.lang.revision()` or its count changes).

**Screens and menu entries.** A screen's `update` and `draw` get `ctx = { input, stack, services }`;
`ctx.stack.pop()` closes it. `opaque: false` draws the screens beneath it first (an overlay). A menu entry's
`label` is a string or a function giving one; a function, like `enabled`, is asked each
time the main menu is shown, so a label function that returns `api.t(…)` follows the player's language. Code that reads
`api.ui.menuEntries()` must handle both forms (built-in mods use the SDK's `menuLabel(entry)`). Core's entries use orders 10–60.

**Settings.** `api.config.define(schema)` takes a zod object schema whose fields all have defaults. The
values live in the account (`account.settings[<modId>]`); stored values that do not fit the schema are
read as the defaults, with a warning. The schema appears in Settings automatically, as a section named
after the mod: numbers (stepped within their bounds), booleans and enums are editable there, nested objects
show as groups, and strings and anything else are shown read-only. A field's label is the mod's string
`config.<field path>` (e.g. `config.glare`) when it has one, else the field name made readable
(`moveSpeed` → "Move speed").

## Core's public contract: content, saves and events

What core offers mods (each kind has a worked example under [Worked examples](#worked-examples-every-kind)):

### Content kinds

- **`classes`**: a hero class, chosen when a character is created: `name`, `description`, `base` (stat id →
  the hero's value at level 1) and `growth` (stat id → added per level above 1), `attack` (the hero's own attack
  until a weapon gives one) and `skills` (the skills a new hero has on keys 1–3). Core ships `core:warden`
  (melee) and `core:hexwright` (caster). A mod may add classes; a character of a class whose mod is not loaded
  is kept but cannot play.
- **`skills`**: an active skill, cast with keys 1–3 when slotted: `name`, `desc`, `class` (the class, an id or a
  tag of classes, that teaches it), `cost` (mana), `cooldown` and `windup` (seconds), `anim` (`attack` or `cast`:
  the hero's action, played so its `hit` frame shows when the wind-up runs out), `effects` (effect specs that land
  in order when the wind-up runs out, applied with the hero as `target`), `ranks.perRank` (numbers added per rank
  above 1 to the numeric effect params of those names, also in the effects an effect casts on hit — `{ "damage": 0.15 }`,
  `{ "seconds": 0.2 }` for a stun inside a blow's `cast`; a key that names no numeric param of any effect is refused
  when the data loads), `icon` (one or two glyphs for the HUD), an
  optional `color` and an optional wind-up `emitter`. The HUD slot has room for 15–17 characters of a name (by its icon); a longer one is cut with "…". A skill is data: it composes effects, core's or other mods'.
  Core ships six per class: `core:gate_sweep`, `core:bulwark_oath`, `core:barrow_slam`, `core:grave_rally`,
  `core:iron_lance`, `core:call_shades` (Warden) and `core:cinder_script`, `core:hollow_ward`, `core:rime_sigil`,
  `core:hex_binding`, `core:ashen_mend`, `core:raise_wisp` (Hexwright). A hero's rank in a skill that the class starts with
  (its own `skills`) is 1 plus the ranks of the tree node that ranks it up; in a learnt skill it is the rank of the node that
  teaches it (rank 1 teaches it). At most 20.
- **`skill_trees`**: a class's skill tree, spent at the Mentor in the hub: `class` (an id or a tag of classes) and
  `nodes` (at most 30 an entry, 120 a class). A node has `id`, `name`, `desc`, `pos` (`[col, row]` on a 6×5 grid; a
  cell is held by the first node on it, later ones move to the next free cell, reported), `max` ranks (≤ 10), `cost`
  points a rank (≤ 5), `requires` (node ids that must have a rank first, ≤ 4), `minLevel`, and `grants`: `skill` (a
  `skills` id: rank 1 teaches it, more ranks raise its rank), `mods` (stat mods per rank, `flat` or `add_pct` only:
  `add_pct` ≤ 1 and `flat` ≤ 1000 a rank), `onHit` / `onKill` (effects on the hero's blows / on each kill by the hero)
  and `perRank` (numbers added per rank above 1 to the numeric params of those names in `onHit`/`onKill`). Several
  entries of one class make one tree (a mod adds nodes to core's tree with its own entry, or patches core's). A node's id
  is in the namespace of the mod that supplies its entry: ranks of a node whose namespace's mod is not loaded are set
  aside, so a node named in another mod's namespace (say `core:…` from a page) would be refunded instead; it is
  reported as a data problem and kept (patching an existing node changes no id). Untrusted
  data is bounded: a node that requires itself, a cycle within an entry, two nodes with one id or one cell are refused
  when the data loads; across entries a duplicate id, a node teaching a skill of another class or one another node
  already teaches, an unknown `requires` (the node stays locked until it is a node) and a cycle (the edge that closes it is dropped) are warned once
  and fixed. Core ships 20 nodes per class (`core:warden_*`, `core:hexwright_*`), six of them teaching the class's
  skills.
- **`stats`** (the SDK's kind): core adds `core:life`, `core:mana`, `core:mana_regen`, `core:attack_speed`,
  `core:armour`, `core:crit_chance`, `core:crit_mult`, `core:block`, `core:life_on_hit`, `core:move_speed`,
  `core:find_gold`, `core:find_items`, `core:cooldown_rate`, and a damage and a resistance stat per damage type.
- **`dungeons`**: a dungeon: `name`, `rooms` (the tag of its room templates), `bossEvery` (every Nth floor ends in a
  boss room; 0 = never), `bosses` (ids or tags, in the order the boss floors come), `floorRooms` (`[min, max]` steps of a
  floor, the last step included), `scaling` (per-depth growth of enemy life, damage and xp, and item levels per depth),
  `backdrop`, an optional `palette` and an optional `unlock` (`{ dungeon, depth }`: the Portal offers it once the hero
  has reached that depth of that dungeon; a hero who has been in it keeps it open). Core ships `core:crypt`,
  `core:sunken_mine` (unlocked at depth 5 of the crypt), `core:thornwood_barrow` (unlocked at depth 5 of the mine) and
  `core:cinder_vault` (unlocked at depth 5 of Thornwood Barrow).
- **`rooms`**: a room template: `kind` (`fight`, `elite`, `shrine`, `treasure`, `cursed`, `rest`, `stairs` or `boss`),
  `width` in columns (60..240), `packs` (enemies by id or tag, a count, where in the room, and `elite`: `[min, max]`
  modifiers every enemy of the pack shares; every pack of an `elite` room is elite, `[1, 2]` unless it says), `guardians`
  (packs the room's feature lets loose, placed from the feature on: a cursed chest's), an optional `feature` (a
  `room_features` id or tag), `weight` (default 1; 0 = never), `minDepth` and `chance` (0..1: the share of forks the
  template may be offered at; every fork when absent; core's shrine rooms have 0.33). A door is labelled by its room's kind,
  so give a room what its kind promises: a `shrine`, `treasure`, `cursed` or `rest` room its feature, an `elite` room
  its packs (core's plain stand-in rooms do). Put a template in a dungeon's pool by giving it that dungeon's room
  tag in `"tags"`. The generator builds each floor from the pool: forks of two or three doors labelled by kind
  (`door.<kind>` in the language files; a step where `chance` left a single kind is one room, walked into without a
  choice), at most one rest and one treasure room, a stairs room last (a boss room and then
  stairs on boss floors). A pool with nothing usable gives plain rooms, never an error; the plan lists what it had to
  replace.
- **`room_features`**: what stands in a room besides its monsters: `name` (shown over it and as its choice's title),
  `desc` (one line under the choice), `sprite`/`palette` (its prop) at `at` of the room's width (kept clear of the
  entrance and in front of the doors), `actions` (`use`: the prop's action when used; `after`: the one it holds then),
  an `emitter` that bursts when it is used, and `seconds` the hero stands there (0..10). The hero stops in front of
  it; then it is used at once (`use`: a `feature_handlers` entry and its `params`), or the player is asked first
  (`ask`: its `verb`, "Use" in the player's language when it has none, or Pass by; the cursor starts on the best
  option: Pass by, so a reflexive Enter does not use it, unless the feature marks an option `auto: true`), or chooses one of up to three other features it `offer`s (the chosen one's `use`
  runs here). One with neither `use` nor `offer` is scenery (a stairs room's stairs are drawn with its feature).
  `auto: true` marks the best option (`bestOffer` in `game/doors.ts`): the first marked option is it; with none marked
  it is Pass by where the player is asked, and the first option otherwise.
  Core's handlers and their params (bounded by `FEATURE_LIMITS` in `src/mods/core/game/features.ts`, checked when
  the data loads): `core:bless` `{ mods?, seconds?, potions?, effects? }` (stat changes `{ stat, op, value }` on the
  hero for `seconds`, or for the rest of the delve without it; potion charges back, never above what the hero
  carries into a delve; effects applied to the hero), `core:chest` `{ loot, rolls? }` (a loot table rolled `rolls`
  times, spilled where the chest stands and picked up by the usual rules), `core:cursed_chest` `{ loot, rolls?,
  modifiers?, curse? }` (the same, a `core:bless`-shaped curse, and the room's `guardians` — at most 8 — as elites
  with `modifiers` modifiers) and `core:rest` `{ life?, mana? }` (shares of the most given back over its `seconds`).
  Core ships `core:blessing_shrine` (offers `core:shrine_might`, `core:shrine_ward` and `core:shrine_fortune`),
  `core:treasure_chest`, `core:cursed_chest`, `core:campfire` and `core:stairs_down`. Blessings and curses end when
  their time runs out and when the delve ends however it ends; nothing of them is saved. A feature that is not loaded
  is not there (warned once).
- **`feature_handlers`**: a function `(world, use) => void`, added by a script with `api.registries.add`: `use` is
  `{ feature, params, hero, x, depth, room, rng }` (the feature used, its `use.params`, the hero's entity, the prop's
  column, the depth, the room's index in the floor and an Rng forked from the room's seed; reused: copy what you keep).
  It runs on the tick the hero reaches the feature, or when the player chooses; monsters it puts in the room (team 1)
  make the room fight before the hero moves on. One that throws unloads its mod (`host:mod_failed`); the room goes on.
- **`bosses`**: the creature at the end of every `bossEvery`-th floor (`src/mods/core/game/bosses.ts`): `name`,
  `sprite`/`palette` (up to 16×8; core's two models serve four bosses with recolours), `life`, `speed`, `xp`,
  `armour`, `resist` and `hitEmitter` like an enemy's (depth-1 numbers grown by the dungeon's `scaling`), its plain
  `attack` (an enemy attack), `loot` (a table besides `core:boss`, every boss's guaranteed rare-or-better drop),
  `firstKill` (a table dropped besides the first time a hero slays it), an optional `color` for its name, and
  `phases` (1..5). The first phase starts the fight (`below: 1`); each next begins once its life falls to `below` of
  its maximum (lower each time): every phase passed is entered once, in order, even on overkill, and a killing blow
  enters none. A phase may set the boss's `ai`, plain `attack`, `damage` and `speed` multipliers (0.1..10),
  `palette`, `enrage` (stat changes held while it lasts, up to 8) and its **moves** (up to 4): `{ move, every, first?,
  windup, action, range?, params }` — a `boss_moves` entry started every `every` seconds (first after `first`, else
  `every`) once the boss is free and the hero within `range`, winding up for `windup` seconds while it plays `action`
  (`attack` or `cast`). `summon: { enemies, count, every, first? }` is a `core:summon` move. Core's moves and their
  params (bounded by `BOSS_LIMITS`/`BOSS_MOVE_PARAMS`, checked when the data loads; `damage` is a multiple of the
  boss's blow, up to 10, `type` and `cast` optional): `core:slam` `{ damage, width }` (a mark under the hero that
  strikes when the wind-up ends), `core:sweep` `{ damage, width }` (the same before the boss), `core:barrage`
  `{ damage, width, count, spacing?, stagger? }` (2..5 marks around the hero, each `stagger` s after the last, the last within 10 s of the start),
  `core:spit` `{ damage, sprite, palette?, speed, count? }` (projectiles loosed when the wind-up ends) and
  `core:summon` `{ enemies, count }` (1..4 ordinary enemies rise behind the farthest monster; at most
  `maxEnemiesOnScreen` in play and 6 of one boss alive; they give no xp, drop nothing and fall with their boss). A
  boss room gets the boss its dungeon's `bosses` names for that floor (in order, round again past the end; a tag's
  boss drawn from the room's seed); it waits unseen until the hero is `boss.entrance` columns away, then drops in
  (`core:boss_spawned`), with its life bar on the row under the ceiling. Slain while the hero lives, it drops
  `core:boss`, its `loot` and its `firstKill` spoils, opens the door ahead, and the kill is banked into the hero at
  the next stairs room (or when the delve ends by leaving or dying: a record like experience; abandoning loses it). A
  kill opens no depth: a depth unlocks only when the hero arrives on it. A boss that is not loaded leaves its room
  crossable (warned once). Core ships `core:gravelord` and `core:hollow_king` (the crypt, depths 5 and 10) and
  `core:deep_maw` and `core:drowned_foreman` (the mine), `core:thorn_regent` and `core:barrow_mother` (Thornwood
  Barrow), and `core:crucible_tyrant` and `core:ashen_forgemaster` (the Cinder Vault).
- **`boss_moves`**: a function `(world, call) => void`, added by a script with `api.registries.add`; it runs twice
  per move: `call.stage` `start` (the wind-up begins: lay telegraphs) and `land` (it ran out). `call` is `{ stage,
  move, params, boss, hero, windup (ticks), depth, heroX, front, rng, hazard(x, width, warn, damage, type?),
  projectile(sprite, speed, damage, palette?, type?, behind?), summon(enemies, count) }` (one object, reused: copy
  what you keep): `hazard` lays a telegraphed mark that strikes after `warn` seconds, `projectile` looses one at the
  hero from the boss's front, `summon` raises ordinary enemies; all three are bounded (8 per call, widths, warn
  times, damage and counts pulled into their bounds, NaN read as nothing). A move that throws is warned about, its
  mod is reported with `host:mod_failed` (once) and the boss fights on without it; one that is not loaded does
  nothing (warned once).
- **`enemy_modifiers`**: what makes an elite: `name`, `nameAffix` (the epithet it is called by, a noun: the HUD shows
  `Name «Epithet»` over the nearest elite), `mods` (stat changes on the elite, up to 8), `life`, `damage` and `speed`
  multipliers, `ward` (a share of its life absorbed before life), `leech` (a share of the damage its blows deal comes
  back to it), `onHit` (effects its blows put on whom they damage) and `onDeath` (effects run from it as it dies, its
  entity as `target`: `core:damage_area` strikes the hero near it), up to 4 each, an `aura` model pinned behind it
  at its `feet` point, a `palette` (a `palettes` entry for it and its aura), `loot` (a table rolled when it dies)
  and `weight`. An elite is a base enemy with 1..3 modifiers: its life, damage and xp grow by core's `elite`
  settings and its modifiers (all capped by `ELITE_LIMITS` in `src/mods/core/game/elites.ts`), and it always drops
  `core:elite` besides its own loot. Core ships six: `core:swift`, `core:warded`, `core:volatile`,
  `core:bloodthirsty`, `core:frostbound` and `core:plaguebearer`. An `onDeath` effect that throws unloads the mod that
  registered the effect. A modifier's `onDeath` params that make one of *core's* effects throw (a `range` core's
  `core:damage_area` cannot use, say) are a fault of the modifier's data: core's effect is skipped for that death with
  one warning, the elite dies all the same, and no mod is unloaded or sent `host:mod_failed` (the effect is core's, and
  core is never unloaded; check the log).
- **`backdrops`**: what a dungeon's rooms are drawn against (a dungeon's `backdrop` names one): the ceiling's
  glyphs, sparse wall marks and their density, the floor line's glyph and marks, marks on the ground, their
  colours, and a torch every `torchEvery` columns (`torchPalette` recolours them). Every cell is picked from its
  world column and row, so the walls scroll with the corridor. Core ships `core:crypt_walls`,
  `core:mine_walls`, `core:thornwood_trees` and `core:cinder_halls`; a dungeon whose backdrop is not loaded is drawn plain, warned once.
  Optional layers give it depth, farthest first: `sky`, `deep` and `far` lie beyond the wall, `props` stand on it (arches,
  windows, timber, trunks) and `near` is in front of the fight. With `solid` true the wall hides what is beyond it:
  those layers show only through the holes of the `props`, the cells drawn `□`. Without it (a wood, a cavern) they show
  everywhere. A letter or a line of a sprite, a particle or a nearer layer stands in front of a block or a shade (`█ ▓ ▒ ░`
  and the half and quarter blocks): the block stays behind it as the cell's background, as much of its colour as it
  filled of the cell. Each layer has `glyphs` (1..8 motifs, each 1..15 lines of at most 24 cells joined with `\n`; a space is
  see-through), `density` (the share, 0..1, of its places that hold a motif), `gap` (blank columns a place has besides
  its widest motif, 2 by default; 0 with motifs of one width and density 1 makes an unbroken picture), a `color` (the
  farther off, the dimmer; `near` darker than the ground marks and sparse), `tints` (a colour of its own for a
  character, e.g. `{ "▪": "#6a4a28" }` for lit windows), `rows` (bands of screen rows `[first, last]`: a motif stands on the
  last row of the first band tall enough for it, blank lines counted) and `scroll` (columns it moves for each the camera does, 1 by default).
  `sky`, `deep` and `far` use rows 3..17 and scroll 0..1, slower the farther off (a moon stands still at 0); `props` use
  rows 3..17 and move with the wall; `near` uses rows 1..2 and 20..23 and scrolls 1..3 (a delve shows rows up to 22; the
  panel begins below). Leave `near` at 1: what stands on the ground and moves faster than it seems to slide. `near` never covers a creature, a particle, a number, the blessings or a boss's bar. With reduced
  motion all of them move with the corridor. Torches hang on the bare wall nearest to their place. Without them a backdrop is drawn as it always was.
- **`damage_types`**: `name` and `color`. Core's are `core:physical`, `core:fire`, `core:cold`, `core:poison`
  and `core:shadow`. Damage type `ns:name` has the stats `ns:damage_name` and `ns:resist_name`: a mod that adds
  a type adds those two stats too.
- **`enemies`**: a monster: `name`, `sprite` (and an optional `palette`), `tags`, `loot` (a loot table, an id or a
  tag, rolled when it dies), `life`, `ai`, `attack` (`damage`,
  its damage `type`, `interval` and `windup` in seconds, `range` in columns, and optionally a `projectile` it looses
  (`sprite`, `speed` in columns per second), a `hazard` it calls down on the hero's spot instead (`warn` seconds of
  telegraph, its `width` in columns marked on the ground with `core:hazard_mark`), and `cast`: effects its blows put on the hero), `speed` (columns per second), `xp`,
  `armour`, `resist` (damage type id → resistance as a share, e.g. `{ "core:poison": 0.5 }` halves poison; it is set
  on that type's `ns:resist_name` stat, capped like the hero's) and `hitEmitter`. Room packs name enemies by id or tag:
  core's tags are `#core:enemies`, `#core:undead`, `#core:undead_archers`, `#core:vermin`, `#core:oozes`,
  `#core:bats`, `#core:miners` and `#core:cultists`, and, for the two of each dungeon that come from depth 2 on, `#core:crypt_schemers`,
  `#core:mine_schemers`, `#core:thornwood_schemers` and `#core:cinder_schemers`. Life, damage and xp grow with depth by the dungeon's `scaling`.
- **`ai`**: a function `(world, entity) => void` run each tick for every enemy whose `ai` names it, added by a script
  with `api.registries.add`. Before it runs, combat has written the enemy's `core:fighter` view of the line (`aggro`,
  `gapAhead`, `heroGap`, `queue`, `standOff`, `inLine`); it sets `advance` (step towards the hero) and `strike` (start
  an attack when one is allowed). Core's are `core:melee`, `core:ranged` and `core:caster`, and six that do more, with
  numbers from the enemy's optional `behaviour`: `core:bomber` walks up, winds up its attack and falls, and wherever and
  however it falls leaves a hazard (`burst`: `width`, `warn`, `damage` times its blow); `core:splitter` fights like
  melee and leaves smaller ones of itself (`split`: `count`, their `life` and `damage` as shares of its own, their
  `sprite`) that do not split and give no xp and no drops; `core:lurker` lies unseen and untouchable, in nobody's way,
  until the hero is within `lurk.reach` (or nobody else is left and the hero stands still), then rises (its model's `cast`, if it has one) and fights like melee, its
  first blow with `lurk.windup` and `lurk.damage` times its attack's; `core:charger` stands `charge.from` columns off
  and, with nobody of its side between, plays its `cast` for `charge.windup`, rushes at `charge.speed` and strikes as it
  arrives, then recovers for `charge.recover` (a stun, or someone stepping between, ends the rush with no blow);
  `core:warder` fights like melee but takes the front from those it comes up behind, and while it lives a blow from the
  hero's side on an enemy behind it loses `guard.share` (the largest of several, the blow still doing at least 1; never on
  a warder or a boss, nor of poison); `core:mender` stands `mend.keep` columns off and every `mend.every` seconds gives the ally worst off (below
  `mend.below` of its life, within `mend.range`, never a boss or another mender) `mend.share` of its maximum life after its attack's
  wind-up, and once only menders are left in sight they all fight like melee and mend nobody. A boss whose phase names `core:bomber`, `core:charger`,
  `core:warder` or `core:mender` fights like melee. An enemy whose `ai` is not
  loaded uses core's one for its role, warned once. An `ai` that throws unloads its mod (`host:mod_failed`) and its
  enemies fall back to core's. No `ai` can hold a room forever: an enemy standing beyond where the hero can reach
  from its last spot in the room is walked in whatever its `ai` says and whether or not it has noticed the hero, and a
  fight in which for 60 seconds no blow lands, the hero does not move and no enemy comes closer draws every enemy of
  the room to the hero (warned once).
- **`core:restore`** `{ life?, mana? }` gives the target those shares of its max life and mana (none to a fallen
  hero); core's trees use it `onKill`.
- **Effects** for `cast`: core adds `core:poison` (`{ dps, seconds }`, damage over time) and `core:chill`
  (`{ slow, seconds }`, a share off speed and attack pace, at most 0.75). Attack speed and chill change the time
  between attacks only; a wind-up always takes its own `windup`, so a blow lands as its animation shows it.
- **Effects** for skills (a skill applies its effects with the caster as `target`; times in seconds, distances in
  columns): from the caster on its foes, dealing `damage` times the caster's own blow, as damage `type` when given
  (else as the blow's own types), putting `cast` (effects such as `core:stun`, `core:chill`, `core:poison`) on whoever
  they damage, with an optional `emitter` for their burst: `core:damage_area` `{ range, damage, type?, cast?,
  emitter? }` (every foe within `range`), `core:damage_target` (the same params; the nearest foe within `range`),
  `core:projectile` `{ sprite, palette?, speed, count?, damage, type?, cast? }` (up to 5 projectiles that strike the
  first foe in their way); and `core:summon` `{ enemy, count?, seconds }` (up to 4 of the `enemies` entry `enemy` as
  allies: they stand behind the hero, are never targeted, strike the nearest monster within their attack's range of
  the hero's front with that entry's attack, and leave after `seconds`; core's are `core:barrow_shade` and
  `core:grave_wisp`, in no room's tag). On the target itself: `core:shield` `{ amount, seconds }` (absorbs `amount`
  times its max life of damage before life), `core:heal` `{ share }` (never past the maximum), `core:buff` `{ stat,
  op, value, seconds }` (a stat modifier, `op` `flat`, `add_pct` or `mul`; the same stat and op renewed, not
  stacked) and `core:stun` `{ seconds }` (no step, no attack, no skill; the wind-up in progress is lost); and
  `core:taunt` `{ seconds }`: cast by the hero's companion (its ability), blows aimed at the hero land on the companion
  for `seconds` while it has life; cast by anyone else it does nothing. Their params
  are bounded (`SKILL_LIMITS` in `src/mods/core/game/defs.ts`): a skill whose core effect params are out of bounds is
  refused when it loads, and after rank scaling they are pulled back into bounds.
- **`items`**: an item base: `name`, `slot` (`weapon`, `offhand`, `helm`, `armour`, `amulet` or `ring`), `twoHanded`
  (a two-handed weapon takes the off-hand slot too), `implicit` (modifiers every item of the base has: `{ stat, op,
  value }`, `op` `flat`, `add_pct` or `mul`), `icon` (one glyph: in the bag and on the floor), an optional `sprite` (a
  model drawn on the hero: a weapon at its `hand` point, an off-hand at `offhand`, a helm at `head`; held items play
  the hero's actions frame for frame, see [Sprites](#sprites); a base without a model shows nothing) and `palette`,
  `minIlvl`, `weight` (how often it drops) and, for a weapon, `weapon`: `damage` `[min, max]` of a damage `type`
  (its middle is added to the hero's damage stat of that type, so percentages and multipliers scale it with the rest;
  each blow then adds the roll's offset from the middle unscaled, so the blow varies by the weapon's own spread), `interval` and `range`, and an optional `projectile`. A weapon replaces the class's
  attack (its wind-up stays the class's, never longer than the weapon's interval). Put a base in `#core:items` to
  let core's tables drop it. Core ships 18 bases.
- **`affixes`**: a rolled modifier: `name` (prefixes are named as titles, "Bonebiter"; suffixes as "of …" phrases,
  "of Embers": see names below), `kind` (`prefix` or `suffix`), `slots` it may roll on, optional `itemTags` (only
  bases in one of these tags), `minIlvl`, `weight` and `mods` (`{ stat, op, range: [min, max] }`; whole-number
  ranges roll whole numbers, others to hundredths). Magic items have 1–2 affixes (at most one of each kind), rare
  3–4 (at most two of each kind). Items keep their rolled values, but whenever an item is loaded its rolls are pulled
  into its affixes' ranges as they are now: a mod update that narrows a range changes the items already rolled (and a
  widened range leaves them as they were). Core ships 30.
- **`uniques`**: a hand-made item: `name`, `base` (an id or tag of bases it can be), `minIlvl`, `weight`, fixed
  `mods` (`{ stat, op, value }`), optional `onHit` (effect specs put on whoever the wearer's blow damages, like a
  skill's), `flavour` and `palette` (recolours the base's model). Core ships 8.
- **`materials`**: crafting materials that drop: `name`, `icon` and `color`. Core ships `core:bone_dust`,
  `core:iron_scrap`, `core:ember_shard` and `core:oath_mark` (Oath Marks, rare, spent on a companion's ranks).
  Marks drop from their own tables (`MARK_LOOT` in `src/mods/core/delve/loot.ts`): every foe slain rolls
  `core:marks_foe` (not a summoned one, and not the boss), every elite `core:marks_elite` too, and a boss
  `core:marks_boss` (instead) only when the hero lived through the tick it fell; they roll with their own Rng, forked
  from the delve's seed, so no other drop moves. A hero who falls loses `floor(n × death.lossShare)` of the `n` marks
  found in the delve, as of any material (the share is core's setting, default 0: a death takes nothing). Patch these
  tables to change how often marks drop.
- **`loot_tables`**: what a slain enemy drops (its `loot` names a table or a tag of tables; every table in a tag
  rolls). `chance` (0..1) that it drops anything (grown per depth by `chancePerDepth`, default 0: `min(1, chance × (1 + chancePerDepth × (depth − 1)))`), `rolls` (`[min, max]` draws) and weighted `entries`: `gold`
  (`amount`), `material` (`material`, `amount`), `item` (`items`: an id or tag of bases, default `#core:items`;
  optional `minRarity`; `ilvlBonus`), `table` (another table's rolls) or `nothing`. Tables are bounded
  (`LOOT_LIMITS` in `src/mods/core/game/loot.ts`): at most 32 entries, 6 draws, 12 drops per roll, a table may
  name tables (itself included) only 4 deep, and one roll does at most 256 units of work (each table rolled and each
  entry drawn, `maxDraws`): a tag of tables that draw the tag again is cut short there, with one warning. Core ships `core:gear`, `core:foe`, `core:swarm`, `core:strong_foe`,
  the chests' `core:hoard` and `core:cursed_hoard`, every elite's `core:elite` and `core:plague_hoard`, the marks'
  `core:marks_foe`, `core:marks_elite` and `core:marks_boss`, and the later dungeons' own.
- **`vendors`**: a post in the hub's town: `name`, `desc` (the line under the town while it is chosen), `sprite` and
  optional `palette` (the model standing at the post), `order` (left to right; ties keep registry order) and optional
  `x` (its column in the town), `screen` (the screen Confirm opens with `{ vendor: <its id> }`, default `core:shop`),
  and for the shop: `stock` and `services`. `stock` is what it sells: `table` (a loot table or tag, rolled `size`
  times, 0..8, the first item of each roll a ware), `markup` (≥ 1: price = the item's worth × markup),
  `ilvlPerDepth` (item level per depth of the hero's deepest depth reached anywhere) and `ilvlBonus`. `services` are
  data, each a `type`: `sell` (`share`, 0..1, of an item's worth), `upgrade` (`gold` and `materials` as
  `{ base, growth }`: base × growth^rank, and the `material` it takes), `reroll` (`material`, `amount`, `gold`),
  `salvage` (`yields`: rarity → `[{ material, amount }]`), `potion` (`field` `heal` or `charges`, `step` a rank,
  `max`, `gold` as `{ base, growth }`) and `tonics` (an id or tag of `tonics`). Numbers are bounded by the schema
  (`VENDOR_LIMITS` in `src/mods/core/game/vendors.ts`): no price can be negative or not a number. A mod's vendor whose
  screen is not registered is not opened: the player is told and the town stays, nothing more. A screen that throws as
  it opens is closed again, the player is told, the town stays, and its mod is reported as failed (`host:mod_failed`). Core ships `core:stash`, `core:smith`, `core:alchemist`, `core:campfire` (the bag), `core:mentor` and
  `core:portal`; at most 12 posts stand.
- **`tonics`**: a one-delve draught the Alchemist sells: `name`, `icon`, `desc`, `price` and stat `mods`. A hero
  carries at most `TONIC_SLOTS` (2), each once; they are drunk when the next delve starts (stat source
  `core:tonic`, gone when it ends). A tonic of a mod that is not loaded waits, untouched. Core ships
  `core:marrow_draught`, `core:cinder_tincture` and `core:magpie_cordial`.
- **`companions`**: a second fighter a hero swears to (the game controls it): `name`, `desc`, `sprite`, optional `palette`,
  `life`, optional `armour` and `resist`, an `attack` (melee, a `projectile` or a `hazard`, as an enemy's, its `damage`
  the number at hero level 1), `hitEmitter`, and `growth` (`life` and `damage`: the share added per hero level above 1).
  `ranks` has three lines the hero buys with Oath Marks (`core:oath_mark`): `vigour` (life) and `arms` (damage), each
  `{ max, perRank, cost }`, and `ability`, `{ max, cost }`; a rank costs `ceil(base × growth^rank)` marks (`cost` is
  `{ base, growth }`). `ability` is its own skill: `name`, `desc`, `cooldown`, `reach` (columns to the nearest foe within
  which the game casts it), `effects` (as a skill's, bounded the same) and `perRank` (added to the named numeric params
  of the effects per ability rank above 1). Numbers are bounded by the schema (`COMPANION_LIMITS` in
  `src/mods/core/game/companion.ts`). A tree node swears the hero to one with `grants: { companion: <id> }`; the sworn
  node is permanent (the Mentor will not refund it) and a hero keeps its companion's ranks even when the entry is not
  loaded or its caps were lowered (they are clamped in use, never rewritten). Core ships `core:shieldbearer` (the
  hexwright's) and `core:lantern_archer` (the warden's).
  In a delve the companion is a unit of team 0 (`core:pos`, `core:unit`, `core:fighter`, whose `def` is its
  `companions` id; never in the enemies' line), standing `companion.gap` columns behind the hero (the hero's allies
  line up behind it). It attacks the nearest enemy within its attack's range of the hero's front by the combat rules,
  casts its ability (rank 1 or more) when a foe is within `ability.reach` of the hero's front and its cooldown is over
  (a wind-up as long as its attack's, its `cast` played; its effects run with the companion as caster), can be hit by
  monsters' hazards and by blows a taunt turns onto it, and is stunned, poisoned and chilled like any fighter. At 0
  life it falls (no xp, no loot, never `core:killed`, never the end of the delve) and returns on entering the
  `companion.downRooms`-th room after, with `companion.returnLife` of its life. A level reached raises its life,
  keeping its share. Its kills give the hero their xp; the hero's on-kill effects run only for the hero's own blows.

**Items.** An item is stored as ids plus what was rolled for it: its base, item level, rarity, a unique's id, its
affixes' ids and rolled values, its upgrade level and, in the bag only, `junk: true` when the player marked it as junk
(the bag's `junk` key; wearing it, putting it in the stash or setting it aside drops the mark) — never a copy of the
definitions. A drop's item level is the
depth times the dungeon's `scaling.ilvlPerDepth` (plus the entry's `ilvlBonus`, 1..100); the base, the affixes and
the unique must have `minIlvl` at most that. Rarity is weighted by core's settings (`loot.rarity`), the non-common
weights growing with the finder's `core:find_items`; gold grows by `loot.goldPerDepth` per depth below the first and
by `core:find_gold`. The roll order is fixed and part of the deterministic simulation: a table's `chance`, its number
of draws, per draw the entry and then that entry's own rolls (gold: its amount; a material: its amount; an item: its
base, rarity, then a unique's entry or the number of affixes, each affix and its values in order; a table: its own
rolls, depth first). Worn items apply their modifiers through the stats system, each slot its own source
(`equip:<slot>`), so taking an item off leaves nothing behind.

Names read naturally in every language because no word has to agree with another: a common item is its base's
name; a unique its own; a rare item with a prefix is its base followed by the prefix as a title in quotes
(`item.titled`: Barrow Blade “Bonebiter”, Курганный клинок «Костогрыз»); otherwise a suffix's "of …" phrase follows
the base (`item.of`: Pot Helm of the Owl, Шлем-котелок совы — a genitive fits any noun); a magic item with only a
prefix uses the title. Name your prefixes as titles and your suffixes as "of …" phrases (and their translations as
nouns and genitive phrases).

### The hero in a character slot

Core keeps each character's hero in its slot's `hero` field (see [Saved data](#saved-data)) as its own
versioned value `{ v, data }` (`HeroSaveDef` in `src/mods/core/game/hero.ts`, version 10): level, experience
(toward the next level), gold, materials, tree ranks (`tree`, node id → rank), the three skill slots (`skillSlots`, skill ids or null; a skill whose
mod is not loaded stays there and its key does nothing until the mod is back) and `skillsSlotted` (false until the
slots were first filled: the next delve fills them with the class's `skills`), equipment and bag (items stored as ids
plus their rolled numbers, see Items above; the bag has `BAG_SIZE` = 24 cells), the potion, the deepest depth reached per dungeon, and `checkpoint`: the delve in
progress as of the last stairs room reached (`{ dungeon, depth, banked }`, null between delves), and `bossKills`
(boss id → times this hero slew it; version 4 added it, empty for older heroes); version 6 added `delves` (delves
settled), `tonics` (tonics bought for the next delve) and `shop` (vendor id → the places of its stock bought since the
last delve); version 7 lets a bag item carry a junk mark (none marked in older heroes); version 8 added `auto` (which skill slots and whether the potion use themselves; all on for older heroes); version 9 added `companion` (`{ id, vigour, arms, ability }`: the sworn companion's definition id, null until sworn, and the ranks bought; none for older heroes); version 10 added `conveniences` (`{ speed2, speed3, autoUse }`, bought at the Mentor for the gold of core's `conveniences` settings; all owned by older heroes, none by a new one, whose auto flags are off). *The purse rule*: gold and each material are whole numbers from 0 to `PURSE_MAX` (999 999 999); a stored
value that is not a finite number becomes 0, one out of range is clamped (a negative one to 0), and a material at 0
is dropped. Gains past the top are clamped, and the summary and `delve_end` report what the purse took as `kept` and the rest
as `lost`; a sale or a salvage that would pass it is refused (`purse_full`), so an item is never given up unpaid. `hero: null` is a
character not played yet; core gives it a new hero when it is first opened. Its shape is part of core's version.
Version 5 dropped stored skill points: a version-4 hero keeps its level (1 if not a whole number ≥ 1) and its
experience is then levelled up by the default curve.

**Progression.** Each kill gives the hero the enemy's xp (scaled by depth) at once, in the simulation (the same at
any game speed, drawn or not). Xp is never banked or lost: a delve that ends `left`, `died` or `closed` keeps every
level and point earned; only a game closed mid-floor (storage holds the hero as of the last stairs) loses what came
after those stairs. Reaching `xpForLevel(level)` = round(`xpBase` × level^`xpExponent`) (50, 1.25: 50, 119, 197, … 889
at level 10; about a level a floor early, slower later) levels up, up to `maxLevel` (60), all in core's settings
under `progression`. A level-up sets the class's stats for the new level at once and refills life and mana — unless
the hero has already fallen (a level never lifts a fallen hero) — shows "LEVEL UP", and sends `core:level_up`. Points
are not stored: a hero has (level − 1) × `pointsPerLevel` and has spent the ranks × cost of its tree. At the Mentor
(`core:mentor`, the hub's third post) the player takes a rank (its `minLevel`, `requires` and points allowing),
refunds one for `refundGoldPerLevel` × level gold (not the last rank of a node a taken node requires; a skill
forgotten that way leaves its key), and puts the known skills on keys 1–3.

*Loading a tree* (whenever the hero is loaded, one rule, the player told once for each cause: refunds change what is stored,
set-aside ranks are told once a session for each, again only if one comes back and is set aside anew): level and xp are pulled into range;
a rank of a node whose mod is not loaded is set aside untouched in `tree` and counts 1 point a rank, and comes back
with its mod; a rank of an unknown node of a loaded mod, or above a node's `max`, is refunded; then ranks whose
`requires` (or one that names no node) or `minLevel` no longer hold are refunded, and while more points are spent than earned, set-aside ranks go
first, then the latest nodes of the tree; a key holding a skill the hero no longer knows is emptied (a skill of a mod
not loaded stays). Nothing is ever granted.

A delve itself is not saved. At every stairs room what the delve has found goes into the hero, the checkpoint is
recorded and the game saves. A depth unlocks as a starting depth when the hero arrives on it (`unlocked` is the
deepest depth reached), and the hero is written then. A hero loaded with a checkpoint was closed mid-delve: the hub,
or the start of the next delve, ends that delve as `closed` — it keeps what was banked, what was found after those
stairs is gone, and nothing else is lost (the checkpoint's dungeon need not be loaded).

Items picked up go into the bag at once, and `found.items` counts them; like the rest, they reach storage at the
next stairs room or at the end. Leaving by the stairs or dying keeps them; abandoning (or closing the game) loses
the items picked up since the last stairs, wherever they are by then (bag or worn). A boss slain goes the same way:
banked at the next stairs room, kept when the delve ends `left` or `died` (even if the hero fell after winning the
fight), lost when it is abandoned. It unlocks no depth: that happens only when the hero arrives on the next depth.

**Items set aside.** Whenever a hero is loaded for play (the hub, the bag from the hub, the start of a delve), its
items are fitted to the content loaded now. An item whose base, unique or any one affix is not loaded, or that
cannot be as stored (more affixes than its rarity has, or more of one kind), is moved whole — every roll kept — into the slot's
`parked` list as `{ v, data: { kind: 'core:item', from, item } }` (`ParkedItemDef`, version 1; `from` is `bag` or
the slot it was worn in); it is never deleted and never shown as a broken row. Once it can be read again (its mod
is back) it returns exactly as it was: to the slot it was worn in when that is free (and the two-handed rule allows
it), else to the first free bag cell, else it stays aside until there is room. The account's `stash` is fitted the
same way: its entries (`StoredItemDef`, version 1: one item each) that cannot be read move untouched to
`parkedStash` and come back with their mod. The player is told how many items were set aside, and apart from those
how many cannot be read as stored (they stay aside: no mod brings them back), how many were set aside for want of
room (a bag cell, or a place in the stash past its 48: told once, back when there is room), and how many came back. Kept
items are untrusted too: their level and rolls are pulled into range and extra rolls dropped, an item worn in a slot
that does not fit it (or an off-hand beside a two-handed weapon) goes to the bag, and a bag of the wrong length is
made 24 cells long, what does not fit set aside from the bag until there is room — nothing is lost. Entries of
`parked` that are not core's items are left alone; an exported character carries what it has set aside.

### Screens and events

`core:hub` is where a loaded character lands (Play in the main menu, or creating a character); Esc returns to the
main menu. It is a town: a row of houses, the `vendors` posts standing before them by `order`, each named under it,
and the hero, who walks along the street to the post chosen (←/→, wrapping; the cursor starts at the Portal). Confirm
opens the post's screen; B opens the bag. Above: the hero's level, its xp toward the next level, its gold and
materials, unspent points and the tonics waiting for the next delve. Core's posts:

- **Stash** (`core:stash`): the account's stash, shared by every character, `STASH_SIZE` (48) places. Confirm moves
  the selected item between the bag and the stash; the hero and the stash change together and are saved in one write,
  so an item is in exactly one place whatever happens next. A full stash or bag refuses, saying why. An exported
  character carries its own slot only (hero, bag, worn and its `parked` items), never the stash: importing an older
  copy of a character brings that copy's gear, like any backup, but nothing in the stash is copied. So an item moved
  to the stash after the export exists twice once that export is imported again: in the stash and in the imported
  character's bag or worn gear. Nothing removes the copy; take care, or empty the stash of it by hand.
- **Smith** and **Alchemist** (`core:shop`, any vendor that is only data): the wares, then the potion's ranks, the
  tonics and the item services, each with its price; the selected ware is described and compared with what is worn.
  Item services open `core:bag` on the item to sell, upgrade, reroll (the affix is chosen first) or salvage. A worn
  item can be upgraded or rerolled but not sold or salvaged (take it off at the Campfire first); a unique is sold or
  salvaged only on a second Confirm. Beside the sell and salvage services, *Sell marked* and *Salvage marked* (with
  the count) do it for every bag item marked as junk at once, after a second Confirm: all of them or none (a purse
  that cannot hold the whole sum or yield refuses the lot). Every purchase is checked before anything changes (gold, materials, a free bag
  cell), then written and saved at once; a refusal changes nothing and says why. Prices come from the vendor's data
  and core's `economy` settings (an item's worth: (`valueBase` + `valuePerIlvl` × item level) × its rarity's factor;
  upgrades add nothing to it). *Stock* is rolled from the hero's settled-delve count, its slot and the vendor's id (two characters are offered different wares), so reloading
  shows the same wares; a place bought stays sold (`shop` in the hero) until the next delve is settled (left, died or
  closed), which rolls new wares. An upgrade (up to +10) makes the item's own numbers (implicits and weapon damage)
  10% stronger a rank; affixes stay as rolled. A reroll replaces the chosen affix with another of its kind that fits
  the item (or the same one rolled anew when there is none).
- **Campfire** (`core:bag`): wear and take off gear; mark bag items as junk (`J` by default) for the Smith.
- **Mentor** (`core:mentor`): the skill tree (see Progression above). `companion` (C by default) opens the
  companion's sheet (`core:companion`): the sworn companion, its life and damage now, its ability, and its three lines
  of ranks (vigour, arms, the ability) with what the next rank gives and what it costs in Oath Marks; `confirm` buys
  one. A companion's text translates as other content: `companions.<name>.name`/`desc`, and its ability's
  `companions.<name>.ability.name`/`ability.desc`. `speed` (Tab by default) opens the sheet of what is learnt once for
  gold (`core:training`, `src/mods/core/game/conveniences.ts`): Quick step (2×), Quicker step (3×, after Quick step)
  and Trained hands (auto-use of the skills and the potion), at the prices of core's `conveniences` settings.
- **Portal** (`core:portal`): the `dungeons` loaded, each with the deepest depth reached or what opens it (a dungeon
  of a mod that is not loaded is not listed); ↑/↓ chooses an open one, ←/→ the starting depth, 1 to the deepest
  reached (the deepest first; a boss floor names its boss and how often this hero slew it). Confirm starts the
  delve (`core:start_delve`).

`core:summary` opens over the town when a delve the player played ends: the dungeon and how it ended, the depths,
the time, the foes slain, levels gained, bosses slain, and what was kept and lost, from `core:delve_end` (the same
numbers the hero was settled with). For `SUMMARY_GUARD` (0.75 s) keys do nothing, so a key still held from the delve
does not skip it; then Confirm or Esc returns to the town. It is shown once, and only for the character that delved. A delve ended because the game was closed mid-floor is
settled when the hero is next loaded, without a summary.

After a fall the hero goes back in by itself: the summary counts `death.retrySeconds` (5; 0: it waits for a key, as
above) and then starts a new delve at depth 1. Its dungeon is the last one in the Portal's order that is open to the
hero and names an `unlock`, or the one it fell in (`retryDungeon`, `src/mods/core/game/portal.ts`), so a dungeon that
is open from the start, a mod's own included, is retried only by a hero who fell in it. Confirm goes in at once, Esc
returns to the town instead (by touch: a tap on the hint row's "to the town", or a long press; a tap elsewhere goes
in), other keys do nothing, and the count stands still while the window is portrait. A death
takes nothing unless `death.lossShare` is above 0; only then does the summary say what a fall takes.

`core:bag` (the `bag` key, B by default, from the hub or the delve; listed in Settings → Controls) shows the worn
slots, the bag and the selected item: its name in its rarity's colour, its base numbers, its affixes with their
rolled values, on-hit effects and flavour, and for an item in the bag how wearing it would change the stats against
what is worn there. Confirm wears or takes off; X twice throws an item away. Opened over a delve it holds the
simulation; what changes there applies to the hero at once (stats, attack, the models it wears) and is written at the
next stairs or at the end. In the hub every change is written and saved at once.

**Drops.** A slain enemy rolls its `loot` with the delve's own drop Rng (forked from the delve's seed and used by
nothing else: the same seed and choices drop the same things at any game speed, drawn or not). What it drops lies
on the floor where it fell, one column apart, never past where the hero stops in that room. The hero picks up what it
reaches (core's `core:loot` system, order 17: after the fight, before the room flow), in the order dropped. Gold and
materials count as found; an item goes into the first free bag cell. Of two items reached on one tick with one free
cell, the one dropped first goes in; what lies where the hero stops at the stairs is picked up on that tick and counts
as found by those stairs. Whatever is still on the floor when the hero enters the next room is gone.

*The full-bag rule:* an item is never lost without the player being told, and the notice promises only what holds. A
full bag leaves the item on the floor with one notice naming it and saying it lies on the floor of this room. Until
the hero leaves that room, a cell freed in the bag picks it up — when the bag closes, before anything else happens
(the bag holds the simulation), or on any later tick in the room. Every way out of a room keeps that promise: walking
through a single door, the item can be taken until the hero is through (the bag opens at any moment); at a fork, the
stairs or a feature's choice the simulation is held and the bag opens from the choice screen; choosing a door walks the
hero to it, picking up on the way; descending or returning to the hub by the stairs picks up once more first; a feature
being used or offered leaves the hero in the room. Abandoning (the pause screen says so) or closing the game loses
what the delve found since the last stairs, picked up or not; a fallen hero picks nothing up, on the tick it falls or
after, and the delve ends as died. When the floor already holds 64 drops, a new one is picked up at once if it can be,
else it is lost with a notice saying so.

`core:delve` is the delve being played: the hero walks right through the rooms of a floor on its own; at a fork
`core:fork` asks which door to take (the simulation is held meanwhile), at the stairs whether to descend or return
to the hub (with the cursor on the best answer, which is taken by itself after `fork.seconds`); `pause` opens `core:pause` (Resume, or Abandon delve, which ends it as `closed`); `speed` cycles the
game speeds of core's settings (`speeds`, default 1×, 2×, 3×) that the hero owns (above 1× they are bought at the Mentor); `skill1`–`skill3` (keys 1, 2, 3) cast the slotted
skills and `potion` (Q) drinks the potion; `bag` (B) opens the bag (`potion.heal` of max life; `potion.charges` per delve, at most one every
`potionCooldown` seconds, refused at full life). A key does something only while the delve is walked: pressed while
paused, at a fork or the stairs, or while the hero falls, it does nothing and is not kept for later. A skill starts
when the hero has its cost in mana (exactly the cost is enough; mana regenerates by `core:mana_regen` per second up to
`core:mana`), is not stunned, casts nothing else and the skill's cooldown is over; it winds up (the hero's own attack
waits), lands its effects, and only then spends its mana and starts its cooldown (less `core:cooldown_rate`). A skill of nothing but
heals is refused at full life (the HUD says "full life"), as the potion is. A key
pressed during another skill's wind-up is refused, never queued; of two keys on one tick the lower slot casts. A
refused key blinks its slot in the HUD. Each slot and the potion also has an auto flag, saved with the hero (`auto`;
all off for a new hero, until auto-use is bought at the Mentor, which turns them on): an auto slot casts by itself on a
tick its key would be accepted and the cast is worth it (an
attack with an enemy within its reach (a projectile's reach is `autoUse.projectileReach`, 30 columns), a heal below
`autoUse.healBelow` of max life (0.5), a shield, buff or summon not already holding with an enemy within
`autoUse.supportReach` (12 columns)), slot by slot, lower slots first: a slot whose key was pressed on that tick
casts by its key (and is not also cast by auto), else its auto may cast it; the potion drinks itself below
`autoUse.potionBelow` (0.35). A skill is judged by its effects (`autoProfile`, `wantsCast` and `wantsPotion` in
`src/mods/core/game/autoUse.ts`, pure): with one of `core:damage_area`, `core:damage_target` or `core:projectile` it is an attack; of nothing but `core:heal` a heal;
anything else (a mod's own effect too) is a support skill, which holds for its effects' longest `seconds` param. A
skill none of whose effects is registered never uses itself; its key still tries it. The numbers are core's
settings under `autoUse`, shown in Settings like any other. Auto never refuses, so an unusable slot never blinks. `auto` (T)
turns every flag off (any on) or on (all off) and sends `core:auto_toggled`; the Mentor toggles one slot's (T) or the
potion's (Q); the HUD marks auto slots with "•" after the key. Core's settings also hold `heroScreenX`,
`walkSpeed` (columns per second), `engageRange`, `doorSpacing`, `doorLead`, `fork.seconds` (3: how long a choice at a
fork, the stairs or a room's feature waits before its best option is taken by itself; moving the cursor stops the
count for that choice, 0 turns it off), `doorOrder` (the kinds of door, most wanted first: `stairs`, `treasure`,
`shrine`, `rest`, `elite`, `fight`; a kind not listed, `cursed` or a mod's own, comes last), `rest` (`lifeAtMost` 0.5,
`manaAtMost` 0.5: a rest is needed with this share of life or of mana left, or less; a rest that is needed is the
best door whatever else the fork offers, and `fight` then comes before `elite`; one not needed comes after `fight`;
`bestDoor` in `src/mods/core/game/doors.ts`). Of what a feature offers to choose from, the best is the one the hero
holds the least of: a blessing it does not have before one that is running, of equals the one marked `auto`
(`bestOffer`),
`death` (`retrySeconds` 5, `lossShare` 0: the share of the gold and materials found that a fall takes; it was
`deathLossShare`, 0.5, before core `0.2.2`, and a value stored under the old name is ignored), `conveniences` (the
Mentor's prices in gold: `speed2` 40, `speed3` 120, `autoUse` 60), and for fights
`meleeSlots` (how many enemies strike the hero at once up close; the rest queue behind), `queueGap` (columns between
queued enemies), `maxEnemiesOnScreen` (the rest of a room wait and come in as others fall), `aggroRange`,
`armourScale` (armour `a` keeps `armourScale / (armourScale + a)` of physical damage) and `deathPause` (seconds the
hero's death plays before the delve ends), `featureLead` (columns the hero stops before a room's feature), `elite`
(an elite's `life`, `damage` and `xp` as multiples of its base enemy's: 2.5, 1.3, 3), and for drops `loot.rarity` (each rarity's weight: common 100, magic 30,
rare 8, unique 1.5) and `loot.goldPerDepth` (0.15).

**Components** (core's public contract; reach them with `world.entities.component(name)`):

| Component | Fields | |
| --- | --- | --- |
| `core:pos` | `{ x, w }` | a unit's world column (its anchor) and width along the corridor |
| `core:unit` | `{ team, sprite, engaged }` | a creature: `team` 0 the hero's side (the hero, its companion, its allies), 1 the monsters'; its scene instance (or null); whether it stands and fights |
| `core:fighter` | `Fighter` (`src/mods/core/delve/components.ts`) | a creature that fights (the hero, its companion and every enemy): `life`/`maxLife`, its `def` and `ai`, attack timing (`cooldown`, `windup` in ticks, -1 when not attacking), `target`, poison, chill, `shield` and `stunTicks`, `summoned` and `hidden` (a lurker not yet risen: not in the line, not to be struck), and the line fields an `ai` reads and writes |
| `core:skills` | `HeroSkills` (`src/mods/core/delve/components.ts`) | on the hero during a delve: `mana`, the `slots` (each its skill, `cooldown` in ticks, and the last refusal), `casting` (the slot winding up, -1: none) and `windup`, `potions` left and `potionCooldown` |
| `core:delve` | `DelveState` (`src/mods/core/delve/components.ts`) | the delve in progress, on one entity: `dungeon`, `depth`, `seed`, `floor` (the plan), `room`, `roomStart`/`roomEnd`, `phase` (`walk`, `fight`, `fork`, `stairs`, `offer` (the player chooses at a room's feature), `use` (the hero stands at it while it acts), `dying`, `ended`), the room's `feature`, `featureX` and `featureStep` (`none`, `ahead`, `done`), `found` (`{ gold, materials, items, xp }` since the delve began), `foundItems` (the items picked up, in order), `checkpoint` |
| `core:elite` | `Elite` (`src/mods/core/delve/components.ts`) | on an elite enemy: its modifiers (`mods[0..count)`), `leech`, the effects its blows `cast`, its `aura` sprite |
| `core:boss` | `Boss` (`src/mods/core/delve/components.ts`) | on a boss (also a `core:fighter`, whose `def` is its `bosses` id): `def`, `awake` (it has entered), `intro` (ticks it still stands), `phase`, `move` (the move winding up, -1: none) and `moveTicks`, `timers` |

The companion is not a component of its own: find it as the unit of team 0 whose `core:fighter` `def` is a
`companions` id (`core:companion_joined` and `core:companion_returned` name its entity). Inside core its part of the
fight is `Combat.companion` (`attack.ts`, set by `companion.ts`: `begin`, `land`, `status` and `deaths` at their steps
of the tick), and a taunt is the delve context's `ctx.guard` (`{ e, ticks }`: while `ticks` runs and fighter `e` has
life, `deal` turns a blow aimed at the hero onto `e`); neither is reachable from a mod's script, which sees the
companion through the components and events above.

A room with a unit of team 1 in it is fought (`phase` `fight`) until none is left: the hero does not leave it, and
stops while one is within `engageRange` columns. Add the gold, materials, items and experience a delve finds to
`found`.

Fights run in the simulation (`core:combat`, order 15), never in the drawing: the hit rolls come from the delve's seed,
so the same seed and choices give the same fight at any game speed. A blow lands when its wind-up runs out; a hit is
rolled as block (nothing gets through), then critical, then armour (physical only) and the target's resistance to the
damage type (capped at 75%; negative resistance adds damage); at least 1 gets through an unblocked hit. Everything due
on one tick lands, then deaths are checked once: if the hero falls on that tick the delve is lost (`died`), even if
the last enemy fell too or the hero was leaving the room. The outcome is settled at once (`phase` `dying`); the
death plays for `deathPause` seconds, then `core:delve_end` is sent. A room's feature acts after the fight's death
check (system `core:features`, order 19): a hero who falls on the tick it reaches a shrine, or on a tick a rest would
heal, uses nothing then; and the hero never walks out of a room with its feature still ahead, so a cursed chest's
guardians loosed as the hero reaches the end of the room are fought there first.

| Event | Payload | |
| --- | --- | --- |
| `core:start_delve` | `{ dungeon, depth?, seed? }` | send it to start a delve for the active character (as the hub's post does) |
| `core:delve_start` | `{ slot, dungeon, depth, seed }` | a delve began |
| `core:room_entered` | `{ index, kind }` | the hero entered room `index` of the floor plan; spawn its monsters and features now |
| `core:room_cleared` | none | the room the hero is in has no monster left and its feature (if any) is done with; once per room (a cursed chest's guardians, let loose after the hero came in, are part of the room's fight, so it is not sent when they are let loose and again when they die) |
| `core:fork` | `{ doors }` | the hero waits at a fork; `doors` are the kinds behind the doors |
| `core:door_chosen` | `{ door }` | the player took door `door` (an index into the room's doors) |
| `core:floor_done` | `{ depth }` | the hero reached the floor's stairs room |
| `core:delve_end` | `{ reason, dungeon, depth, startDepth, kept, lost, kills, levels, bosses, ticks }` | the delve ended, once: `reason` `left` (by the stairs), `died` or `closed` (abandoned, or the game was closed); `kept` and `lost` are what it found, as `found`; `startDepth` the depth it began at, `kills` the foes slain (summoned ones too), `levels` gained, `bosses` slain and banked, `ticks` it lasted (0 for one closed while the game was shut) |
| `core:hit` | `{ src, dst, amount, type, crit, blocked }` | a blow, projectile, hazard, skill or poison pulse struck `dst` (entities; for poison `src` is whoever hurt `dst` last; `amount` includes what a shield absorbed) |
| `core:skill_cast` | `{ slot, skill }` | a skill of the hero landed (its mana and cooldown are spent) |
| `core:potion` | `{ charges, healed }` | the hero drank the potion; `charges` are left for this delve |
| `core:auto_toggled` | `{ on }` | the delve's `auto` key turned every auto flag of the hero on (`on`) or off |
| `core:killed` | `{ e, def, by, x, summoned, boss }` | enemy `e` (of `enemies` entry `def`, or a boss of `bosses` entry `def`) died at column `x`, last hurt by `by`; it is already destroyed when this is sent; `summoned`: a boss's summoned enemy or one a splitter left (no xp, no drops); `boss`: it was a boss (its drops are the boss's own, never an enemy's table of the same id) |
| `core:boss_spawned` | `{ e, def }` | boss `e` entered its room |
| `core:boss_phase` | `{ e, def, index }` | boss `e` entered phase `index` (once each, in order) |
| `core:boss_killed` | `{ e, def, x, first, won }` | boss `e` fell at column `x`; `won`: the hero lived through that tick (its spoils dropped; else the delve is lost and they are not); `first`: this hero had not slain it before |
| `core:loot_dropped` | `{ kind, id, amount, x }` | something lies on the floor at column `x`: `kind` `gold` (`id` empty), `material` or `item` (`id` its base) |
| `core:loot_picked` | `{ kind, id, amount }` | the hero picked it up |
| `core:hero_died` | `{ by }` | the hero fell; the delve is lost |
| `core:level_up` | `{ level, levels }` | the hero reached `level` (`levels` gained at once) |
| `core:companion_joined` | `{ e, def }` | the hero's companion (`companions` entry `def`) came into the delve as entity `e` |
| `core:companion_fell` | `{ e, by }` | the companion fell, last hurt by `by`; it is already destroyed when this is sent |
| `core:companion_returned` | `{ e }` | the companion came back (a new entity `e`) on entering a room after it fell |
| `core:feature_used` | `{ feature, x }` | a room's feature was used at column `x`: `feature` is the one whose use ran (the room's own, or the option the player chose); its handler runs right after |
| `core:pause`, `core:resume` | none | screens send them while open over the delve (the fork, pause, core's install dialog, the Bestiary): the delve holds until every `pause` has its `resume` |

The payloads of `core:delve_start`, `core:room_entered`, `core:fork`, `core:door_chosen`, `core:floor_done`,
`core:hit`, `core:killed`, `core:loot_dropped`, `core:loot_picked`, `core:hero_died`, `core:feature_used`, `core:skill_cast`, `core:potion`, `core:auto_toggled`, the three `core:companion_*` events and the three `core:boss_*` events are
reused from one event to the next: copy what you keep.

The host sends a few events of its own:

| Event | Payload | |
| --- | --- | --- |
| `host:notice` | `{ by, text }` | sent by `api.ui.notice` |
| `host:save_requested` | `{ by }` | sent by `api.account.requestSave` |
| `host:mod_failed` | `{ mod, reason }` | a mod failed and is unloaded for the session (`MOD_FAILED_EVENT`) |
| `host:orientation` | `{ portrait }` | the window turned to portrait (taller than wide) or back; core pauses a delve on top when it turns to portrait |

## Worked examples: every kind

Every kind of content data files can add, with a working entry. Most come from the example pack (Moth Hollow) and
load as they are; the rest are core's own entries. Each kind's full field list is under
[Registry kinds](#registry-kinds), and what core does with it under [Content kinds](#content-kinds). Unqualified ids
(`"lantern_moth"`) are the mod's own; text fields (`name`, `desc`, ...) are the English text, translated by the mod's
`<kind>.<name>.<field>` strings.

### A dungeon and its rooms

A dungeon names a tag of room templates; each floor is drawn from them. `bossEvery: 0` means no boss floors (core's
dungeons end every fifth floor in a boss), and `backdrop` names the walls.

```json file=examples/mods/example-pack/data/dungeons/hollow.json
[
  {
    "id": "moth_hollow",
    "name": "Moth Hollow",
    "rooms": "#example_pack:hollow_rooms",
    "bossEvery": 0,
    "floorRooms": [3, 4],
    "scaling": { "life": 0.12, "damage": 0.08, "ilvlPerDepth": 1.5, "xp": 0.1 },
    "backdrop": "example_pack:hollow_walls"
  }
]
```

```json file=examples/mods/example-pack/data/backdrops/hollow.json
[
  {
    "id": "hollow_walls",
    "ceiling": "▀",
    "wallMarks": ".,'",
    "wallDensity": 0.04,
    "floor": "_",
    "floorMarks": ".,",
    "groundMarks": ".'",
    "groundDensity": 0.05,
    "colors": { "ceiling": "#3a342c", "wall": "#4a4236", "floor": "#5a5040", "floorMark": "#4a4234", "ground": "#40382e" },
    "torchEvery": 48,
    "far": {
      "glyphs": [
        "  .-~~-.\n (░░░░░░)\n  `-||-'\n    ||\n    ||\n   _||_",
        " .~~~~~.\n(░░░░░░░)\n `~|░|~'\n   |░|\n  _|░|_",
        "\\  |  /\n \\ | /\n  \\|",
        "| ' |\n|   '\n'"
      ],
      "density": 0.8,
      "color": "#2c2820",
      "rows": [[3, 6], [12, 17]],
      "scroll": 0.5
    },
    "near": {
      "glyphs": ["\n .-.\n(_|_)", "\n\\ | /\n\\\\|//", "\n\n~.,~", "`|'`|'\n '  `"],
      "density": 0.3,
      "color": "#26211a",
      "rows": [[1, 2], [20, 22]],
      "scroll": 1
    }
  }
]
```

`far` and `near` give the picture depth and may both be left out. The mushrooms are six lines tall, so
only the band `[12, 17]` has room for them, and their stems stand on row 17; the hanging roots fit the first band,
`[3, 6]`. Fill the inside of a far shape (`░`) if the wall has marks: a blank cell
shows the wall, which moves at another pace. The two layers need core `^0.2.2`.

Rooms join the dungeon's tag. A `fight` or `elite` room places packs of monsters (an id or a tag) at fractions of its
width; a `shrine` room stands a feature in it; a floor ends in a `stairs` room (core's `core:stairs_down` feature).

```json file=examples/mods/example-pack/data/rooms/hollow.json
[
  {
    "id": "hollow_glade",
    "tags": ["#example_pack:hollow_rooms"],
    "kind": "fight",
    "width": 120,
    "packs": [{ "enemies": "#example_pack:moths", "count": [2, 3], "at": [0.4, 1] }],
    "weight": 2
  },
  {
    "id": "hollow_swarm",
    "tags": ["#example_pack:hollow_rooms"],
    "kind": "elite",
    "width": 140,
    "packs": [{ "enemies": "example_pack:lantern_moth", "count": [1, 2], "at": [0.5, 1], "elite": [1, 1] }]
  },
  {
    "id": "hollow_lamp",
    "tags": ["#example_pack:hollow_rooms"],
    "kind": "shrine",
    "width": 100,
    "feature": "example_pack:moth_lamp"
  },
  {
    "id": "hollow_stairs",
    "tags": ["#example_pack:hollow_rooms"],
    "kind": "stairs",
    "width": 100,
    "feature": "core:stairs_down"
  }
]
```

### Room features

A feature the hero walks up to. `ask: true` offers the player a choice (the `verb`), and `use` runs a
`feature_handlers` entry with its params: here core's `core:bless`, which grants stat mods for some seconds and potions.
A script can add its own handler (see [Extension points](#extension-points)).

```json file=examples/mods/example-pack/data/room_features/lamp.json
[
  {
    "id": "moth_lamp",
    "name": "Moth Lamp",
    "desc": "Trim its wick: +20% fire damage for 60 s, and one potion back.",
    "verb": "Trim the wick",
    "sprite": "core:shrine",
    "palette": "core:ember",
    "at": 0.55,
    "actions": { "use": "use", "after": "spent" },
    "emitter": "core:embers",
    "seconds": 1,
    "ask": true,
    "use": {
      "handler": "core:bless",
      "params": { "mods": [{ "stat": "core:damage_fire", "op": "add_pct", "value": 0.2 }], "seconds": 60, "potions": 1 }
    }
  }
]
```

### Monsters, elites and bosses

Two monsters on one model: the second in the model's `dusk` palette, ranged, with a projectile. `ai` names an `ai`
entry (one of core's, such as `core:melee`, `core:ranged` or `core:caster`, or a script's), `loot` a loot table, `hitEmitter` the
particles shed when hit, and `tags` put both in the pack's tag of moths.

```json file=examples/mods/example-pack/data/enemies/moths.json
[
  {
    "id": "lantern_moth",
    "tags": ["#example_pack:moths"],
    "name": "Lantern Moth",
    "sprite": "example_pack:lantern_moth",
    "life": 14,
    "ai": "core:melee",
    "attack": { "damage": 2, "type": "core:fire", "interval": 1.5, "range": 1, "windup": 0.35 },
    "speed": 9,
    "xp": 4,
    "resist": { "core:fire": 0.5 },
    "hitEmitter": "example_pack:moth_dust",
    "loot": "example_pack:moth_cache"
  },
  {
    "id": "dusk_moth",
    "tags": ["#example_pack:moths"],
    "name": "Dusk Moth",
    "sprite": "example_pack:lantern_moth",
    "palette": "dusk",
    "life": 18,
    "ai": "core:ranged",
    "attack": {
      "damage": 2,
      "type": "core:shadow",
      "interval": 2.2,
      "range": 14,
      "windup": 0.5,
      "projectile": { "sprite": "core:bolt", "speed": 30 }
    },
    "speed": 7,
    "xp": 6,
    "resist": { "core:shadow": 0.5 },
    "hitEmitter": "core:magic",
    "loot": "example_pack:moth_cache"
  }
]
```

A patch changes another mod's entry (here core's bat swarm is a little quicker), and a tag file adds ids to a tag
(the bats join the pack's moths, so the Hollow's glades draw them too):

```json file=examples/mods/example-pack/data/enemies/patches.json
[{ "patch": "core:bat_swarm", "set": { "speed": 10 } }]
```

```json file=examples/mods/example-pack/data/tags/enemies.json
{ "#example_pack:moths": ["core:bat_swarm"] }
```

An elite modifier: what an elite of any monster may roll. `life` multiplies, `mods` change its stats, `onHit` effects
ride on its blows, and `palette` recolours it by role names.

```json file=examples/mods/example-pack/data/enemy_modifiers/kindled.json
[
  {
    "id": "kindled",
    "name": "Kindled",
    "nameAffix": "Wickbearer",
    "life": 1.2,
    "mods": [{ "stat": "core:damage_fire", "op": "add_pct", "value": 0.4 }],
    "onHit": [{ "effect": "core:poison", "params": { "dps": 2, "seconds": 3 } }],
    "aura": "core:aura_elite",
    "palette": "example_pack:ashen_wings"
  }
]
```

```json file=examples/mods/example-pack/data/palettes/ashen_wings.json
{
  "id": "ashen_wings",
  "roles": { "body": "#8a847a", "shade": "#4c4844", "eye": "#c04a36", "glow": "#b8642e" }
}
```

A boss, from core: phases by share of life left, each with its moves (`boss_moves` entries started on timers), summons
and enrage.

```json file=src/mods/core/data/bosses/core.json id=gravelord
{
  "id": "gravelord",
  "name": "Gravelord",
  "sprite": "core:gravelord",
  "life": 300,
  "speed": 4,
  "xp": 120,
  "armour": 30,
  "hitEmitter": "core:dust",
  "attack": {
    "damage": 5,
    "type": "core:physical",
    "interval": 2.2,
    "range": 1,
    "windup": 0.7
  },
  "loot": "core:boss_crypt",
  "firstKill": "core:boss_first",
  "phases": [
    {
      "below": 1,
      "moves": [
        {
          "move": "core:sweep",
          "every": 6,
          "first": 3,
          "windup": 1.2,
          "params": {
            "damage": 1.8,
            "width": 10
          }
        }
      ]
    },
    {
      "below": 0.66,
      "moves": [
        {
          "move": "core:sweep",
          "every": 6,
          "first": 4,
          "windup": 1.2,
          "params": {
            "damage": 1.8,
            "width": 10
          }
        }
      ],
      "summon": {
        "enemies": "#core:undead",
        "count": 2,
        "every": 12,
        "first": 1
      }
    },
    {
      "below": 0.33,
      "damage": 1.25,
      "palette": "bloodmoon",
      "enrage": [
        {
          "stat": "core:attack_speed",
          "op": "mul",
          "value": 1.4
        }
      ],
      "moves": [
        {
          "move": "core:sweep",
          "every": 5,
          "first": 2,
          "windup": 1.1,
          "params": {
            "damage": 1.8,
            "width": 10
          }
        },
        {
          "move": "core:slam",
          "every": 7,
          "first": 4.5,
          "windup": 1.3,
          "params": {
            "damage": 2.2,
            "width": 6
          }
        }
      ],
      "summon": {
        "enemies": "#core:undead",
        "count": 2,
        "every": 14,
        "first": 8
      }
    }
  ]
}
```

### Particles and tweens

An emitter (the moth's `hitEmitter`): glyphs, colours and ranges, bounded by `EMITTER_LIMITS`.

```json file=examples/mods/example-pack/data/emitters/moth_dust.json
[
  {
    "id": "moth_dust",
    "glyphs": ".:'",
    "colors": ["#a89c80", "#d8a048"],
    "count": [3, 6],
    "speed": [0.1, 0.3],
    "gravity": 0.02,
    "life": [10, 20]
  }
]
```

A tween preset moves a model for some ticks (`data/tweens/`); core's are built in. Its values are bounded
(`TWEEN_LIMITS`: offsets within the grid, 80 columns and 30 rows; at most 600 ticks out and 600 back; a shake of
at most 4 cells). A small hop:

```json kind=tweens
{ "id": "hop", "dx": 0, "dy": -1, "ticks": 6, "ease": "out", "returnTicks": 6 }
```

### Items, affixes, uniques and materials

An item base: its slot, the glyph it is drawn with in the bag, its implicit stat mods. Tags make it drop: core's
tables draw bases from `#core:items`, the pack's from `#example_pack:lamps`.

```json file=examples/mods/example-pack/data/items/lamps.json
[
  {
    "id": "hooded_lamp",
    "tags": ["#core:items", "#example_pack:lamps"],
    "name": "Hooded Lamp",
    "slot": "offhand",
    "icon": "*",
    "implicit": [
      { "stat": "core:life", "op": "flat", "value": 8 },
      { "stat": "core:resist_fire", "op": "flat", "value": 0.1 }
    ],
    "weight": 1
  }
]
```

```json file=examples/mods/example-pack/data/affixes/wick.json
[
  {
    "id": "of_the_wick",
    "name": "of the Wick",
    "kind": "suffix",
    "slots": ["offhand", "amulet"],
    "weight": 2,
    "mods": [{ "stat": "core:mana_regen", "op": "flat", "range": [0.2, 0.6] }]
  }
]
```

```json file=examples/mods/example-pack/data/uniques/last_ember.json
[
  {
    "id": "last_ember",
    "name": "The Last Ember",
    "base": "example_pack:hooded_lamp",
    "minIlvl": 2,
    "mods": [
      { "stat": "core:life", "op": "flat", "value": 20 },
      { "stat": "core:damage_fire", "op": "add_pct", "value": 0.25 }
    ],
    "onHit": [{ "effect": "core:chill", "params": { "slow": 0.2, "seconds": 1 } }],
    "flavour": "The Hollow's moths have circled it for a hundred winters."
  }
]
```

```json file=examples/mods/example-pack/data/materials/moth_dust.json
[{ "id": "moth_dust", "name": "Moth Dust", "icon": ":", "color": "#a89c80" }]
```

### Loot tables

The moths' drops, the Lamplighter's wares (magic or better), and an entry appended to core's chest table by a patch:

```json file=examples/mods/example-pack/data/loot_tables/moths.json
[
  {
    "id": "moth_cache",
    "chance": 0.6,
    "entries": [
      { "type": "gold", "weight": 4, "amount": [1, 4] },
      { "type": "item", "weight": 3, "items": "#example_pack:lamps" },
      { "type": "material", "weight": 2, "material": "example_pack:moth_dust", "amount": [1, 2] },
      { "type": "nothing", "weight": 2 }
    ]
  },
  {
    "id": "lamp_wares",
    "entries": [{ "type": "item", "weight": 1, "items": "#example_pack:lamps", "minRarity": "magic" }]
  },
  { "patch": "core:hoard", "append": { "entries": [{ "type": "item", "weight": 1, "items": "example_pack:hooded_lamp" }] } }
]
```

A table whose chance grows with depth (`chancePerDepth`): core's Oath Mark roll for every foe slain, 1.5% at depth 1,
5% more of that per depth below (about 2.2% at depth 10):

```json file=src/mods/core/data/loot_tables/core.json id=marks_foe
{ "id": "marks_foe", "chance": 0.015, "chancePerDepth": 0.05, "rolls": [1, 1], "entries": [{ "type": "material", "weight": 1, "material": "core:oath_mark", "amount": [1, 1] }] }
```

### Skills and skill trees

A Warden skill. Its effect is the script's `example_pack:flare` (see [Script API](#script-api)); `ranks.perRank` adds
to its params for each rank above the first.

```json file=examples/mods/example-pack/data/skills/flare.json
[
  {
    "id": "lantern_flare",
    "name": "Lantern Flare",
    "desc": "Unshutter the lamp: every foe close by is dazzled and stands still.",
    "class": "core:warden",
    "icon": "*",
    "color": "#d8a048",
    "cost": 10,
    "cooldown": 12,
    "windup": 0.3,
    "anim": "cast",
    "emitter": "core:embers",
    "effects": [{ "effect": "example_pack:flare", "params": { "range": 6, "seconds": 1.5 } }],
    "ranks": { "perRank": { "seconds": 0.25 } }
  }
]
```

A tree for a class: the pack adds one node to the Warden's tree at the Mentor, which teaches the skill.

```json file=examples/mods/example-pack/data/skill_trees/warden.json
[
  {
    "id": "warden_lamp",
    "class": "core:warden",
    "nodes": [
      {
        "id": "example_pack:flare_rite",
        "name": "Rite of the Lamp",
        "desc": "Learn Lantern Flare; each further rank dazzles a quarter second longer.",
        "pos": [3, 2],
        "max": 3,
        "grants": { "skill": "example_pack:lantern_flare" }
      }
    ]
  }
]
```

A class, from core: its stats at level 1 and per level, its own attack and the skills it starts with.

```json file=src/mods/core/data/classes/starter.json id=warden
{
  "id": "warden",
  "name": "Warden",
  "description": "A sworn keeper of the barrow gates. Meets the restless dead with iron and a raised shield, and does not step back.",
  "base": {
    "core:life": 120,
    "core:mana": 30,
    "core:mana_regen": 1.5,
    "core:damage_physical": 10,
    "core:attack_speed": 1,
    "core:armour": 20,
    "core:block": 0.1
  },
  "growth": {
    "core:life": 12,
    "core:mana": 2,
    "core:damage_physical": 1.5,
    "core:armour": 3
  },
  "attack": {
    "range": 2,
    "interval": 0.8,
    "windup": 0.25
  },
  "skills": [
    "core:gate_sweep",
    "core:bulwark_oath",
    "core:barrow_slam"
  ]
}
```

### Stats and damage types

A stat (the SDK's kind): its base and bounds. A damage type: its name and colour. Both are core's; a mod adds its own
the same way (a new damage type also wants `damage_<type>` and `resist_<type>` stats for heroes to scale it).

```json file=src/mods/core/data/stats/core.json id=crit_chance
{
  "id": "crit_chance",
  "base": 0.05,
  "min": 0,
  "max": 1
}
```

```json file=src/mods/core/data/damage_types/core.json id=fire
{
  "id": "fire",
  "name": "Fire",
  "color": "#d9822f"
}
```

### Town posts and tonics

A vendor: a post in the town with its model. Without `screen` it opens core's shop on its `stock`; with one, that
screen opens (the pack's script draws the Lamplighter's, which opens core's shop with `{ vendor }`). `services` are
what else it does (`sell`: buys the hero's items for a share of their price).

```json file=examples/mods/example-pack/data/vendors/lamplighter.json
[
  {
    "id": "lamplighter",
    "name": "Lamplighter",
    "desc": "Keeps the lamps of Moth Hollow, and sells a few.",
    "sprite": "example_pack:lamplighter",
    "screen": "example_pack:lamplighter",
    "order": 55,
    "stock": { "table": "example_pack:lamp_wares", "size": 3, "markup": 3 },
    "services": [{ "type": "sell", "share": 0.2 }]
  }
]
```

A tonic: joining `#core:tonics` puts it on the Alchemist's shelf; it lasts one delve.

```json file=examples/mods/example-pack/data/tonics/wick_oil.json
[
  {
    "id": "wick_oil",
    "tags": ["#core:tonics"],
    "name": "Wick Oil",
    "icon": "!",
    "desc": "+15% fire damage for the next delve.",
    "price": 60,
    "mods": [{ "stat": "core:damage_fire", "op": "add_pct", "value": 0.15 }]
  }
]
```

A companion: a fighter the hero swears to at a tree node (`grants: { companion }`; the pack adds no node, so core's
heroes never meet this one). Its ranks are bought with Oath Marks at the Mentor's companion sheet (C).

```json file=examples/mods/example-pack/data/companions/moth_familiar.json
[
  {
    "id": "moth_familiar",
    "name": "Lantern Familiar",
    "desc": "A lantern moth that took the oath. It flutters at the hero's side and mends it with its glow.",
    "sprite": "example_pack:lantern_moth",
    "life": 30,
    "attack": { "damage": 2, "type": "core:physical", "interval": 1.2, "range": 3, "windup": 0.3 },
    "growth": { "life": 0.12, "damage": 0.08 },
    "ranks": {
      "vigour": { "max": 5, "perRank": 0.1, "cost": { "base": 2, "growth": 1.3 } },
      "arms": { "max": 5, "perRank": 0.1, "cost": { "base": 2, "growth": 1.3 } },
      "ability": { "max": 3, "cost": { "base": 4, "growth": 1.5 } }
    },
    "ability": {
      "name": "Warm Glow",
      "desc": "Mends the hero a little.",
      "cooldown": 14,
      "reach": 10,
      "effects": [{ "effect": "core:heal", "params": { "share": 0.1 } }],
      "perRank": { "share": 0.05 }
    }
  }
]
```

A node that would swear a Warden to it: one rank (the first swears; a sworn node cannot be refunded), here from level
4 as core's own sworn nodes (`core:warden_sworn` → `core:lantern_archer`, `core:hexwright_sworn` →
`core:shieldbearer`):

```json kind=skill_trees
{
  "id": "warden_familiar",
  "class": "core:warden",
  "nodes": [
    {
      "id": "example_pack:familiar_oath",
      "name": "Oath of the Lamp",
      "desc": "A lantern moth takes the oath and flutters at the warden's side.",
      "pos": [4, 2],
      "max": 1,
      "minLevel": 4,
      "grants": { "companion": "example_pack:moth_familiar" }
    }
  ]
}
```

A hero has one companion: a second sworn node does not swap it (the first one sworn stays).

### Extension points

Four places take a mod's own code, each a registry kind a script fills with `api.registries.add` (or
`api.effects.register`), named from data like any id:

- **`effects`**: `(world, target, params, stacks) => void`. Named in skills (`effects`), uniques and elites (`onHit`),
  tonics and features. The example pack's `flare` above.
- **`ai`**: `(world, entity) => void`, run each tick for each enemy whose `ai` names it. It reads the enemy's
  `core:fighter` line fields and sets `advance` and `strike`:

  ```js
  const fighter = api.world.entities.component('core:fighter');
  api.registries.add('ai', 'skittish', (_world, e) => {
    const f = fighter.get(e);
    if (f === undefined) return;
    f.advance = f.aggro && f.heroGap > 3; // close in, but never nearer than three columns
    f.strike = f.aggro && f.heroGap <= f.range;
  });
  ```

- **`feature_handlers`**: `(world, use) => void`, run when the hero uses a room feature whose `use.handler` names it
  (`use` is `{ feature, params, hero, x, depth, room, rng }`, reused: copy what you keep).
- **`vendors`** with a `screen`: any screen of the mod (`api.ui.screen`), opened from the town; it may push core's
  `core:shop` with `{ vendor: '<mod>:<name>' }` to sell the vendor's stock, as the Lamplighter does.

`boss_moves` (`(world, call) => void`) and `sprite_effects` work the same way. A handler that throws unloads its mod
for the session (`host:mod_failed`) and the game goes on with core's fallback.

## When a mod is removed

Removing or disabling a mod never deletes the player's progress. At the next start (after "Apply changes and
reload"), whatever came from it is **set aside**, untouched, and **comes back** when the mod is installed and
enabled again:

- **Items** (worn or in the bag) whose base, unique or any affix is from the mod move whole into the character's
  `parked` list; **stash** entries into the account's `parkedStash` ([Items set aside](#the-hero-in-a-character-slot)).
  Returning, an item goes back to the slot it was worn in when free, else to the bag.
- **Skill tree ranks** of the mod's nodes are kept in the tree, set aside (they still count their points), and work
  again with the mod ([Progression](#the-hero-in-a-character-slot)).
- **Slotted skills** of the mod stay on their keys (unusable) until it is back.
- **Tonics** bought from the mod wait, untouched, for a delve with the mod loaded.
- **Characters** of a class from the mod are kept but cannot play; **the mod's saved section** and its **settings**
  are kept as stored.
- Its dungeons leave the Portal, its posts leave the town, its monsters stop appearing.

The player gets one notice each time: how many items were set aside, and later how many came back.
`e2e/mods.spec.ts` plays this through in the browser with the example pack's lamp.

## Languages

A mod's strings are `lang/<locale>.json` files: `{ "lamplighter.title": "The Lamplighter" }`. In the mod,
`api.t('lamplighter.title')` finds its own key in the player's language, else English, else returns the key itself.
`{name}` placeholders are filled from `api.t(key, { name })`. A word that follows a number takes the
plural form of the string's language: `{n} {n|one:point|other:points}` (forms `zero`, `one`, `two`, `few`, `many`,
`other` as `Intl.PluralRules` names them; a missing form falls back to `other`), e.g. Russian
`{n} {n|one:очко|few:очка|many:очков|other:очка}`. The player picks the language in Settings
among every locale some loaded mod has strings for; the picker shows each language by its
`core:language.name` string.

- **Another mod's strings.** A key written `ns:key` is mod `ns`'s key: a mod's `lang/ru.json` may contain
  `"core:menu.play": "…"` to reword core's text, or a whole new language for core (`lang/de.json` with
  `"core:language.name": "Deutsch"` and core's keys). Later mods override earlier ones. Protected keys cannot
  be overridden: core's install-dialog strings (`core:install.*`, including the warning about scripts), the
  Mods screen's status and kind labels (`core:mods.status_*`, `core:mods.builtin`, `core:mods.script`,
  `core:mods.data`), and all of the app's own strings (refusals,
  failures, notices). A mod can protect its own keys with `api.lang.protect(prefix)`.
- **Content text.** Core shows the text of data entries (a class's `name` and `description`, …) in the
  player's language when the entry's mod has the string `<kind>.<name>.<field>`, e.g. core's own
  `"classes.warden.name"` in its `lang/ru.json`. This is core's convention for its screens, not an SDK
  function: other mods' screens can follow it with `api.lang.find('<ns>:<kind>.<name>.<field>')`.
- **Key names.** Core's hints and messages name keys as the player bound them: a `{k_<action>}` placeholder in
  one of core's strings (`"{k_confirm} again sells {item}"`) is the label of that action's keys now (the shortest
  key name, e.g. `X` for `delete`), so a language file rewording core's text keeps them. Core's screens rebuild
  such text after a rebind in Settings. A mod's own screens can read `api.settings.bindings()` the same way.
- Text drawn every frame should be cached and rebuilt only when `api.lang.revision()` changes.

## Saved data

The account (characters, settings, installed-mod order) is stored in the browser's IndexedDB.

- **A mod's own data**: `api.save.define({ version, schema, migrate }, initial)` once, in the entry. It is
  stored as `{ v, data }` under the mod's id. When it is read, `migrate[n]` upgrades version `n` data to
  `n + 1` until it reaches `version`, then `schema` (zod) validates it. Bump `version` and add a `migrate`
  step for every change of the shape, even a new field. Data that cannot be read (a newer version, a failed
  migration) is kept unchanged — with a warning, `get()` returns `initial()` — until the mod calls `set`.
  `set(v)` checks `v` with `schema` and that it can be stored (no functions or other values a save cannot
  hold), throwing and changing nothing when not, then updates the account in memory with a copy;
  `api.account.requestSave()` asks the game to write it.
- **When a mod is missing**, its section is kept as it was, and so are the characters: a character whose
  class's mod is missing is kept as it is but cannot play. Items of a missing mod are set aside whole into
  `SlotSave.parked` (and the stash's into `AccountSave.parkedStash`) instead of being deleted, and come back with
  the mod (see [Items set aside](#the-hero-in-a-character-slot)). The player sees a notice listing the missing mods.
- **Characters**: `api.account.slots()` is the live array of all character slots (any mod can read and
  change any character). A slot holds `name`, `classId`, `hero` (the game's own versioned value, owned by the
  mod that plays it; null until the character is first played), `parked`, `counters` (lifetime counters by
  name) and `createdAt`. The account also has a `stash` shared by all characters, owned by the game's mod
  (core): `stash()` returns its two live arrays, `{ stash, parkedStash }`, and nothing else of the account. Core sets
  aside into `parkedStash` every `stash` entry it cannot read as one of its items and moves back those it can, so
  another mod should not keep its own entries there. `activeSlot()`,
  `activeSlotIndex()`, `createSlot`, `deleteSlot`, `setActiveSlot`, `exportSlot(index)` (JSON text, recording
  the mods loaded now) and `importSlot(index, json)` (into a free slot) act on them. None of them writes to
  storage by itself: call `requestSave()`.
- **Data kept outside a section**, like core's hero in `SlotSave.hero`, uses the same rules: store
  `encode(def, value)` and read it with `decode(def, stored)` (both in `api.sdk`), which migrates and validates
  it and throws a `SaveError` when it cannot be read; leave such a value as it is rather than overwrite it.
- **Characters from the lane-runner version** are carried over: each keeps its name, becomes a level-1
  Warden, and its coins become gold, up to 500. Its upgrades and run records are dropped.

## Trust, limits and failures

**Scripts are trusted code.** A mod script runs in the page, unsandboxed, with full access to it (the
game's state and storage). When a dropped zip contains a script, the
install dialog says so — "This mod contains code that runs with full access to this page. Install only mods
you trust." — and its focus starts on Cancel. A data-only mod contains no code; its dialog says so and needs
no such confirmation. That verdict is drawn below a rule, in rows of its own that nothing from the zip can
take; the zip's name, author and description are cut to a fixed length and always follow a label. Mods
cannot change the dialog's text, nor the app's own messages or the Mods screen's status and kind labels.

**The build refuses connections out.** The built game carries a content security policy: the only scripts that run
are its own and installed mods' (imported as `blob:` modules), nothing is loaded from another address, and `fetch`,
`XMLHttpRequest`, `WebSocket` and beacons are refused for the game and for every mod's script alike. A mod that needs
data ships it in its zip. The policy narrows what a script can do; it is not a sandbox (a script can still send the
page to another address), and the dev server (`npm run dev`) does not carry it.

**Sprite files never run anything.** A zip with data and `.sprite` files only gets the data-only verdict. A
sprite file is untrusted text: the parser never throws, caps the problems it lists, and refuses sizes over
16 × 8, more than 64 frames an action or 32 actions; a file it cannot read is drawn as the `?` block.

**What each can reach.** A data-only mod (data, strings and sprites) can only add entries of the registered kinds,
patch entries, add ids to tags, add strings (never protected ones) and add or replace models; it runs nothing, and
cannot read or change storage, the network, other mods' saved data or the player's characters except through what
core does with its content. A script can reach everything the page can: through `api` every mod's settings, the
characters, the stash and the saved sections; outside it the page itself and its IndexedDB. The
namespacing of what a script registers (names qualified with its id) guards against mistakes, not against a mod
that means harm: the trust dialog is the boundary.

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
- A system of an installed mod that throws is removed, and that mod is unloaded for the rest of the session
  and shown as failed. So is the mod of an entity-destroyed listener (`api.entities.onDestroy`) that throws.
  A mod whose code calls another mod's code can report such a failure the same way by emitting
  `MOD_FAILED_EVENT` (`host:mod_failed`) with `{ mod, reason }`. The failed mod is not disabled: it loads
  again after the next reload. This also applies to a mod installed or removed since the game started: it
  runs until the reload.
- A built-in system that throws is kept (the failure is shown once); a delve system of core that throws ends
  the delve in progress as `closed`, so the next delve still fights. Code of yours that runs inside the fight
  (a `core:hit` or `core:killed` listener, an effect, an `ai`) may destroy units: an enemy destroyed so is
  simply gone (no `core:killed`, no drops); destroying the hero's entity ends the delve as `closed`.
- **What unloading removes, and what stays until the reload.** Unloading removes the mod's systems, event
  listeners and entity-destroyed listeners; the registry entries it added (and those ids from every tag);
  the tag memberships it gave to other mods' entries (unless another mod gave the same one); its screens
  from the screen registry, its menu entries, its settings section in Settings and its strings. Kept until
  the reload: registry kinds and components it defined; patches it applied to other mods' entries; entities
  alive now (also ones made from its content) and stat modifiers it added to them; and its screens already
  open on the screen stack. A mod failing while it loads is unloaded the same way.
- An effect handler that throws (or an unknown effect id) is logged once and skipped; the other effects run.
  A skill's effects are run by core instead: an unknown effect is warned about once and skipped, but one that
  throws makes the cast fail (nothing more of it lands and no mana is spent, but what landed before stays, so the cooldown
  starts: a failing cast is never a free partial cast to repeat) and reports its mod with
  `host:mod_failed`, once.
- An event listener that throws is logged and its mod is unloaded like a throwing system (so it is not called, or
  logged, again on every emit); the other listeners still get the event.
- A screen that throws shows a notice; after three failed frames in a row it is closed.
- Data problems skip the entry concerned (see [Content](#content-ids-tags-data-files-and-patches)).

## Debug URL parameters

Options in the page's URL, for authors and testers. The development server (`npm run dev`) has the debug options on;
a built game needs `debug` in the URL for them, e.g. `index.html?debug&delve=example_pack:moth_hollow&seed=3`.

| Parameter | What it does |
| --- | --- |
| `debug` | turns on the options below in a built game, and exposes `window.__openascii` (screen, ticks, notices, the grid as text, where it is drawn, how many of each simulation event were sent, a grid cell's centre on the page) for automated checks |
| `seed=N` | fixes the simulation's seed, so delves repeat exactly (with the same mods, enabled and in the same order) |
| `turbo=N` | runs N simulation steps per frame (1–16): the same delve, N times faster; for tests and for watching long runs |
| `countdowns=0` | every choice screen waits for a key instead of taking its best option by itself, and a death's summary waits instead of going back in (`fork.seconds` and `death.retrySeconds` of core's settings, overridden for this page and never stored) |
| `delve=<dungeon>` | starts straight in a delve of that dungeon with a throwaway character that is never saved, with the installed mods the stored account has enabled. With it: `depth=N` (default 1), `class=<id>` (default `core:warden`), `level=N`, `gold=N`, `companion=<id>` (the hero is sworn to that `companions` entry, ranks 0) and `lang=<locale>` |
| `nomods` | (always) loads no installed mod and imports no script (see [Failures](#trust-limits-and-failures)) |
| `backend=webgpu` / `backend=webgl2` | (always) the renderer to use instead of the Display setting |
| `pattern` / `uidemo` | (always) draws the renderer's test pattern / shows the UI widgets, instead of the game |

## SDK versioning

`SDK_VERSION` is `0.1.2`. The first release shipped `0.1.0`: before it, the SDK grew during development — the
files (`api.files`), character export/import (`account.exportSlot`/`importSlot`), the `lang` members and `api.t`,
`api.settings`, `api.z` and `api.sdk`, `api.sprites` with the sprite registries, `encode`/`decode`/`SaveError`, the
slot shape of the dungeon crawler (`hero`, `parked`, `counters`, `createdAt`) and menu entry labels that may be a
function (`MenuLabel`, `menuLabel()`) were all added under `0.1.0`. `0.1.1` adds the top screen's id (`ui.top`), the
touch strip and the touch host (`ui.touchStrip`, `ui.touch`) and the window's orientation (`host:orientation`).
`0.1.2` adds a scene backdrop's optional `drawFront` (see `sprites.scene` under [Script API](#script-api)).

The version follows the same range rules as the manifest (`^0.1.0` means `>=0.1.0 <0.2.0`; `^1.2.0` means
`>=1.2.0 <2.0.0`), so that existing mods keep loading after a compatible change:

- while the SDK is `0.x`, an addition bumps the patch number (`0.1.1`) and a change that can break a mod
  bumps the minor number (`0.2.0`);
- from `1.0.0` on, an addition bumps the minor number and a breaking change the major number.

Declare the range you have tested, e.g. `"sdk": "^0.1.0"`; a mod that needs an addition declares the
version that brought it (`"sdk": "^0.1.1"`).

Core has its own version (`src/mods/core/mod.json`), separate from the SDK's; a change to its public
components or events bumps it, an addition the patch number while it is `0.x`. It is `0.2.4`; depend on it with
`"dependencies": { "core": "^0.2.0" }`, or `^0.2.1` for what `0.2.1` added: the `companions` kind, the `core:taunt`
effect, a room feature's `chancePerDepth`, a skill node's `grants.companion` and the events `core:companion_joined`,
`core:companion_fell`, `core:companion_returned` and `core:auto_toggled`; or `^0.2.2` for what `0.2.2` added: the
ais `core:charger`, `core:bomber`, `core:warder`, `core:mender`, `core:splitter` and `core:lurker` with an enemy's
`behaviour`, a backdrop's `far` and `near`, `auto` on a room feature, `Fighter.hidden` and `Fighter.summoned`, the
hero's `conveniences` (hero version 10) and the settings `fork`, `doorOrder`, `rest`, `death` and `conveniences`; or
`^0.2.3` for what `0.2.3` added: a backdrop's `solid`, `sky`, `deep` and `props`, and a layer's `gap`, `tints` and taller motifs; or
`^0.2.4` for what `0.2.4` added: a room template's `chance`, and the `rest` setting's `lifeAtMost` and `manaAtMost`
(they replace `lifeBelow` and `chargesBelow`; values stored under the old names are ignored).

## Registry kinds

The SDK defines `stats`, `effects` and the sprite engine's `sprites`, `palettes`, `emitters`, `sprite_effects`
and `tweens`; core defines the rest. A mod can define more with
`api.registries.define`. In the listings below, `?` marks an optional field, `= v` its default, `id` a
qualified id (`ns:name`), `tag` a qualified tag (`#ns:name`), and `effect` an effect spec
`{ effect: id, params?: any }`. The listings are generated from the schemas; constraints that are checked
in code are noted here instead:

- `classes`: a hero class. `base` maps stat ids to the hero's values at level 1, `growth` maps stat ids to
  what each level above 1 adds; both name stats that must exist.
- `damage_types`: `color` is `#rrggbb`; type `ns:name` goes with the stats `ns:damage_name` and
  `ns:resist_name`.
- `dungeons`: `floorRooms` and each `count` have `min <= max`; enemies, features and bosses are only named, and an id or tag that matches nothing yields none.
- `rooms`: `packs[].at` is `[from, to]` fractions of the room's width with `from <= to`; `packs[].count` and `packs[].elite` have `min <= max` (and so have `guardians`).
- `room_features`: at most 3 `offer`s, and not both `offer` and `use`; the params of core's handlers are checked against their bounds.
- `enemy_modifiers`: at most 8 `mods`, 4 `onHit` and 4 `onDeath` effects; a `mul` change's value is above 0 and at most 10.
- `bosses`: 1..5 `phases`, the first with `below: 1` and each next lower; at most 4 moves and 8 `enrage` changes a
  phase; moves every 1..60 s winding up 0.1..10 s; the params of core's moves are checked against their bounds (a
  barrage's last mark, `windup + (count - 1) * stagger`, must not strike later than 10 s after it starts: marks are
  refused rather than landing together); `resist` keys are qualified stat ids, as an enemy's.
- `stats`: a stat's `base`, and optional `min`/`max`.
- `skills`: `icon` is one or two glyphs; at most 8 `effects`; the params of core's effects are checked against
  their bounds (see the skill effects under [Content kinds](#content-kinds)).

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
  dx: number (>= -80, <= 80)
  dy: number (>= -30, <= 30)
  ticks: integer (> 0, <= 600)
  ease: "linear" | "out" | "in" | "inout" | "bounce"
  returnTicks?: integer (>= 0, <= 600)
  shake?: number (>= 0, <= 4)
  hold?: boolean
}
```

#### `classes` (core)

```
{
  name: string (min length 1)
  description?: string = ""
  base: { [key: string]: number }
  growth?: { [key: string]: number } = {}
  sprite?: id
  attack?: {
    range: number (>= 0, <= 80)
    interval: number (>= 0.1, <= 30)
    windup: number (>= 0, <= 10)
    projectile?: {
      sprite: id
      speed: number (>= 1, <= 120)
    }
  } = {"range":2,"interval":1,"windup":0.3}
  skills?: id[] = []
}
```

#### `damage_types` (core)

```
{
  name: string (min length 1)
  color: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
}
```

#### `dungeons` (core)

```
{
  name: string (min length 1)
  rooms: tag
  bossEvery?: integer (>= 0) = 5
  bosses?: (id or tag)[] = []
  floorRooms?: [integer (>= 1, <= 30), integer (>= 1, <= 30)] = [5,7]
  scaling?: {
    life?: number (>= 0, <= 10) = 0.12
    damage?: number (>= 0, <= 10) = 0.08
    ilvlPerDepth?: number (>= 0, <= 100) = 1.5
    xp?: number (>= 0, <= 10) = 0.1
  } = {"life":0.12,"damage":0.08,"ilvlPerDepth":1.5,"xp":0.1}
  backdrop: id
  palette?: id
  unlock?: {
    dungeon: id
    depth: integer (>= 1)
  }
}
```

#### `rooms` (core)

```
{
  kind: "fight" | "elite" | "shrine" | "treasure" | "cursed" | "rest" | "stairs" | "boss"
  width: integer (>= 60, <= 240)
  packs?: ({
    enemies: id or tag
    count: [integer (>= 1, <= 12), integer (>= 1, <= 12)]
    at: [number (>= 0, <= 1), number (>= 0, <= 1)]
    elite?: [integer (>= 1, <= 3), integer (>= 1, <= 3)]
  })[]
  guardians?: ({
    enemies: id or tag
    count: [integer (>= 1, <= 12), integer (>= 1, <= 12)]
    at: [number (>= 0, <= 1), number (>= 0, <= 1)]
    elite?: [integer (>= 1, <= 3), integer (>= 1, <= 3)]
  })[]
  feature?: id or tag
  weight?: number (>= 0) = 1
  chance?: number (>= 0, <= 1)
  minDepth?: integer (>= 1)
}
```

#### `room_features` (core)

```
{
  name: string (min length 1)
  desc?: string = ""
  auto?: boolean
  verb?: string (min length 1)
  sprite: id
  palette?: string (min length 1)
  at?: number (>= 0, <= 1) = 0.6
  actions?: {
    use?: string (min length 1) = "use"
    after?: string (min length 1) = "idle"
  } = {"use":"use","after":"idle"}
  emitter?: id
  seconds?: number (>= 0, <= 10) = 1
  use?: {
    handler: id
    params?: any
  }
  offer?: id[] (at least 1)
  ask?: boolean = false
}
```

#### `backdrops` (core)

```
{
  ceiling?: string (min length 1) = "▀"
  wallMarks?: string (min length 1) = ".:'`"
  wallDensity?: number (>= 0, <= 1) = 0.05
  floor?: string (min length 1) = "_"
  floorMarks?: string (min length 1) = ".,_'"
  floorMarkDensity?: number (>= 0, <= 1) = 0.15
  groundMarks?: string (min length 1) = ".,"
  groundDensity?: number (>= 0, <= 1) = 0.04
  masonry?: {
    course?: integer (>= 0, <= 8) = 0
    brick?: integer (>= 2, <= 30) = 8
  } = {"course":0,"brick":8}
  beamEvery?: integer (>= 0, <= 240) = 0
  colors?: {
    ceiling?: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
    wall?: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
    masonry?: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
    beam?: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
    floor?: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
    floorMark?: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
    ground?: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
  }
  torchEvery?: integer (>= 0, <= 240) = 36
  torchPalette?: string (min length 1)
  solid?: boolean = false
  sky?: {
    glyphs: (string (matching /\S/))[] (at least 1)
    density: number (>= 0, <= 1)
    color: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
    tints?: { [key: string]: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/) }
    gap?: integer (>= 0, <= 80) = 2
    rows: ([integer, integer])[] (at least 1)
    scroll?: number (>= 0, <= 3) = 1
  }
  deep?: {
    glyphs: (string (matching /\S/))[] (at least 1)
    density: number (>= 0, <= 1)
    color: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
    tints?: { [key: string]: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/) }
    gap?: integer (>= 0, <= 80) = 2
    rows: ([integer, integer])[] (at least 1)
    scroll?: number (>= 0, <= 3) = 1
  }
  far?: {
    glyphs: (string (matching /\S/))[] (at least 1)
    density: number (>= 0, <= 1)
    color: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
    tints?: { [key: string]: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/) }
    gap?: integer (>= 0, <= 80) = 2
    rows: ([integer, integer])[] (at least 1)
    scroll?: number (>= 0, <= 3) = 1
  }
  props?: {
    glyphs: (string (matching /\S/))[] (at least 1)
    density: number (>= 0, <= 1)
    color: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
    tints?: { [key: string]: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/) }
    gap?: integer (>= 0, <= 80) = 2
    rows: ([integer, integer])[] (at least 1)
    scroll?: number (>= 0, <= 3) = 1
  }
  near?: {
    glyphs: (string (matching /\S/))[] (at least 1)
    density: number (>= 0, <= 1)
    color: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
    tints?: { [key: string]: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/) }
    gap?: integer (>= 0, <= 80) = 2
    rows: ([integer, integer])[] (at least 1)
    scroll?: number (>= 0, <= 3) = 1
  }
}
```

#### `enemies` (core)

```
{
  name: string (min length 1)
  sprite: id
  palette?: string (min length 1)
  life: number (>= 1, <= 10000000)
  ai?: id = "core:melee"
  behaviour?: {
    charge?: {
      from?: number (>= 0, <= 80) = 24
      windup?: number (>= 0, <= 10) = 0.9
      speed?: number (>= 1, <= 120) = 60
      recover?: number (>= 0, <= 30) = 2.5
    }
    burst?: {
      width?: integer (>= 1, <= 30) = 9
      warn?: number (>= 0.016666666666666666, <= 10) = 0.6
      damage?: number (>= 0, <= 10) = 1.5
    }
    guard?: {
      share?: number (>= 0, <= 1) = 0.5
    }
    mend?: {
      every?: number (>= 0.1, <= 30) = 5
      share?: number (>= 0, <= 1) = 0.2
      below?: number (>= 0, <= 1) = 0.8
      range?: number (>= 0, <= 80) = 30
      keep?: number (>= 0, <= 80) = 16
    }
    split?: {
      count?: integer (>= 1, <= 4) = 2
      life?: number (>= 0.05, <= 1) = 0.4
      damage?: number (>= 0, <= 1) = 0.5
      sprite?: id
    }
    lurk?: {
      reach?: number (>= 0, <= 80) = 7
      damage?: number (>= 0, <= 10) = 2
      windup?: number (>= 0, <= 10) = 0.5
    }
  }
  attack: {
    damage: number (>= 0, <= 1000000)
    type: id
    interval: number (>= 0.1, <= 30)
    range: number (>= 0, <= 80)
    windup: number (>= 0, <= 10)
    projectile?: {
      sprite: id
      speed: number (>= 1, <= 120)
    }
    hazard?: {
      warn: number (>= 0.016666666666666666, <= 10)
      width: integer (>= 1, <= 30)
    }
    cast?: effect[]
  }
  speed: number (>= 1, <= 60)
  xp: number (>= 0, <= 10000000)
  loot?: id or tag
  resist?: { [key: string]: number }
  armour?: number (>= 0, <= 1000000)
  hitEmitter?: id = "core:blood"
}
```

#### `enemy_modifiers` (core)

```
{
  name: string (min length 1)
  nameAffix: string (min length 1, max length 24)
  mods?: ({
    stat: id
    op: "flat" | "add_pct" | "mul"
    value: number (>= -10000, <= 10000)
  })[] = []
  life?: number (>= 0.1, <= 10) = 1
  damage?: number (>= 0.1, <= 10) = 1
  speed?: number (>= 0.25, <= 3) = 1
  ward?: number (>= 0, <= 2) = 0
  leech?: number (>= 0, <= 1) = 0
  onHit?: effect[]
  onDeath?: effect[]
  aura: id
  palette?: id
  loot?: id or tag
  weight?: number (>= 0, <= 1000000) = 1
}
```

#### `bosses` (core)

```
{
  name: string (min length 1)
  sprite: id
  palette?: string (min length 1)
  life: number (>= 1, <= 10000000)
  speed: number (>= 1, <= 60)
  xp: number (>= 0, <= 10000000)
  attack: {
    damage: number (>= 0, <= 1000000)
    type: id
    interval: number (>= 0.1, <= 30)
    range: number (>= 0, <= 80)
    windup: number (>= 0, <= 10)
    projectile?: {
      sprite: id
      speed: number (>= 1, <= 120)
    }
    hazard?: {
      warn: number (>= 0.016666666666666666, <= 10)
      width: integer (>= 1, <= 30)
    }
    cast?: effect[]
  }
  armour?: number (>= 0, <= 1000000)
  resist?: { [key: string]: number }
  hitEmitter?: id = "core:blood"
  phases: ({
    below: number (> 0, <= 1)
    ai?: id
    attack?: {
      damage: number (>= 0, <= 1000000)
      type: id
      interval: number (>= 0.1, <= 30)
      range: number (>= 0, <= 80)
      windup: number (>= 0, <= 10)
      projectile?: {
        sprite: id
        speed: number (>= 1, <= 120)
      }
      hazard?: {
        warn: number (>= 0.016666666666666666, <= 10)
        width: integer (>= 1, <= 30)
      }
      cast?: effect[]
    }
    damage?: number (>= 0.1, <= 10) = 1
    speed?: number (>= 0.1, <= 10) = 1
    palette?: string (min length 1)
    moves?: ({
      move: id
      every: number (>= 1, <= 60)
      first?: number (>= 0, <= 60)
      windup?: number (>= 0.1, <= 10) = 1
      action?: "attack" | "cast" = "attack"
      range?: number (>= 0, <= 80)
      params?: any
    })[] = []
    summon?: {
      enemies: id or tag
      count: integer (>= 1, <= 4)
      every: number (>= 1, <= 60)
      first?: number (>= 0, <= 60)
    }
    enrage?: ({
      stat: id
      op: "flat" | "add_pct" | "mul"
      value: number (>= -10000, <= 10000)
    })[] = []
  })[] (at least 1)
  loot: id or tag
  firstKill?: id or tag
  color?: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
}
```

#### `skills` (core)

```
{
  name: string (min length 1)
  desc?: string = ""
  class?: id or tag
  cost: number (>= 0, <= 1000)
  cooldown: number (>= 0, <= 120)
  windup?: number (>= 0.02, <= 5) = 0.3
  anim?: "attack" | "cast" = "cast"
  effects: effect[] (at least 1)
  ranks?: {
    perRank: { [key: string]: number (>= -10000, <= 10000) }
  }
  icon: string
  color?: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
  emitter?: id
}
```

#### `skill_trees` (core)

```
{
  class: id or tag
  nodes: ({
    id: id
    name: string (min length 1)
    desc?: string = ""
    pos: [integer (>= 0, <= 5), integer (>= 0, <= 4)]
    max: integer (>= 1, <= 10)
    cost?: integer (>= 1, <= 5) = 1
    requires?: id[] = []
    minLevel?: integer (>= 1, <= 200) = 1
    grants: {
      skill?: id
      companion?: id
      mods?: ({
        stat: id
        op: "flat" | "add_pct"
        value: number
      })[]
      onHit?: effect[]
      onKill?: effect[]
      perRank?: { [key: string]: number (>= -10000, <= 10000) }
    }
  })[] (at least 1)
}
```

#### `items` (core)

```
{
  name: string (min length 1)
  slot: "weapon" | "offhand" | "helm" | "armour" | "amulet" | "ring"
  twoHanded?: boolean = false
  implicit?: ({
    stat: id
    op: "flat" | "add_pct" | "mul"
    value: number (>= -100000, <= 100000)
  })[] = []
  icon: string
  sprite?: id
  palette?: string (min length 1)
  minIlvl?: integer (>= 1, <= 100) = 1
  weight?: number (>= 0, <= 1000000) = 1
  weapon?: {
    damage: [number (>= 0, <= 1000000), number (>= 0, <= 1000000)]
    type: id
    interval: number (>= 0.1, <= 30)
    range: number (>= 0, <= 80)
    projectile?: {
      sprite: id
      speed: number (>= 1, <= 120)
    }
  }
}
```

#### `affixes` (core)

```
{
  name: string (min length 1)
  kind: "prefix" | "suffix"
  slots: ("weapon" | "offhand" | "helm" | "armour" | "amulet" | "ring")[] (at least 1)
  itemTags?: tag[] (at least 1)
  minIlvl?: integer (>= 1, <= 100) = 1
  weight?: number (>= 0, <= 1000000) = 1
  mods: ({
    stat: id
    op: "flat" | "add_pct" | "mul"
    range: [number (>= -100000, <= 100000), number (>= -100000, <= 100000)]
  })[] (at least 1)
}
```

#### `uniques` (core)

```
{
  name: string (min length 1)
  base: id | tag
  minIlvl?: integer (>= 1, <= 100) = 1
  weight?: number (>= 0, <= 1000000) = 1
  mods?: ({
    stat: id
    op: "flat" | "add_pct" | "mul"
    value: number (>= -100000, <= 100000)
  })[] = []
  onHit?: effect[]
  flavour?: string = ""
  palette?: string (min length 1)
}
```

#### `materials` (core)

```
{
  name: string (min length 1)
  icon: string
  color: integer (>= 0, <= 16777215) | string (matching /^#[0-9a-fA-F]{6}$/)
}
```

#### `loot_tables` (core)

```
{
  chance?: number (>= 0, <= 1) = 1
  chancePerDepth?: number (>= 0, <= 1) = 0
  rolls?: [integer (>= 0, <= 6), integer (>= 0, <= 6)] = [1,1]
  entries: ({
    type: "gold"
    weight: number (>= 0, <= 1000000)
    amount: [integer (>= 0, <= 1000000), integer (>= 0, <= 1000000)]
  } | {
    type: "material"
    weight: number (>= 0, <= 1000000)
    material: id
    amount: [integer (>= 1, <= 999), integer (>= 1, <= 999)]
  } | {
    type: "item"
    weight: number (>= 0, <= 1000000)
    items?: id or tag = "#core:items"
    minRarity?: "common" | "magic" | "rare" | "unique"
    ilvlBonus?: integer (>= -20, <= 20) = 0
  } | {
    type: "table"
    weight: number (>= 0, <= 1000000)
    table: id or tag
  } | {
    type: "nothing"
    weight: number (>= 0, <= 1000000)
  })[] (at least 1)
}
```

#### `vendors` (core)

```
{
  name: string (min length 1)
  desc?: string = ""
  sprite: id
  palette?: string (min length 1)
  screen?: id = "core:shop"
  order: number
  x?: integer (>= 0, <= 400)
  stock?: {
    table: id or tag
    size: integer (>= 0, <= 8)
    markup?: number (>= 1, <= 100) = 4
    ilvlPerDepth?: number (>= 0, <= 100) = 1.5
    ilvlBonus?: integer (>= -100, <= 100) = 0
  }
  services?: ({
    type: "sell"
    share?: number (>= 0, <= 1) = 0.25
  } | {
    type: "upgrade"
    gold: {
      base: number (>= 0, <= 1000000)
      growth?: number (>= 1, <= 10) = 1
    }
    material?: id
    materials?: {
      base: number (>= 0, <= 1000000)
      growth?: number (>= 1, <= 10) = 1
    } = {"base":1,"growth":1}
  } | {
    type: "reroll"
    material: id
    amount: integer (>= 1, <= 999)
    gold?: integer (>= 0, <= 1000000) = 0
  } | {
    type: "salvage"
    yields: { [key: string]: ({
      material: id
      amount: integer (>= 1, <= 999)
    })[] }
  } | {
    type: "potion"
    field: "heal" | "charges"
    step: number (> 0, <= 1)
    max: number (> 0, <= 10)
    gold: {
      base: number (>= 0, <= 1000000)
      growth?: number (>= 1, <= 10) = 1
    }
  } | {
    type: "tonics"
    tonics: id or tag
  })[] = []
}
```

#### `tonics` (core)

```
{
  name: string (min length 1)
  icon: string
  desc?: string = ""
  price: integer (>= 0, <= 1000000)
  mods: ({
    stat: id
    op: "flat" | "add_pct" | "mul"
    value: number (>= -100000, <= 100000)
  })[] (at least 1)
}
```

#### `companions` (core)

```
{
  name: string (min length 1)
  desc?: string = ""
  sprite: id
  palette?: string (min length 1)
  life: number (>= 1, <= 10000000)
  armour?: number (>= 0, <= 1000000)
  resist?: { [key: string]: number }
  attack: {
    damage: number (>= 0, <= 1000000)
    type: id
    interval: number (>= 0.1, <= 30)
    range: number (>= 0, <= 80)
    windup: number (>= 0, <= 10)
    projectile?: {
      sprite: id
      speed: number (>= 1, <= 120)
    }
    hazard?: {
      warn: number (>= 0.016666666666666666, <= 10)
      width: integer (>= 1, <= 30)
    }
    cast?: effect[]
  }
  hitEmitter?: id = "core:blood"
  growth: {
    life: number (>= 0, <= 1)
    damage: number (>= 0, <= 1)
  }
  ranks: {
    vigour: {
      max: integer (>= 1, <= 20)
      perRank: number (>= 0, <= 1)
      cost: {
        base: number (>= 1, <= 1000)
        growth: number (>= 1, <= 3)
      }
    }
    arms: {
      max: integer (>= 1, <= 20)
      perRank: number (>= 0, <= 1)
      cost: {
        base: number (>= 1, <= 1000)
        growth: number (>= 1, <= 3)
      }
    }
    ability: {
      max: integer (>= 1, <= 20)
      cost: {
        base: number (>= 1, <= 1000)
        growth: number (>= 1, <= 3)
      }
    }
  }
  ability: {
    name: string (min length 1)
    desc?: string = ""
    cooldown: number (>= 0.1, <= 120)
    reach: number (>= 0, <= 80)
    effects: effect[] (at least 1)
    perRank: { [key: string]: number (>= -10000, <= 10000) }
  }
}
```

#### `ai` (core)

A function `(world, entity) => void`, added by a script with `api.registries.add`; data files cannot add these.

#### `feature_handlers` (core)

A function `(world, use) => void`, added by a script with `api.registries.add`; data files cannot add these.

#### `boss_moves` (core)

A function `(world, call) => void`, added by a script with `api.registries.add`; data files cannot add these.
<!-- schema-docs:end -->
