import { MOD_FAILED_EVENT, TICK_HZ, type Id, type ModFailedEvent, type World } from '@openascii/sdk';
import { spawnProjectile } from './combat';
import { activeRun, paletteColor, warnOnce, type Core } from './context';
import type { Behavior, BiomeDef } from './defs';
import { t } from '../strings';

const HOSTILE_GLYPH = '•'.codePointAt(0)!;
const DEFAULT_HOSTILE_FG = 0xff7040;
const NO_PALETTE: Readonly<Record<string, number>> = Object.freeze({});
const MARCH = 'core:march' as Id;

/**
 * `core:behaviors`: moves each enemy left by its own speed (the biome scroll is `core:scroll`'s),
 * then runs its `behaviors` entry. An unknown behaviour is warned about once and the enemy just marches.
 * A behaviour that throws is warned about once, the enemy marches from then on, and the mod that added the
 * behaviour is reported with `host:mod_failed`.
 */
export function behaviorsSystem(c: Core): (w: World) => void {
  return (w) => {
    if (activeRun(c) === undefined) return;
    const ids = c.enemies.ids;
    for (let i = 0; i < ids.length; i++) {
      const e = ids[i]!;
      if (!w.entities.alive(e)) continue;
      const en = c.enemy.get(e)!;
      c.pos.get(e)!.x -= en.speed / TICK_HZ;
      const fn = w.registries.get<Behavior>('behaviors', en.behavior);
      if (fn !== undefined) {
        try {
          fn(w, e);
        } catch (err) {
          behaviorFailed(c, w, en.behavior, err);
          en.behavior = MARCH;
        }
      } else {
        warnOnce(c, `behavior:${en.behavior}`, `unknown behavior "${en.behavior}"; enemies with it march instead`);
        en.behavior = MARCH;
      }
    }
  };
}

function behaviorFailed(c: Core, w: World, id: Id, err: unknown): void {
  const why = err instanceof Error ? err.message : String(err);
  const key = `behavior_threw:${id}`;
  if (c.warned.has(key)) return;
  warnOnce(c, key, `behavior "${id}" threw (${why}); enemies with it march instead`);
  const mod = w.registries.sourceOf('behaviors', id);
  if (mod !== undefined) {
    const event: ModFailedEvent = { mod, reason: t(c, 'mods.failure_behavior', { id, why }) };
    w.events.emit(MOD_FAILED_EVENT, event);
  }
}

/** `core:march`: nothing beyond scrolling and the enemy's own speed. */
export const march: Behavior = () => {};

/** `core:lane_chaser`: while ahead of the hero, steps one lane toward it every `chaserSwitchCells / speed` seconds. */
export function laneChaser(c: Core): Behavior {
  return (_w, e) => {
    const run = activeRun(c);
    if (run === undefined) return;
    const heroPos = c.pos.get(run.hero);
    const en = c.enemy.get(e)!;
    const pos = c.pos.get(e)!;
    if (heroPos === undefined || en.speed <= 0 || pos.x <= heroPos.x) return;
    if (en.timer > 0) {
      en.timer--;
      return;
    }
    if (pos.lane === heroPos.lane) return;
    pos.lane += pos.lane < heroPos.lane ? 1 : -1;
    en.timer = Math.max(1, Math.round((c.cfg().chaserSwitchCells / en.speed) * TICK_HZ)) - 1;
  };
}

/** `core:shooter`: while on screen ahead of the hero, fires a hostile projectile down its lane every `shooterCooldownTicks`. */
export function shooter(c: Core): Behavior {
  return (w, e) => {
    const run = activeRun(c);
    if (run === undefined) return;
    const heroPos = c.pos.get(run.hero);
    const en = c.enemy.get(e)!;
    const pos = c.pos.get(e)!;
    if (en.timer > 0) en.timer--;
    if (heroPos === undefined || en.timer > 0 || pos.x <= heroPos.x || pos.x >= w.grid.cols) return;
    const cfg = c.cfg();
    const biome = w.registries.get<BiomeDef>('biomes', run.biome);
    const fg = paletteColor(biome?.palette ?? NO_PALETTE, 'hostile_projectile', DEFAULT_HOSTILE_FG);
    spawnProjectile(c, w, pos.x - 1, pos.lane, HOSTILE_GLYPH, fg, -cfg.shooterProjectileSpeed, cfg.shooterProjectileDamage, 0, true);
    en.timer = cfg.shooterCooldownTicks;
  };
}
