# Self-playing delves, bought conveniences, livelier foes and a layered scene — design

## Intent

The game is an automatic dungeon crawler: the hero fights on its own and the player steers. Today the delve still
stops and waits at every fork and after every death, the fights are mostly "walk up and hit", and the scene is one
flat layer. This change makes a delve able to run from the Portal to a death and on again without a key, gives the
player small conveniences to buy early, makes fights read differently from room to room, and gives the dungeons and the
town depth on screen.

The owner's words, which bind the design:

- "add a three second cooldown while the passage forks. add priority to the rooms. make that so auto also picks the
  best room Descent - Treasure room - Shrine - Rest spot - Elite Pack - Fight. Pick rest spot only if needed. every
  option should fit the best case scenario"
- "on the death screen, there should be 5 second cooldown until try again, go to lower level if possible after death" —
  clarified in two answers: "if the run went 5 floors down, a new level opens — let the player into the new level",
  and "you start at Depth 1 again; nothing is to be lost on death". Read together: the retry starts at depth 1, in
  the newest dungeon the hero has opened (a dungeon opens by reaching a depth of the one before it); a death takes
  nothing.
- "speed upgrades and autouse you can buy at a relatively low price for coins"
- "add new types of enemies, less boring ones"
- "add better and new visuals for hub and dungeons - i want to have a background a foreground and a middle ground
  where fights happen. improve the visuals but keep it relatively the same style"

## Goals

1. A fork decides itself after three seconds, on the best door.
2. A fallen hero loses nothing and is back at depth 1 after five seconds, in the newest dungeon it has opened.
3. Faster speeds and auto-use are things a new hero buys, cheaply, with gold.
4. New enemies whose behaviour differs, not only their numbers.
5. Three scene layers in every dungeon and in the town, in the same ASCII style and palettes.

## Non-goals

- No new dungeon, class, companion or currency.
- No change to how a fight resolves for the existing enemies; existing seeds of the existing dungeons play as before
  wherever this design does not say otherwise (see Determinism).
- No real-time parallax engine: layers are grid cells, like everything else.
- Row taps on the town screens, and the other deferred items of the previous plan, stay deferred.

## Anti-goals

- A delve that plays itself into a worse outcome than a careless player would get (walking into an elite pack at low
  life when a rest spot was offered).
- A countdown that takes a decision away from a player who is reading: any key that moves the cursor stops it.
- An existing hero losing speed or auto-use it already had.
- A foreground that hides the fight.

## Constraints

- Layers `engine` → `sdk` → `mods`; `src/mods/**` imports only `@openascii/sdk`. A missing extension point is added to
  the SDK first.
- Every number is a setting or data: countdown lengths, the door order, "rest is needed" thresholds, prices, enemy
  numbers, layer densities.
- Deterministic 60 Hz simulation, identical at 1×/3×/undrawn. Countdowns that decide something in the simulation are
  counted in ticks, not in frames.
- Persisted shapes carry schema + version + migrate + a frozen-literal test. HeroSave is v9 today.
- No per-tick or per-frame allocation on hot paths.
- en/ru parity; every line fits 78 cells. Single-file build runs from `file://` under the current CSP.
- Names, creatures and art are original.

## Approaches considered

**Where the fork decides.** (a) In the simulation's flow, in ticks. (b) In the choice screen, counting its fixed
updates, with the pick itself a pure function. Chosen: (b): the simulation does not tick while a choice is up, and
because the pick is pure (`bestDoor`) the balance bot calls it directly and drawn and undrawn runs agree.

**How the best door is known.** (a) Hard-coded order in code. (b) A `doorOrder` list in the core config plus one pure
function `bestDoor(doors, hero state, config)`. Chosen: (b); the bot, the fork screen's starting cursor and the timer
all call the same function.

**What "buying" speed and auto-use changes.** (a) Remove them from heroes until bought. (b) New heroes start without;
existing heroes keep what they had (migration grants them). Chosen: (b) — it is the anti-goal above.

