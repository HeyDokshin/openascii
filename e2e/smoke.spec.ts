/**
 * Smoke tests of the production build: boot to the menu, a new character in its hub, a delve through the hub's
 * Portal down to the stairs and back to its summary, mods installed by dropping a zip on the page (data only, with a
 * script imported after the reload, and the example pack as the pack script zips it), and the build opened from
 * `file://`.
 */

import { expect, test, type Page } from '@playwright/test';
import { strToU8 } from 'fflate';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { packMod } from '../scripts/pack-mod.mjs';
import { FIXTURES, json, manifest, zip } from '../tests/fixtures/mods/index';
import { backend, boot, createCharacter, dropFile, grid, moveTo, openFromMenu, press, screen, waitForScreen } from './game';

const BACKENDS = ['webgpu', 'webgl2'];

/** A mod whose script adds a main-menu entry opening its own screen, to see that the script ran. */
const scriptMod = (): Uint8Array =>
  zip({
    'mod.json': json(manifest('e2e_script', { name: 'Script Probe' })),
    'main.js': strToU8(`export default function main(api) {
      api.ui.screen('hello', {
        update(ctx) { if (ctx.input.pressed('back')) ctx.stack.pop(); },
        draw(_ctx, g) { g.text(2, 2, 'Hello from a mod script'); },
      });
      api.ui.menuEntry({ label: 'Script probe', screen: 'e2e_script:hello', order: 1000 });
    }`),
  });

/** In the install dialog: Install, then Reload now; resolves once the reloaded game shows a screen. */
async function installAndReload(page: Page): Promise<void> {
  await waitForScreen(page, 'core:mod_install');
  await moveTo(page, 'Install', 'ArrowLeft');
  await press(page, 'Enter');
  await expect.poll(() => grid(page)).toContain('Reload now');
  await moveTo(page, 'Reload now', 'ArrowLeft');
  // Not `press`: the page reloads under it.
  const reloaded = page.waitForEvent('load');
  await page.keyboard.press('Enter');
  await reloaded;
  await page.waitForFunction(() => (window.__openascii?.screen() ?? '') !== '');
}

test('boots to the title, then the main menu', async ({ page }) => {
  await boot(page);
  expect(await screen(page)).toBe('core:title');
  expect(BACKENDS).toContain(await backend(page));
  await press(page, 'Enter');
  await waitForScreen(page, 'core:main_menu');
  const text = await grid(page);
  for (const entry of ['Play', 'Characters', 'Mods', 'Settings', 'Credits']) expect(text).toContain(entry);
});

test('a new character lands in its hub, and Play returns to it', async ({ page }) => {
  await boot(page);
  await openFromMenu(page, 'Play', 'core:characters');
  await createCharacter(page, 'Rook');
  const hub = await grid(page);
  expect(hub).toContain('Rook the Warden, level 1');
  expect(hub).toContain('Gold 0');
  // The town's posts, the cursor at the Portal.
  for (const post of ['Stash', 'Smith', 'Alchemist', 'Campfire', 'Mentor', 'Portal']) expect(hub).toContain(post);
  expect(hub).toContain('Choose a dungeon and a depth');
  await press(page, 'Escape');
  await waitForScreen(page, 'core:main_menu');
  await moveTo(page, 'Play');
  await press(page, 'Enter');
  await waitForScreen(page, 'core:hub');
  expect(BACKENDS).toContain(await backend(page));
});

/** Most forks a delve test passes before it expects the stairs. */
const MAX_FORKS = 12;

test('from the hub the hero walks a crypt floor, taking doors at forks, to the stairs, and returns to the hub', async ({ page }) => {
  test.setTimeout(120_000);
  // A fixed simulation seed: the floor and its fights are the same every run (a new hero can fall on an unlucky one).
  await boot(page, '&seed=1');
  await openFromMenu(page, 'Play', 'core:characters');
  await createCharacter(page, 'Rook');
  // The town starts at the Portal: Enter opens it, Enter again goes down to depth 1 of the Ashen Crypt.
  expect(await grid(page)).toContain('Choose a dungeon and a depth');
  await press(page, 'Enter');
  await waitForScreen(page, 'core:portal');
  expect(await grid(page)).toContain('Ashen Crypt');
  await press(page, 'Enter');
  await waitForScreen(page, 'core:delve');
  const walking = await grid(page);
  expect(walking).toContain('Ashen Crypt · Depth 1 · Room 1 of');
  expect(walking).toContain('Speed 1×');
  // The class's skills are slotted on keys 1–3, and the potion has its charges.
  expect(walking).toContain('1 ~> Gate Sweep');
  expect(walking).toContain('3 \\v Barrow Slam');
  expect(walking).toContain('Q Potion ×2');
  // The speed key: 3×, so the floor goes by quickly.
  await press(page, 'Tab', 'Tab');
  await expect.poll(() => grid(page)).toContain('Speed 3×');
  for (let forks = 0; ; forks++) {
    expect(forks, 'the stairs were never reached').toBeLessThan(MAX_FORKS);
    await expect.poll(() => screen(page), { timeout: 30_000 }).toBe('core:fork');
    const choice = await grid(page);
    if (choice.includes('Descend')) break;
    expect(choice).toContain('The passage forks');
    await press(page, 'Enter');
    await expect.poll(() => screen(page)).toBe('core:delve');
  }
  await press(page, 'ArrowRight');
  expect(await grid(page)).toMatch(/> Return to hub/);
  await press(page, 'Enter');
  // The delve's summary over the town; after a moment Enter returns to it.
  await waitForScreen(page, 'core:summary');
  expect(await grid(page)).toContain('Back from the Ashen Crypt');
  await expect
    .poll(async () => {
      await press(page, 'Enter');
      return screen(page);
    })
    .toBe('core:hub');
  // The first floor's kills are worth about a level (see PROGRESSION_DEFAULTS).
  expect(await grid(page)).toContain('Rook the Warden, level 2');
});

