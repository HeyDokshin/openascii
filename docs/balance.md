# Balance

**No human has played this balance.** Every number below was measured by a bot that plays the game headless
(`tests/core/bot.ts`), not by a person. The bot is a crude player: it plays the same simple policy in every room and
never adapts. The numbers say whether the pace targets hold for that policy. They do not say whether the game is fun.

## How it is measured

`node scripts/playtest.mjs` prints the tables below. With no options it plays 40 seeds per class; it takes a few
minutes. `--seeds`, `--classes`, `--delves`, `--boss-depth`, `--max-depth`, `--cursed-depth`, `--trace N` (each
delve of the first N replayed heroes) and `--json` change what it plays and prints. The bot loads the real `core` mod
into a real simulation, pushes the real screens and presses the real keys. Only the hub routine calls the game's rules
directly, without the shop screens.

**The bot's policy.**

- **Skills:** it fires every skill that is off cooldown and affordable while a monster stands within the hero's attack
  range (at least `engageRange`). A heal-only skill fires only below 60% life.
- **Potion:** it drinks below 40% life.
- **Forks:** it takes the door of the first kind in this list: treasure, fight, shrine, rest, elite, cursed.
- **Features:** it takes the first option a feature offers.
- **Stairs:** it goes down, unless the potion is empty and life is below 50%. In that case it returns to the hub.
- **In the hub:**
  - It wears the item of the highest item level in each slot (rarer wins a tie). It never wears a weapon that would
    change how its class fights.
  - It sells everything else to the smith.
  - It buys the smith's wares that beat what it wears.
  - It spends the gold left on the alchemist's potion upgrades, cheapest first.
  - It ranks the class tree round-robin: the rankable node with the lowest rank first.

**What it plays.**

- **Fresh:** a level-1 hero with nothing but its class goes down from crypt depth 1 and never leaves by choice. A new
  hero has no starter items, so "starter gear" means the class's own attack and nothing worn. The run ends when the
  hero dies, or at the stairs of depth 8.
- **Replayed:** a hero from level 1 plays delve after delve, with a hub visit between them. Each delve starts at the
  deepest depth it has unlocked, capped at 5. It returns at the stairs of depth 5. The run stops when the depth-5 boss
  falls, or after 20 delves.
- **Floor time:** simulated seconds at 1× from arriving on a floor to reaching its stairs. Time spent choosing is not
  counted: the simulation is held then.
- **Idle:** for each room, the longest run of ticks in which the bot pressed nothing (no skill, no potion, no choice).
  The bot presses whenever something is useful, so this is the longest stretch with nothing to press.
- **Cursed-chest trials:** a hero takes every cursed-chest door it is offered, opens the chest and goes no deeper than
  depth 3. Two heroes play it. One is the replayed hero after its first delve and hub visit, going down from depth 1.
  The other is a level-1 hero with nothing, starting at depth 3.

`tests/ci/balance.test.ts` asserts the targets over the same 40 seeds per class, on GitHub. Its tolerances are named
constants in the test. `tests/core/balance.test.ts` checks the bot itself in the fast suite.

## Targets, before and after this pass

Targets from the pace decision of the design (`docs/superpowers/specs/2026-12-20-auto-dungeon-crawler-design.md`).
Each cell is warden / hexwright, over 40 seeds per class.

| Target | Before | After | |
|---|---|---|---|
| A floor takes 60–120 s at 1× (median per depth, depths 1–5) | 74–120 / 65–96 s | 79–121 / 79–106 s | met (warden's boss floor 121 s: within the test's 15 s slack) |
| A fresh hero clears depth 1 in ≥ 90% | 100% / 100% | 100% / 100% | met |
| A fresh hero falls before depth 5 in ≥ 70% | 0% / 0% | 98% / 70% | met (the hexwright exactly at the line) |
| A replayed hero first kills the depth-5 boss at delve 3–10 (median) | 2 / 2 | 4.5 / 4 | met |
| A room leaves nothing to press for ≤ 10 s on average | 6.1 / 5.5 s | 6.0 / 6.0 s | met (90th percentile 7.8 / 8.0 s) |

Before this pass, a fresh hero walked through depths 1–4 untouched: the hexwright kept 96% of its life at every stairs
(it shot everything before it arrived). Then it died to the Gravelord. The replayed hero killed the Gravelord on its
second delve, because the first delve's finds (about ten items) were all worn at once.

### After: by depth (40 seeds per class, every floor of every fresh and replayed delve)

Warden:

