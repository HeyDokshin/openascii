# Platforms

OpenASCII is one web build. It runs in a browser, from a single HTML file, and inside a macOS desktop
app made with Tauri. This page says what each target is, how it is built, and — plainly — what has been
checked and what has not.

## Targets

| Target | How | Renderer |
| --- | --- | --- |
| Browser (served) | `npm run build`, then serve `dist/` (`npx vite preview`) | WebGPU, else WebGL2 |
| Browser (one file) | open `dist/index.html` from disk (`file://`) | WebGPU, else WebGL2 |
| macOS app | `npm run tauri:build` on a Mac | WKWebView: WebGPU where Safari has it, else WebGL2 |

`npm run build` writes **one self-contained file**, `dist/index.html`: the script is inlined (browsers
refuse module scripts loaded from `file://`), the font is inlined, and nothing is fetched from disk at run
time. Mods are stored in IndexedDB and their scripts imported from Blob URLs, which also works from
`file://` (checked in Chromium only). The build fails if anything would be emitted beside `index.html`
(`vite.config.ts`).

### Renderer and Metal

The renderer is three.js `WebGPURenderer`. Where WebGPU is available (Safari and Chrome on macOS run it on
Metal) it is used; otherwise it falls back to its WebGL2 backend (on macOS, WebGL is also Metal-backed
through ANGLE). Settings → Display → Renderer forces either one; a forced backend that cannot be honoured
falls back with a notice. The choice is the pure function `pickBackend` (`src/render/backend.ts`, unit
tested).

### Touch

Touch plays the same game as the keys: it is mapped to the same actions (`src/app/touch.ts`, gestures classified by
`classifyGesture` in `src/engine/gesture.ts`). Only touch and pen pointers count; a mouse is left to the keys.

