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
  /** A planned spawn is created once its world x is this many cells past the right edge of the grid. */
  spawnLead: z.number().min(0).default(4),
  /** Projectiles are destroyed once their x is this many cells past the right edge (or below despawnX). */
  projectileDespawnMargin: z.number().min(0).default(2),
  /** Two bodies in the same lane touch when their swept x spans come within this many cells. */
  hitRadius: z.number().min(0).default(0.5),
  /** Hero `core:damage` value at which weapons deal exactly their listed damage (damage scales linearly). */
  damageStatUnit: z.number().positive().default(10),
  /** Chance a killed enemy also drops a coin. */
  coinDropChance: z.number().min(0).max(1).default(0.35),
  /** A lane chaser switches one lane per this many cells of its own travel (interval = cells / speed). */
  chaserSwitchCells: z.number().positive().default(1),
  /** Ticks between a shooter's shots. */
  shooterCooldownTicks: z.number().int().min(1).default(120),
  /** Speed of a shooter's projectile, cells/second to the left. */
  shooterProjectileSpeed: z.number().positive().default(14),
  shooterProjectileDamage: z.number().min(0).default(6),
  /** XP for level 1 → 2. */
  xpBase: z.number().positive().default(5),
  /** Each further level needs this times the previous one (rounded). */
  xpGrowth: z.number().min(1).default(1.25),
  /** Upgrades offered per level-up. */
  offerCount: z.number().int().min(1).max(5).default(3),
  /** Offer weight multiplier per rarity (× the upgrade's own weight). */
  rarityFactor: z
    .object({
      common: z.number().min(0).default(1),
      rare: z.number().min(0).default(0.35),
      epic: z.number().min(0).default(0.1),
    })
    .prefault({}),
  /** Rare and epic factors are × (1 + core:luck × luckScale). */
  luckScale: z.number().min(0).default(0.5),
  /** When no upgrade can be offered, the level-up heals this fraction of max hp instead. */
  emptyOfferHealPct: z.number().min(0).max(1).default(0.2),
  /** Cells between a boss's art and the right edge of the grid. */
  bossRightMargin: z.number().int().min(0).default(3),
  /** Ticks between a boss's death and the next biome's start (or the run's win). The world scrolls meanwhile. */
  biomeTransitionTicks: z.number().int().min(1).default(240),
  /** `core:lane_volley`: ticks between shots; each shot goes down the next lane of a back-and-forth sweep. */
  bossVolleyIntervalTicks: z.number().int().min(1).default(20),
  /** Speed of a boss's shots, cells/second to the left. */
  bossProjectileSpeed: z.number().positive().default(16),
  bossProjectileDamage: z.number().min(0).default(10),
  /** `core:summon`: ticks between summons. */
  bossSummonIntervalTicks: z.number().int().min(1).default(150),
  /** `core:summon` waits while this many other enemies are alive. */
  bossSummonMax: z.number().int().min(0).default(4),
  /** Meta-currency for a finished run: floor(distance × perDistance + kills × perKill + coins × perCoin + won × winBonus). */
  reward: z
    .object({
      perDistance: z.number().min(0).default(0.1),
      perKill: z.number().min(0).default(1),
      perCoin: z.number().min(0).default(0.5),
      winBonus: z.number().min(0).default(100),
    })
    .prefault({}),
});

export type CoreConfig = z.infer<typeof CoreConfigSchema>;
