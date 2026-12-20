# OpenASCII

An ASCII dungeon crawler drawn with three.js, being rebuilt from an earlier lane-runner game. Each character
is a persistent hero (class, level, gold, equipment) kept across sessions. From the hub the hero goes down
into the Ashen Crypt and walks its rooms by themself; the player picks a door at each fork and, at the stairs,
descends or returns to the hub (the game saves there). Monsters, loot and the town's vendors are still to come.
Up to six characters, a main menu, settings with key
rebinding, a Bestiary of the game's sprites, English and Russian.

The whole base game is a built-in mod (`core`) written only against the public mod SDK, and players can
install more mods by dropping a `.zip` on the game window.

The content is a starter set: 2 classes (the Warden and the Hexwright), their stats and 5 damage types. The
mechanics are data-driven, so mods can add to all of it.

## Run it

```sh
npm install
npm run dev          # http://localhost:5173
npm run build        # dist/index.html: one self-contained file
```

`dist/index.html` needs no server: it also runs when opened from disk (`file://`). Everything (script,
font) is inside it; saves and installed mods are kept in the browser's IndexedDB.

URL options: `?backend=webgl2` (or `webgpu`) forces a renderer. `?debug` exposes read-only game state to
automated tests as `window.__openascii` (builds other than the production build always expose it), and it
also lets `seed=<n>` fix the game's random seed, and `delve=<dungeon>&depth=<n>` start a delve at once for a
throwaway character that is never saved (`class=<id>` picks its class; e.g. `?debug&delve=core:sunken_mine&depth=3`).

## Controls

| Key | Action |
| --- | --- |
| ↑ / ↓ (W / S) | move in menus |
| ← / → (A / D) | choose in menus and dialogs |
| Enter / Space | confirm |
| Esc | back; pause during a delve |
| Tab | game speed during a delve (1×, 2×, 3×) |
| Del / X, E, I | delete, export and import a character (Characters screen) |
| P, M, E, ., O | palette, mirror, effect, step and points in the Bestiary's sprite preview |

Keys can be rebound in Settings → Controls.

## Mods

Drop a mod `.zip` anywhere on the game: an install dialog shows what it adds and patches and, when it
contains a script, warns that the script runs with full access to the page. Mods are enabled, disabled,
reordered and removed on the Mods screen; changes apply on reload. Opening the game with `?nomods` loads no
installed mod (no script is even imported) but still lists them on the Mods screen, so a mod that breaks
the game at start can be disabled or removed; then open the game without `?nomods`.

- **[docs/modding.md](docs/modding.md)** — the modding guide: package layout, manifest, data files, tags
  and patches, load order, the script API, core's public content, saves and events, languages, saves, the
  trust model and limits, SDK versioning, and every registry kind's schema.
- **`examples/mods/example-pack/`** — an example mod: a sprite, a palette, a script with a setting, saved
  data and a menu page that draws the sprite, two languages. It grows as the dungeon crawler is built.
- `npm run pack-mod -- <mod folder> [out.zip]` zips a mod folder for installing (`scripts/pack-mod.mjs`).
- `npm run schema-docs` regenerates the guide's schema reference from the zod schemas
  (`scripts/gen-schema-docs.mjs`).

## Platforms

| Target | State |
| --- | --- |
| Browser, WebGL2 path | checked: the e2e suite passes in headless Chromium, served and from `file://` |
| Browser, WebGPU path (Metal on macOS) | **not verified**: never run, no WebGPU adapter was available; only the backend choice is unit tested |
| WebKit / Safari | configured in CI; no WebKit run has been seen yet |
| macOS app (Tauri, universal binary) | **not verified**: never built or launched on a Mac; a CI job on `macos-latest` builds it, nothing launches it |

macOS support is designed for but **not verified**. [docs/platforms.md](docs/platforms.md) describes each
target, how the macOS app is built (`npm run tauri:build` on a Mac), and the manual checks still to be done
on a real Mac.

## Develop

```sh
npx tsc --noEmit                              # types (strict)
npx vitest run                                # unit tests (tests/)
npm run e2e -- --project=chromium             # Playwright: builds, serves and drives the game (e2e/)
```

```
src/engine/     simulation: fixed tick, seeded RNG, entities, events, registries, grid, input, saves, mod loading
src/sdk/        @openascii/sdk, the one API mods use
src/render/     three.js renderer of the character grid (WebGPU, WebGL2 fallback)
src/ui/         screen stack and grid widgets
src/mods/core/  the base game as a built-in mod (data/, lang/, run/, screens/)
src/app/        boot, storage, drag-and-drop install, mod management
src-tauri/      the macOS app wrapper
scripts/        pack-mod and schema-docs
tests/, e2e/    unit and end-to-end tests
```

Design: [docs/superpowers/specs/2026-12-19-ascii-roguelike-autoscroller-design.md](docs/superpowers/specs/2026-12-19-ascii-roguelike-autoscroller-design.md).