test('a data mod dropped on the page installs and is listed as enabled after the reload', async ({ page }) => {
  await boot(page);
  await press(page, 'Enter');
  await waitForScreen(page, 'core:main_menu');
  await dropFile(page, 'valid-data.zip', FIXTURES['valid-data']());
  await waitForScreen(page, 'core:mod_install');
  expect(await grid(page)).toContain('Mod valid_data 1.2.0');
  await installAndReload(page);
  await openFromMenu(page, 'Mods', 'core:mods');
  const line = (await grid(page)).split('\n').find((l) => l.includes('Mod valid_data'));
  expect(line, await grid(page)).toBeDefined();
  // Enabled ([x]), loaded this session, data only.
  expect(line).toMatch(/\[x\] Mod valid_data +1\.2\.0 +loaded +data/);
});

/** From the main menu at `url`: drops the script mod, trusts and installs it, and opens its screen after the reload. */
async function installScriptMod(page: Page, url?: string): Promise<void> {
  await boot(page, '', url);
  await press(page, 'Enter');
  await waitForScreen(page, 'core:main_menu');
  await dropFile(page, 'script-probe.zip', scriptMod());
  await waitForScreen(page, 'core:mod_install');
  // A script gets the trust warning, and the focus starts on Cancel.
  const dialog = await grid(page);
  expect(dialog).toContain('This mod contains code that runs with full access');
  expect(dialog).toMatch(/> *Cancel/);
  await installAndReload(page);
  // The entry and the screen exist only if the stored script was imported and ran.
  await openFromMenu(page, 'Script probe', 'e2e_script:hello');
  expect(await grid(page)).toContain('Hello from a mod script');
}

test('the example pack, zipped by the pack script, installs and its menu page opens after the reload', async ({ page }) => {
  await boot(page);
  await press(page, 'Enter');
  await waitForScreen(page, 'core:main_menu');
  const example = fileURLToPath(new URL('../examples/mods/example-pack', import.meta.url));
  await dropFile(page, 'example_pack-1.0.0.zip', packMod(example).bytes);
  await waitForScreen(page, 'core:mod_install');
  expect(await grid(page)).toContain('This mod contains code that runs with full access');
  await installAndReload(page);
  await openFromMenu(page, 'Example pack', 'example_pack:about');
  expect(await grid(page)).toContain('A moth drawn in sprites/moth.sprite');
  await press(page, 'Escape');
  await waitForScreen(page, 'core:main_menu');
  await openFromMenu(page, 'Mods', 'core:mods');
  expect(await grid(page)).toMatch(/\[x\] Example Pack: Lantern Moth +1\.0\.0 +loaded +script/);
});

const builtFile = (): string => pathToFileURL(fileURLToPath(new URL('../dist/index.html', import.meta.url))).href;

test('a script mod dropped on the page asks for trust, and its script runs after the reload', async ({ page }) => {
  await installScriptMod(page);
});

test('the build runs when opened from file://, with nothing requested from disk', async ({ page }) => {
  const failed: string[] = [];
  const files: string[] = [];
  page.on('requestfailed', (r) => failed.push(r.url()));
  page.on('pageerror', (e) => failed.push(e.message));
  page.on('request', (r) => {
    if (r.url().startsWith('file:')) files.push(r.url());
  });
  const file = builtFile();
  await boot(page, '', file);
  expect(await screen(page)).toBe('core:title');
  expect(BACKENDS).toContain(await backend(page));
  await press(page, 'Enter');
  await waitForScreen(page, 'core:main_menu');
  // A character can be made and its hub opened from file:// too.
  await moveTo(page, 'Play');
  await press(page, 'Enter');
  await waitForScreen(page, 'core:characters');
  await createCharacter(page, 'Rook');
  expect(failed).toEqual([]);
  // Only the page itself is read from disk: everything else is inside it.
  expect(new Set(files)).toEqual(new Set([`${file}?debug`]));
});

test('from file://, a dropped script mod is stored and its script imported after the reload', async ({ page, browserName }) => {
  // Storage and Blob-URL imports on a file:// page are checked in Chromium; the desktop app serves the build
  // from its own scheme, and WebKit's file:// storage is not something players rely on.
  test.skip(browserName !== 'chromium', 'file:// storage is only checked in Chromium');
  await installScriptMod(page, builtFile());
});
