import { expect } from 'vitest';
import { createModApi, createModHost, type Id, type LoadedMod, type ModHost, type World } from '../../src/sdk/index';
import { Simulation } from '../../src/engine/sim';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';
import { loadMods } from '../../src/engine/mods/loader';
import { newAccount, type AccountSave } from '../../src/engine/save/schema';
import type { Core } from '../../src/mods/core/core';
import { coreMod } from '../../src/mods/core/index';
import { ScreenStack } from '../../src/ui/screens';
import type { HeroSave } from '../../src/mods/core/game/hero';
import { allAuto, noAuto } from '../../src/mods/core/game/autoUse';
import { ownsAll } from '../../src/mods/core/game/conveniences';

/** `hero` owning every speed and auto-use, as a hero who has played a while does. */
export const equipped = (hero: HeroSave): HeroSave => ({ ...hero, conveniences: ownsAll(), auto: allAuto() });

/**
 * `hero` owning everything, played by keys alone: no skill and no potion uses itself (the fights these tests script
 * press keys).
 */
export const keysOnly = (hero: HeroSave): HeroSave => ({ ...hero, conveniences: ownsAll(), auto: noAuto() });

export interface CoreBoot {
  sim: Simulation;
  host: ModHost;
  input: InputMap;
  account: AccountSave;
  /** The simulation's shared World, as mods see it. */
  world: World;
  /** What core's screens are built with: an api scoped to `core`. */
  core: Core;
  /** Runs `n` ticks; `input.endTick()` after each, so a `pressedTick` edge is seen by exactly one tick (and `endFrame()`, as a frame per tick). */
  step(n?: number): void;
  /** The app's screen stack (`host.stack`), with the `base` screen at the bottom. */
  stack: ScreenStack;
  /** One UI frame, like the app: `stack.update(1/60)`, `input.endTick()` (no tick runs), then `input.endFrame()`. */
  frame(n?: number): void;
  /** keyDown + keyUp of the first code bound to `action`: the next frame sees `pressed(action)`, the next tick `pressedTick(action)`. */
  press(action: string): void;
  /** Draws the stack and returns the grid's rows joined with newlines. */
  screen(): string;
}

/**
 * A real Simulation with `core` (and `extraMods`) loaded through `loadMods`; fails the test on any load problem.
 * `base` is the screen at the bottom of the stack (default core's `core:title`, as the app boots).
 * `settings` are stored in `account` (default a new one) before boot (e.g. `$display` with a language), and so are
 * mods' saved sections `modData` (mod id → `{ v, data }`).
 */
export function bootCore(
  seed: number,
  extraMods: LoadedMod[] = [],
  base: Id = 'core:title' as Id,
  settings: Record<string, unknown> = {},
  modData: AccountSave['modData'] = {},
  account: AccountSave = newAccount(),
): CoreBoot {
  Object.assign(account.settings, settings);
  // No choice screen or summary goes on by itself, unless the test asks (`settings.core.fork`, `settings.core.death`).
  account.settings.core = { fork: { seconds: 0 }, death: { retrySeconds: 0 }, ...(account.settings.core as object | undefined) };
  Object.assign(account.modData, modData);
  const input = new InputMap(DEFAULT_BINDINGS);
  const host = createModHost(account, input);
  const sim = new Simulation({ seed });
  const stack = new ScreenStack(host.screens, { input, services: {} });
  host.stack = stack;
  const result = loadMods(sim, host, [coreMod, ...extraMods], account);
  expect(result.failed).toEqual([]);
  expect(result.dataErrors).toEqual([]);
  stack.push(base);
  const world = createModApi(sim, host, 'tests').world;
  const core: Core = { api: createModApi(sim, host, 'core') };
  return {
    sim,
    host,
    input,
    account,
    world,
    core,
    stack,
    frame(n = 1) {
      for (let i = 0; i < n; i++) {
        stack.update(1 / 60);
        input.endTick();
        input.endFrame();
      }
    },
    step(n = 1) {
      for (let i = 0; i < n; i++) {
        sim.tick();
        input.endTick();
        input.endFrame();
      }
    },
    screen() {
      const g = sim.grid;
      stack.draw(g);
      const rows: string[] = [];
      for (let y = 0; y < g.rows; y++) rows.push(String.fromCodePoint(...g.glyph.subarray(y * g.cols, (y + 1) * g.cols)));
      return rows.join('\n');
    },
    press(action) {
      const code = DEFAULT_BINDINGS[action]?.[0];
      if (code === undefined) throw new Error(`no key bound to "${action}"`);
      input.keyDown(code);
      input.keyUp(code);
    },
  };
}
