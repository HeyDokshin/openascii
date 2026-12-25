# Balance

**No human has played this balance.** Every number below was measured by a bot that plays the game headless
(`tests/core/bot.ts`), not by a person. The bot plays one simple policy in every room and never adapts. The numbers
say whether the pace targets hold for that policy. They do not say whether the game is fun.

The tables record three tuning passes: the first (the crypt's pace), a second for auto-use, the companion and the
two dungeons after the Sunken Mine ("Second pass" below), and a third for delves that go on by themselves, what the
Mentor sells for gold and the eight new foes ("Third pass"). **No human has played Thornwood Barrow, the Cinder Vault,
the companion or the new foes either.** They are prose: no test checks
them against the data. `tests/ci/balance.test.ts` checks the targets themselves, and `node scripts/playtest.mjs`
reproduces every table (the command is given with each one).

## How it is measured

`node scripts/playtest.mjs` plays real delves: it loads the real `core` mod into a real simulation, pushes the real
screens and presses the real keys. Only the hub routine calls the game's rules directly, without the shop screens.

Options:
- `--seeds N` (default 40) and `--seed-from S` (default 1);
- `--policy casual|sharp|hands_off|unattended|first_delve|auto_doors|first_door` (default `casual`);
- `--classes`, `--delves`, `--boss-depth`, `--max-depth`, `--cursed-depth`;
- `--dungeon ID` plays another dungeon than the crypt (fresh heroes from its depth 1, replayed heroes from level 1);
- `--chain` plays heroes through every dungeon in turn instead (see "The dungeon chain"); with it, `--deep-depth N`
  and `--deep-delves N` send each hero that killed a dungeon's first boss on to the boss of depth N there;
- `--unattended` plays heroes nobody plays instead, `--delves` in a row, each fall going back in where the game sends
  the hero; `--hub` adds a hub visit between delves (see "Falling and going back in");
- `--trace N` prints each delve of the first N replayed heroes; `--json` prints the numbers as JSON.

**The players** (`POLICIES` in the bot). `casual`, `sharp` and `hands_off` choose the same way everywhere; the others
differ where it is said.

- **`casual`** is the reference. Every balance target is measured with it. It waits 0.5–1 s (`CASUAL_REACTION`) from
  the moment a key becomes useful to pressing it.
- **`sharp`** presses on the tick a key becomes useful.
- **`hands_off`** presses no skill and no potion, ever. Since auto-use, its hero has every auto flag on: the game
  casts its skills and drinks its potion by its own rules (`game/autoUse.ts`). `casual` and `sharp` play with every
  auto flag off, as they were measured before auto-use existed.
- **`auto_doors`** and **`first_door`** are `casual` but for the forks: the game's best door (`game/doors.ts`), and always
  the first.
- **`unattended`** is the hero nobody plays: no key ever, auto-use on, and every fork, feature and staircase goes as the
  countdown takes it (the best door, the best option, always down).
- **`first_delve`** is the same with auto-use off: a new character who has bought nothing yet.

**What a player presses.**

- **Skills:** every skill that is off cooldown and affordable, while a monster stands within the hero's attack range
  (at least `engageRange`). A heal-only skill fires only below 60% life.
- **Potion:** below 40% life.

**What a player chooses.**

- **Forks:** the door of the first kind in this list: treasure, fight, shrine, rest, elite, cursed. Not so
  `auto_doors`, `unattended` and `first_delve` (the game's best door) and `first_door` (the first).
- **Features:** the first option offered; `unattended` and `first_delve` take the one the game marks as best, so they
  leave a cursed chest shut.
- **Stairs:** it goes down (`unattended` and `first_delve` always), unless the potion is empty and life is below 50%. In that case it returns to the hub.

**In the hub, between delves,** in this order.

- It wears the item of the highest item level in each slot (rarer wins a tie). It never wears a weapon that would
  change how its class fights.
- It sells everything else to the smith.
- It buys the Mentor's conveniences, each as soon as the gold is there: 2× speed, auto-use, 3× speed. They take the
  gold before the smith's wares and the potion see any of it. The bot plays no faster for them, and auto-use changes
  nothing for `casual` and `sharp`, who keep it off: to those two they are only a cost.
- It buys the smith's wares that beat what it wears, and wears them.
- It spends the gold left on the alchemist's potion upgrades, cheapest first.
- It ranks the class tree round-robin: the rankable node with the lowest rank first, in tree order. The Sworn
  Companion node is taken like any other; once it is, the hero is sworn to its companion.
- It buys companion ranks with Oath Marks: the cheapest affordable line first (ties: vigour, arms, ability), at most
  one rank per line a visit.

**What it plays.**

- **Fresh:** a level-1 hero with nothing but its class goes down from crypt depth 1 and never leaves by choice. A new
  hero has no starter items, so "starter gear" means the class's own attack and nothing worn. The run ends when the
  hero dies, or at the stairs of depth 8.
- **Replayed:** a hero from level 1 plays delve after delve, with a hub visit between them. Each delve starts at the
  deepest depth it has unlocked, capped at 5. It returns at the stairs of depth 5. The run stops when the depth-5 boss
  falls, or after 20 delves.
- **Chained** (`--chain`): a replayed hero plays the crypt until its depth-5 boss falls, then the Sunken Mine,
  Thornwood Barrow and the Cinder Vault in turn, each from its depth 1, the same way, at most 15 delves each. A
  dungeon whose boss does not fall in them ends the run.

**What it measures.**

- **Floor time:** simulated seconds at 1× from arriving on a floor to reaching its stairs. Time spent choosing is not
  counted: the simulation is held then.
- **Depth 1 to the first boss:** the sum of the median floor times of depths 1–5.
- **Idle:** for each room, the longest run of ticks in which the player pressed nothing (no skill, no potion, no
  choice).
- **Level at the kill:** the hero's level as the boss falls.
- **Boss fights:** the number of times a boss entered.

**Seed sets.** The data was tuned on seeds 1–40. Seeds 41–80 were measured once, after tuning, as a held-out check.
`tests/ci/balance.test.ts` asserts the targets on seeds 1–40 with named tolerances. `tests/core/balance.test.ts`
checks the bot itself in the fast suite.

## Targets

The first pass. Since then `hands_off` plays with auto-use on, and the replayed hero takes the companion; the second
pass re-measured these targets (see "Second pass").

From the pace decision of the design (`docs/superpowers/specs/2026-12-20-auto-dungeon-crawler-design.md`), and the
ruling that a player who presses nothing must get through depth 1.

Each cell is warden / hexwright, 40 seeds per class. "Tuned" is seeds 1–40, "held out" is seeds 41–80.

| Target | Before, casual (seeds 1–40) | casual, tuned | casual, held out | sharp, tuned | sharp, held out | hands_off, tuned | hands_off, held out |
|---|---|---|---|---|---|---|---|
| Ordinary floor 60–120 s (median, depths 1–4) | 74–82 / 64–68 | 89–105 / 90–109 | 93–103 / 91–106 | 92–106 / 95–118 | 95–104 / 95–113 | 88–97 / 103–113 | 88–99 / 104–117 |
| Boss floor (depth 5, median; allowance +40 s) | 119 / 97 | 145 / 131 | 131 / 129 | 142 / 123 | 133 / 139 | – | – |
| Depth 1 to the first boss 8–12 min | 7.1 / 6.1 | 8.9 / 8.9 | 8.7 / 8.7 | 8.9 / 9.0 | 8.8 / 9.1 | – | – |
| Fresh hero clears depth 1 ≥ 90% | 100% / 100% | 100% / 100% | 100% / 100% | 100% / 100% | 100% / 100% | **100% / 95%** | **100% / 95%** |
| Fresh hero falls before depth 5 ≥ 70% (aim 75%) | 0% / 0% | 100% / 95% | 98% / 85% | 100% / 100% | 98% / 100% | 100% / 100% | 100% / 100% |
| First depth-5 boss kill at delve 3–10 (median) | 2 / 2 | 6 / 6 | 5 / 7 | 7 / 6 | 6 / 6 | 21: 39 / 38 of 40 never | 21: 38 / 38 of 40 never |
| Idle per room ≤ 10 s (mean) | 6.1 / 6.1 | 6.1 / 6.2 | 6.0 / 6.1 | 5.9 / 6.2 | 5.9 / 6.2 | 15.1 / 17.4 | 15.0 / 17.4 |

All of the brief's targets hold for `casual` on both seed sets, and the hands-off floor holds for both classes. The
hands-off player gets through depth 1 and then falls on depth 2 or 3. Its replayed hero never gets past that, because
it never fires a skill. Its idle time is long by definition: it never presses anything.

Reproduce:
- `node scripts/playtest.mjs --policy casual --seed-from 1`, and the same with `--seed-from 41`;
- the same with `--policy sharp` and `--policy hands_off`;
- the "Before" column: the same command with the data of the commit before this pass (ea02d92).

### casual, seeds 1–40, by depth

Every floor of every fresh and replayed delve. "Worn ilvl" is the mean item level worn at the stairs. A fresh hero
wears nothing (it never visits the hub), so the replayed hero's gear shows from depth 2 or 3.

| depth | warden floor s (p10–p90) | level | worn ilvl | life at stairs | hexwright floor s (p10–p90) | level | worn ilvl | life at stairs |
|---|---|---|---|---|---|---|---|---|
| 1 | 89.5 (73.5–114.0) | 2.0 | 0.0 | 77% | 89.9 (75.0–114.9) | 2.0 | 0.0 | 94% |
| 2 | 104.9 (82.3–129.2) | 3.0 | 0.2 | 68% | 109.3 (88.5–128.9) | 3.0 | 0.0 | 85% |
| 3 | 95.7 (71.7–121.7) | 3.7 | 2.1 | 67% | 102.0 (77.7–144.3) | 3.6 | 1.1 | 71% |
| 4 | 96.2 (77.9–129.2) | 4.4 | 3.9 | 67% | 103.7 (78.0–131.5) | 4.2 | 2.9 | 73% |
| 5 | 145.3 (122.7–175.5) | 6.4 | 6.5 | 56% | 130.6 (107.0–160.0) | 6.6 | 6.8 | 59% |

### casual: deaths, bosses, gold (tuned / held out)

| | Warden | Hexwright |
|---|---|---|
| Fresh: where it fell | depth 3: 34, 4: 6 / depth 2: 2, 3: 28, 4: 9, 5: 1 | depth 3: 21, 4: 17, 5: 2 / depth 3: 19, 4: 15, 5: 6 |
| Replayed: deaths in delves | 190 in 247 / 163 in 222 | 190 in 239 / 235 in 279 |
| Replayed: deaths to the Gravelord | 73 / 62 | 105 / 138 |
| Level as the Gravelord first falls (mean) | 6.4 / 6.2 | 6.6 / 6.5 |
| Levels gained during boss fights (fights) | 9 (154) / 13 (132) | 13 (188) / 8 (231) |
| Gold per hour of delving | 1843 / 1878 | 1819 / 1774 |

Before this pass (casual, seeds 1–40), a fresh hero walked through depths 1–4 with 74–98% of its life left at every
stairs, then died to the Gravelord. The replayed hero killed it on its second delve, because the first delve's finds
were all worn at once.

## What was tuned

All of it is data. No rule of the game changed. Old values are those of ea02d92, from before this pass. An earlier
round of this pass made depth 1 itself much harder; that is undone here.

| Value | Old | New | File |
|---|---|---|---|
| Ashen Crypt `floorRooms` | 5–7 | 6–8 | `src/mods/core/data/dungeons/core.json` |
| Ashen Crypt `scaling.life` / `scaling.damage` per depth | 0.12 / 0.08 | 0.6 / 0.6 | same |
| Sunken Mine `scaling.life` / `scaling.damage` per depth | 0.15 / 0.1 | 0.6 / 0.6 | same |
| Barrow Skeleton life / damage / speed | 20 / 3 / 6 | 22 / 4 / 8.1 | `src/mods/core/data/enemies/crypt.json` |
| Rimebound Skeleton | 24 / 3 / 5 | 26 / 4 / 6.8 | same |
| Skeleton Archer | 16 / 3 / 6 | 18 / 4 / 8.1 | same |
| Corpse | 30 / 4 / 3 | 33 / 5 / 4.1 | same |
| Ghost | 18 / 3 / 7 | 20 / 4 / 9.5 | same |
| Rat pack | 9 / 1.5 / 10 | 10 / 2 / 13.5 | same |
| Blighted rats | 10 / 1.5 / 9 | 11 / 2 / 12.2 | same |
| Mimic | 40 / 5 / 5 | 44 / 6.5 / 6.8 | same |
| Slime | 22 / 2 / 3 | 24 / 2.5 / 4.1 | `src/mods/core/data/enemies/mine.json` |
| Bat swarm | 8 / 1 / 12 | 9 / 1.5 / 16.2 | same |
| Brute | 38 / 5 / 4 | 42 / 6.5 / 5.4 | same |
| Cultist | 18 / 3 / 5 | 20 / 4 / 6.8 | same |
| Hexwright base `core:life` / `core:mana_regen` / `core:damage_shadow` | 80 / 4 / 9 | 74 / 1.2 / 8 | `src/mods/core/data/classes/starter.json` |
| Cinder Script damage per bolt | 0.7 | 0.45 | `src/mods/core/data/skills/hexwright.json` |
| Hex Binding stun | 2 s | 1.5 s | same |
| Ashen Mend heal / cooldown | 0.3 / 15 s | 0.15 / 24 s | same |
| Gravelord life / attack damage | 560 / 8 | 300 / 5 | `src/mods/core/data/bosses/core.json` |
| Hollow King | 900 / 11 | 360 / 5 | same |
| Deep Maw | 620 / 9 | 360 / 6 | same |
| Drowned Foreman | 960 / 12 | 430 / 6 | same |
| Sealed Sarcophagus guardians | 2–3 | 1–2 | `src/mods/core/data/rooms/crypt.json` |
| Cursed chest: guardians' elite modifiers | 1–2 | 1 | `src/mods/core/data/room_features/core.json` |
| Smith: sell share / stock markup | 0.25 / 4 | 0.35 / 2.5 | `src/mods/core/data/vendors/core.json` |
| Alchemist: potion charge base price | 150 | 90 | same |

Why:

- **Depth 1 stays close to its first numbers.** Enemies have a tenth more life, about a third more damage and a third
  more speed. A player who presses nothing gets through depth 1 (100% / 95%). Their blows matter less than
  their speed: faster enemies reach the hexwright before its bolts kill them.
- **The pressure is in depth scaling.** Life and damage grow by 0.6 of the depth-1 numbers per depth, so depth 4 hits
  2.8 times as hard as depth 1. A fresh hero falls on depth 3 or 4.
- **The hexwright's skills carry less.** Before, the hexwright killed packs at range and healed the rest. Its bolts,
  binding, mending and mana regeneration came down. Its life came down a little.
- **Bosses.** Bosses grow with the same scaling, so their own numbers came down. At depth 5 the Gravelord has 1020
  life and hits for 17 (was 829 and 10.6). The other bosses were cut by the same reasoning for their depths. Only the
  Gravelord was measured.
- **Floors** have one more room, so depth 1 to the first boss takes about 9 minutes (was 6–7).
- **Prices.** Potion charges and the smith's wares are cheaper, so the replayed hero's gold turns into strength sooner.

## Second pass: auto-use, the companion, the new dungeons

What changed for the bot:

- **`hands_off` plays with auto-use on.** It still presses nothing; the game casts its skills and drinks its potion.
- **The companion.** The replayed hero takes the Sworn Companion node when the tree's round-robin reaches it and buys
  ranks with Oath Marks at every hub visit (see "In the hub").
- **The dungeon chain** (`tests/ci/chain.test.ts`, `--chain`): 12 seeds per class, at most 15 delves a dungeon.

Targets of this pass (spec 2026-12-21, Balance; `tests/ci/balance.test.ts` and `tests/ci/chain.test.ts`):

- the crypt's targets of the first pass, unchanged;
- a hero who presses nothing (auto-use on) still clears depth 1 in at least 90% of seeds;
- each new dungeon's first delve clears depth 1 in at least 75% of runs (a run that never reached it counts as not),
  and its depth-5 boss first falls by delve 2–12 there in the median;
- the first companion rank is affordable at the hub after the first crypt boss in at least 90% of runs;
- every rank of a companion together costs at least 40 delves of the chain's median Oath Marks.

### The crypt, seeds 1–40 (warden / hexwright)

| Target | casual, first pass | casual, with the companion | hands_off, first pass (pressed nothing) | hands_off, auto-use on |
|---|---|---|---|---|
| Ordinary floor 60–120 s (median, depths 1–4) | 89–105 / 90–109 | 90–105 / 90–109 | 88–97 / 103–113 | 88–105 / 89–113 |
| Boss floor (depth 5, median; allowance +40 s) | 145 / 131 | 139 / 129 | – | 134 / 123 |
| Depth 1 to the first boss 8–12 min | 8.9 / 8.9 | 8.7 / 8.9 | – | 8.6 / 8.8 |
| Fresh hero clears depth 1 ≥ 90% | 100% / 100% | 100% / 100% | 100% / 95% | 100% / 100% |
| Fresh hero falls before depth 5 ≥ 70% | 100% / 95% | 100% / 95% | 100% / 100% | 98% / 100% |
| First depth-5 boss kill at delve 3–10 (median) | 6 / 6 | 6 / 6 | 21: 39 / 38 of 40 never | 5 / 4 |
| Idle per room ≤ 10 s (mean) | 6.1 / 6.2 | 6.1 / 6.2 | 15.1 / 17.4 | 15.2 / 15.8 |
| Companion rank held after the first boss ≥ 90% | – | 100% / 100% | – | 98% / 98% |
| Replayed: deaths in delves | 190 in 247 / 190 in 239 | 168 in 224 / 172 in 220 | – | 141 in 191 / 139 in 183 |

The companion changes the crypt little: one or two fewer deaths per run, the same boss delve. Auto-use turns the
hands-off player from one that never kills the Gravelord into one that kills it as soon as the casual player does.
Its idle time is long by definition: it presses nothing.

Reproduce: `node scripts/playtest.mjs` and `node scripts/playtest.mjs --policy hands_off`.

### The dungeon chain, seeds 1–12

`node scripts/playtest.mjs --chain --seeds 12 --delves 15 --deep-depth 10 --deep-delves 15`. "Entry" is the share of
runs whose first delve there cleared depth 1; "boss delve" counts delves in that dungeon (never, or never reached:
16). Floor times are the median of every floor played there, then the ordinary depths 1–4 and the boss floor.

| Dungeon | entry | boss delve (never) | hero entering: level / worn ilvl | floor s (d1–4; d5) | deaths in delves | Oath Marks per delve (median) / per hour |
|---|---|---|---|---|---|---|
| Ashen Crypt, warden | 100% | 5.5 (0) | 1 / 0 | 106 (101–104; 133) | 49 in 65 | 1 / 22 |
| Ashen Crypt, hexwright | 100% | 6 (0) | 1 / 0 | 111 (99–110; 127) | 56 in 69 | 1 / 22 |
| Sunken Mine, warden | 100% | 1 (0) | 6.3 / 7.5 | 88 (74–88; 130) | 1 in 13 | 6 / 47 |
| Sunken Mine, hexwright | 100% | 1.5 (0) | 6.6 / 7.3 | 87 (73–91; 130) | 8 in 20 | 4 / 39 |
| Thornwood Barrow, warden | 100% | 3 (1) | 7.8 / 8.1 | 90 (83–106; 159) | 42 in 53 | 1 / 19 |
| Thornwood Barrow, hexwright | 100% | 4 (0) | 8.2 / 8.0 | 90 (85–109; 144) | 48 in 59 | 1 / 18 |
| Cinder Vault, warden | 92% | 3 (1) | 9.9 / 9.8 | 100 (75–106; 178) | 52 in 63 | 0 / 18 |
| Cinder Vault, hexwright | 100% | 4 (1) | 10.3 / 9.9 | 114 (89–122; 148) | 72 in 81 | 0 / 15 |

The one warden run that never killed the Thorn Regent in 15 delves never reached the Cinder Vault: that is its 92%.
The new dungeons' deaths are nearly all on depth 5 (the delve starts there once it is unlocked): the boss and its
floor. The Sunken Mine is a walk for a hero who has killed the Gravelord; it is older than this pass and its numbers
were not touched.

**Before this pass** (the same chain on the data of 1b02a6a, with the bot already taking the companion):

| Dungeon | entry | boss delve (never) | deaths in delves |
|---|---|---|---|
| Thornwood Barrow, warden / hexwright | 100% / 100% | 2 (0) / 3 (1) | 18 in 30 / 44 in 55 |
| Cinder Vault, warden / hexwright | 100% / 92% | 7 (2) / 16 (12: never) | 87 in 98 / 163 in 165 |

On the data of 1b02a6a the bot never took the companion at all: the Sworn Companion node was the last node of each
tree, so the round-robin reached it only near level 20 (see "What was tuned in the second pass").

### Depth 10 of every dungeon

Each hero that killed a dungeon's depth-5 boss in the chain goes on in that dungeon, as its hub visit left it, to
the boss of depth 10: at most 15 delves, each starting at the deepest depth unlocked (capped at 10). "Later hero" is
the hero the chain's last boss left (it has been further), sent back to that dungeon.

| Dungeon | depth-10 boss killed, warden | hexwright | later hero: warden | hexwright | before this pass: warden / hexwright |
|---|---|---|---|---|---|
| Ashen Crypt (Hollow King) | 4 of 12 | 3 of 12 | 12 of 12 | 12 of 12 | same data |
| Sunken Mine (Drowned Foreman) | 9 of 12 | 3 of 12 | 11 of 11 | 9 of 12 | same data |
| Thornwood Barrow (Barrow Mother) | 3 of 11 | 1 of 12 | 6 of 11 | 1 of 11 | 0 of 12 / 0 of 11 |
| Cinder Vault (Ashen Forgemaster) | 3 of 11 | 0 of 11 | – | – | 0 of 10 / – (none reached it) |

Before this pass no hero killed the Barrow Mother (her 3 summons every 12 s could be mossbacks: 794 life and 102 a
blow at depth 10) and no hero reached the Forgemaster: Cinder floors 6–9 killed every warden there, and no
hexwright got past the Tyrant. Now the new dungeons' depth 10 is about as hard as the crypt's for the warden. The
hexwright reaches the Forgemaster's floor (21 of its deaths there are on depth 10) but dies on depths 8–10, mostly
to scorched brutes, golems and slag hurlers. Its depth 10 is hard everywhere (3 of 12 in the crypt); in the Cinder
Vault it is not yet passable for the bot within 15 delves. That is the linear depth rule again (see "Misses").

### Oath Marks and the companion

| | Warden | Hexwright |
|---|---|---|
| Marks kept per delve over the chain: median / mean | 1 / 1.54 | 1 / 1.27 |
| Marks per hour of delving over the chain | 23 | 21 |
| Delves before the hub visit that buys the first rank (median) | 5 | 4 |
| Companion rank held after the crypt boss's hub (chain, 12 seeds; crypt, 40 seeds) | 100%; 100% | 100%; 100% |
| Ranks held when the chain ends (median, of 25) | 6 | 6 |
| Every rank together | 332 marks | 332 marks |
| … in delves of the median / of the mean | 332 / 215 | 332 / 262 |
| … in hours of delving | about 14 | about 16 |

The hero is sworn at level 4–5 (12 seeds per class), buys its first rank (3 marks) before it kills the Gravelord,
and every rank together takes hundreds of delves: both as the spec asks ("the last ranks take many delves"; the
target is at least 40). Mark chances and rank costs are unchanged: the result is well above the floor, not far from
the intent.

### What was tuned in the second pass

All of it is data. Old values are those of 1b02a6a.

| Value | Old | New | File |
|---|---|---|---|
| Sworn Companion node's place in the tree's node list | last | right after its prerequisite (Whetstone / Letters) | `src/mods/core/data/skill_trees/{warden,hexwright}.json` |
| Thorn Regent and Barrow Mother summon from | `#core:thornwood` (any) | `#core:thorn_brood` (briar hound, thicket rats) | `src/mods/core/data/bosses/core.json`, `enemies/thornwood.json` |
| Thorn Regent life / armour | 540 / 30 | 560 / 70 | `bosses/core.json` |
| Barrow Mother life / blow / summoned at once | 660 / 8.5 / 3 | 580 / 5.5 / 2 | same |
| Crucible Tyrant life / blow / armour | 800 / 12.5 / 45 | 880 / 10.5 / 130 | same |
| Crucible Tyrant moves | slams physical; fire sweep from 60% | slams fire; fire sweep from the start | same |
| Ashen Forgemaster life / blow; its slams | 980 / 12.5; physical | 900 / 7.5; fire | same |
| Cinder Vault `scaling.life` / `scaling.damage` | 0.6 / 0.6 | 0.42 / 0.42 | `src/mods/core/data/dungeons/core.json` |
| Cinder golem / slag hurler / ember adept / forge mite / ash cultist: life, blow | 290, 34 / 130, 23 / 120, 33 / 68, 7.5 / 112, 30 | 230, 27 / 104, 18.5 / 96, 26 / 54, 6 / 90, 24 | `src/mods/core/data/enemies/cinder.json` |
| Scorched brute life / blow / blow's type | 240 / 50 / physical | 192 / 40 / fire | same |

Why:

- **The companion was never taken.** The round-robin ranks the lowest-ranked node first, in list order, and the
  sworn node was the 21st of 21. Moved next to its prerequisite, it is taken at level 4–5, as a player would.
  The Mentor places nodes by their position, so nothing on screen moves.
- **Thornwood summons.** The light beasts only (at most 0.6 of the dungeon's mean life, no armour, two at a time;
  pinned in `tests/core/balance.test.ts`). That alone made the Regent a first-delve kill for the warden, so the
  Regent got armour, which slows the warden's blows and not the hexwright's hexes.
- **The Barrow Mother** killed every hero (0 of 23); her numbers came down until the warden kills her about as
  often as the Hollow King. She keeps more life than the Regent (a depth-10 boss is the harder one).
- **The Cinder Vault** was far beyond a hero who had killed the Thorn Regent: depth 1 sat at Thornwood's depth 4 and
  its depths grew by 0.6 a depth like every dungeon's. Its creatures came down by a fifth (depth 1 is now about
  Thornwood's depth 3; pinned in `tests/core/dungeons.test.ts`) and its depths grow by 0.42, so depth 10 is 4.8
  times depth 1 instead of 6.4. That made the vault easy for the warden, so its fire was turned on the warden: the
  Tyrant's slams and the brute's blow burn (fire passes armour) and the Tyrant wears heavy armour. The hexwright,
  who has little armour (none from its class: only its gear's and a tree node's 5 a rank), is not hit harder by
  either.
- **The Forgemaster** came down with the vault's creatures, keeping more life than the Tyrant.

The companion's own numbers and every Oath Mark chance and cost are unchanged.

**Taunt and wide sweeps.** A boss sweep wide enough to catch both can hit a taunting shieldbearer twice (once
directly, once with the hero's share it takes). That is a rule to fix, not a number to tune, and nothing here is
tuned around it. It does not show in the bot's results: the hexwright's crypt boss delve is 6 with the companion and
6 without it (data of 1b02a6a, where the bot never took it), and its Thornwood results move within the noise.

## Third pass: delves that go on by themselves, what gold buys at the Mentor, eight new foes

What changed for the bot and for what it plays:

- **Gold at the Mentor.** The bot buys the three conveniences as soon as it can pay, before anything else in the hub.
  Until then the gold is missing at the Smith's and the Alchemist's, so the replayed hero is a little weaker over its
  first two or three delves than in the passes before.
- **A fall takes nothing** (`death.lossShare` 0; it took half). That is most of the rise in gold per hour below.
- **Two new foes and two new rooms in each dungeon**, from depth 2 on. Depth 1 is unchanged in all four, run for run.
- **Forks and offers.** `auto_doors`, `first_door`, `unattended` and `first_delve` are new (see "The players").

Targets of this pass (spec 2026-12-22, Balance; `tests/ci/balance.test.ts` and `tests/ci/chain.test.ts`):

- the crypt's and the chain's targets of the passes before, but for the statistic of the Oath Marks (see below);
- gold buys the first convenience by the hub visit after delve 1 and all three by the one after delve 3 (median);
- a new hero who owns no convenience and whose player presses nothing clears depth 1 in at least 90% of seeds;
- `auto_doors` is no worse than `first_door`, in the share of delves that reach the stairs of depth 5 and in the mean
  depth reached.

All of them hold. Each cell is warden / hexwright. "Tuned" is seeds 1–40, "held out" is seeds 41–80, measured once.

### The crypt

| Target | casual, second pass | casual, tuned | casual, held out | hands_off, second pass | hands_off, tuned | hands_off, held out |
|---|---|---|---|---|---|---|
| Ordinary floor 60–120 s (median, depths 1–4) | 90–105 / 90–109 | 90–109 / 90–112 | 93–110 / 91–113 | 88–105 / 89–113 | 88–105 / 89–114 | 89–108 / 94–118 |
| Boss floor (depth 5, median; allowance +40 s) | 139 / 129 | 135 / 138 | 130 / 127 | 134 / 123 | 133 / 134 | 134 / 138 |
| Depth 1 to the first boss 8–12 min | 8.7 / 8.9 | 8.9 / 9.1 | 8.7 / 8.8 | 8.6 / 8.8 | 8.7 / 9.0 | 8.7 / 9.0 |
| Fresh hero clears depth 1 ≥ 90% | 100% / 100% | 100% / 100% | 100% / 100% | 100% / 100% | 100% / 100% | 100% / 100% |
| Fresh hero falls before depth 5 ≥ 70% | 100% / 95% | 100% / 100% | 100% / 100% | 98% / 100% | 100% / 100% | 98% / 100% |
| First depth-5 boss kill at delve 3–10 (median) | 6 / 6 | 5 / 6 | 6 / 6 | 5 / 4 | 5 / 4.5 | 5 / 5 |
| Idle per room ≤ 10 s (mean) | 6.1 / 6.2 | 6.2 / 6.2 | 6.1 / 6.2 | 15.2 / 15.8 | 15.5 / 16.0 | 15.6 / 16.1 |
| Companion rank held after the first boss ≥ 90% | 100% / 100% | 98% / 100% | 100% / 100% | 98% / 98% | 100% / 100% | 100% / 100% |
| Replayed: deaths in delves | 168 in 224 / 172 in 220 | 165 in 227 / 217 in 261 | 182 in 239 / 192 in 237 | 141 in 191 / 139 in 183 | 147 in 205 / 159 in 201 | 150 in 210 / 169 in 215 |
| Gold per hour of delving | – (first pass: 1843 / 1819) | 2748 / 2835 | 2883 / 2908 | – | 2788 / 2918 | 2971 / 3038 |

`sharp` holds them too: 92–108 / 95–119 s a floor, 8.9 / 9.4 min to the boss, which falls at delve 7 / 5 (held out:
91–111 / 97–121 s, 8.8 / 9.3 min, delve 6 / 6; the targets are `casual`'s, so the hexwright's 121 s at depth 2 is no
miss).

casual, seeds 1–40, by depth (as the table of the first pass):

| depth | warden floor s (p10–p90) | level | worn ilvl | life at stairs | hexwright floor s (p10–p90) | level | worn ilvl | life at stairs |
|---|---|---|---|---|---|---|---|---|
| 1 | 89.5 (73.5–114.0) | 2.0 | 0.0 | 77% | 89.9 (75.0–114.9) | 2.0 | 0.0 | 94% |
| 2 | 108.8 (86.3–132.4) | 3.0 | 0.2 | 67% | 111.5 (87.2–134.6) | 2.9 | 0.0 | 79% |
| 3 | 95.7 (79.2–123.2) | 3.9 | 2.4 | 68% | 100.9 (71.4–130.5) | 3.8 | 1.7 | 77% |
| 4 | 103.2 (76.6–127.3) | 4.5 | 3.6 | 60% | 106.4 (86.9–127.3) | 4.4 | 3.1 | 79% |
| 5 | 134.8 (115.8–161.2) | 6.4 | 6.6 | 45% | 138.4 (121.6–156.1) | 6.8 | 6.9 | 50% |

Reproduce: `node scripts/playtest.mjs`, the same with `--policy hands_off` or `--policy sharp`, and with
`--seed-from 41`.

### Gold and the Mentor's conveniences

Quick step (2×) costs 40 gold, Trained hands (auto-use) 60, Quicker step (3×) 120: 220 together. `casual`, warden /
hexwright:

| Owned after delve | target | tuned | held out |
|---|---|---|---|
| the first of them (median) | 1 | 1 / 1 | 1 / 1 |
| auto-use (median) | – | 1 / 1 | 1 / 1 |
| all three (median) | ≤ 3 | 2.5 / 2 | 2 / 2 |

The first delve brings 126 / 140 gold in the median, found and sold, and 39 at the least. The prices were first
guesses; they meet the target, so they stay. The columns are for a player who takes the bot's fixed list of doors; with
the game's own doors (`auto_doors`) all three are owned after delve 2 / 2.

Reproduce: the "owned after delve" line of `node scripts/playtest.mjs`, the same with `--seed-from 41` (held out) and
with `--policy auto_doors`. The first delve's gold: `node scripts/playtest.mjs --trace 40 --delves 1`, adding for each
`delve 1` line its `gold` (found) and the hub's `+…g` (sold).

### A hero nobody plays

`first_delve`: nothing bought, nothing pressed, every choice made by the countdown. The hero has only its own blows, and
clears depth 1 in 40 of 40 / 40 of 40 seeds (tuned), and as many held out. Target: 90%.

### The best door against the first one

A fresh hero never reaches the stairs of depth 5 by either rule, so the share is measured over the replayed heroes'
delves. Those start at the deepest depth unlocked, so the mean depth reached is measured over the fresh heroes, who all
start at depth 1. Warden / hexwright:

| | `auto_doors`, tuned | `first_door`, tuned | `auto_doors`, held out | `first_door`, held out |
|---|---|---|---|---|
| Replayed delves that reach the stairs of depth 5 | 25% / 19% | 17% / 18% | 24% / 20% | 17% / 17% |
| Mean depth a fresh hero reaches | 3.13 / 2.65 | 2.67 / 2.68 | 3.33 / 2.98 | 2.67 / 2.65 |
| First depth-5 boss kill at delve (median) | 3 / 5 | 5.5 / 5 | 4 / 5 | 6 / 5.5 |
| Depth 1's floor, s | 76 / 75 | 97 / 99 | 78 / 79 | 96 / 96 |

- Measured with shrines at a third of the forks they stood at before (a shrine room's `chance` 0.33) and a rest taken
  before any other door with half the hero's life or half its mana left, or less.
- The best door helps the warden clearly. The hexwright's fresh heroes get as deep with either rule on the tuned
  seeds (one hero of forty a floor less) and deeper with the best door on the held-out ones; the test allows two
  heroes of forty either way. Resting on low mana is what keeps a hexwright level: without it the best door's fresh
  hexwrights reach depth 2.28 on the tuned seeds.
- Reproduce: `node scripts/playtest.mjs --policy auto_doors` and `--policy first_door`, and both with `--seed-from 41`
  (held out): the "reached the stairs of depth 5" and "boss kill at delve" lines, and depth 1 of the table by depth.
- `auto_doors` is quick: treasure rooms and shrines have no fight, so its first floor takes about 75 s (a
  first-door floor 97 s) and depth 1 to the boss 8.3 minutes. The pace targets (60 s, 8 minutes) are `casual`'s, not its.

### Falling and going back in

After a fall the game sends the hero to depth 1 of the newest dungeon opened. `--unattended` plays 20 delves in a row
that way, seeds 1–20 per class, auto-use owned, and shows whether such a hero gets stuck. Warden / hexwright:

| | never in the hub | a hub visit between delves |
|---|---|---|
| First delve in the Cinder Vault (median) | 14 / 16 (8 of 20 runs) | 5 / 6 |
| Dungeon of the last delve | Vault 20 of 20 / Thornwood 12, Vault 8 | Vault 20 of 20 / Vault 20 of 20 |
| Cinder Vault: deaths in delves | 157 in 157 / 40 in 40 | 315 in 315 / 295 in 295 |
| Cinder Vault: mean depth reached, first three delves there → last three | 2.5 → 2.6 / 2.4 → 2.3 | 4.1 → 7.7 / 3.4 → 5.0 |
| Thornwood Barrow, the same | 3.0 → 3.8 / 2.5 → 3.1 | – |
| Level at the end (median) | 12 / 11 | 25.5 / 19 |
| Falls on depth 1 | none | none |

(Every one of these delves ends in a fall: nobody turns back at the stairs.)

So yes: a hero left alone, who never wears, sells or learns anything, gets as far as the Vault or Thornwood and then
keeps dying there on depths 2 and 3, without getting deeper. It loses nothing by it, still gains experience, and never
falls on depth 1. A single visit to the hub between delves turns the same loop into progress. Nothing was changed for
it: a rule that sends a hero who fails again and again back a dungeon would be a new design decision.

Reproduce: `node scripts/playtest.mjs --unattended --seeds 20`, and the same with `--hub`.

### The dungeon chain with the new foes, seeds 1–12

The same command and columns as in the second pass. "Before" is the second pass.

| Dungeon | entry | boss delve (never) | before | hero entering: level / worn ilvl | floor s (d1–4; d5) | deaths in delves | Oath Marks per delve (median) / per hour |
|---|---|---|---|---|---|---|---|
| Ashen Crypt, warden | 100% | 5 (0) | 5.5 (0) | 1 / 0 | 104 (95–108; 129) | 45 in 64 | 0 / 22 |
| Ashen Crypt, hexwright | 100% | 7 (0) | 6 (0) | 1 / 0 | 111 (96–123; 142) | 72 in 85 | 0 / 20 |
| Sunken Mine, warden | 100% | 1 (0) | 1 (0) | 6.3 / 7.4 | 88 (75–86; 137) | 2 in 14 | 6 / 49 |
| Sunken Mine, hexwright | 100% | 1 (0) | 1.5 (0) | 6.9 / 7.4 | 82 (71–85; 131) | 2 in 14 | 6 / 51 |
| Thornwood Barrow, warden | 100% | 3 (1) | 3 (1) | 7.9 / 8.1 | 89 (83–107; 155) | 45 in 55 | 0 / 19 |
| Thornwood Barrow, hexwright | 100% | 5.5 (0) | 4 (0) | 8.3 / 8.0 | 96 (82–109; 147) | 60 in 70 | 0 / 18 |
| Cinder Vault, warden | 92% | 6 (1) | 3 (1) | 9.9 / 9.7 | 99 (76–103; 166) | 67 in 78 | 1 / 17 |
| Cinder Vault, hexwright | 100% | 5 (1) | 4 (1) | 10.8 / 9.7 | 110 (89–118; 160) | 61 in 72 | 0 / 17 |

Every target holds. Twelve seeds are few: the median of a boss delve moves by two or three with a change that has
nothing to do with it. The chain was therefore also played on seeds 1–40 and 41–80:

| Boss delve, median (never, of those who got there) | seeds 1–40, warden / hexwright | seeds 41–80 |
|---|---|---|
| Ashen Crypt | 5 (0) / 6 (0) | 6 (0) / 6 (0) |
| Sunken Mine | 1 (0) / 1 (0) | 1 (0) / 1 (0) |
| Thornwood Barrow | 3 / 5.5 | 3 / 8 (over all 80 seeds: 3 / 1 never) |
| Cinder Vault | 6 (1 of 37) / 4.5 (3 of 40) | 5 (2 of 40) / 3 (2 of 39) |

### What was tuned in the third pass

With the new foes as they first came, the Cinder Vault's Tyrant took the warden 9.5 delves in the median on seeds 1–12
and the hexwright 6 (3 and 2 runs never), against 3 and 4 before. The chance that a delve which reaches depth 5 kills
the Tyrant, over 80 seeds per class: 13% / 13%, and 17% / 17% with the two new rooms taken out. All of the fix is in
the data of the new foes and their rooms; it brings the chance to 16% / 20%.

Reproduce the share: `node scripts/playtest.mjs --chain --seeds 80`. In the Vault's row and deaths line, the kills are
`reached` less `none`, and the share is kills / (kills + the `depth 5:` deaths). The figures "before" and "with the two
new rooms taken out" need that data as it was.

| Value | Old | New | File |
|---|---|---|---|
| Kiln Ram life / damage / armour | 116 / 26 / 30 | 96 / 20 / 15 | `src/mods/core/data/enemies/cinder.json` |
| Slag Bloat's burst, times its damage | 1.5 | 1.0 | same |
| Slag hurlers beside the ram (`cinder_ram_track`) | 1–2 | 1 | `src/mods/core/data/rooms/cinder_vault.json` |
| Slag Bloats in a pack (`cinder_slag_sump`) | 1–2 | 1 | same |

- **The bloat's burst** was the first suspect. Alone it accounts for little (14% / 16%); the ram's armour and the
  hurlers behind it cost more.
- **The Vault does not go back to 3 and 4 delves** on seeds 1–12, and it does not without the new rooms either: there
  the warden alone needs 11 on those seeds. The bot's purchases and the other dungeons' new rooms change which hero
  arrives, and with it every fight after. The measure over 80 seeds, not that median, is what was tuned.
- **The Oath Marks target moved from the median to the mean.** "Every rank together costs at least 40 delves" was
  asserted on the median marks a delve brings, which also had to be above 0. About half of all delves bring no mark, so
  that median flips between 0 and 1 by chance: here it is 1 / 0. The mean is 1.47 / 1.32 (second pass: 1.54 / 1.27), so
  all 332 marks take 225 / 252 delves, about 14 / 15 hours. The floor of 40 delves is unchanged, and harder to meet with
  the mean.
- The other three dungeons' new foes, all prices and the door order are as they were first written.

### Depth 10 with the new foes

As in the second pass, seeds 1–12 (in brackets: the second pass). No target covers it.

| Dungeon | depth-10 boss killed, warden | hexwright | later hero: warden | hexwright |
|---|---|---|---|---|
| Ashen Crypt (Hollow King) | 7 of 12 (4) | 8 of 12 (3) | 12 of 12 (12) | 12 of 12 (12) |
| Sunken Mine (Drowned Foreman) | 10 of 12 (9) | 3 of 12 (3) | 11 of 11 (11) | 8 of 12 (9) |
| Thornwood Barrow (Barrow Mother) | 1 of 11 (3) | 0 of 12 (1) | 8 of 11 (6) | 0 of 11 (1) |
| Cinder Vault (Ashen Forgemaster) | 3 of 11 (3) | 0 of 11 (0) | – | – |

The hexwright still does not pass the Barrow Mother or the Forgemaster within 15 delves.

### Cursed chests again

With the casual player and one delve and a hub visit behind it, a hero falls in the chest's room in 9 of 36 / 6 of 36
seeds where it opened one (first pass: 11 of 37 / 6 of 37). At level 1 from depth 3: 21 of 31 / 21 of 21.

## Known problems from earlier reviews

- **A cursed chest was said to be lethal for a level-1 hero at depth 2.**
  - A cursed-chest room cannot appear before depth 3 (`minDepth` 3), so the trials ran there.
  - With the casual player, a hero with one delve and a hub visit behind it falls in the chest's room in 11 of 37 /
    6 of 37 seeds where it opened one (tuned), and 4 of 32 / 1 of 32 (held out).
  - A level-1 hero with nothing, starting at depth 3, falls there almost always: 24 of 32 / 23 of 23. That hero is
    meant to fall around depth 3 anyway, chest or none.
- **Bosses against an ungeared hero.**
  - A fresh hero rarely reaches the boss now.
  - The replayed hero first kills the Gravelord at level 6.2–6.6 with worn item level about 6.5, after 5–7 delves in
    the median.
- **A level-up refills life and mana mid-fight.** The rule is left as it is. A level came during 9 of 154 / 13 of 188
  boss fights (tuned); before this pass it was 22 of 120 / 23 of 120. The Gravelord is the main killer of the replayed
  hero, so the rule does not make it trivial.
- **Selling paid about 1/16 of the buy price.** Now it pays 0.35 of an item's worth against a price of 2.5 times its
  worth: about 1/7.

## Misses and what remains untuned

- **Depth scaling grows without limit.** The rule is linear in depth (`depthScale` in `game/damage.ts`). At 0.6 per
  depth, depth 10 has 6.4 times the life and damage of depth 1 (was 2.1 and 1.7).
  - In a 10-seed casual run to the depth-10 boss (`node scripts/playtest.mjs --seeds 10 --boss-depth 10 --delves 40
    --max-depth 12`), the first Hollow King kill came at delve 21 / 25 in the median, at level 11.6 / 12.6. Before this
    pass it took 7 / 5 delves, with the old bot policy.
  - No target covers depth 10. The bot never goes back to farm depths 6–9.
  - A gentler curve past the first boss needs a change to the scaling rule (code), not data.
- **The Sunken Mine** follows the crypt's curve and its enemies got the crypt's multipliers. Its bosses were cut by
  the same reasoning as the crypt's. The chain now measures it: a hero who has killed the Gravelord kills the Deep
  Maw on its first or second delve. It opens a dungeon that is much harder (Thornwood), so the two together still
  make a step; it was not retuned.
- **The warden and the hexwright part after the crypt.** The warden walks through each new dungeon's first floors;
  the hexwright dies on them. The new dungeons' targets hold for both only because the bosses were made to slow the
  warden in ways that spare the hexwright (armour, fire). The window between the two is narrow: the warden's boss
  delve is 3 in both new dungeons, one delve above the target's floor.
- **Not measured at all:**
  - tonics, the smith's upgrades and rerolls;
  - skills learnt from the tree (the bot keeps the class's three);
  - cursed doors chosen freely (the bot takes them last), and elite doors but for `auto_doors`;
  - deeper than depth 10;
  - the companion's lines against each other (the bot buys the cheapest);
  - the Sunken Mine's depth 10 against its own target: none exists.
- **The warden's boss floor** takes 131–145 s in the median: an ordinary floor plus the fight, inside the test's 40 s
  allowance.
- **Sharp is not always safer than casual.** The sharp hexwright falls before depth 5 more often than the casual one
  (100% against 95% / 85%). Firing everything at once spends the mana its mending needs later.
