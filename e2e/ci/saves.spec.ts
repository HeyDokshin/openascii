/**
 * Saves of an earlier release still load in the built game: an account the lane runner wrote (its first save
 * version) is put in the browser's storage, and the game opens it as its migration says (`AccountSaveDef`): each
 * character keeps its name, becomes a level-1 Warden, and its coins become gold up to the cap. Run on GitHub
 * (`npm run e2e:ci`).
 */

import { expect, test } from '@playwright/test';
import { runnerAccountV1 } from '../../tests/fixtures/saves';
import { boot, grid, notices, openFromMenu, press, waitForScreen } from '../game';

test('an account written by the lane runner loads: its characters are heroes now, its coins gold', async ({ page }) => {
  await boot(page);
  // The game's storage, written as that release wrote it, then the game started again on it.
  await page.evaluate(async (account) => {
    const open = indexedDB.open('openascii', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put({ v: 1, data: account }, 'account');
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, runnerAccountV1());
  await page.reload();
  await page.waitForFunction(() => (window.__openascii?.screen() ?? '') !== '');
  // Its language setting is kept (Russian); its missing mod is named.
  await waitForScreen(page, 'core:title');
  expect(await notices(page)).toContainEqual(expect.stringContaining('Не загружены: x'));
  await press(page, 'Enter');
  await waitForScreen(page, 'core:main_menu');
  await openFromMenu(page, 'Персонажи', 'core:characters');
  const chars = await grid(page);
  expect(chars).toContain('Ada');
  expect(chars).toContain('Bo');
  await press(page, 'Escape');
  await waitForScreen(page, 'core:main_menu');
  // Play opens the active character (Bo): a level-1 Warden whose 2400 coins became the capped 500 gold.
  await openFromMenu(page, 'Играть', 'core:hub');
  const hub = await grid(page);
  expect(hub).toContain('Bo, Страж, уровень 1');
  expect(hub).toContain('Золото 500');
});
