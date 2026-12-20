import { TICK_HZ, type World } from '@openascii/sdk';
import { runEntity, type BiomeDef, type Core } from './context';

/** `core:scroll`: moves every `scrolls` entity left by the biome's speed; destroys those past `despawnX`. */
export function scrollSystem(c: Core): (w: World) => void {
  return (w) => {
    const runE = runEntity(c);
    if (runE === 0) return;
    const run = c.run.get(runE)!;
    const biome = w.registries.get<BiomeDef>('biomes', run.biome);
    if (biome === undefined) return;
    const step = biome.scrollSpeed / TICK_HZ;
    const despawnX = c.cfg().despawnX;
    run.distance += step;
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
