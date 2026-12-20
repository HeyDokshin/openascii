import { expect } from 'vitest';
import { createModApi, createModHost, type LoadedMod, type ModHost, type World } from '../../src/sdk/index';
import { Simulation } from '../../src/engine/sim';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';
import { loadMods } from '../../src/engine/mods/loader';
import { newAccount, type AccountSave } from '../../src/engine/save/schema';
import { coreMod } from '../../src/mods/core/index';

export interface CoreBoot {
  sim: Simulation;
  host: ModHost;
  input: InputMap;
  account: AccountSave;
  /** The simulation's shared World, as mods see it. */
  world: World;
  /** Runs `n` ticks; `input.endFrame()` after each, so a `pressed` edge is seen by exactly one tick. */
  step(n?: number): void;
  /** keyDown + keyUp of the first code bound to `action`: the next tick sees `pressed(action)`. */
  press(action: string): void;
}

/** A real Simulation with `core` (and `extraMods`) loaded through `loadMods`; fails the test on any load problem. */
export function bootCore(seed: number, extraMods: LoadedMod[] = []): CoreBoot {
  const account = newAccount();
  const input = new InputMap(DEFAULT_BINDINGS);
  const host = createModHost(account, input);
  const sim = new Simulation({ seed });
  const result = loadMods(sim, host, [coreMod, ...extraMods], account);
  expect(result.failed).toEqual([]);
  expect(result.dataErrors).toEqual([]);
  return {
    sim,
    host,
    input,
    account,
    world: createModApi(sim, host, 'tests').world,
    step(n = 1) {
      for (let i = 0; i < n; i++) {
        sim.tick();
        input.endFrame();
      }
    },
    press(action) {
      const code = DEFAULT_BINDINGS[action]?.[0];
      if (code === undefined) throw new Error(`no key bound to "${action}"`);
      input.keyDown(code);
      input.keyUp(code);
    },
  };
}
