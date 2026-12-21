# Auto-use, a responsive screen, more dungeons and a companion — design

Date: 2026-12-21. Approved by the owner in conversation ("спутник под управлением игры, подходит").
Builds on `2026-12-20-auto-dungeon-crawler-design.md`; everything there still holds unless this changes it.

## Intent

The owner asked for five things after playing the first release:

1. skills that use themselves;
2. a game that is at least semi-responsive;
3. more dungeons;
4. a "second player" obtained as a new skill — a companion the game controls, not a second person at the keyboard;
5. rare coins dropped by monsters, spent on upgrading that companion.

The why, as far as it was said: the game is meant to be an *automatic* action RPG, and it should be playable on
whatever screen it is opened on.

## Goals

- A delve can be watched to its end with no key pressed and still use the hero's skills and potion sensibly.
- The game fills any landscape window without distortion and can be played by touch alone.
- Four dungeons instead of two, each with its own enemies, rooms, look and two bosses.
- A companion that fights beside the hero, earned through the skill tree and improved with a rare currency.

## Non-goals

- No second human player, no networking.
- No reflow of the 80×30 grid into other grid sizes; no portrait layout beyond a "turn the device" notice.
- No new character class, no new item slots.
- No rebalancing of what already ships beyond what the new systems force (the bot retunes; see Balance).

## Anti-goals

- Auto-use must not make outcomes depend on rendering or speed: it is part of the deterministic simulation.
- Auto-use must not remove the player's keys: a manual press still works, and auto can be turned off per slot.
- Touch controls must not cover the fight.

## Approaches

**Auto-use.** (a) A per-slot auto flag read by the simulation's skill step — chosen: one rule, saved with the hero,
the same code path as a key press. (b) A global "autoplay" switch only — rejected: no way to keep one skill for
manual use. (c) Scripted priorities per skill — rejected as far more than was asked.

**Responsive.** (a) Keep the 80×30 grid and fit it to the window with letterboxing, add touch input — chosen: the
whole game is drawn for that grid. (b) A second, narrow grid layout for phones — rejected: every screen would need a
second layout. (c) CSS scaling only, no touch — rejected: it would look right on a phone and still be unplayable.

**Companion.** (a) A persistent ally unit granted by a skill-tree node, with its own saved ranks — chosen: the delve
already has the hero's side (`team` 0) and allies summoned by skill effects. (b) A timed summon skill only — rejected:
that already exists and is not "a second player". (c) A second hero slot fighting alongside — rejected: two full
heroes doubles gear, saves and balance.

## Design

### Auto-use

- Each of the three skill slots and the potion has an **auto** flag, saved with the hero. New and migrated heroes
  have all four on.
- In the skill step of the simulation, an auto slot behaves as if its key were pressed on a tick where the press
  would be accepted *and useful*: the skill is ready and affordable, the hero is free to cast, and
  - a damaging or debuffing skill has an enemy within its reach;
  - a healing skill finds the hero below a life threshold;
  - a buff or summon skill is not already active.
  The potion is drunk below a life threshold while charges remain. Thresholds and the reach rule are config values.
- Lower slots go first, as with keys. A manual press is handled exactly as before.
- The flags are toggled at the Mentor (where slots are assigned) and in the delve (a key cycles "auto all / auto
  none"; the HUD marks auto slots). Text through the language files.
- The balance bot's "hands_off" player now means: auto on, no keys.

### Responsive screen and touch

- The canvas keeps the grid's aspect ratio and is scaled to the largest size that fits the window, centred, at any
  size and device pixel ratio; resizing and rotating re-fit it. Integer scaling is preferred when the window allows
  it and dropped when it would leave the grid smaller than a set share of the window.
- In a portrait window the game shows a "turn your device" notice instead of an unreadably small grid (the game keeps
  running underneath; a delve pauses).
- **Touch**: a tap on a menu row moves the cursor there and confirms; a tap on a labelled choice (fork doors,
  dialog buttons) picks it; swipes or edge taps stand for the arrow keys where a screen scrolls. In a delve an
  on-screen strip below the grid's HUD holds the three skills, the potion, speed, bag and pause. The strip is drawn
  only after the first touch, in the letterbox area when there is one, and otherwise over the HUD's hint row.
- Touch is input mapped to the same actions as keys (through the input map), so every screen keeps one code path.
- `<meta viewport>` and CSS prevent page zoom and scrolling on touch.

### More dungeons

Two new dungeons in core data, unlocked in a chain after the Sunken Mine (depth 5 of the previous one):

- **Thornwood Barrow** — overgrown burial woods: beasts and briar things, poison and bleed pressure;
- **Cinder Vault** — a burnt-out foundry: constructs and fire casters, burst damage and ground hazards.

Each has its own enemy set (at least six enemies across melee, ranged and caster roles, reusing existing sprite
models with new palettes where a silhouette fits and adding new 6×4 models where it does not — at least four new
models per dungeon), its own room pool, backdrop, palette, loot table tilt, and two bosses (depth 5 and 10) following
the existing boss rule (two boss definitions may share a model with a recolour and an added attack). Names and art
are original.

### The companion

- A new skill-tree node in each class's tree, **Sworn Companion**, with a prerequisite a few levels in. Taking it
  recruits the companion permanently for that hero; it is not a slotted skill and costs no skill slot.
- The companion is a unit on the hero's side with its own 6×4 model (two looks: a shield-bearer for the Hexwright,
  a lantern-archer for the Warden, so it covers what the class lacks). It walks with the hero, attacks on its own
  timer by the same combat rules as any unit, can be hit, and when it falls it is out until the next room
  (configurable), not for the delve.
- Its strength comes from the hero's level and from **companion ranks** in three lines — vigour (life), arms
  (damage), and one trained ability (a taunt for the shield-bearer, a volley for the archer) — each with a cap.
- Ranks are bought at the Mentor with the rare currency below. The Mentor shows the companion's sheet.
- Saved per hero: recruited or not, the three ranks. A hero whose companion's definitions are missing (mod removed)
  keeps the ranks set aside, like other content.

### Marks

- A new material, **Oath Mark**, in the existing materials purse.
- Dropped by bosses (always, a few), elites (often, one), and ordinary enemies (rarely) — drop chances in loot data,
  scaled gently by depth. Kept or lost on death by the same rule as other materials.
- Spent only on companion ranks; rising cost per rank. Shown in the delve summary and the hub like other materials.

### Balance

The balance bot gains the auto-use player and the companion, and the CI targets stay as they are for the first
dungeon. The new dungeons get measured rows in `docs/balance.md` and are tuned so that a hero who has cleared the
previous dungeon's first boss can enter. Marks are tuned so the first companion rank is affordable after the first
boss kill and the last ranks take many delves.

### Saved data

`HeroSave` gains the auto flags and the companion block: a version bump with a migration and a frozen-literal test.
The purse already holds materials by id.

## Left to the builder

Exact numbers, enemy and boss designs within the themes above, the look of the touch strip, key choices for the new
actions, and how the Mentor lays out the companion sheet.
