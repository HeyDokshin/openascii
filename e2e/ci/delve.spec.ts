/**
 * A longer scripted delve than the smoke test's: three floors of the Ashen Crypt with the player's keys in play
 * (skills 1–3 pressed as the hero walks), descending twice and returning; the depths reached open as starting depths,
 * and the hero's levels are kept over a reload. Run on GitHub (`npm run e2e:ci`).
 */

import { expect, test } from '@playwright/test';
import { boot, createCharacter, frames, grid, leaveSummary, openFromMenu, press, screen, waitForScreen } from '../game';

/** A seed whose new Warden lives through three floors (with seed 1 it falls on the third). */
const SEED = 2;
const FLOORS = 3;
/** Most forks the three floors have between them. */
const MAX_FORKS = 40;

test('three floors with skills pressed, then home: deeper starting depths open and the levels are kept', async ({ page }) => {
  test.setTimeout(240_000);
  await boot(page, `&seed=${SEED}&turbo=8`);
  await openFromMenu(page, 'Play', 'core:characters');
  await createCharacter(page, 'Rook');
  await press(page, 'Enter');
  await waitForScreen(page, 'core:portal');
  await press(page, 'Enter');
  await waitForScreen(page, 'core:delve');
  await press(page, 'Tab', 'Tab');
  let floor = 1;
  for (let forks = 0; ; forks++) {
    expect(forks, 'the third stairs were never reached').toBeLessThan(MAX_FORKS);
    await expect
      .poll(
        async () => {
          const s = await screen(page);
          // The player's part: skills on cooldown or short of mana are refused, never queued.
          if (s === 'core:delve') await page.keyboard.press('Digit1').then(() => page.keyboard.press('Digit2')).then(() => page.keyboard.press('Digit3'));
          return s;
        },
        { timeout: 60_000 },
      )
      .toBe('core:fork');
    await frames(page);
    const choice = await grid(page);
    if (choice.includes('Descend')) {
      if (floor === FLOORS) break;
      floor++;
    }
    await press(page, 'Enter');
  }
  await press(page, 'ArrowRight', 'Enter');
  await waitForScreen(page, 'core:summary');
  const summary = await grid(page);
  expect(summary).toContain('Back from the Ashen Crypt');
  expect(summary).toContain('Depth 1 → 3');
  expect(summary).toMatch(/Levels gained [1-9]/);
  await leaveSummary(page);
  const level = /Rook the Warden, level (\d+)/.exec(await grid(page))?.[1];
  expect(Number(level)).toBeGreaterThan(1);
  await press(page, 'Enter');
  await waitForScreen(page, 'core:portal');
  expect(await grid(page)).toMatch(/Ashen Crypt +Deepest reached: 3/);
  await page.reload();
  await page.waitForFunction(() => (window.__openascii?.screen() ?? '') !== '');
  await press(page, 'Enter');
  await openFromMenu(page, 'Play', 'core:hub');
  expect(await grid(page)).toContain(`Rook the Warden, level ${level}`);
});
