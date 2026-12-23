# OpenASCII

```
   ____                   ___   _____ ______________
  / __ \____  ___  ____  /   | / ___// ____/  _/  _/
 / / / / __ \/ _ \/ __ \/ /| | \__ \/ /    / / / /
/ /_/ / /_/ /  __/ / / / ___ |___/ / /____/ /_/ /
\____/ .___/\___/_/ /_/_/  |_/____/\____/___/___/
    /_/
```

An automatic dungeon crawler drawn in characters. Each character is a hero (a class, a level, gold, materials,
equipment and a skill tree) kept across sessions. From a small town the hero goes down into a dungeon and walks and
fights by themself, room after room; the player steers: which door to take at a fork, whether to kneel at a shrine or
open a cursed chest, at each floor's stairs whether to go deeper or carry the loot home, and, if they like, when to
cast the hero's three skills and drink the potion — and, once bought at the Mentor for gold, each skill and the potion
also use themselves when it is worth it (auto-use; T turns it off and on), as the game can be played at 2× and 3×. A
delve also goes on by itself: a choice nobody makes is made after three seconds, the best door first, and a hero who
falls loses nothing and goes back in at depth 1 five seconds later. Every few floors a boss waits. From level 4 a hero
can swear a companion at the Mentor (the Warden a lantern-archer who looses volleys, the Hexwright a shieldbearer who
taunts foes onto itself): it walks a column behind the hero, fights on its own, falls and comes back a room later, and
grows with Oath Marks, a rare drop of foes, elites and bosses. Back in town the loot is worn, sold, stashed or spent:
the Smith and the Alchemist sell gear and one-delve tonics, the Mentor teaches the skill tree, ranks up the companion
and sells the faster speeds (2×, then 3×) and auto-use, the Stash is shared by all characters, and the Portal opens
every dungeon at any depth reached; each dungeon after the first opens at depth 5 of the one before.

The game fits any window (the 80×30 grid is scaled, never reflowed) and plays by touch as well as by keys: tap a row,
swipe to move, press and hold to go back, and on every screen a strip of buttons beside the grid; a phone held upright is
asked to turn.

The whole base game is a built-in mod (`core`) written only against the public mod SDK, and players can install
more mods by dropping a `.zip` on the game window: new dungeons, monsters, bosses, items, skills, classes, town
posts, with creatures drawn as plain-text `.sprite` files.

**Content** (core): 2 classes (the Warden and the Hexwright) with 12 skills and 42 skill-tree nodes; 4 dungeons
(the Ashen Crypt, the Sunken Mine, Thornwood Barrow and the Cinder Vault) of 56 room templates and 8 room features;
32 monsters, 6 elite modifiers and 8 bosses; 2 companions; 18 item bases, 30 affixes, 8 uniques, 4 materials (Oath
Marks among them) and 3 tonics; 6 town posts; 58 hand-typed sprite models (plus a test model and the fallback
block); English and Russian. Up to six characters, settings with key
rebinding, and a Bestiary that plays every model.

## Run it

```sh
npm install
npm run dev          # http://localhost:5173
npm run build        # dist/index.html: one self-contained file
```

`dist/index.html` needs no server: it also runs when opened from disk (`file://`). Everything (script, font) is
inside it; saves and installed mods are kept in the browser's IndexedDB.

