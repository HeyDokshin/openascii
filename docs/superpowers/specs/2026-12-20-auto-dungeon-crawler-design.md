# Auto dungeon crawler — design

Date: 2026-12-20. Replaces the game described in
`2026-12-19-ascii-roguelike-autoscroller-design.md`; the engine, mod system and
shell described there stay.

## Intent and why

The first build was a lane-dodging runner. The owner played it and said it is the
wrong game: it reads as a space runner, enemies do not attack, progress does not
persist in a way that matters. What they want is an **automatic action RPG**: a hero
who goes down into dungeons and fights by themselves, monsters that come at the hero
and hit back, loot, and a **hub** the hero returns to between delves to spend what
they found on permanent growth. Dark fantasy mood: crypts, undead, torchlight —
not neon, not space.

The owner also wants to make the creature art themselves. Every creature is a small
block of characters (a "model") stored as a plain text file that can be redrawn,
recoloured and animated without touching code.

## Goals

- A delve is watchable and mostly automatic: the hero walks, meets enemies, both
  sides attack on their own timers. The player's hands do a few meaningful things
  (below), not movement.
- Enemies visibly approach and attack; the hero can die.
- Everything the hero gains is persistent and lives in the character slot: level,
  skills, equipment, gold, materials, unlocked dungeons and depths.
- A hub screen between delves, where all spending happens.
- Creature art is data: 6×4 character models with animation frames, recolourable
  through palettes, replaceable by mods and by the owner.
- A starter art set drawn by the builder: two hero classes, about ten enemies, two
  bosses, the hub's inhabitants.
- Mods can add dungeons, rooms, enemies, models, palettes, items, affixes, skills,
  classes and hub vendors with data files, and behaviour with an optional script —
  same zip install as today.

## Non-goals

- Manual movement or aiming.
- Multiplayer, trading, online anything.
- Sound (still none).
- Keeping the lane runner playable as a second mode. It is removed from the code;
  git history keeps it.
- A sprite editor inside the game. There is a viewer; drawing happens in a text
  editor.

## Anti-goals

- It must not feel like dodging on rails. No lanes, no obstacle patterns.
- It must not look like science fiction: no neon palette, no ship/laser glyphs.
- No names, characters, items, classes or layouts taken from an existing game. The
  genre is the reference, nothing more specific.
- An idle screen that plays itself with nothing to decide. Every room should leave
  the player something to do or choose within a few seconds.

## What stays, what goes

Stays unchanged in purpose: the character-grid renderer (WebGPU with WebGL2
fallback), fixed-tick deterministic simulation, entities/components, events,
registries with tags and patches, stats with modifiers, the mod loader, zip install
with the trust dialog, the mod store, saves with versions and migrations, six
character slots, main menu, settings, key rebinding, English/Russian text, the
single-file build, the Tauri config, CI.

Goes: lanes, auto-scroll as the core mechanic, segment spawning, level-up offer
picks, weapons-as-auto-fire, synergies, the two biomes and their enemies and bosses,
the meta tree screen as a menu item, the run summary in its current form.

The base game remains the built-in mod `core`, written only against the public SDK.
Whatever the new game needs from the engine or SDK is added there first.

## The loop

`Main menu → choose character → Hub ⇄ Dungeon`. The hub is where a loaded character
always lands.

### Hub

One screen showing a small town scene drawn with models: the hero and the
inhabitants standing at their posts. The player moves a cursor between posts
(left/right) and opens one (confirm):

- **Smith** — upgrade an item's level for gold and materials; reroll one affix of an
  item for materials; salvage items into materials.
- **Alchemist** — improve the potion (heal amount, number of charges) permanently;
  buy single-delve tonics.
- **Mentor** — the class skill tree: spend skill points (one per hero level) on
  passive nodes and on unlocking/ranking active skills; choose which active skills
  sit in the three skill slots.
- **Stash** — storage shared by all characters of the account; move items between
  bag and stash.
- **Hero** — equipment and bag: equip, compare, mark as junk.
- **Portal** — choose a dungeon and a starting depth among those unlocked, then
  enter.

Vendors are registry entries: a mod can add a post with its own screen.

### Dungeon

Side view. A dungeon is a sequence of **floors**; a floor is a sequence of
**rooms** ending in a stair room; every fifth floor (configurable per dungeon) ends
in a boss room. Rooms are generated from the dungeon's room pool by the seeded
generator.

