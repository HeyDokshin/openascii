/**
 * Smoke tests of the production build, kept fast: boot to the menu, a new character in its hub, a delve through the
 * hub's Portal (with `?turbo`) down to the stairs and back to its summary with the gold kept over a reload, and mods
 * installed by dropping a zip on the page (data only, and with a script imported after the reload). The slower checks
 * (the build opened from `file://`, a longer delve, older saves, the build's size) are in `e2e/ci/`.
 */

import { expect, test } from '@playwright/test';
import { FIXTURES } from '../tests/fixtures/mods/index';
import { backend, boot, countOf, createCharacter, dropFile, grid, installAndReload, installScriptMod, leaveSummary, moveTo, openFromMenu, press, screen, speedTo, waitForScreen, walkFloorAndReturn } from './game';

const BACKENDS = ['webgpu', 'webgl2'];

test('boots to the title, then the main menu', async ({ page }) => {
  await boot(page);
  expect(await screen(page)).toBe('core:title');
  expect(BACKENDS).toContain(await backend(page));
  await press(page, 'Enter');
  await waitForScreen(page, 'core:main_menu');
  const text = await grid(page);
  for (const entry of ['Play', 'Characters', 'Mods', 'Settings', 'Credits']) expect(text).toContain(entry);
});

test("the build's content security policy lets the game run and refuses connections out", async ({ page }) => {
  const refused: string[] = [];
  page.on('console', (m) => {
    if (m.text().includes('Content Security Policy') || m.text().includes('Content-Security-Policy')) refused.push(m.text());
  });
  await boot(page);
  await press(page, 'Enter');
  await waitForScreen(page, 'core:main_menu');
  // The game itself trips nothing: its script, its font and its styles are all allowed.
  expect(refused).toEqual([]);
  // A request out is refused before it leaves the page, as a mod's script would find.
  const outcome = await page.evaluate(() =>
    fetch('https://example.invalid/')
      .then(() => 'sent')
      .catch(() => 'refused'),
  );
  expect(outcome).toBe('refused');
  expect(refused.length).toBeGreaterThan(0);
});

test('a new character lands in its hub, and Play returns to it', async ({ page }) => {
  await boot(page);
  await openFromMenu(page, 'Play', 'core:characters');
  await createCharacter(page, 'Rook');
  const hub = await grid(page);
  expect(hub).toContain('Rook the Warden, level 1');
  expect(hub).toContain('Gold 0');
  // The town's posts, the cursor at the Portal.
  for (const post of ['Stash', 'Smith', 'Alchemist', 'Campfire', 'Mentor', 'Portal']) expect(hub).toContain(post);
  expect(hub).toContain('Choose a dungeon and a depth');
  await press(page, 'Escape');
  await waitForScreen(page, 'core:main_menu');
  await moveTo(page, 'Play');
  await press(page, 'Enter');
  await waitForScreen(page, 'core:hub');
  expect(BACKENDS).toContain(await backend(page));
});

/** The life the HUD shows: `Life ███░  102/120` → [102, 120]. */
const life = (g: string): [number, number] | null => {
  const m = /Life\s+\S+\s+(\d+)\/(\d+)/.exec(g);
  return m === null ? null : [Number(m[1]), Number(m[2])];
};

test('countdowns=0 keeps a choice waiting for a key', async ({ page }) => {
  await boot(page, '&delve=core:crypt&depth=1&seed=6&turbo=8&countdowns=0');
  await waitForScreen(page, 'core:fork');
  expect(await grid(page)).not.toContain('Going on in');
  // Longer than the countdown the settings give.
  await page.waitForTimeout(4000);
  expect(await screen(page)).toBe('core:fork');
});

test('the speed key steps the delve through 1×, 2× and 3×', async ({ page }) => {
  // At the game's own pace (no `turbo`): the first room is still being walked when the key is pressed.
  await boot(page, '&delve=core:crypt&depth=1&seed=1');
  await waitForScreen(page, 'core:delve');
  expect(await grid(page)).toContain('Speed 1×');
  await speedTo(page, '2×');
  await speedTo(page, '3×');
});

