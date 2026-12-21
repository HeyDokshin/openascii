/**
 * The example mods installed the way a player installs them: zipped by the pack script and dropped on the page.
 * The example pack (it has a script) gets the trust warning; once installed a dev delve (`?delve=`) of its dungeon
 * meets a moth, its Lamplighter stands in the town, its dungeon is in the Portal, its moths
 * fight in it and its lamp drops (the game's seed is fixed), the hero wears the lamp, and all of it is kept over a
 * reload. Removing the pack sets the lamp aside (the hero still loads, and the player is told once); installing it
 * again brings the lamp back where it was worn. The first mod (data only) gets the data-only verdict.
 */

import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { packMod } from '../scripts/pack-mod.mjs';
import { boot, createCharacter, dropFile, grid, installAndReload, leaveSummary, moveTo, notices, openFromMenu, press, reloadBy, screen, speedTo, waitForScreen, walkFloorAndReturn, watchFrames } from './game';

const zipOf = (name: string): Uint8Array => packMod(fileURLToPath(new URL(`../examples/mods/${name}`, import.meta.url))).bytes;
/** The game's seed: Moth Hollow's first floor then drops the pack's lamp (see `tests/examples.test.ts` for the rule). */
const SEED = 4;
/** Rows of the lantern moth's frames, one of which is on screen while a moth is. */
const MOTH = /\\oo\/|-=oo=-|=oo>/;
const PARKED = 'Items set aside: 1. Their mod is not loaded; they come back with it.';
const RESTORED = 'Items back from aside: 1.';
/** Presses Down from the first row of the bag screen to its first bag cell (past the seven worn slots). */
const WORN_SLOTS = 7;

/** From the main menu, Play: the hub of the active character. */
async function toHub(page: Page): Promise<void> {
  if ((await screen(page)) === 'core:title') await press(page, 'Enter');
  await openFromMenu(page, 'Play', 'core:hub');
}

/** From the hub: the bag, and whether its Off-hand row shows the lamp. Leaves the bag open. */
async function lampWorn(page: Page): Promise<boolean> {
  await press(page, 'b');
  await waitForScreen(page, 'core:bag');
  return /Off-hand +\* Hooded Lamp/.test(await grid(page));
}