| depth | floor s (median) | p10 | p90 | level | worn ilvl | life at stairs | floors |
|---|---|---|---|---|---|---|---|
| 1 | 85.2 | 66.9 | 112.7 | 1.9 | 0.0 | 77% | 80 |
| 2 | 85.2 | 63.0 | 105.5 | 2.7 | 0.4 | 68% | 80 |
| 3 | 79.0 | 52.8 | 104.5 | 3.2 | 1.5 | 67% | 59 |
| 4 | 87.2 | 58.9 | 106.9 | 4.0 | 3.3 | 61% | 53 |
| 5 | 121.1 | 98.6 | 145.6 | 5.5 | 6.0 | 55% | 40 |

Hexwright:

| depth | floor s (median) | p10 | p90 | level | worn ilvl | life at stairs | floors |
|---|---|---|---|---|---|---|---|
| 1 | 82.9 | 66.8 | 112.9 | 1.9 | 0.0 | 88% | 80 |
| 2 | 93.1 | 68.0 | 109.8 | 2.7 | 0.0 | 82% | 80 |
| 3 | 85.9 | 53.2 | 113.5 | 3.2 | 0.5 | 68% | 77 |
| 4 | 79.3 | 63.9 | 110.7 | 3.8 | 1.7 | 80% | 54 |
| 5 | 105.9 | 89.7 | 123.9 | 5.5 | 6.1 | 62% | 37 |

"Worn ilvl" is the mean item level of what the hero wears at the stairs. A fresh hero wears nothing (it never visits
the hub). The replayed hero's gear shows from depth 3 on.

### After: deaths, gold, bosses

| | Warden | Hexwright |
|---|---|---|
| Fresh: where it fell | depth 2: 8, 3: 18, 4: 13, 5: 1 | depth 3: 7, 4: 21, 5: 12 |
| Fresh: who killed it | ghost 9, corpse 8, rimebound skeleton 7, skeleton archer 6, skeleton 5, others 5 | skeleton 9, ghost 7, corpse 5, Gravelord 5, skeleton archer 5, others 9 |
| Replayed: deaths / delves | 118 / 183 | 107 / 150 |
| Replayed: Gravelord deaths | 42 | 53 |
| Replayed: hero level at the first kill (mean) | 5.5 | 5.5 |
| Gold per hour of delving (found, kept, and sales) | 2063 (was 1912) | 1981 (was 2220) |

## What was tuned

All of it is data. No rule of the game changed.

| Value | Old | New | File |
|---|---|---|---|
| Ashen Crypt `scaling.life` per depth | 0.12 | 0.2 | `src/mods/core/data/dungeons/core.json` |
| Ashen Crypt `scaling.damage` per depth | 0.08 | 0.3 | same |
| Barrow Skeleton life / damage / speed | 20 / 3 / 6 | 30 / 5.5 / 8.4 | `src/mods/core/data/enemies/crypt.json` |
| Rimebound Skeleton | 24 / 3 / 5 | 36 / 5.5 / 7 | same |
| Skeleton Archer | 16 / 3 / 6 | 24 / 5.5 / 8.4 | same |
| Corpse | 30 / 4 / 3 | 45 / 7 / 4.2 | same |
| Ghost | 18 / 3 / 7 | 27 / 5.5 / 9.8 | same |
| Rat pack | 9 / 1.5 / 10 | 14 / 2.5 / 14 | same |
| Blighted rats | 10 / 1.5 / 9 | 15 / 2.5 / 12.6 | same |
| Mimic | 40 / 5 / 5 | 60 / 9 / 7 | same |
| Hexwright base `core:life` | 80 | 64 | `src/mods/core/data/classes/starter.json` |
| Hexwright base `core:mana_regen` | 4 | 1.5 | same |
| Hexwright base `core:damage_shadow` | 9 | 8 | same |
| Cinder Script damage per bolt | 0.7 | 0.6 | `src/mods/core/data/skills/hexwright.json` |
| Ashen Mend heal (share of life) | 0.3 | 0.2 | same |
| Gravelord life / attack damage | 560 / 8 | 480 / 7 | `src/mods/core/data/bosses/core.json` |
| Hollow King life / attack damage | 900 / 11 | 650 / 6 | same |
| Sealed Sarcophagus guardians | 2–3 | 1–2 | `src/mods/core/data/rooms/crypt.json` |
| Cursed chest: guardians' elite modifiers | 1–2 | 1 | `src/mods/core/data/room_features/core.json` |
| Smith: sell share | 0.25 | 0.35 | `src/mods/core/data/vendors/core.json` |
| Smith: stock markup | 4 | 3 | same |

