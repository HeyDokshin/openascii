/**
 * Core's settings (`api.config.define`): the delve's pace and layout. Shown and edited in Settings; the defaults are
 * the game's balance.
 */

import { SPEED_LIMITS, z } from '@openascii/sdk';

export const CoreConfigSchema = z.object({
  /** The screen column the hero stands on while walking (the corridor scrolls past). */
  heroScreenX: z.number().int().min(4).max(60).default(18),
  /** The hero's walking pace, in columns per second at 1×. */
  walkSpeed: z.number().min(1).max(60).default(14),
  /** A creature of the other side this many columns away or closer stops the hero. */
  engageRange: z.number().int().min(1).max(60).default(12),
  /** The game speeds the speed key cycles through, as multiples of normal speed. */
  speeds: z.array(z.number().int().min(1).max(SPEED_LIMITS.max)).min(1).max(SPEED_LIMITS.max).default([1, 2, 3]),
  /** Share (0..1) of the gold and materials found during a delve that is lost when the hero dies. */
  deathLossShare: z.number().min(0).max(1).default(0.5),
  /** Columns between the doors of a fork (labels of every other door share a row, so at least 11). */
  doorSpacing: z.number().int().min(11).max(30).default(12),
  /** Columns between where the hero stops at a fork or the stairs and the first door. */
  doorLead: z.number().int().min(4).max(40).default(12),
  /** The game saves at every this-many-th stairs room of a delve (the first one always). */
  checkpointEvery: z.number().int().min(1).max(20).default(1),
});
export type CoreConfig = z.infer<typeof CoreConfigSchema>;
