/** Biome progression: each biome is travelled to its length, its boss is fought, then the next one starts. */

import type { World } from '@openascii/sdk';
import { clearBiome, spawnBoss } from './boss';
import { endRun } from './combat';
import type { Run } from './components';
import { activeRun, warnOnce, type Core } from './context';
import type { BiomeDef } from './defs';
import { planRun } from './spawn';

/** Makes `run.biomes[index]` the current biome: travel stage, its distance 0, scrolling, its segments planned from here. Emits `core:biome_started`. */
export function beginBiome(c: Core, w: World, run: Run, index: number): void {
  run.biomeIndex = index;
  run.biome = run.biomes[index]!;
  run.biomeDistance = 0;
  run.stage = 'travel';
  run.scrollScale = 1;
  run.boss = 0;
  run.transitionLeft = 0;
  planRun(c, w, run, run.distance);
  w.events.emit('core:biome_started', { biome: run.biome, index });
}

/**
 * `core:biome`: once the biome's distance reaches its `length`, drops what is left of its plan and
 * spawns its boss (an unknown boss: one warning, the biome is cleared). After a cleared biome's
 * `biomeTransitionTicks` the next biome begins, or after the last one the run ends won.
 */
export function biomeSystem(c: Core): (w: World) => void {
  return (w) => {
    const run = activeRun(c);
    if (run === undefined) return;
    if (run.stage === 'travel') {
      const biome = w.registries.get<BiomeDef>('biomes', run.biome);
      if (biome === undefined || run.biomeDistance < biome.length) return;
      run.planIndex = run.plan.length;
      run.spawnIndex = 0;
      if (spawnBoss(c, w, run, biome.boss) === 0) {
        warnOnce(c, `boss:${biome.boss}`, `biome "${run.biome}": unknown boss "${biome.boss}"; the biome is cleared without a fight`);
        clearBiome(c, run);
      }
    } else if (run.stage === 'cleared' && --run.transitionLeft <= 0) {
      if (run.biomeIndex + 1 < run.biomes.length) beginBiome(c, w, run, run.biomeIndex + 1);
      else endRun(w, run, true);
    }
  };
}
