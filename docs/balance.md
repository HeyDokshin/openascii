# Balance

**No human has played this balance.** Every number below was measured by a bot that plays the game headless
(`tests/core/bot.ts`), not by a person. The bot plays one simple policy in every room and never adapts. The numbers
say whether the pace targets hold for that policy. They do not say whether the game is fun.

The tables record the first tuning pass as of the commit that last changed this file. They are prose: no test checks
them against the data. `tests/ci/balance.test.ts` checks the targets themselves, and `node scripts/playtest.mjs`
reproduces every table (the command is given with each one).

## How it is measured

`node scripts/playtest.mjs` plays real delves: it loads the real `core` mod into a real simulation, pushes the real
screens and presses the real keys. Only the hub routine calls the game's rules directly, without the shop screens.

Options:
- `--seeds N` (default 40) and `--seed-from S` (default 1);
- `--policy casual|sharp|hands_off` (default `casual`);
- `--classes`, `--delves`, `--boss-depth`, `--max-depth`, `--cursed-depth`;
- `--trace N` prints each delve of the first N replayed heroes; `--json` prints the numbers as JSON.

**The players** (`POLICIES` in the bot). All three choose the same way at forks, at the stairs and at features.

- **`casual`** is the reference. Every balance target is measured with it. It waits 0.5–1 s (`CASUAL_REACTION`) from
  the moment a key becomes useful to pressing it.
- **`sharp`** presses on the tick a key becomes useful.
- **`hands_off`** presses no skill and no potion, ever.

**What a player presses.**

- **Skills:** every skill that is off cooldown and affordable, while a monster stands within the hero's attack range
  (at least `engageRange`). A heal-only skill fires only below 60% life.
- **Potion:** below 40% life.

**What a player chooses.**

- **Forks:** the door of the first kind in this list: treasure, fight, shrine, rest, elite, cursed.
- **Features:** the first option offered.
- **Stairs:** it goes down, unless the potion is empty and life is below 50%. In that case it returns to the hub.

**In the hub, between delves.**

- It wears the item of the highest item level in each slot (rarer wins a tie). It never wears a weapon that would
  change how its class fights.
- It sells everything else to the smith.
- It buys the smith's wares that beat what it wears, and wears them.
- It spends the gold left on the alchemist's potion upgrades, cheapest first.
- It ranks the class tree round-robin: the rankable node with the lowest rank first.

**What it plays.**

- **Fresh:** a level-1 hero with nothing but its class goes down from crypt depth 1 and never leaves by choice. A new
  hero has no starter items, so "starter gear" means the class's own attack and nothing worn. The run ends when the
  hero dies, or at the stairs of depth 8.
- **Replayed:** a hero from level 1 plays delve after delve, with a hub visit between them. Each delve starts at the
  deepest depth it has unlocked, capped at 5. It returns at the stairs of depth 5. The run stops when the depth-5 boss
  falls, or after 20 delves.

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
  the same reasoning as the crypt's. None of it was measured: the bot plays the crypt only.
- **Not measured at all:**
  - tonics, the smith's upgrades and rerolls;
  - skills learnt from the tree (the bot keeps the class's three);
  - elite and cursed doors chosen freely (the bot takes them last);
  - deeper than depth 10.
- **The warden's boss floor** takes 131–145 s in the median: an ordinary floor plus the fight, inside the test's 40 s
  allowance.
- **Sharp is not always safer than casual.** The sharp hexwright falls before depth 5 more often than the casual one
  (100% against 95% / 85%). Firing everything at once spends the mana its mending needs later.
