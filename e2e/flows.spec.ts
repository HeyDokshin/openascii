/**
 * Player flows across reloads and files: a character exported and imported into another slot, and the
 * language switched to Russian, kept over a reload, with the menus' text fitting their boxes.
 */

import { expect, test, type FileChooser, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { DEFAULT_BINDINGS } from '../src/engine/input';
import { keyLabel } from '../src/mods/core/screens/keys';
import { boot, createCharacter, dropFile, grid, moveTo, openFromMenu, press, waitForScreen } from './game';

/** Core's Russian strings as shown with the default keys (`{k_<action>}` is the label of that action's keys). */
const RU = Object.fromEntries(
  Object.entries(JSON.parse(readFileSync(new URL('../src/mods/core/lang/ru.json', import.meta.url), 'utf8')) as Record<string, string>).map(([k, v]) => [
    k,
    v.replace(/\{k_(\w+)\}/g, (_, action: string) => keyLabel(DEFAULT_BINDINGS[action] ?? [])),
  ]),
);

/** Box frame glyphs a line of text would overwrite if it ran past its box. */
const FRAME = new Set(['│', '┌', '┐', '└', '┘']);

/** Cells holding a frame glyph, as `x,y`. */
const framePositions = (text: string): string[] =>
  text.split('\n').flatMap((line, y) => [...line].flatMap((ch, x) => (FRAME.has(ch) ? [`${x},${y}`] : [])));

/** Whether `s` is shown whole: on one line, or (wrapped) every word of it somewhere. */
const shownWhole = (text: string, s: string): boolean => text.includes(s) || s.split(/\s+/).every((w) => text.includes(w));

/** The screen in English and then in Russian, for the same state. */
interface Views {
  en: string;
  ru: string;
}

/** Every key's Russian text is shown whole, and no box frame moved or was overwritten. */
function expectFits(views: Views, keys: string[]): void {
  for (const key of keys) {
    const s = RU[key];
    expect(s, key).toBeDefined();
    expect(shownWhole(views.ru, s!), `${key} "${s}" is not shown whole:\n${views.ru}`).toBe(true);
  }
  expect(framePositions(views.ru), `a box frame changed:\n${views.ru}`).toEqual(framePositions(views.en));
}

/** Main menu → Settings → Display → Language one step right (English → Russian); stays on the Display rows. */
async function switchLanguage(page: Page): Promise<void> {
  await openFromMenu(page, 'Settings', 'core:settings');
  await moveTo(page, 'Display');
  await press(page, 'Enter');
  await moveTo(page, 'Language');
  await press(page, 'ArrowRight');
  await expect.poll(() => grid(page)).toContain('Русский');
}

test('a character exported to a file imports into another slot', async ({ page }) => {
  // Listened for before any key press: Playwright turns file-chooser interception on asynchronously when the
  // first listener is added, and a picker the page opens before that is never reported (the test then hung).
  const chooser = new Promise<FileChooser>((resolve) => page.once('filechooser', resolve));
  await boot(page);
  await openFromMenu(page, 'Characters', 'core:characters');
  await createCharacter(page, 'Rook');
  await press(page, 'Escape');
  await openFromMenu(page, 'Characters', 'core:characters');

  const download = page.waitForEvent('download');
  await press(page, 'e');
  const file = await download;
  expect(file.suggestedFilename()).toBe('openascii-rook.json');
  const path = test.info().outputPath('openascii-rook.json');
  await file.saveAs(path);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toBeTruthy();

  await press(page, 'ArrowRight');
  await press(page, 'i');
  await (await chooser).setFiles(path);
  await expect.poll(() => page.evaluate(() => window.__openascii!.noticeLine())).toBe('Imported Rook.');
  // Both top cards now hold Rook: the original (active) and the import.
  const top = (await grid(page)).split('\n')[4]!;
  expect(top.match(/Rook/g)).toHaveLength(2);
});

test('Russian is kept over a reload and the menus fit it', async ({ page }) => {
  // Many screens, each pressed and read through frames: over 20 s on GitHub's Chromium, which draws in software.
  test.setTimeout(90_000);
  await boot(page);
  await press(page, 'Enter');
  await waitForScreen(page, 'core:main_menu');
  const enMenu = await grid(page);
  await openFromMenu(page, 'Characters', 'core:characters');
  const enChars = await grid(page);
  await press(page, 'Escape');
  await waitForScreen(page, 'core:main_menu');
  await openFromMenu(page, 'Settings', 'core:settings');
  await moveTo(page, 'Display');
  await press(page, 'Enter');
  const enDisplay = await grid(page);
  await press(page, 'Escape', 'Escape');
  await waitForScreen(page, 'core:main_menu');

  await switchLanguage(page);
  const ruDisplay = await grid(page);
  expectFits({ en: enDisplay, ru: ruDisplay }, [
    'settings.title',
    'settings.controls',
    'settings.display',
    'settings.backend',
    'settings.reduced_motion',
    'settings.language',
    'settings.reset',
    'settings.display_note',
    'settings.hint_rows',
  ]);

  // Saved on change; the reloaded game starts in Russian.
  await page.reload();
  await page.waitForFunction(() => (window.__openascii?.screen() ?? '') !== '');
  await waitForScreen(page, 'core:title');
  // The prompt blinks: it is looked for until it is in its shown half.
  await expect.poll(() => grid(page)).toContain(RU['title.press']!);
  await press(page, 'Enter');
  await waitForScreen(page, 'core:main_menu');
  expectFits({ en: enMenu, ru: await grid(page) }, [
    'menu.play',
    'menu.characters',
    'menu.mods',
    'menu.settings',
    'menu.credits',
    'menu.panel',
    'menu.none',
    'menu.none_hint',
    'menu.hint',
  ]);
  await openFromMenu(page, RU['menu.characters']!, 'core:characters');
  expectFits({ en: enChars, ru: await grid(page) }, ['chars.title', 'chars.empty', 'chars.empty_hint', 'chars.hint']);
});

test('a .sprite file dropped on the game opens in the Bestiary as a preview, installing nothing', async ({ page }) => {
  await boot(page);
  await press(page, 'Enter');
  await waitForScreen(page, 'core:main_menu');
  const moth = readFileSync(new URL('../examples/mods/example-pack/sprites/lantern_moth.sprite', import.meta.url));
  await dropFile(page, 'lantern_moth.sprite', new Uint8Array(moth));
  await waitForScreen(page, 'core:bestiary');
  const preview = await grid(page);
  // The note, wrapped in the list's column.
  expect(preview).toContain('Preview only: nothing');
  expect(preview).toContain('is installed or kept.');
  expect(preview).toContain('lantern_moth.sprite');
  expect(preview).toMatch(/\\oo\/|-=oo=-/);
  // Nothing was installed: the Mods screen lists core alone.
  await press(page, 'Escape');
  await waitForScreen(page, 'core:main_menu');
  await openFromMenu(page, 'Mods', 'core:mods');
  expect(await grid(page)).not.toContain('Moth');
});
