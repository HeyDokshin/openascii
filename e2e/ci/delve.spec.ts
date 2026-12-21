/**
 * A longer scripted delve than the smoke test's: two floors of the Ashen Crypt with the player's keys in play
 * (skills 1–3 pressed as the hero walks, the potion below 40% life), descending once and returning; the depths
 * reached open as starting depths, and the hero's levels are kept over a reload. Run on GitHub (`npm run e2e:ci`).
 */

import { expect, test } from "@playwright/test";
import {
  boot,
  createCharacter,
  frames,
  grid,
  leaveSummary,
  openFromMenu,
  press,
  screen,
  waitForScreen,
} from "../game";

/**
 * A fresh Warden no longer reliably lives through three floors (docs/balance.md: most fall on depth 3; depth 1 is
 * safe, depths 2–4 carry the pressure), so the delve is two floors. Seed 9: its Warden reaches the second stairs
 * with the skills and the potion pressed as a player would; seeds 2 and 7–11 all do, so it is not a marginal pick
 * (seeds 1, 3–6 fall on depth 2).
 */
const SEED = 9;
const FLOORS = 2;
/** Most forks the two floors have between them. */
const MAX_FORKS = 40;

/** The HUD's life line ("Life ███░░ 17/60") reads below 40%. */
function isHurt(text: string): boolean {
  const m = /Life .*?(\d+)\/(\d+)/.exec(text);
  return m !== null && Number(m[1]) < 0.4 * Number(m[2]);
}

test("two floors with skills pressed, then home: deeper starting depths open and the levels are kept", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await boot(page, `&seed=${SEED}&turbo=8`);
  await openFromMenu(page, "Play", "core:characters");
  await createCharacter(page, "Rook");
  await press(page, "Enter");
  await waitForScreen(page, "core:portal");
  await press(page, "Enter");
  await waitForScreen(page, "core:delve");
  let floor = 1;
  for (let forks = 0; ; forks++) {
    expect(forks, "the second stairs were never reached").toBeLessThan(
      MAX_FORKS,
    );
    await expect
      .poll(
        async () => {
          const s = await screen(page);
          // The player's part: skills on cooldown or short of mana are refused, never queued; the potion goes down
          // below 40% life, as the balance bot's does (a charge drunk at 90% is gone when it is needed).
          if (s === "core:delve") {
            for (const key of ["Digit1", "Digit2", "Digit3"])
              await page.keyboard.press(key);
            if (isHurt(await grid(page))) await page.keyboard.press("KeyQ");
          }
          return s;
        },
        { timeout: 60_000, intervals: [50] },
      )
      .toBe("core:fork");
    await frames(page);
    const choice = await grid(page);
    if (choice.includes("Descend")) {
      if (floor === FLOORS) break;
      floor++;
    }
    // A player shuns the elite pack and the cursed door when there is another way through.
    if (/> *(Elite pack|Cursed)/.test(choice)) await press(page, "ArrowRight");
    await press(page, "Enter");
  }
  await press(page, "ArrowRight", "Enter");
  await waitForScreen(page, "core:summary");
  const summary = await grid(page);
  expect(summary).toContain("Back from the Ashen Crypt");
  expect(summary).toContain("Depth 1 → 2");
  expect(summary).toMatch(/Levels gained [1-9]/);
  await leaveSummary(page);
  const level = /Rook the Warden, level (\d+)/.exec(await grid(page))?.[1];
  expect(Number(level)).toBeGreaterThan(1);
  await press(page, "Enter");
  await waitForScreen(page, "core:portal");
  expect(await grid(page)).toMatch(/Ashen Crypt +Deepest reached: 2/);
  await page.reload();
  await page.waitForFunction(() => (window.__openascii?.screen() ?? "") !== "");
  await press(page, "Enter");
  await openFromMenu(page, "Play", "core:hub");
  expect(await grid(page)).toContain(`Rook the Warden, level ${level}`);
});
