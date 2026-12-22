/**
 * Driving the game from Playwright: it renders to a canvas, so state is read through the debug hook
 * (`window.__openascii`, present with `?debug`): the top screen and the grid as text.
 */

import { expect, type Page } from '@playwright/test';
import { strToU8 } from 'fflate';
import { json, manifest, zip } from '../tests/fixtures/mods/index';

/** The cursor glyph core's menus draw in front of the highlighted entry. */
const MARKER = '>';
/** Most presses it takes to walk once through any of core's menus. */
const MAX_STEPS = 12;

/**
 * Opens the game (`query` is added to `?debug`) and waits until a screen is shown. No choice screen goes on by itself
 * (`countdowns=0`), unless `query` says otherwise with its own `countdowns=`.
 */
export async function boot(page: Page, query = '', url = './'): Promise<void> {
  await page.goto(`${url}?debug${query}${query.includes('countdowns=') ? '' : '&countdowns=0'}`);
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

/**
 * Presses the delve's speed key until the HUD shows `want` (e.g. `3×`), one press at a time, each waiting for the speed
 * it gives. For a delve at the game's own pace only: the simulation stands still while a fork or an offer is up and a
 * press made then is dropped, and at `turbo` the hero is at the first fork before a slow runner has pressed anything.
 */
export async function speedTo(page: Page, want: string): Promise<void> {
  const speed = async (): Promise<string> => /Speed (\d+×)/.exec(await grid(page))?.[1] ?? '';
  for (let i = 0; i < 6 && (await speed()) !== want; i++) {
    const before = await speed();
    await press(page, 'Tab');
    await expect.poll(speed).not.toBe(before);
  }
  expect(await speed()).toBe(want);
}

/** Types text into the game's text channel (e.g. a character's name). */
export async function type(page: Page, text: string): Promise<void> {
  await page.keyboard.type(text);
  await frames(page);
}

export const screen = (page: Page): Promise<string> => page.evaluate(() => window.__openascii!.screen());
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

/** On Characters with the cursor on an empty card: names a new character, takes the first class and lands in its hub. */
export async function createCharacter(page: Page, name: string): Promise<void> {
  await press(page, 'Enter');
  await type(page, name);
  await press(page, 'Enter');
  await waitForScreen(page, 'core:class_select');
  await press(page, 'Enter');
  await waitForScreen(page, 'core:hub');
  await expect.poll(() => grid(page)).toContain(name);
}

/**
 * How many simulation events named `event` were sent since the game was created: a counter that only grows, so a test
 * polls it (`expect.poll`) instead of looking for a moment on screen.
 */
export const countOf = (page: Page, event: string): Promise<number> => page.evaluate((name) => window.__openascii!.eventCount!(name), event);

/** Taps (a touch, not a click: the page needs `hasTouch`) the centre of grid cell (`col`, `row`). */
export async function tapCell(page: Page, col: number, row: number): Promise<void> {
  const at = await page.evaluate(([c, r]) => window.__openascii!.cellCenter!(c!, r!), [col, row]);
  if (at === null) throw new Error(`cell ${col},${row} is not on the grid`);
  await page.touchscreen.tap(at.x, at.y);
}

/** Every notice the game sent lately, oldest first (the notice line shows them in turn). */
export const notices = (page: Page): Promise<string[]> => page.evaluate(() => window.__openascii!.notices());

/** In the install dialog: Install, then Reload now; resolves once the reloaded game shows a screen. */
export async function installAndReload(page: Page): Promise<void> {
  await waitForScreen(page, 'core:mod_install');
  await moveTo(page, 'Install', 'ArrowLeft');
  await press(page, 'Enter');
  await expect.poll(() => grid(page)).toContain('Reload now');
  await moveTo(page, 'Reload now', 'ArrowLeft');
  await reloadBy(page, 'Enter');
}

/** Presses `key`, which reloads the page; resolves once the reloaded game shows a screen. */
export async function reloadBy(page: Page, key: string): Promise<void> {
  // Not `press`: the page reloads under it.
  const reloaded = page.waitForEvent('load');
  await page.keyboard.press(key);
  await reloaded;
  await page.waitForFunction(() => (window.__openascii?.screen() ?? '') !== '');
}

/**
 * Watches every frame the page draws for `pattern`, inside the page: what is on screen for a single frame is still
 * caught, which a look from outside (a round trip per look) cannot promise at `turbo` speeds. Returns a function
 * that says whether it has been seen since. The watch ends with the page (a reload, a navigation).
 */
export async function watchFrames(page: Page, pattern: RegExp): Promise<() => Promise<boolean>> {
  await page.evaluate(
    ({ source, flags }) => {
      const re = new RegExp(source, flags);
      const w = window as unknown as { __seen?: boolean };
      w.__seen = false;
      const look = (): void => {
        if (re.test(window.__openascii!.text())) w.__seen = true;
        else requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    },
    { source: pattern.source, flags: pattern.flags },
  );
  return () => page.evaluate(() => (window as unknown as { __seen?: boolean }).__seen === true);
}

/** How often a walked floor is looked at, ms. */
const LOOK_MS = 50;

/** Most choices a floor asks for before its stairs: a fork per room, and an offer per room's feature. */
const MAX_FORKS = 16;
/** A fork's title (not the stairs' nor a feature's), in each language. */
const FORK_TITLE = /The passage forks|Проход разветвляется/;
/** The choice screen's cursor on its first option. */
const ON_FIRST = /> 1 /;

/**
 * In a delve: takes the first door at every fork (and what a room's feature offers first) down to the stairs, then
 * returns to the hub; resolves on the summary. `seen` is called with the grid as the delve goes (to look for what a test expects on the way).
 */
export async function walkFloorAndReturn(page: Page, seen: (grid: string) => void = () => {}): Promise<void> {
  for (let forks = 0; ; forks++) {
    expect(forks, 'the stairs were never reached').toBeLessThan(MAX_FORKS);
    await expect
      .poll(
        async () => {
          seen(await grid(page));
          return screen(page);
        },
        // Looked at often: `seen` is how a test catches what is on screen only while a fight lasts.
        { timeout: 30_000, intervals: [LOOK_MS] },
      )
      .toBe('core:fork');
    const choice = await grid(page);
    if (choice.includes('Descend')) break;
    // A fork's cursor starts on the best door: it is moved to the first. What a room's feature offers (a shrine's
    // blessings, a chest's Open or Pass by) is taken where the cursor starts.
    if (FORK_TITLE.test(choice)) {
      for (let i = 0; i < MAX_STEPS && !ON_FIRST.test(await grid(page)); i++) await press(page, 'ArrowLeft');
    }
    const shown = await grid(page);
    await press(page, 'Enter');
    // The choice is taken once the delve is back on top or the screen shows something else: at `turbo` speeds a slow
    // machine can run a whole empty room between two looks, and after a room's offer the same room's fork can be up
    // (the same room number, a choice again) before the next look.
    await expect.poll(async () => (await screen(page)) === 'core:delve' || (await grid(page)) !== shown, { message: 'the choice was not taken' }).toBe(true);
  }
  await press(page, 'ArrowRight');
  expect(await grid(page)).toMatch(/> Return to hub/);
  await press(page, 'Enter');
  await waitForScreen(page, 'core:summary');
}

/** On the delve summary: Enter (once its guard time is over) returns to the town. */
export async function leaveSummary(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      await press(page, 'Enter');
      return screen(page);
    })
    .toBe('core:hub');
}

/** Drops a file on the page the way a player drags one from the desktop. */
export async function dropFile(page: Page, name: string, bytes: Uint8Array): Promise<void> {
  await page.evaluate(
    ({ name, data }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(data)], name, { type: 'application/zip' }));
      document.body.dispatchEvent(
        new DragEvent('drop', {
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    { name, data: Array.from(bytes) },
  );
}

/** A mod whose script adds a main-menu entry opening its own screen, to see that the script ran. */
export const scriptMod = (): Uint8Array =>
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

/** From the main menu at `url`: drops the script mod, trusts and installs it, and opens its screen after the reload. */
export async function installScriptMod(page: Page, url?: string): Promise<void> {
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
