/**
 * Playing by touch: a tap on a menu row opens it, a swipe moves the cursor, a long press goes back; a strip of buttons
 * stands beside the grid on every screen (the menu's back, arrows and OK; in a delve its skills and the rest), in the
 * letterbox or, with none, under a canvas that makes room for it, and a button presses its action. Nothing the game does
 * while tapped breaks its content security policy.
 */

import { expect, test, type Page } from '@playwright/test';
import { boot, frames, grid, screen, waitForScreen } from './game';

test.use({ hasTouch: true, viewport: { width: 844, height: 390 } });

/** Every content security policy violation on the page since it loaded (watched from the first script). */
const violations = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __csp: string[] }).__csp = seen;
    document.addEventListener('securitypolicyviolation', (e) => seen.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
});

/** The page point (CSS px) at the centre of grid cell (`col`, `row`). */
async function cellPoint(page: Page, col: number, row: number): Promise<{ x: number; y: number }> {
  const at = await page.evaluate(([c, r]) => window.__openascii!.cellCenter!(c!, r!), [col, row]);
  if (at === null) throw new Error(`cell ${col},${row} is not on the grid`);
  return at;
}

/** Taps the grid cell in the middle of the first `label` on the screen (on row `row` when given). */
async function tapLabel(page: Page, label: string, row?: number): Promise<void> {
  const lines = (await grid(page)).split('\n');
  const y = row ?? lines.findIndex((l) => l.includes(label));
  const i = lines[y]?.indexOf(label) ?? -1;
  if (i < 0) throw new Error(`"${label}" is not on the screen:\n${lines.join('\n')}`);
  const x = [...lines[y]!.slice(0, i)].length + (label.length >> 1);
  const p = await cellPoint(page, x, y);
  await page.touchscreen.tap(p.x, p.y);
}

/** A touch pointer gesture on the canvas from one point to another, held `ms` (synthetic pointer events, as a finger gives them). */
async function gesture(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, ms: number): Promise<void> {
  const send = (type: string, at: { x: number; y: number }) =>
    page.evaluate(
      ([t, x, y]) => {
        const init = { pointerId: 7, pointerType: 'touch', clientX: x as number, clientY: y as number, bubbles: true, cancelable: true, isPrimary: true };
        document.getElementById('game')!.dispatchEvent(new PointerEvent(t as string, init));
      },
      [type, at.x, at.y] as const,
    );
  await send('pointerdown', from);
  // The finger stays down this long: part of the gesture, not a wait for the game.
  if (ms > 0) await page.waitForTimeout(ms);
  await send('pointerup', to);
}

const stripShown = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const s = document.getElementById('touch-strip');
    return s !== null && getComputedStyle(s).display !== 'none';
  });

test('the menus by touch: a tap opens the title, a tap on a row opens it, a swipe moves the cursor, a long press goes back', async ({ page }) => {
  await boot(page);
  await waitForScreen(page, 'core:title');
  const mid = await cellPoint(page, 40, 15);
  await page.touchscreen.tap(mid.x, mid.y);
  await waitForScreen(page, 'core:main_menu');
  await tapLabel(page, 'Bestiary');
  await waitForScreen(page, 'core:bestiary');
  await gesture(page, mid, mid, 600);
  await waitForScreen(page, 'core:main_menu');
  // Back on the menu the cursor is still on the Bestiary: a swipe up moves it to Mods, one down back again.
  const cursorOn = async (label: string) => (await grid(page)).split('\n').some((l) => l.includes(`> ${label}`));
  await expect.poll(() => cursorOn('Bestiary')).toBe(true);
  await gesture(page, mid, { x: mid.x, y: mid.y - 80 }, 0);
  await expect.poll(() => cursorOn('Mods')).toBe(true);
  await frames(page);
  await gesture(page, mid, { x: mid.x, y: mid.y + 80 }, 0);
  await expect.poll(() => cursorOn('Bestiary')).toBe(true);
  expect(await violations(page)).toEqual([]);
});