The hero stands left of centre; the room scrolls past as the hero walks right. When
enemies are within engagement range the hero stops and fights. When the room is
clear the hero walks on, picking up what dropped.

**Combat model.** One-dimensional positions along the corridor (columns), in ticks.
Each combatant has life, an attack with damage, interval, range and a wind-up, plus
defences. Enemies advance until in range of the hero and then attack on their own
timers:

- melee enemies close in and form a queue in front of the hero (a configurable
  number can strike at once);
- ranged enemies stop at their range and shoot projectiles that travel;
- casters stand back and cast telegraphed effects (ground hazards under the hero,
  buffs on allies, summons);
- elites are a base enemy plus one or two modifier entries (faster, shielded,
  explodes on death, …);
- bosses have phases defined in data and a larger model.

The hero attacks the nearest enemy in range automatically with the equipped weapon.
Damage has types (physical, fire, cold, poison, shadow) with matching resistances;
armour reduces physical damage; there is critical chance, block, life on hit —
all ordinary stats with modifiers from gear, skills and effects.

**What the player does during a delve.**

- Fires up to three **active skills** (keys 1–3) with cooldowns and a mana cost:
  a cleave, a shield, a bolt, a summon, … Skills are data plus an effect handler.
- Drinks the **potion** (limited charges per delve, refilled in the hub and partly
  by shrines).
- At a **fork** (most rooms end in one) picks one of two or three doors, each
  labelled with what lies behind it: a fight, an elite pack, a shrine, a treasure
  room, a cursed chest, a rest spot, the stairs.
- Decides when to **leave**: at any stair room the player may return to the hub
  with everything found, or go deeper. Reaching a depth for the first time unlocks
  it as a starting depth.
- Between rooms may open the bag to equip something just found.

**Death.** The delve ends, the hero returns to the hub. Items found are kept;
a configurable share of the gold and materials found during this delve is lost.
Experience is kept.

**Loot.** Enemies and chests drop gold, materials and items. An item is a base
(weapon / off-hand / helm / armour / amulet / ring) with an item level tied to
depth, a rarity (common, magic, rare, unique) and a set of affixes rolled from
affix pools by tag. Uniques are hand-defined entries with fixed properties. Equip
slots: weapon, off-hand, helm, armour, amulet, two rings. The bag has a fixed
number of cells.

**Progression.** Killing gives experience; a level gives a skill point and base stat
growth from the class. Depth scales enemy life, damage and item level by formulas
whose coefficients live in the dungeon's data.

### What is saved

Per character slot: name, class, level and experience, skill tree state and skill
slot assignment, equipped items, bag, gold, materials, potion upgrades, unlocked
dungeons and deepest depth per dungeon, lifetime counters. Per account: the stash,
settings, mod list. A delve in progress is **not** saved: closing the game during a
delve returns the hero to the hub as if they had left at the last stair room they
passed (items and experience up to that point kept).

Existing saves from the runner build are migrated: each used slot keeps its name,
becomes a level-1 hero of the default class, and its coins become gold. Old
upgrade-tree purchases are dropped. This is a version bump with a migration and a
test, like every persisted change.

## Creature models

A **model** is a block of characters, 6 wide × 4 tall by default, with named
actions, each a list of frames. Bosses and hub scenery may declare a larger size
(up to 16×8).

### File format

A plain text file, `sprites/<name>.sprite` inside a mod (the core mod's own models
live the same way). Designed to be typed by hand:

```
sprite skeleton
size 6 4
anchor 3 3            # column and row of the feet, for placement

palette default
  b bone   #d8d2c0
  e eyes   #ff5040
  w weapon #9aa0a8

action idle  fps 3  loop
--- art
  .-.
 (o o)
  |=|\
  / \
--- colour
  bbb
 beeeb
  bbbw
  b b
--- art
  .-.
 (o o)
  |=|/
  / \
--- colour
  bbb
 beeeb
  bbbw
  b b

action attack  fps 10  hit 2
...
```

- Lines of an art frame are padded with spaces to the declared width; fewer lines
  than the height are padded at the bottom. Space means "draw nothing" (the
  background shows through).
- The colour layer uses one letter per cell naming a **role**; a `.` or space
  inherits the model's first role. The colour layer is optional — without it the
  whole model uses the first role.
- `palette` blocks map role letters to a role name and a colour. A model may carry
  several named palettes; palettes can also be separate registry entries
  (`data/palettes/*.json`) so one model serves several creatures.
