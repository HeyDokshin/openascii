/** A finished run's meta-currency reward and its record on the character slot: pure (no World). */

import type { Id, SlotSave } from '@openascii/sdk';
import type { CoreConfig } from './config';

export type RewardConfig = CoreConfig['reward'];

/** What `core:run_ended` reports about a finished run. */
export interface RunResult {
  won: boolean;
  /** Cells travelled over the whole run. */
  distance: number;
  kills: number;
  coins: number;
  level: number;
  /** The biome the run ended in, and its index in the run's biomes. */
  biome: Id;
  biomeIndex: number;
}

/** `floor(distance × perDistance + kills × perKill + coins × perCoin + (won ? winBonus : 0))`. */
export function metaReward(result: Pick<RunResult, 'won' | 'distance' | 'kills' | 'coins'>, cfg: RewardConfig): number {
  const raw = result.distance * cfg.perDistance + result.kills * cfg.perKill + result.coins * cfg.perCoin + (result.won ? cfg.winBonus : 0);
  return Math.max(0, Math.floor(raw));
}

/** Records the run on `slot`: runs + 1, wins, kills, best distance (whole cells, only when larger) and the reward. */
export function applyRunResult(slot: SlotSave, result: RunResult, reward: number): void {
  const s = slot.stats;
  s.runs++;
  if (result.won) s.wins++;
  s.kills += result.kills;
  s.bestDistance = Math.max(s.bestDistance, Math.floor(result.distance));
  slot.metaCurrency += reward;
}
