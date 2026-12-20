import { z } from '@openascii/sdk';

/** Core's tunables; shown in Settings, overridden by `account.settings.core`. */
export const CoreConfigSchema = z.object({
  /** Number of lanes; lane 0 is the top one. */
  lanes: z.number().int().min(1).default(5),
  /** Grid row where the play field starts (rows above hold the HUD and a separator). */
  fieldTop: z.number().int().min(0).default(3),
  /** Grid rows per lane; entities are drawn on the lane's middle row. */
  laneHeight: z.number().int().min(1).default(3),
  /** World x (cells) the hero stands at. */
  heroColumn: z.number().int().min(0).default(12),
  /** While up/down stays held, the hero switches lane again every this many ticks. */
  laneSwitchTicks: z.number().int().min(1).default(6),
  /** Ticks of invulnerability per dash. */
  dashTicks: z.number().int().min(1).default(12),
  /** Ticks to regenerate one dash charge. */
  dashCooldownTicks: z.number().int().min(1).default(90),
  /** Maximum dash charges. */
  dashCharges: z.number().int().min(0).default(2),
  /** Scrolling entities are destroyed once their x is below this. */
  despawnX: z.number().default(-2),
});

export type CoreConfig = z.infer<typeof CoreConfigSchema>;
