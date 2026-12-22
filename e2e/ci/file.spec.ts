/**
 * The built single file opened from disk (`file://`), as a player double-clicks it: it boots with nothing but the
 * page read from disk, a character can be made, and a dropped script mod is stored and imported after the reload.
 * Run on GitHub (`npm run e2e:ci`).
 */

import { expect, test } from '@playwright/test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { backend, boot, createCharacter, installScriptMod, moveTo, press, screen, waitForScreen } from '../game';

const BACKENDS = ['webgpu', 'webgl2'];
const builtFile = (): string => pathToFileURL(fileURLToPath(new URL('../../dist/index.html', import.meta.url))).href;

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
  // Only the page itself is read from disk (whatever `boot` puts in its query): everything else is inside it.
  expect(new Set(files.map((f) => f.split('?')[0]))).toEqual(new Set([file]));
});

test('from file://, a dropped script mod is stored and its script imported after the reload', async ({ page, browserName }) => {
  // Storage and Blob-URL imports on a file:// page are checked in Chromium; the desktop app serves the build
  // from its own scheme, and WebKit's file:// storage is not something players rely on.
  test.skip(browserName !== 'chromium', 'file:// storage is only checked in Chromium');
  await installScriptMod(page, builtFile());
});