Why:

- **Enemies and depth scaling.** Before, depths 1–4 could not kill a hero. Enemies now live half as long again, hit
  about 1.8 times as hard and close about 1.4 times as fast. They also grow faster with depth. Depth 1 is still cleared
  in every seed; depths 2–4 now kill a fresh hero.
- **Hexwright.** The hexwright killed every pack before it arrived and healed what little reached it. Its mana
  regeneration was what kept its skills firing without pause, so that came down most. Its life, its bolt and its
  mending came down a little.
- **Bosses.** The bosses grow with the dungeon's scaling. The steeper scaling would have made them much harder, so
  their own numbers came down. At depth 5 the Gravelord now hits harder per swing (15.4, was 10.6) and has about as much
  life (864, was 829). The Hollow King's numbers came down further, for depth 10.
- **Cursed chest and smith.** See the known problems below.

## Known problems from earlier reviews

- **A cursed chest was said to be lethal for a level-1 hero at depth 2** (about 10 of 30 seeds). A cursed-chest room
  cannot appear before depth 3 (`minDepth` 3 of `crypt_sealed_sarcophagus`), so the trials ran at depth 3.
  - Before: the hero after one delve fell in 0 of 32 / 0 of 32 seeds where it opened one; the level-1 hero fell in
    4 of 32 / 2 of 32.
  - Midway through this pass, with the crypt already harder and the old chest (2–3 guardians, 1–2 modifiers), a
    fresh hero going down from depth 1 fell in every room where it opened one: 10 of 10 / 18 of 19 (20 seeds).
  - After (1–2 guardians, one modifier): the hero after one delve falls in **6 of 31 / 5 of 32**. A level-1 hero with
    nothing, starting at depth 3, falls in 22 of 32 / 27 of 28. That hero is meant to fall around depth 3 anyway, chest
    or none.
  - The chest is now a gamble for a hero of its depth, and certain death for one far below it.
- **Bosses against an ungeared hero.** Before, 30 of 40 / 26 of 40 fresh heroes died to the Gravelord, and the hero
  with its first finds worn killed it on the next delve. Now a fresh hero rarely reaches it (1 / 12 of 40 died on
  depth 5). The replayed hero needs 4–4.5 delves in the median, at level 5.5 with gear of item level about 6. That is
  close to the level the experience curve plans for the first boss (level 5, `game/xp.ts`).
- **A level-up refills life and mana mid-fight.** Measured, and the rule is left as it is. Before, a level came during
  22 of 121 / 26 of 117 boss fights. After, it came during 8 of 124 / 12 of 132, because the hero arrives with less
  experience to spare and dies more often. Bosses at depth 5 are not trivial now (42 / 53 replayed deaths to the
  Gravelord). The rule still turns about one boss fight in eleven to fifteen.
- **Selling paid about 1/16 of the buy price** (share 0.25 against markup 4). Now 0.35 against 3: about 1/8.6. Gold
  per hour barely moved (1912 → 2063 warden, 2220 → 1981 hexwright). The bot's purchases are mostly potion upgrades and
  one or two wares per visit.

## Misses and open questions

- **The depth-10 boss is slower to reach and kill.** In a 10-seed run to the depth-10 boss (40 delves allowed), the
  first Hollow King kill came at delve 14.5 / 12.5 in the median (was 7 / 5), at level 9.8. That is after cutting its
  numbers (900 / 11 → 650 / 6). An earlier step of this pass, with steeper depth scaling and the Hollow King at 770 / 8,
  measured 27 / 31.5. No target covers depth 10. The replayed bot starts
  every delve at the deepest depth it has unlocked, so after depth 10 it never goes back to farm depths 6–9. A player
  would.
- **A hero who presses nothing now dies on floor 1** in 17 of 40 (warden) and 27 of 40 (hexwright) seeds; it was 0 of
  40 before. The anti-goal says every room should leave the player something to do, and the skills now matter. But a
  first-time player who does not find the skill keys will lose their first floor often. Telling the player about the
  skill keys on the first delve would help.
- **The hexwright sits on the line** for falling before depth 5 (70%, 28 of 40 seeds). Across nearby settings it
  stayed between 65% and 70%: about a third of hexwrights get through depth 4 whatever the trash does. The ones that
  get through are the ones with easy floors (shrines, rests, treasure).
- **The warden's boss floor** takes 121 s in the median, a second above the target. The boss fight sits on top of an
  ordinary floor.
- **The Sunken Mine** was not measured or tuned. It opens after crypt depth 5, and its enemies keep their old numbers.
