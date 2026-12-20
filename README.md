# OpenASCII

An ASCII roguelike autoscroller drawn with three.js. The world scrolls on its own; the hero switches between
five lanes, dashes through danger and fires automatically, levels up into in-run upgrades, fights a boss at
the end of each biome, and brings meta-currency home to buy permanent upgrades for the character. Up to six
characters, a main menu, settings with key rebinding, English and Russian.

The whole base game is a built-in mod (`core`) written only against the public mod SDK, and players can
install more mods by dropping a `.zip` on the game window.

The content is a starter set: 2 classes, 2 biomes with a boss each, 7 enemies, 3 weapons (one an
evolution), 20 upgrades and 4 synergies. The mechanics are data-driven, so mods can add to all of it.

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
also turns on options that change gameplay: `seed=<n>` fixes the seed of new runs, and with `?run` (a run
started straight away) `god` makes the hero invulnerable and very strong, `xp=<n>` grants starting xp and
`biomeLength=<n>` shortens every biome.

## Controls

| Key | Action |
| --- | --- |
| ↑ / ↓ (W / S) | change lane; move in menus |
| ← / → (A / D) | choose in menus and dialogs |
| Left Shift | dash (short invulnerable hop) |
| Enter / Space | confirm |
| Esc | back; pause during a run |
| Del / X, E, I | delete, export and import a character (Characters screen) |

Keys can be rebound in Settings → Controls. (J and K are bound to two ability actions, but no class has an
active ability in this release.)

## Mods

Drop a mod `.zip` anywhere on the game: an install dialog shows what it adds and patches and, when it
contains a script, warns that the script runs with full access to the page. Mods are enabled, disabled,
reordered and removed on the Mods screen; changes apply on reload. Opening the game with `?nomods` loads no
installed mod (no script is even imported) but still lists them on the Mods screen, so a mod that breaks
the game at start can be disabled or removed; then open the game without `?nomods`.

- **[docs/modding.md](docs/modding.md)** — the modding guide: package layout, manifest, data files, tags
  and patches, load order, the script API, core's public components and events, languages, saves, the
  trust model and limits, SDK versioning, and every registry kind's schema.
- **`examples/mods/example-pack/`** — a complete example mod: an enemy, an upgrade, a patch of a core
  enemy, a script with an effect handler and a menu page, two languages.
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
