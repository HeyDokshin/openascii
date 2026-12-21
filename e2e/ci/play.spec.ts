/**
 * The slow half of `e2e/play.spec.ts` (run on GitHub, `npm run e2e:ci`): a whole floor walked with a sworn companion,
 * and a whole floor of a later dungeon, each down to its stairs and back to the summary. What blinks by at `turbo`
 * speeds is caught by `watchFrames` (every frame, in the page) or a counter that only grows (`countOf`).
 */

import { expect, test } from '@playwright/test';
import { boot, countOf, grid, waitForScreen, walkFloorAndReturn, watchFrames } from '../game';

/**
 * Fixed seeds: the walk takes whatever door the cursor starts on (an elite's or a cursed one too), and a hero who falls
 * never reaches the stairs. On these floors both heroes do (each run three times in a row).
 */
const COMPANION_SEED = 1;
const THORNWOOD_SEED = 1;

test('a hero sworn to the lantern-archer: it joins once, its line is on the HUD, and the floor is walked to the summary', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page, `&delve=core:crypt&depth=1&companion=core:lantern_archer&seed=${COMPANION_SEED}&turbo=4`);
  await waitForScreen(page, 'core:delve');
  // The HUD's companion line: its name cut to its cells ("Sworn Lantern…"), then its life bar.
  const line = await watchFrames(page, /Sworn Lantern/);
  await expect.poll(() => countOf(page, 'core:companion_joined')).toBe(1);
  await expect.poll(line, { message: 'the companion\'s HUD line' }).toBe(true);
  await walkFloorAndReturn(page);
  expect(await grid(page)).toContain('Back from the Ashen Crypt');
  // It joined once for the whole delve (a fall brings it back with `core:companion_returned`, never a second join).
  expect(await countOf(page, 'core:companion_joined')).toBe(1);
  expect(await countOf(page, 'core:delve_end')).toBe(1);
});

test('Thornwood Barrow: its name is on the HUD, its foes fall, and its first floor is walked to the summary', async ({ page }) => {
  test.setTimeout(180_000);
  await boot(page, `&delve=core:thornwood_barrow&depth=1&level=12&seed=${THORNWOOD_SEED}&turbo=4`);
  await waitForScreen(page, 'core:delve');
  const named = await watchFrames(page, /Thornwood Barrow/);
  await expect.poll(named, { message: 'the dungeon\'s name on the HUD' }).toBe(true);
  await walkFloorAndReturn(page);
  expect(await grid(page)).toContain('Thornwood Barrow');
  expect(await countOf(page, 'core:killed')).toBeGreaterThan(0);
  expect(await countOf(page, 'core:delve_end')).toBe(1);
});
