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
- `csp: null` (no content security policy is injected). Installed mods are trusted scripts imported from
  Blob URLs after the player accepts the trust dialog, and the page is one inline script; a policy that
  allows exactly that has not been written or tested in WKWebView yet;
- unsigned and not notarised: signing is left to release time. To open an unsigned build, right-click the
  app → Open (or `xattr -dr com.apple.quarantine OpenASCII.app`).

## Continuous integration

`.github/workflows/ci.yml`, on pushes to `main` and on pull requests:

- **ubuntu-latest**: `tsc --noEmit`, `vitest run`, `npm run build`, then the Playwright suite
  (`npm run e2e`) on Chromium and WebKit. A failing run uploads the Playwright report and traces.
- **macos-latest**: `npm run tauri:build` and uploads the unsigned `OpenASCII.app` (zipped with `ditto`)
  as the `OpenASCII-macos-universal` artifact. This job only builds the app; launching the app is out of
  scope for this job.

## End-to-end tests

`npm run e2e` (Playwright; config `playwright.config.ts`, specs in `e2e/`) builds the game, serves it
with `vite preview`, and opens it with `?debug`, which exposes read-only state as `window.__openascii`
(`backend`, `screen()`, `tick()`, `noticeLine()`, `text()` — the grid as text). The game draws
to a canvas, so tests read that grid text instead of matching pixels. `window.__openascii` is present in
non-production builds and, in production builds, only with `?debug`.

| Spec | Checks |
| --- | --- |
| `smoke.spec.ts` | boot → title → main menu (the backend is `webgpu` or `webgl2`); a new character is created and lands in its hub, and Play from the main menu returns to it; `valid-data.zip` dropped on the page → install dialog → Install → Reload now → listed enabled and loaded on the Mods screen; a script mod → trust warning (focus on Cancel) → install → reload → its menu entry and screen exist (the stored script was imported); the example pack (`examples/mods/example-pack`, zipped by `scripts/pack-mod.mjs`) → trust warning → install → reload → its menu page opens and the Mods screen lists it loaded; the build opened from `file://` boots, a character can be created there, and nothing is read from disk but the page itself; from `file://` a script mod installs and runs after the reload (Chromium only) |
| `flows.spec.ts` | a character exported to a file (download) imports into another slot (file chooser); Russian chosen in Settings is kept over a reload, and on the main menu, Characters and Settings → Display every checked Russian string is shown whole and no box frame is overwritten |

Unit tests (`npx vitest run`, `tests/**/*.test.ts`) and e2e specs (`e2e/*.spec.ts`) are kept apart.

## What has been verified

As of 2026-12-20, on a Linux container (no GPU, no WebGPU adapter):

- **WebGL2 path, headless Chromium (Playwright 1.63, Chromium build 1243)**: the whole e2e suite above
  passes, served and from `file://`. The renderer reports `webgl2` there (no WebGPU adapter).
- The production build is one `dist/index.html` (about 1.3 MB, 458 KB gzipped).
- `src-tauri/tauri.conf.json` is accepted by the Tauri CLI 2.13.1 (it rejects an invalid value for
  `dragDropEnabled`, so it does validate the file), and its `beforeBuildCommand` runs. The Rust crate's
  dependencies resolve (`Cargo.lock`, tauri 2.13.1).

## What has NOT been verified

- **WebKit / Safari**: the WebKit project is configured and runs in CI, but no WebKit run has been seen
  yet (the browser was not available where this was written).
- **The WebGPU / Metal path**: not run anywhere — no WebGPU adapter was available. Only the fallback
  selection logic is unit tested.
- **The macOS app**: never built or launched. A macOS bundle cannot be built on Linux, and the Rust crate
  could not even be compiled there (Tauri's Linux webview libraries are missing, and the macOS target
  needs Apple's toolchain). The first `macos-latest` CI run is the first build; nobody has launched the app.
- Firefox: not configured.

## Manual checks on a Mac

To be done by someone with a Mac (Apple Silicon, and Intel if possible). Record the result, date, macOS
and browser versions in the table below.

1. **Safari** (served build: `npm run build && npx vite preview`, open `http://localhost:4173/?debug`):
   in the Web Inspector console `window.__openascii.backend` is `'webgpu'`. Play a run for a minute:
   glyphs are crisp, colours right, no flicker.
2. **Chrome**: the same; `backend` is `'webgpu'`.
3. **Forcing WebGL2**: Settings → Display → Renderer → `webgl2`, reload: `backend` is `'webgl2'` and the
   game looks the same. Set it back to `auto`.
4. **One file**: open `dist/index.html` by double-click in Safari and in Chrome; the title appears and a
   run starts.
5. **The app**: download the `OpenASCII-macos-universal` artifact from a CI run (or `npm run tauri:build`),
   unzip, right-click → Open. It launches, shows the title in a 1280×720 window, and plays a run.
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
