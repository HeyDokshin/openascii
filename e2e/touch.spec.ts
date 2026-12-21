/**
 * Playing by touch: a tap on a menu row opens it, a swipe moves the cursor, a long press goes back; in a delve the strip
 * of buttons stands in the letterbox beside the grid (or, with no room, on the HUD's hint row) and a button presses its
 * action. Nothing the game does while tapped breaks its content security policy.
 */

import { expect, test, type Page } from '@playwright/test';
import { boot, frames, grid, screen, waitForScreen } from './game';

test.use({ hasTouch: true, viewport: { width: 844, height: 390 } });

/**
 * Every content security policy violation on the page since it loaded (watched from the first script), but the one
 * booting always reports: the schema library tries `new Function` once (`eval` refused) to learn it must go without.
 */
const violations = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { __csp: string[] }).__csp.filter((v) => !v.endsWith(' eval')));

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __csp: string[] }).__csp = seen;
    document.addEventListener('securitypolicyviolation', (e) => seen.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
});

/** The page point (CSS px) at the centre of grid cell (`col`, `row`). */
async function cellPoint(page: Page, col: number, row: number): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ([c, r]) => {
      const l = window.__openascii!.layout!();
      const rect = document.getElementById('game')!.getBoundingClientRect();
      const px = l.fit.offX + (c! + 0.5) * l.cellW * l.fit.scale;
      const py = l.fit.offY + (r! + 0.5) * l.cellH * l.fit.scale;
      return { x: rect.left + (px * rect.width) / l.viewW, y: rect.top + (py * rect.height) / l.viewH };
    },
    [col, row],
  );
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
  await expect.poll(() => stripShown(page)).toBe(false);
  await gesture(page, mid, mid, 600);
  await waitForScreen(page, 'core:delve');
  await expect.poll(() => stripShown(page)).toBe(true);
  await strip.locator('button[data-action="bag"]').tap();
  await waitForScreen(page, 'core:bag');
  expect(await violations(page)).toEqual([]);
});

test('a window of the grid\'s shape: no strip beside it; the hint row shows the buttons and a tap there presses one', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await boot(page, '&delve=core:crypt&depth=1');
  await waitForScreen(page, 'core:delve');
  const mid = await cellPoint(page, 40, 10);
  await page.touchscreen.tap(mid.x, mid.y);
  await expect.poll(async () => (await grid(page)).split('\n')[27]).toContain('Pause');
  expect(await stripShown(page)).toBe(false);
  await tapLabel(page, 'Pause', 27);
  await waitForScreen(page, 'core:pause');
  // The pause screen's own rows take taps: Resume.
  await tapLabel(page, 'Resume');
  await waitForScreen(page, 'core:delve');
  expect(await screen(page)).toBe('core:delve');
  expect(await violations(page)).toEqual([]);
});