**New enemies.** (a) Data only, on the three existing behaviours. (b) New behaviours registered beside `core:melee`,
`core:ranged`, `core:caster`, each a small pure step, with data on top. Chosen: (b); (a) is what "boring" describes.

**Layers.** (a) Three sprite scenes with their own cameras. (b) One scene as today (the middle ground), plus a far
layer and a near layer drawn by the backdrop from data, each scrolling at its own share of the camera. Chosen: (b):
the backdrop already draws by hashing world cells, so a layer is the same code at another scroll rate, with no
allocation and no new engine surface.

## Design

### 1. Forks: a countdown and a best door

- When a fork (or the stairs' choice) opens, a countdown of `fork.seconds` (default 3) starts. The simulation is
  stopped while a choice is up, so the choice screen counts its own fixed 60 Hz updates — it does not shorten at 2× or
  3×, and it holds while the pause menu or the bag is open over it. The fork shows it ("Going on in 3…").
- The cursor starts on the best door. When the count ends, that door is taken. Enter takes the highlighted door at
  once. Moving the cursor stops the countdown for that fork; it does not restart.
- `fork.seconds` 0 turns the countdown off (the fork waits, as today). The setting is in the F2 panel.
- Best door: the first kind in `doorOrder` that a door of the fork has. Default order: `stairs` (Descend), `treasure`,
  `shrine`, `rest`, `elite`, `fight`. `rest` counts only when it is needed: life below `rest.lifeBelow` (default 0.6
  of max) or potion charges below `rest.chargesBelow` (default 1) — otherwise `rest` sorts after `fight`. When rest
  is needed, `fight` sorts before `elite` (a hurt hero is not sent into the hardest room). Kinds not in
  the list (`cursed`, a mod's own) sort last, in their fork order. Ties keep the fork's order.
- At the stairs the choice is Descend or Return to hub: Descend is best.
- A room's offer (a shrine's blessings, a chest's Open / Pass by, a cursed chest) gets the same countdown and a best
  option from data: each `room_features` option may carry `auto: true`; the first such option is best, else the first
  option. Core marks: chest → Open; shrine → its first blessing; cursed chest → Pass by.
- The balance bot's policies keep choosing as they do; a new policy `auto_doors` uses `bestDoor`.

### 2. Death: nothing lost, back in after five seconds

- A death takes nothing: `deathLossShare` defaults to 0 (the setting stays, for mods and the F2 panel). The summary
  of a death no longer lists a loss when there is none.
- On the summary of a delve that ended in the hero's death, a countdown of `death.retrySeconds` (default 5) runs
  ("Into the Sunken Mine, depth 1, in 5…"). At its end the hero starts a new delve at depth 1.
- The dungeon of the retry: the last dungeon in the Portal's order that is open to the hero — so a run that opened
  the next dungeon sends the hero there; otherwise it is the dungeon the hero died in. (Dungeons open as today, by
  reaching a depth of the one before.) The Portal still offers every reached depth to a player who chooses by hand.
- Enter starts the retry at once (after the summary's existing guard time); Esc / back goes to the town and cancels
  it. Any other key does not cancel.
- `death.retrySeconds` 0 turns it off: the summary waits, as today.
- A summary of a delve the hero left alive (Return to hub, abandon) is unchanged.
- The summary is a screen (the simulation is stopped there); the countdown counts the screen's fixed updates.

### 3. Bought conveniences

- Three purchases at the Mentor, each bought once per hero, for gold:
  - **Quick step** — unlocks 2×. Price `conveniences.speed2` (default 40 gold).
  - **Quicker step** — unlocks 3×; needs Quick step. Price `conveniences.speed3` (default 120 gold).
  - **Trained hands** — unlocks auto-use of skills and the potion (the T / Q toggles). Price `conveniences.autoUse`
    (default 60 gold).
  Prices are meant to be met within the first two or three delves; the balance pass checks it.
- A hero without a purchase: the speed key cycles only the speeds it owns (1× alone does nothing and the HUD hint for
  the key is dimmed); the auto toggles answer with a notice naming the Mentor.
- HeroSave v10: `conveniences: { speed2, speed3, autoUse }` booleans. Migration from v9 sets all three true — an
  existing hero keeps what it had. A new hero starts with all false and auto flags off.
- The fork and death countdowns are not purchases: they are how the game plays.
- Dev heroes (`?delve=`) own everything.

### 4. New enemies

New behaviours, each registered like the existing three and usable by mods:

- `core:charger` — stands off, winds up visibly, then crosses the room in one rush; its blow lands on arrival; a long
  recovery after.
- `core:bomber` — walks to the hero and bursts on death or on reaching it: a hazard around where it fell.
- `core:warder` — stays in front of its allies; foes behind it take reduced damage from the front while it lives.
- `core:mender` — stays at the back and heals the most hurt ally on a cooldown; never heals bosses.
- `core:splitter` — on death leaves two smaller ones (which do not split again and drop nothing).
- `core:lurker` — unseen until the hero is within reach, then rises with a first heavy blow.

Content: eight new enemies across the four dungeons (two each), each on one of these behaviours, each with its own
6×4 model, name (en/ru) and Bestiary entry, joined to its dungeon's packs from depth 2 on so the first floors stay as
they are. The builder names and draws them; they must read as what they do (a charger looks like it charges).

Kills by burst, split spawns and healed life go through the existing damage, death and loot paths: xp, loot and Oath
Marks once per kill; split spawns count as summoned (no loot, no marks).

### 5. A layered scene

- A `backdrops` entry gains two optional layers: `far` and `near`. Each has glyph sets, a density, a colour (dim for
  `far`, dimmer and sparse for `near`), the rows it may use, and `scroll` — the share of the camera's movement it
  follows (`far` < 1, the middle ground = 1, `near` > 1).
- The sprite scene gains an optional front-draw hook (SDK + engine) so the backdrop can draw `near` after the
  creatures and particles.
- `far` is drawn first (distant arches, trunks, furnace mouths, a skyline); then today's backdrop and the creatures;
  `near` is drawn last, only in rows below the floor line and in the top two scene rows, and never over a creature's
  cells, a floating number, the HUD or a boss's life bar.
- Each dungeon's backdrop gets both layers, distinct per dungeon: the crypt (arches and hanging chains far; broken
  pillars' bases and bones near), the mine (shafts and beams far; rails and rubble near), Thornwood (trunks and
  canopy far; roots and grass near), the Cinder Vault (furnace mouths and pipes far; slag and grates near).
- The town gets the same three layers behind and before its posts.
- Reduced motion (the existing display setting) fixes `far` and `near` to scroll 1.
- Existing mod backdrops without the new fields draw exactly as today.

## Determinism

- Fork and offer countdowns live on the choice screens and consume no random numbers. A delve with `fork.seconds` 0
  plays as before for the same seed; the test fixture turns the countdown off unless a test is about it.
- New enemies appear only in new room templates with `minDepth: 2` (their own tags), so depth-1 floors of existing
  seeds are unchanged.
  Deeper floors of existing seeds change (new packs can be drawn): tests pinning those are re-pinned and the balance
  targets re-measured.
- Layers draw from hashes of world cells and the delve seed and touch no random stream.

## Balance

The balance bot gains `auto_doors` and the purchases (it buys them when it can afford them, before companion ranks).
`docs/balance.md` is re-measured: gold to all three purchases, the share of delves the auto-door policy survives
against the first-door policy, and the new dungeons' targets with the new enemies in their packs. Targets that move
are re-fitted with the reason written down.

## Left to the builder

- Names, models and numbers of the eight enemies; glyphs and densities of the layers.
- Where on the Mentor screen the purchases sit, and their Russian names.
- The exact wording of the countdown lines.
- Whether a behaviour needs a new SDK extension point or fits the existing AI registry.

## Calls made without the owner

- Prices (40 / 120 / 60 gold) and the "rest is needed" thresholds are first guesses; the balance pass reports what
  they measure to.
- With nothing lost on death, the stairs' best option is always Descend.
- "The new level" is read as the next dungeon; if the owner meant something else, only the retry's dungeon changes.