test('a delve on a landscape phone: the strip stands in the right letterbox; its buttons press their actions', async ({ page }) => {
  await boot(page, '&delve=core:crypt&depth=1');
  await waitForScreen(page, 'core:delve');
  // No touch yet: no strip.
  expect(await stripShown(page)).toBe(false);
  const mid = await cellPoint(page, 40, 10);
  await page.touchscreen.tap(mid.x, mid.y);
  await expect.poll(() => stripShown(page)).toBe(true);
  const strip = page.locator('#touch-strip');
  await expect(strip.locator('button')).toHaveCount(8);
  expect(await strip.locator('button').evaluateAll((bs) => bs.map((b) => (b as HTMLElement).dataset.action))).toEqual([
    'skill1',
    'skill2',
    'skill3',
    'potion',
    'speed',
    'bag',
    'pause',
    'auto',
  ]);
  // Beside the grid, never over it.
  const box = (await strip.boundingBox())!;
  const right = await cellPoint(page, 79, 0);
  expect(box.x).toBeGreaterThan(right.x);
  // With the strip beside the grid the hint row keeps its keys.
  expect((await grid(page)).split('\n')[27]).toContain('potion');
  await strip.locator('button[data-action="pause"]').tap();
  await waitForScreen(page, 'core:pause');
  // Over the delve the strip is the menu's: its Back resumes.
  await expect(strip.locator('button[data-action="back"]')).toBeVisible();
  await expect(strip.locator('button[data-action="skill1"]')).toHaveCount(0);
  await strip.locator('button[data-action="back"]').tap();
  await waitForScreen(page, 'core:delve');
  await expect(strip.locator('button')).toHaveCount(8);
  await strip.locator('button[data-action="bag"]').tap();
  await waitForScreen(page, 'core:bag');
  // The bag has its own: junk and drop beside the menu's.
  await expect(strip.locator('button[data-action="junk"]')).toBeVisible();
  await strip.locator('button[data-action="back"]').tap();
  await waitForScreen(page, 'core:delve');
  expect(await violations(page)).toEqual([]);
});

test('a window of the grid\'s shape: the canvas makes room under it for the strip, on the menus and in a delve', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await boot(page, '&delve=core:crypt&depth=1');
  await waitForScreen(page, 'core:delve');
  expect(await stripShown(page)).toBe(false);
  const mid = await cellPoint(page, 40, 10);
  await page.touchscreen.tap(mid.x, mid.y);
  await expect.poll(() => stripShown(page)).toBe(true);
  const strip = page.locator('#touch-strip');
  // Under the grid, never over it, and inside the window.
  const box = (await strip.boundingBox())!;
  const last = await cellPoint(page, 0, 29);
  expect(box.y).toBeGreaterThan(last.y);
  expect(box.y + box.height).toBeLessThanOrEqual(900);
  expect((await grid(page)).split('\n')[27]).toContain('potion');
  await strip.locator('button[data-action="pause"]').tap();
  await waitForScreen(page, 'core:pause');
  // The pause screen's own rows take taps: Resume.
  await tapLabel(page, 'Resume');
  await waitForScreen(page, 'core:delve');
  expect(await screen(page)).toBe('core:delve');
  expect(await violations(page)).toEqual([]);
});

test('every menu has the strip: its buttons walk the main menu, open a screen and come back; a finger that slid a little still taps', async ({ page }) => {
  await boot(page);
  await waitForScreen(page, 'core:title');
  const mid = await cellPoint(page, 40, 15);
  await page.touchscreen.tap(mid.x, mid.y);
  await waitForScreen(page, 'core:main_menu');
  const strip = page.locator('#touch-strip');
  await expect.poll(() => stripShown(page)).toBe(true);
  expect(await strip.locator('button').evaluateAll((bs) => bs.map((b) => (b as HTMLElement).dataset.action))).toEqual(['back', 'up', 'left', 'right', 'down', 'confirm']);
  const cursorOn = async (label: string) => (await grid(page)).split('\n').some((l) => l.includes(`> ${label}`));
  await strip.locator('button[data-action="up"]').tap();
  await expect.poll(() => cursorOn('Credits')).toBe(true);
  await strip.locator('button[data-action="confirm"]').tap();
  await waitForScreen(page, 'core:credits');
  await strip.locator('button[data-action="back"]').tap();
  await waitForScreen(page, 'core:main_menu');
  // A press that slid 20 px (more than a still tap, less than a swipe) and lasted long is a tap on where it began.
  const lines = (await grid(page)).split('\n');
  const row = lines.findIndex((l) => l.includes('Settings'));
  const at = await cellPoint(page, lines[row]!.indexOf('Settings') + 2, row);
  await gesture(page, at, { x: at.x + 20, y: at.y }, 700);
  await waitForScreen(page, 'core:settings');
  // Settings by taps: a section, then out with Back.
  await tapLabel(page, 'Display');
  await expect.poll(async () => (await grid(page)).includes('> Display')).toBe(true);
  await strip.locator('button[data-action="back"]').tap();
  await waitForScreen(page, 'core:main_menu');
  expect(await violations(page)).toEqual([]);
});
