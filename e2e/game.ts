/**
 * Driving the game from Playwright: it renders to a canvas, so state is read through the debug hook
 * (`window.__openascii`, present with `?debug`): the top screen, ticks, and the grid as text.
 */

import { expect, type Page } from '@playwright/test';

/** The cursor glyph core's menus draw in front of the highlighted entry. */
const MARKER = '>';
/** Most presses it takes to walk once through any of core's menus. */
const MAX_STEPS = 12;

/** Opens the game (`query` is added to `?debug`) and waits until a screen is shown. */
export async function boot(page: Page, query = '', url = './'): Promise<void> {
  await page.goto(`${url}?debug${query}`);
  await page.waitForFunction(() => (window.__openascii?.screen() ?? '') !== '');
}

/** Resolves after two animation frames: one frame update has seen everything sent before. */
export const frames = (page: Page): Promise<void> =>
  page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

/** Presses each key and lets a frame see it before the next. */
export async function press(page: Page, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    await page.keyboard.press(key);
    await frames(page);
  }
}

/** Types text into the game's text channel (e.g. a character's name). */
export async function type(page: Page, text: string): Promise<void> {
  await page.keyboard.type(text);
  await frames(page);
}

export const screen = (page: Page): Promise<string> => page.evaluate(() => window.__openascii!.screen());
export const ticks = (page: Page): Promise<number> => page.evaluate(() => window.__openascii!.tick());
export const backend = (page: Page): Promise<string | null> => page.evaluate(() => window.__openascii!.backend);
/** The grid as drawn on the last frame, one line per row. */
export const grid = async (page: Page): Promise<string> => {
  await frames(page);
  return page.evaluate(() => window.__openascii!.text());
};

export async function waitForScreen(page: Page, id: string): Promise<void> {
  await expect.poll(() => screen(page), { message: `screen ${id}` }).toBe(id);
}

/** Presses `key` until the line with the menu cursor contains `label`. */
export async function moveTo(page: Page, label: string, key = 'ArrowDown'): Promise<void> {
  for (let i = 0; i < MAX_STEPS; i++) {
    const cursor = (await grid(page)).split('\n').find((l) => l.includes(`${MARKER}`) && l.includes(label));
    if (cursor !== undefined && cursor.indexOf(MARKER) < cursor.indexOf(label)) return;
    await press(page, key);
  }
  throw new Error(`no menu cursor reached "${label}":\n${await grid(page)}`);
}

/** From the title: the main menu, then the entry `label` opened. */
export async function openFromMenu(page: Page, label: string, id: string): Promise<void> {
  if ((await screen(page)) === 'core:title') await press(page, 'Enter');
  await waitForScreen(page, 'core:main_menu');
  await moveTo(page, label);
  await press(page, 'Enter');
  await waitForScreen(page, id);
}

/** On Characters with the cursor on an empty card: names a new character and takes the first class. */
export async function createCharacter(page: Page, name: string): Promise<void> {
  await press(page, 'Enter');
  await type(page, name);
  await press(page, 'Enter');
  await waitForScreen(page, 'core:class_select');
  await press(page, 'Enter');
  await waitForScreen(page, 'core:characters');
  await expect.poll(() => grid(page)).toContain(name);
}

/** Drops a file on the page the way a player drags one from the desktop. */
export async function dropFile(page: Page, name: string, bytes: Uint8Array): Promise<void> {
  await page.evaluate(
    ({ name, data }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(data)], name, { type: 'application/zip' }));
      document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    },
    { name, data: Array.from(bytes) },
  );
}