test('from the hub the hero walks a crypt floor, fighting, taking doors at forks, to the stairs; back in the hub its gold is kept over a reload', async ({ page }) => {
  test.setTimeout(90_000);
  // A fixed simulation seed: the floor and its fights are the same every run (a new hero can fall on an unlucky one).
  // `turbo` runs the simulation's time eight times over each frame: the same delve, sooner.
  await boot(page, '&seed=1&turbo=8');
  await openFromMenu(page, 'Play', 'core:characters');
  await createCharacter(page, 'Rook');
  // The town starts at the Portal: Enter opens it, Enter again goes down to depth 1 of the Ashen Crypt.
  expect(await grid(page)).toContain('Choose a dungeon and a depth');
  await press(page, 'Enter');
  await waitForScreen(page, 'core:portal');
  expect(await grid(page)).toContain('Ashen Crypt');
  await press(page, 'Enter');
  await waitForScreen(page, 'core:delve');
  const walking = await grid(page);
  expect(walking).toContain('Ashen Crypt · Depth 1 · Room 1 of');
  expect(walking).toContain('Speed 1×');
  // The class's skills are slotted on keys 1–3, and the potion has its charges; a new hero has not bought auto-use
  // yet, so none is marked (•) as using itself.
  expect(walking).toContain('1 ~> Gate Sweep');
  expect(walking).toContain('3 \\v Barrow Slam');
  expect(walking).toContain('Q Potion ×2');
  // The fight is seen: the hero is hurt on the way.
  let hurt = false;
  await walkFloorAndReturn(page, (g) => {
    const l = life(g);
    hurt ||= l !== null && l[0] < l[1];
  });
  expect(hurt, 'the hero was never hurt').toBe(true);
  const summary = await grid(page);
  expect(summary).toContain('Back from the Ashen Crypt');
  expect(Number(/Foes slain (\d+)/.exec(summary)?.[1] ?? 0)).toBeGreaterThan(0);
  // One end for one delve, and as many foes slain as the summary says.
  expect(await countOf(page, 'core:delve_end')).toBe(1);
  expect(await countOf(page, 'core:killed')).toBe(Number(/Foes slain (\d+)/.exec(summary)?.[1]));
  await leaveSummary(page);
  // The first floor's kills are worth about a level (see PROGRESSION_DEFAULTS).
  const hub = await grid(page);
  expect(hub).toContain('Rook the Warden, level 2');
  const gold = /Gold (\d+)/.exec(hub)?.[1];
  expect(Number(gold)).toBeGreaterThan(0);
  // Saved: a reload finds the same hero with the same gold.
  await page.reload();
  await page.waitForFunction(() => (window.__openascii?.screen() ?? '') !== '');
  await press(page, 'Enter');
  await openFromMenu(page, 'Play', 'core:hub');
  expect(await grid(page)).toContain(`Gold ${gold}`);
  expect(await grid(page)).toContain('Rook the Warden, level 2');
});

test('a data mod dropped on the page installs and is listed as enabled after the reload', async ({ page }) => {
  await boot(page);
  await press(page, 'Enter');
  await waitForScreen(page, 'core:main_menu');
  await dropFile(page, 'valid-data.zip', FIXTURES['valid-data']());
  await waitForScreen(page, 'core:mod_install');
  expect(await grid(page)).toContain('Mod valid_data 1.2.0');
  await installAndReload(page);
  await openFromMenu(page, 'Mods', 'core:mods');
  const line = (await grid(page)).split('\n').find((l) => l.includes('Mod valid_data'));
  expect(line, await grid(page)).toBeDefined();
  // Enabled ([x]), loaded this session, data only.
  expect(line).toMatch(/\[x\] Mod valid_data +1\.2\.0 +loaded +data/);
});

test('a script mod dropped on the page asks for trust, and its script runs after the reload', async ({ page }) => {
  await installScriptMod(page);
});
