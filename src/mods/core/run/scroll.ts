import { TICK_HZ, type World } from '@openascii/sdk';
import { activeRun, type Core } from './context';
import type { BiomeDef } from './defs';

/**
 * `core:scroll`: moves every `scrolls` entity left by the biome's speed × the run's `scrollScale`
 * (adding it to the run's and the biome's distance); destroys those past `despawnX`.
 */
export function scrollSystem(c: Core): (w: World) => void {
  return (w) => {
    const run = activeRun(c);
    if (run === undefined) return;
    const biome = w.registries.get<BiomeDef>('biomes', run.biome);
    if (biome === undefined) return;
    const step = (biome.scrollSpeed * run.scrollScale) / TICK_HZ;
    const despawnX = c.cfg().despawnX;
    run.distance += step;
    run.biomeDistance += step;
    // Destroying replaces `ids` with a new array; this one stays intact while we iterate.
    const ids = c.scrolling.ids;
    for (let i = 0; i < ids.length; i++) {
      const e = ids[i]!;
      const pos = c.pos.get(e)!;
      pos.x -= step;
      if (pos.x < despawnX) w.entities.destroy(e);
    }
  };
}
