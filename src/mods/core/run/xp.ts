import type { World } from '@openascii/sdk';
import type { CoreConfig } from './config';
import { activeRun, type Core } from './context';

export type XpConfig = Pick<CoreConfig, 'xpBase' | 'xpGrowth'>;

/** XP needed to go from `level` to `level + 1`: `round(xpBase · xpGrowth^(level − 1))`. Pure. */
export function xpForLevel(level: number, cfg: XpConfig): number {
  return Math.round(cfg.xpBase * cfg.xpGrowth ** (level - 1));
}

/** `core:xp`: turns the run's collected xp into levels, keeping the remainder; emits `core:level_up` per level. */
export function xpSystem(c: Core): (w: World) => void {
  return (w) => {
    const run = activeRun(c);
    if (run === undefined) return;
    const cfg = c.cfg();
    for (let need = xpForLevel(run.level, cfg); need > 0 && run.xp >= need; need = xpForLevel(run.level, cfg)) {
      run.xp -= need;
      run.level++;
      w.events.emit('core:level_up', { level: run.level });
    }
  };
}
