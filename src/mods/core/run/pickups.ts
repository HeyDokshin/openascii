import type { Id, World } from '@openascii/sdk';
import { activeRun, paletteColor, runEntity, warnOnce, type Core } from './context';
import type { BiomeDef, PickupDef } from './defs';

const DEFAULT_FG = 0xffffff;
const NO_PALETTE: Readonly<Record<string, number>> = Object.freeze({});

/**
 * Creates the `pickups` entry `id` at screen x / lane; it scrolls with the world.
 * `amount` overrides the entry's (enemy drops carry the enemy's xp / coin). Unknown id → warning, 0.
 */
export function spawnPickup(c: Core, w: World, id: Id, x: number, lane: number, amount?: number): number {
  const def = w.registries.get<PickupDef>('pickups', id);
  if (def === undefined) {
    warnOnce(c, `pickup:${id}`, `unknown pickup "${id}" skipped`);
    return 0;
  }
  const runE = runEntity(c);
  const biome = runE === 0 ? undefined : w.registries.get<BiomeDef>('biomes', c.run.get(runE)!.biome);
  const e = w.entities.create();
  const pos = c.pos.add(e);
  pos.x = x;
  pos.lane = lane;
  const g = c.glyph.add(e);
  g.ch = def.glyph.codePointAt(0)!;
  g.fg = def.fg ?? paletteColor(biome?.palette ?? NO_PALETTE, def.kind, DEFAULT_FG);
  c.scrolls.add(e);
  const p = c.pickup.add(e);
  p.kind = def.kind;
  p.amount = amount ?? def.amount;
  return e;
}

/**
 * `core:pickups`: the hero collects pickups in its lane within `core:pickup_range` cells of x.
 * xp (× `core:xp_gain`) and coins go to the run; heal restores hp up to `core:max_hp`.
 */
export function pickupsSystem(c: Core): (w: World) => void {
  return (w) => {
    const run = activeRun(c);
    if (run === undefined) return;
    const heroPos = c.pos.get(run.hero);
    if (heroPos === undefined) return;
    const stats = w.stats(run.hero);
    const range = stats.get('core:pickup_range' as Id);
    const ids = c.pickups.ids;
    for (let i = 0; i < ids.length; i++) {
      const e = ids[i]!;
      const pos = c.pos.get(e)!;
      if (pos.lane !== heroPos.lane || Math.abs(pos.x - heroPos.x) > range) continue;
      const p = c.pickup.get(e)!;
      if (p.kind === 'xp') run.xp += p.amount * stats.get('core:xp_gain' as Id);
      else if (p.kind === 'coin') run.coins += p.amount;
      else {
        const health = c.health.get(run.hero);
        if (health !== undefined) health.hp = Math.min(stats.get('core:max_hp' as Id), health.hp + p.amount);
      }
      w.entities.destroy(e);
    }
  };
}