- Standard actions: `idle`, `walk`, `attack`, `cast`, `hurt`, `die`. Only `idle` is
  required; a missing action falls back to `idle`. `attack` and `cast` may name the
  frame on which the hit lands (`hit N`), which the combat system uses to time
  damage with the animation.
- Models are drawn facing right. Facing left is produced by mirroring columns and
  swapping paired characters (`/\`, `()`, `<>`, `[]`, `{}`, `db`, `qp`); a model
  may add its own pairs or mark itself `nomirror`.
- A parse error names the file, the line and what was expected; a bad model never
  breaks the game — the creature is drawn with a fallback block and the problem is
  listed on the Mods screen.

Creatures (hero classes, enemies, vendors) reference a model id and a palette id in
their data. Temporary tints (hit flash, frozen, poisoned, elite aura) are applied on
top by the draw system.

### Viewer

A **Bestiary** entry in the main menu lists every loaded model and plays its
actions with each palette, at 1× and with the mirror toggle, and shows parse
problems. With the dev server running, editing a `.sprite` file updates the viewer
without a reload; in the built game, dropping a single `.sprite` file on the window
previews it in the viewer without installing anything.

### Starter set (builder draws)

Hero classes: a melee class and a caster class, each with all six actions. Enemies:
about ten across two dungeons — e.g. a shambling corpse, a skeleton with a blade, a
skeleton archer, a bat swarm, a cultist caster, a rat pack, a slime, a ghost, an
armoured brute, a mimic chest. Two bosses with larger models. Hub inhabitants:
smith, alchemist, mentor, a stash chest, a portal. All names and designs original.
This set is a draft the owner intends to redraw; correctness of the format and the
pipeline matters more than polish.

## Look

Dark background, warm low-saturation palette (bone, rust, moss, torch orange, blood
red for danger), one accent colour for magic. Room backdrops are sparse: floor line,
wall texture, torches, doors — drawn from room data, not hard-coded. The HUD shows
life and mana bars, skill slots with cooldowns, potion charges, depth, gold.

## Controls

Keyboard only, rebindable: skills 1–3, potion, left/right + confirm at forks and in
the hub, bag, pause, back. Nothing requires reaction faster than a skill press.

## Modding surface

New registry kinds in core: `sprites` (from `.sprite` files), `palettes`,
`classes`, `skills`, `skill_trees`, `enemies`, `enemy_modifiers`, `bosses`,
`dungeons`, `rooms`, `room_features` (shrines, chests, …), `items` (bases),
`affixes`, `uniques`, `loot_tables`, `vendors`, `stats`, `damage_types`. Mechanics
keep referring to tags. Enemy AI kinds, skill effects, room features and vendor
screens are extension points a script mod can add to. The example mod and the
modding guide are rewritten for the new game: at least a new enemy with its own
model, a new unique item, and a patch to a core enemy.

The zip reader accepts `sprites/*.sprite` text files with the same size and path
rules as other files.

## Constraints

- All existing project rules hold: layering, ids and tags, no tunable numbers
  outside config/data, versioned persisted shapes with migrations and tests, no
  allocation in per-tick/per-frame code, strict TypeScript, text through language
  files in English and Russian, single-file build that runs from `file://`.
- Simulation stays deterministic for a seed; the sprite parser, mirroring,
  generator, combat maths and loot rolls are pure modules with unit tests.
- The screen is still the 80×30 character grid.

## Approaches considered

1. **Replace the runner in place (chosen by the owner).** Keep engine, SDK shell,
   saves, mods, menu; rewrite the core mod's game. Cheapest path to the right game;
   loses the runner except in history.
2. Keep the runner as a second game mode. Nothing lost, but doubles the code and
   tests to maintain for a mode the owner does not want.
3. Start a new project. Cleanest, but throws away working saves, mod install, menu
   and renderer that do not depend on genre.

## Left to the builder

- All balance numbers, formulas' coefficients, drop rates, room pool contents.
- Exact names and designs of classes, skills, enemies, items, dungeons (original).
- The number and content of skill-tree nodes (enough that two builds of the same
  class play differently).
- HUD and hub layout within the 80×30 grid.
- Internal structure of the core mod and what is added to the SDK.
- Which tonics, shrines and room features exist beyond one of each kind.

## Not verified / carried over

WebGPU/Metal, WebKit and the macOS bundle have still never been run; nothing in this
design changes that. Balance will be untested by a human until the owner plays.