test('the example pack: trusted, its dungeon, moths and lamp in play, kept over a reload, set aside when removed and back when reinstalled', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page, `&seed=${SEED}&turbo=8`);
  await openFromMenu(page, 'Play', 'core:characters');
  await createCharacter(page, 'Rook');
  await press(page, 'Escape');
  await waitForScreen(page, 'core:main_menu');

  // The pack has a script: the dialog warns, and its focus starts on Cancel.
  await dropFile(page, 'example_pack-1.1.0.zip', zipOf('example-pack'));
  await waitForScreen(page, 'core:mod_install');
  const dialog = await grid(page);
  expect(dialog).toContain('Example Pack: Moth Hollow 1.1.0');
  expect(dialog).toContain('This mod contains code that runs with full access to this page.');
  expect(dialog).toMatch(/> *Cancel/);
  await installAndReload(page);

  // The dev delve (`?debug&delve=`) loads the installed mods too: straight into the Hollow, where its moths come.
  await boot(page, '&delve=example_pack:moth_hollow&seed=1&turbo=8');
  await waitForScreen(page, 'core:delve');
  // Looked at often, and walking on through the forks: at this speed a room's moths can come and fall between two
  // looks, and the next room has more.
  await expect
    .poll(
      async () => {
        const g = await grid(page);
        if (!MOTH.test(g) && (await screen(page)) === 'core:fork') await press(page, 'Enter');
        return g;
      },
      { timeout: 60_000, intervals: [50] },
    )
    .toMatch(MOTH);
  await boot(page, `&seed=${SEED}&turbo=8`);

  // Its post stands in the town; its dungeon is in the Portal, open from the start.
  await toHub(page);
  expect(await grid(page)).toContain('Lamplighter');
  await press(page, 'Enter');
  await waitForScreen(page, 'core:portal');
  expect(await grid(page)).toContain('Moth Hollow');
  await moveTo(page, 'Moth Hollow');
  await press(page, 'Enter');
  await waitForScreen(page, 'core:delve');
  expect(await grid(page)).toContain('Moth Hollow · Depth 1');
  // Its moths come at the hero; a floor later the hero is back with what dropped, the lamp among it. The watch starts
  // before the speed is set: at `turbo` the first room's moths can be gone by the time the speed key has been pressed.
  const mothSeen = await watchFrames(page, MOTH);
  await speedTo(page, '3×');
  await walkFloorAndReturn(page);
  expect(await mothSeen(), 'no moth was seen').toBe(true);
  expect(await grid(page)).toMatch(/Items: [1-9]\d* kept/);
  await leaveSummary(page);

  // The hero wears it.
  await press(page, 'b');
  await waitForScreen(page, 'core:bag');
  for (let i = 0; i < WORN_SLOTS; i++) await press(page, 'ArrowDown');
  expect(await grid(page)).toContain('Hooded Lamp');
  await press(page, 'Enter');
  expect(await grid(page)).toMatch(/Off-hand +\* Hooded Lamp/);
  await press(page, 'Escape');
  await waitForScreen(page, 'core:hub');

  // Saved: after a reload it is still worn.
  await page.reload();
  await page.waitForFunction(() => (window.__openascii?.screen() ?? '') !== '');
  await toHub(page);
  expect(await lampWorn(page)).toBe(true);
  await press(page, 'Escape', 'Escape');
  await waitForScreen(page, 'core:main_menu');

  // Removed: the hero still loads, the lamp is set aside (the player is told once), the Hollow is gone.
  await openFromMenu(page, 'Mods', 'core:mods');
  await moveTo(page, 'Moth Hollow');
  await press(page, 'Delete', 'ArrowRight', 'Enter');
  await moveTo(page, 'Apply');
  await reloadBy(page, 'Enter');
  await toHub(page);
  expect(await grid(page)).not.toContain('Lamplighter');
  await expect.poll(() => notices(page)).toContain(PARKED);
  expect(await lampWorn(page)).toBe(false);
  await press(page, 'Escape');
  await waitForScreen(page, 'core:hub');
  await press(page, 'Enter');
  await waitForScreen(page, 'core:portal');
  expect(await grid(page)).not.toContain('Moth Hollow');
  await press(page, 'Escape');
  await waitForScreen(page, 'core:hub');
  expect((await notices(page)).filter((n) => n === PARKED)).toHaveLength(1);
  await press(page, 'Escape');
  await waitForScreen(page, 'core:main_menu');

  // Installed again: the lamp comes back to the off-hand it was worn in.
  await dropFile(page, 'example_pack-1.1.0.zip', zipOf('example-pack'));
  await installAndReload(page);
  await toHub(page);
  await expect.poll(() => notices(page)).toContain(RESTORED);
  expect(await lampWorn(page)).toBe(true);
});

test('the first mod, data only, gets the data-only verdict and needs no trust', async ({ page }) => {
  await boot(page);
  await press(page, 'Enter');
  await waitForScreen(page, 'core:main_menu');
  await dropFile(page, 'first_mod-1.0.0.zip', zipOf('first-mod'));
  await waitForScreen(page, 'core:mod_install');
  const dialog = await grid(page);
  expect(dialog).toContain('My First Mod: Cinder Hound 1.0.0');
  expect(dialog).toContain('Data only: this mod contains no code.');
  expect(dialog).not.toContain('full access');
  await installAndReload(page);
  await openFromMenu(page, 'Mods', 'core:mods');
  expect(await grid(page)).toMatch(/\[x\] My First Mod: Cinder Hound +1\.0\.0 +loaded +data/);
});