- A **tap** inside the grid is a tap on that cell: menus that list rows (main menu, Characters, class select, pause,
  the fork, stairs and feature choices, the Portal, Settings, the mod install dialog) move their cursor there and act.
  A tap no screen reads is one Enter (`confirm`) on the next frame, except where an Enter would commit something the
  player did not point at: a tap off the options of a fork, the stairs, a feature or the pause screen, off the rows of
  Settings, or anywhere in a delve, does nothing. Where acting spends something (the Mentor's nodes, the bag's rows
  and cells, a shop's rows, the stash's cells) the first tap only puts the cursor there and a second tap on it acts,
  as a tap on the hint row (the frame's last line) does; any other tap does nothing. In the town a tap on a post
  walks the hero to it and a tap on the post chosen opens it. In Settings a tap (or Back) also ends the wait for a
  new key, which a phone cannot press. On the
  companion's sheet a tap on a rank line chooses it and buys a rank, a tap on the hint row buys the chosen line, and
  any other tap does nothing. A tap in a letterbox presses the arrow toward that side. A slot created by touch (no
  keyboard to type a name) is named "Wanderer" ("Странник" in Russian).
- A **swipe** (30 CSS px or more) presses the arrow of its direction; a **long press** (450 ms, moving 12 px at most)
  is Esc (`back`), never also a tap. A press that slid further but less than a swipe is a tap on where it began,
  however long it lasted: a finger on glass slides a little.
- The **touch strip** (`#touch-strip`) appears after the first touch and stays on every screen, so nothing is left
  to gestures alone. On a menu it shows Back, the four arrows and OK; the town adds Bag, the bag Junk and Drop, the
  Mentor Refund, Characters Delete (`menuStrip` in `src/mods/core/screens/touchMenu.ts`); in a delve it shows the
  three skills by their icons, potion, speed, bag, pause and auto. It stands in the letterbox beside the grid: a row
  across the bottom when the letterbox under the grid is two cell rows tall, else a column on the right when the one
  there is eight cell columns wide (`stripPlace` in `src/render/fit.ts`). In a window too close to the grid's shape
  for either (most tablets) the canvas gives up a strip of its bottom edge (14% of the window's height, 48 CSS px at
  least) once the player has touched the game, and the buttons stand there.
- A **portrait** window (taller than wide) shows "Turn your device to play" over the canvas (`#portrait-notice`) and
  pauses a delve; turning back hides it, and the delve stays paused until the player resumes. Only the turn pauses:
  a delve started while the window is already portrait is not paused, and runs on behind the notice.

All of this is tested only in desktop Chromium's touch emulation (Playwright's `hasTouch`, and pointer events sent
by the tests): see [What has NOT been verified](#what-has-not-been-verified).

### macOS app (Tauri v2)

`src-tauri/` wraps the same build (`frontendDist: ../dist`; `beforeBuildCommand` runs `npm run build`):

- product **OpenASCII**, identifier `dev.openascii.game`, one 1280×720 resizable window;
- `dragDropEnabled: false` on the window, so the webview does not take dropped files itself and a mod zip
  dropped on the window reaches the page's HTML5 drop handler (`src/app/dropInstall.ts`), as in a browser;
- universal binary (Apple Silicon + Intel): `npm run tauri:build` is
  `tauri build --target universal-apple-darwin --bundles app`; it needs
  `rustup target add aarch64-apple-darwin x86_64-apple-darwin`. The app is written to
  `src-tauri/target/universal-apple-darwin/release/bundle/macos/OpenASCII.app`;
- no Rust commands and no IPC: the game is entirely the page. No Tauri capabilities are granted
  (`src-tauri/` has no `capabilities/`) and `withGlobalTauri` is off, so the page has no native API. Mod
  scripts run in the page, so adding a capability or `withGlobalTauri` would give every installed mod
  native access: the CSP and the capabilities must be revisited before either is added;
- `csp: null` in the Tauri config: Tauri injects no policy of its own. The page carries one itself, written into
  `index.html` by the build (see `contentSecurityPolicy` in `vite.config.ts`): the game's one inline script by its
  hash, mod scripts as `blob:` modules, no connections out. It is checked in Chromium and WebKit by the end-to-end
  tests; it has not been seen running inside the macOS app's WKWebView;
- unsigned and not notarised: signing is left to release time. To open an unsigned build, right-click the
  app → Open (or `xattr -dr com.apple.quarantine OpenASCII.app`).

## Continuous integration

`.github/workflows/ci.yml`, on pushes to `main`, on pull requests and by hand:

- **ubuntu-latest**: `tsc --noEmit`, `vitest run`, `npm run build`, then `npm run test:ci` (the slow checks of the
  build, `tests/ci/`), the Playwright suite (`npm run e2e`) and the slow end-to-end checks (`npm run e2e:ci`,
  `e2e/ci/`), both on Chromium and WebKit. A failing run uploads the Playwright report and traces.
- **macos-latest**: `npm run tauri:build` and uploads the unsigned `OpenASCII.app` (zipped with `ditto`)
  as the `OpenASCII-macos-universal` artifact. This job only builds the app; launching the app is out of
  scope for this job. It is skipped on pushes to `main`, where the release workflow builds the same app.

## Releases and the public build

`.github/workflows/release.yml` runs on every push to `main`, which is every merged pull request, and by hand:

- it type-checks, runs the unit tests and builds the game, then builds the macOS app (unsigned, universal);
- it creates a GitHub release tagged `vX.Y.Z`, with notes listing the merged pull requests, holding
  `OpenASCII-vX.Y.Z.html` (the whole game in one file), `OpenASCII-macos-universal.zip` and the example mods as zips
  ready to drop on the game. The release does not wait for the macOS build: the app's zip is added when that job is done.
  If GitHub had no macOS runner (the job is cancelled with no steps run), "Re-run failed jobs" builds and adds it;
- it publishes the same build to GitHub Pages.

`X.Y` comes from `package.json`; `Z` is one above the highest patch already tagged for that `X.Y`
(`scripts/next-version.mjs`). To start a new line of releases, change the version in `package.json`.

GitHub Pages must be switched on once in the repository settings (Pages → Source → GitHub Actions). A Pages site is
public even when the repository is private.

**What runs only in CI.** The slow checks are kept out of the everyday runs (`vitest.config.ts` excludes `tests/ci/`,
`playwright.config.ts` ignores `e2e/ci/`) and have their own configs (`vitest.ci.config.ts`,
`playwright.ci.config.ts`):

| Check | What it checks |
| --- | --- |
| `tests/ci/build.test.ts` | the build is one file, under 2560 KB and 840 KB gzipped, with no script or stylesheet loaded from outside it |
| `e2e/ci/file.spec.ts` | the build opened from `file://` boots, a character can be created, nothing is read from disk but the page; from `file://` a dropped script mod is stored and its script imported after the reload (Chromium only) |
| `e2e/ci/delve.spec.ts` | two floors of a delve with skills pressed, then home: deeper starting depths open in the Portal and the levels are kept |
| `e2e/ci/play.spec.ts` | a whole crypt floor with a sworn companion (`?companion=core:lantern_archer`): it joins once and its HUD line shows; a whole floor of Thornwood Barrow, its foes slain; both back to the summary, the delve ended once |
| `e2e/ci/saves.spec.ts` | an account written by the lane-runner release loads: its characters are level-1 Wardens with their coins as gold, its missing mod listed, in Russian |

## End-to-end tests

`npm run e2e` (Playwright; config `playwright.config.ts`, specs in `e2e/`) builds the game, serves it with `vite
preview`, and opens it with `?debug`, which exposes read-only state as `window.__openascii` (`backend`, `screen()`,
`notice` (the renderer's fallback notice), `tick()`, `noticeLine()`, `notices()` (the latest notices, newest last),
`text()`: the grid as text, `layout()`: where the grid is drawn in the canvas, in device pixels, `eventCount(name)`:
how many simulation events of that name were sent since the game was created, `cellCenter(col, row)`: a grid cell's
centre on the page, in CSS pixels, where a touch taps it). The game draws
to a canvas, so tests read that grid text instead of matching pixels. `window.__openascii` is present in
non-production builds and, in production builds, only with `?debug`. Delves are made quick and repeatable with
`?debug&seed=N&turbo=8` (a fixed seed, eight simulation steps a frame); `e2e/game.ts` holds the shared steps
(`countOf(event)` reads `eventCount`, `tapCell(col, row)` taps `cellCenter`). What lasts only a few frames is never
read in one look from outside: a test polls (`expect.poll`), reads a counter that only grows (`countOf`), or watches
every frame inside the page (`watchFrames`).

| Spec | Checks |
| --- | --- |
| `smoke.spec.ts` | boot → title → main menu (the backend is `webgpu` or `webgl2`); a new character lands in its hub, and Play from the main menu returns to it; from the hub's Portal the hero walks a crypt floor (hurt, foes slain, doors taken at forks) to the stairs, goes home, and the gold kept survives a reload; a data mod dropped on the page installs and is listed enabled after the reload; a script mod asks for trust (focus on Cancel) and its script runs after the reload |
| `flows.spec.ts` | a character exported to a file (download) imports into another slot (file chooser); Russian chosen in Settings is kept over a reload, and on the main menu, Characters and Settings → Display every checked Russian string is shown whole and no box frame is overwritten; a `.sprite` file dropped on the game opens in the Bestiary as a preview and installs nothing |
| `layout.spec.ts` | the grid fills the window at the fit scale, centred, and follows a resize; a portrait window shows the notice and pauses a delve |
| `touch.spec.ts` | with touch: a tap opens the title and a menu row, a swipe moves the cursor, a long press goes back; in a delve on a landscape phone the strip stands in the right letterbox, its buttons press pause and bag, and over the delve it turns into the menu's (Back resumes) and the bag's; in a window of the grid's shape the canvas makes room under it for the strip; the menu strip walks the main menu, opens a screen and comes back, a press that slid 20 px still taps a row, and Settings takes taps; no content security policy violation while tapping |
| `play.spec.ts` | a new Hexwright's skills cast themselves with no key pressed; T turns auto off (twenty blows go by and no skill lands) and on again (they cast again); with touch on a landscape phone a tap on the main menu's Play row opens Play, and in a delve a tap shows the strip, whose pause button pauses; a portrait phone shows the notice and the delve is paused; no content security policy violation at all; with the countdowns running and no key pressed, a fork goes on by itself and a fallen hero goes back in at depth 1; Quick step is bought at the Mentor and stays bought over a reload |
| `mods.spec.ts` | the example pack (`examples/mods/example-pack`, zipped by `scripts/pack-mod.mjs`): trust warning, install, reload; a dev delve of Moth Hollow (`?delve=`) meets a moth; the Lamplighter stands in the town; Moth Hollow is in the Portal; a floor of it is walked, its moths met and items kept; the Hooded Lamp is worn and stays worn over a reload; the pack is removed on the Mods screen: the lamp is set aside (one notice), Moth Hollow leaves the Portal; the pack is reinstalled: the lamp comes back worn (a notice). The data-only first mod (`examples/mods/first-mod`) gets the "no code" verdict and is listed loaded as data |

Unit tests (`npx vitest run`, `tests/**/*.test.ts`) and e2e specs (`e2e/*.spec.ts`) are kept apart.

## What has been verified

As of 2026-12-21, on a Linux container (no GPU, no WebGPU adapter):

- **WebGL2 path, headless Chromium**: the e2e suite above passes, and each slow check in `e2e/ci/` and `tests/ci/`
  has passed (the `file://` checks included). The renderer reports `webgl2` there (no WebGPU adapter).
- The production build is one `dist/index.html` (about 2.0 MB, 650 KB gzipped).
- `src-tauri/tauri.conf.json` is accepted by the Tauri CLI 2.13.1 (it rejects an invalid value for
  `dragDropEnabled`, so it does validate the file), and its `beforeBuildCommand` runs. The Rust crate's
  dependencies resolve (`Cargo.lock`, tauri 2.13.1).

## What has NOT been verified

- **WebKit / Safari**: the WebKit project is configured to run in CI, but CI has not run on this work yet and
  no WebKit run has been seen (the browser was not available where this was written).
- **The WebGPU / Metal path**: not run anywhere — no WebGPU adapter was available. Only the fallback
  selection logic is unit tested.
- **The macOS app**: never built or launched. A macOS bundle cannot be built on Linux, and the Rust crate
  could not even be compiled there (Tauri's Linux webview libraries are missing, and the macOS target
  needs Apple's toolchain). The first `macos-latest` CI run is the first build; nobody has launched the app.
- **Touch on real devices**: touch is tested only in desktop Chromium's emulation (Playwright's `hasTouch`, taps
  and pointer events sent by the tests). No phone or tablet has played it: real fingers (several at once, palm
  rests), iOS Safari's viewport (its toolbars coming and going, the safe areas, the long-press callout and text
  selection), Android's back gesture (which may leave the page rather than reach the game), and turning a real device
  are unverified.
- Firefox: not configured.
- The glyph atlas reusing its slots once more than 512 distinct characters have been drawn is unit tested only;
  no browser session has drawn that many.

## Manual checks on a Mac

To be done by someone with a Mac (Apple Silicon, and Intel if possible). Record the result, date, macOS
and browser versions in the table below.

1. **Safari** (served build: `npm run build && npx vite preview`, open `http://localhost:4173/?debug`):
   in the Web Inspector console `window.__openascii.backend` is `'webgpu'`. Play a delve for a minute:
   glyphs are crisp, colours right, no flicker.
2. **Chrome**: the same; `backend` is `'webgpu'`.
3. **Forcing WebGL2**: Settings → Display → Renderer → `webgl2`, reload: `backend` is `'webgl2'` and the
   game looks the same. Set it back to `auto`.
4. **One file**: open `dist/index.html` by double-click in Safari and in Chrome; the title appears and a
   delve starts.
5. **The app**: download the `OpenASCII-macos-universal` artifact from a CI run (or `npm run tauri:build`),
   unzip, right-click → Open. It launches, shows the title in a 1280×720 window, and plays a delve.
6. **Drop in the app**: drag `valid-data.zip` (build it with the fixtures in `tests/fixtures/mods`, or any
   mod zip) onto the window: the install dialog opens (not a file navigation), Install → Reload now, and
   the mod is listed as enabled on the Mods screen. Quit and relaunch: the mod and characters are still
   there (IndexedDB persists in the app).
7. **Universal binary**: `lipo -archs OpenASCII.app/Contents/MacOS/*` lists `x86_64 arm64`.
8. **Renderer in the app**: with the app open, check which backend it reports (the notice line shows a
   fallback; Settings → Display → Renderer can force WebGL2).

| Check | Result | Date | Machine / macOS | Browser / app version |
| --- | --- | --- | --- | --- |
| 1. Safari reports `webgpu` | not run | | | |
| 2. Chrome reports `webgpu` | not run | | | |
| 3. Forced WebGL2 works | not run | | | |
| 4. `dist/index.html` from disk | not run | | | |
| 5. App launches and plays | not run | | | |
| 6. Zip dropped on the app installs | not run | | | |
| 7. Universal binary | not run | | | |
| 8. App's renderer | not run | | | |
