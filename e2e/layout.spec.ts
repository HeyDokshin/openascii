/**
 * The grid fitted to the window: centred at the largest scale the rule allows, re-fitted on resize, and a portrait
 * window shows the notice over the canvas and pauses a delve, which stays paused after turning back.
 */

import { expect, test, type Page } from '@playwright/test';
import { boot, screen, waitForScreen } from './game';

const layout = (page: Page) => page.evaluate(() => window.__openascii!.layout!());
const notice = (page: Page) =>
  page.evaluate(() => {
    const n = document.getElementById('portrait-notice');
    return n !== null && getComputedStyle(n).display !== 'none' ? (n.textContent ?? '') : '';
  });

test('the grid fills the window at the fit scale, centred, and follows a resize', async ({ page }) => {
  await boot(page);
  const at1280 = await layout(page);
  const gridW = 80 * at1280.cellW;
  const gridH = 30 * at1280.cellH;
  // A side touches the window; the other is centred.
  expect(Math.min(at1280.viewW / (gridW * at1280.fit.scale), at1280.viewH / (gridH * at1280.fit.scale))).toBeCloseTo(1, 5);
  expect(at1280.fit.offX).toBe(Math.floor((at1280.viewW - gridW * at1280.fit.scale) / 2));
  await page.setViewportSize({ width: 1000, height: 700 });
  // The view is in device pixels: a browser with a pixel ratio of 2 reports twice the window's width.
  await expect.poll(async () => (await layout(page)).viewW).toBe(1000 * at1280.dpr);
  expect((await layout(page)).fit.scale).toBe(1);
});

test('a portrait window shows the notice and pauses the delve; turning back hides it and the delve stays paused', async ({ page }) => {
  await boot(page, '&delve=core:crypt&depth=1');
  await waitForScreen(page, 'core:delve');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => notice(page)).toBe('Turn your device to play');
  await waitForScreen(page, 'core:pause');
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect.poll(() => notice(page)).toBe('');
  expect(await screen(page)).toBe('core:pause');
});
