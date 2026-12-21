/**
 * Playing as a player does, kept fast: skills that use themselves until `auto` (T) turns them off and on again, the game
 * by touch on a landscape phone (a tap on a menu row, the delve's strip), and a portrait phone (the notice, the delve
 * paused). Each check reads a counter that only grows (`countOf`) or polls (`expect.poll`), never one look at something
 * brief. A whole floor with a companion, and a floor of a new dungeon, are in `e2e/ci/play.spec.ts`.
 */

import { expect, test, type Page } from '@playwright/test';
import { boot, countOf, grid, press, screen, tapCell, waitForScreen } from './game';

/** Simulation ticks per second (`TICK_HZ`). */
const TICK_HZ = 60;
/** Longer than any core skill's wind-up (the longest is 0.6 s): a cast begun before auto went off has landed by then. */
const SETTLE_TICKS = TICK_HZ;
/** Blows struck (by anyone) with auto off, during which no skill may land. */
const HITS_WITHOUT_AUTO = 20;
/** Tries to press a delve key while the delve is walked (a press at a fork, or the tick a fork opens, does nothing). */
const KEY_TRIES = 10;
/** The auto-use delve's seed: the hexwright lives through its blows with auto off on this floor (an unseeded run may not). */
const AUTO_SEED = 1;

/** Keeps the delve going: at a fork (or the stairs) Enter takes the first door (or goes down). */
async function playOn(page: Page): Promise<void> {
  if ((await screen(page)) === 'core:fork') await press(page, 'Enter');
}

/** Presses `key` while the delve is walked until `event` has been sent `want` times in all; never presses again once it has. */
async function pressUntil(page: Page, key: string, event: string, want: number): Promise<void> {
  // A press that seemed dropped may still land (a slow runner): the count is read before every press.
  for (let i = 0; i < KEY_TRIES && (await countOf(page, event)) < want; i++) {
    // At a fork, or as one opens: take its door and wait for the delve to be on top again.
    await expect
      .poll(async () => {
        await playOn(page);
        return screen(page);
      })
      .toBe('core:delve');
    await press(page, key);
    try {
      await expect.poll(() => countOf(page, event), { timeout: 2_000 }).toBeGreaterThanOrEqual(want);
    } catch {
      // The press came as a fork opened, and was dropped: try again.
    }
  }
  expect(await countOf(page, event)).toBe(want);
}

const ticks = (page: Page): Promise<number> => page.evaluate(() => window.__openascii!.tick());

test('auto-use: a new hero\'s skills cast themselves; T turns them off (blows go on, no skill lands) and on again', async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page, `&delve=core:crypt&depth=1&class=core:hexwright&seed=${AUTO_SEED}&turbo=4`);
  await waitForScreen(page, 'core:delve');
  // No key pressed: the skills cast themselves.
  await expect
    .poll(
      async () => {
        await playOn(page);
        return countOf(page, 'core:skill_cast');
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  await pressUntil(page, 'KeyT', 'core:auto_toggled', 1);
  // A cast already winding up when auto went off still lands: let it.
  const from = await ticks(page);
  await expect
    .poll(async () => {
      await playOn(page);
      return (await ticks(page)) - from;
    })
    .toBeGreaterThan(SETTLE_TICKS);
  const casts = await countOf(page, 'core:skill_cast');
  const hits = await countOf(page, 'core:hit');
  await expect
    .poll(
      async () => {
        await playOn(page);
        return (await countOf(page, 'core:hit')) - hits;
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThanOrEqual(HITS_WITHOUT_AUTO);
  expect(await countOf(page, 'core:skill_cast')).toBe(casts);
  expect(await screen(page)).not.toBe('core:summary');
  // On again: they cast themselves again.
  await pressUntil(page, 'KeyT', 'core:auto_toggled', 2);
  await expect
    .poll(
      async () => {
        await playOn(page);
        return countOf(page, 'core:skill_cast');
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(casts);
});

test.describe('by touch', () => {
  test.use({ hasTouch: true, viewport: { width: 844, height: 390 } });

  test.beforeEach(async ({ page }) => {
    // Watched from the first script, before the game boots.
    await page.addInitScript(() => {
      const seen: string[] = [];
      (window as unknown as { __csp: string[] }).__csp = seen;
      document.addEventListener('securitypolicyviolation', (e) => seen.push(`${e.violatedDirective} ${e.blockedURI}`));
    });
  });

  /** Every content security policy violation on the page since it loaded. */
  const violations = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);

  test('a landscape phone: a tap on the menu\'s Play row opens Play; in a delve a tap shows the strip and its pause button pauses', async ({ page }) => {
    await boot(page);
    await waitForScreen(page, 'core:title');
    await tapCell(page, 40, 15);
    await waitForScreen(page, 'core:main_menu');
    const lines = (await grid(page)).split('\n');
    const row = lines.findIndex((l) => /\bPlay\b/.test(l));
    expect(row, lines.join('\n')).toBeGreaterThanOrEqual(0);
    await tapCell(page, [...lines[row]!.slice(0, lines[row]!.indexOf('Play'))].length + 1, row);
    await waitForScreen(page, 'core:characters');
    expect(await violations(page)).toEqual([]);

    await boot(page, '&delve=core:crypt&depth=1');
    await waitForScreen(page, 'core:delve');
    await tapCell(page, 40, 10);
    const strip = page.locator('#touch-strip');
    await expect(strip).toBeVisible();
    await strip.locator('button[data-action="pause"]').tap();
    await waitForScreen(page, 'core:pause');
    expect(await violations(page)).toEqual([]);
  });

  test('a portrait phone: the notice asks to turn it, and the delve is paused', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await boot(page, '&delve=core:crypt&depth=1');
    await expect(page.locator('#portrait-notice')).toBeVisible();
    await waitForScreen(page, 'core:pause');
    expect(await violations(page)).toEqual([]);
  });
});