URL options: `?backend=webgl2` (or `webgpu`) forces a renderer, and `?nomods` starts without installed mods. With
`?debug` (always on under `npm run dev`): `seed=N` fixes the random seed, `turbo=N` runs the game N times faster,
and `delve=<dungeon>` starts a delve at once for a throwaway character that is never saved (with `depth`, `class`,
`level`, `gold`, `companion` and `lang`; e.g. `?debug&delve=core:sunken_mine&depth=3`, or
`?debug&delve=core:crypt&companion=core:lantern_archer` for a hero sworn to a companion). The full list is in the
[modding guide](docs/modding.md#debug-url-parameters).

## Controls

| Key | Action |
| --- | --- |
| ↑ / ↓ (W / S) | move in menus |
| ← / → (A / D) | choose in menus and dialogs; walk along the town |
| Enter / Space | confirm |
| Esc | back; pause during a delve |
| 1, 2, 3 | cast the hero's skills during a delve; at the Mentor, put the chosen skill on that key |
| Q | drink the potion during a delve; at the Mentor, turn the potion's auto-use on or off |
| T | during a delve, turn auto-use off for every skill and the potion (or on, when all are off); at the Mentor, the chosen skill's |
| C | at the Mentor, the companion's sheet: buy its ranks with Oath Marks |
| B | the bag (in town and during a delve) |
| Tab | game speed during a delve (1×, and 2× and 3× once bought); at the Mentor, the sheet of what it sells for gold |
| Del / X, E, I | delete, export and import a character (Characters screen) |
| P, M, F, ., O | palette, mirror, effect, step and points in the Bestiary |

Keys can be rebound in Settings → Controls. The HUD marks a skill or potion that uses itself with "•" after its key.

**Touch** (tested only in desktop Chromium's touch emulation, never on a real phone or tablet): tap a menu row to
choose it, tap elsewhere for Enter on a screen of one choice, swipe for the arrows, press and hold for Esc. The
first touch shows a strip of buttons beside the grid (under it when the window has no room beside it) that stays on
every screen: Back, the arrows and OK on a menu, with the screen's own actions (Bag, Junk, Drop, Refund, Delete); the
skills, potion, speed, bag, pause and auto in a delve. On the Mentor, the bag, the shops and the stash, tap an item
to choose it and tap it again (or OK) to act. A portrait window pauses the delve and asks to be turned.

## Mods

Drop a mod `.zip` anywhere on the game: an install dialog shows what it adds and patches and, when it contains a
script, warns that the script runs with full access to the page (a mod of data and sprites only is marked as
containing no code). Mods are enabled, disabled, reordered and removed on the Mods screen; changes apply on reload.
Removing a mod deletes nothing: items, ranks and stash entries from it are set aside and come back with it. Opening
the game with `?nomods` loads no installed mod (no script is even imported) but still lists them on the Mods screen.
Dropping a single `.sprite` file opens it in the Bestiary as a preview.

- **[docs/modding.md](docs/modding.md)**: the modding guide, starting with "your first mod in ten minutes", then
  the `.sprite` format, every content kind with a worked example, the script API, core's events and components,
  what happens to saves when a mod is removed, the trust model and every registry kind's schema.
- **`examples/mods/first-mod/`**: the guide's data-only first mod, a new monster with its own model.
- **`examples/mods/example-pack/`**: Moth Hollow, a complete content mod (a dungeon, monsters, an elite modifier,
  items, a unique, a skill and its tree node, a companion, a town post with its own screen, a setting and saved
  data).
- `npm run pack-mod -- <mod folder> [out.zip]` zips a mod folder for installing (`scripts/pack-mod.mjs`).
- `npm run schema-docs` regenerates the guide's schema reference from the zod schemas.

## Platforms

| Target | State |
| --- | --- |
| Browser, WebGL2 path | checked: the e2e suite passes in headless Chromium, served and from `file://` |
| Browser, WebGPU path (Metal on macOS) | **not verified**: never run, no WebGPU adapter was available; only the backend choice is unit tested |
| WebKit / Safari | the Playwright suite passes on WebKit in CI; never checked by eye in Safari |
| Touch (phones, tablets) | **not verified** on a device: only desktop Chromium's touch emulation is tested |
| macOS app (Tauri, universal binary) | built by CI on `macos-latest`; **never launched** on a Mac |

macOS support is designed for but **not verified**. [docs/platforms.md](docs/platforms.md) describes each target,
the tests, how the macOS app is built (`npm run tauri:build` on a Mac), and the manual checks still to be done on a
real Mac.

## Develop

```sh
npx tsc --noEmit                              # types (strict)
npx vitest run                                # unit tests (tests/)
npm run e2e -- --project=chromium             # Playwright: builds, serves and drives the game (e2e/)
npm run test:ci                               # slow checks (tests/ci/: the build, the balance targets), run by CI
node scripts/playtest.mjs                     # the balance bot's tables (docs/balance.md: what was measured and tuned)
npm run e2e:ci -- --project=chromium          # slow end-to-end checks (e2e/ci/), run by CI
```

```
src/engine/          simulation: fixed tick, seeded RNG, entities, events, registries, grid, input, saves, mod loading
src/engine/sprites/  the sprite engine: .sprite parser, models, scenes, effects, tweens, particles
src/sdk/             @openascii/sdk, the one API mods use
src/render/          three.js renderer of the character grid (WebGPU, WebGL2 fallback), its glyph atlas and the fit to the window
src/ui/              screen stack and grid widgets
src/mods/core/       the base game as a built-in mod: data/, lang/, sprites/, and
  game/              rules without a screen: classes, items and loot, progression, skills, auto-use, companions, bosses, vendors
  delve/             the delve in the simulation: rooms, walking, combat, ai, skills, the companion, features, drops, the HUD
  hub/               the town and its posts: shop, stash, mentor and the companion's sheet, portal, the delve summary
  screens/           menus, characters, settings, mods, install dialog, bag, the delve and fork screens, Bestiary
src/app/             boot, storage, drag-and-drop install, mod management, touch and the touch strip
examples/mods/       the example mods
src-tauri/           the macOS app wrapper
scripts/             pack-mod and schema-docs
tests/, e2e/         unit and end-to-end tests; tests/ci/ and e2e/ci/ are the slow checks CI runs
```

Design: [docs/superpowers/specs/2026-12-20-auto-dungeon-crawler-design.md](docs/superpowers/specs/2026-12-20-auto-dungeon-crawler-design.md),
and for auto-use, the fit to the window and touch, the later dungeons and the companion,
[docs/superpowers/specs/2026-12-21-autoplay-companion-design.md](docs/superpowers/specs/2026-12-21-autoplay-companion-design.md);
for delves that go on by themselves, what the Mentor sells, the six enemy behaviours and the scene's layers,
[docs/superpowers/specs/2026-12-22-autoplay-depth-design.md](docs/superpowers/specs/2026-12-22-autoplay-depth-design.md).
