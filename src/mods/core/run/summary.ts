/** A finished run's meta-currency reward and its record on the character slot: pure (no World). */

import { IdSchema, z, type SlotSave } from '@openascii/sdk';
import type { CoreConfig } from './config';

export type RewardConfig = CoreConfig['reward'];

const count = z.number().finite().min(0);

/** What `core:run_ended` reports about a finished run; checked before it can reach a save. */
export const RunResultSchema = z.object({
  won: z.boolean(),
  /** Cells travelled over the whole run. */
  distance: count,
  kills: z.number().int().min(0),
  coins: count,
  level: z.number().int().min(1),
  /** The biome the run ended in, and its index in the run's biomes. */
  biome: IdSchema,
  biomeIndex: z.number().int().min(0),
});
export type RunResult = z.infer<typeof RunResultSchema>;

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
