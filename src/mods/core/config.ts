/**
 * Core's settings (`api.config.define`): the delve's pace, layout and combat rules. Shown and edited in Settings; the defaults are
 * the game's balance.
 */

import { SPEED_LIMITS, z } from '@openascii/sdk';
import { PROGRESSION_DEFAULTS as PD, XP_LIMITS } from './game/xp';
import { ECONOMY_DEFAULTS as ED } from './game/vendors';
import { AUTO_USE_DEFAULTS as AD } from './game/autoUse';
import { DOOR_DEFAULTS as DD } from './game/doors';
import { CONVENIENCE_DEFAULTS as CD } from './game/conveniences';

/** A purchase's price in gold. */
const price = (dflt: number) => z.number().int().min(0).max(1e6).default(dflt);

/** A rarity's relative chance among drops (before `core:find_items`). */
const rarityWeight = (dflt: number) => z.number().min(0).max(1000).default(dflt);
/** A rarity's factor on an item's worth to vendors. */
const rarityValue = (dflt: number) => z.number().min(0).max(1000).default(dflt);
const RARITY_DEFAULTS = Object.freeze({ common: 100, magic: 30, rare: 8, unique: 1.5 });
const LOOT_DEFAULTS = Object.freeze({ goldPerDepth: 0.15 });

const ELITE_DEFAULTS = Object.freeze({ life: 2.5, damage: 1.3, xp: 3 });
const BOSS_DEFAULTS = Object.freeze({ entrance: 26, intro: 1.2, at: 0.5 });
const COMPANION_DEFAULTS = Object.freeze({ gap: 1, downRooms: 1, returnLife: 1 });
const FORK_DEFAULTS = Object.freeze({ seconds: 3 });
const DEATH_DEFAULTS = Object.freeze({ retrySeconds: 5, lossShare: 0 });

/** Most enemies a room may have in play at once, whatever the settings say (the rest wait and enter). */
export const MAX_ENEMIES_ON_SCREEN = 16;

export const CoreConfigSchema = z.object({
  /** The screen column the hero stands on while walking (the corridor scrolls past). */
  heroScreenX: z.number().int().min(4).max(60).default(18),
  /** The hero's walking pace, in columns per second at 1×. */
  walkSpeed: z.number().min(1).max(60).default(14),
  /** A creature of the other side this many columns away or closer stops the hero. */
  engageRange: z.number().int().min(1).max(60).default(12),
  /** The game speeds the speed key cycles through, as multiples of normal speed. */
  speeds: z.array(z.number().int().min(1).max(SPEED_LIMITS.max)).min(1).max(SPEED_LIMITS.max).default([1, 2, 3]),
  /** What the Mentor asks in gold for the faster speeds and auto-use (`game/conveniences.ts`). */
  conveniences: z.object({ speed2: price(CD.speed2), speed3: price(CD.speed3), autoUse: price(CD.autoUse) }).default({ ...CD }),
  /** How many melee enemies at the front of the line strike the hero at once; the rest wait behind them. */
  meleeSlots: z.number().int().min(1).max(4).default(2),
  /** Columns a waiting enemy keeps to the one in front of it. */
  queueGap: z.number().int().min(0).max(6).default(1),
  /** Enemies of a room in play at once; the rest wait and enter as others fall. */
  maxEnemiesOnScreen: z.number().int().min(1).max(MAX_ENEMIES_ON_SCREEN).default(8),
  /** An enemy this many columns from the hero or closer notices it and comes at it. */
  aggroRange: z.number().int().min(4).max(120).default(56),
  /** Armour equal to this halves physical damage. */
  armourScale: z.number().min(1).max(10000).default(100),
  /** Seconds the hero's death plays before the delve ends. */
  deathPause: z.number().min(0.2).max(5).default(1.5),
  /**
   * After a death: seconds the delve's summary waits before the hero goes back in by itself (0: it waits for a key),
   * and the share (0..1) of the gold and materials found during the delve that the death takes.
   */
  death: z
    .object({
      retrySeconds: z.number().min(0).max(60).default(DEATH_DEFAULTS.retrySeconds),
      lossShare: z.number().min(0).max(1).default(DEATH_DEFAULTS.lossShare),
    })
    .default({ ...DEATH_DEFAULTS }),
  /** Columns between the doors of a fork (labels of every other door share a row, so at least 11). */
  doorSpacing: z.number().int().min(11).max(30).default(12),
  /** Columns between where the hero stops at a fork or the stairs and the first door. */
  doorLead: z.number().int().min(4).max(40).default(12),
  /** Seconds a choice at a fork, the stairs or a room's feature waits before its best option is taken (0: it waits for a key). */
  fork: z
    .object({ seconds: z.number().min(0).max(60).default(FORK_DEFAULTS.seconds) })
    .default({ ...FORK_DEFAULTS }),
  /** Door kinds, most wanted first: the best door of a fork (`game/doors.ts`). */
  doorOrder: z.array(z.string()).default([...DD.doorOrder]),
  /** A rest spot is the best door with this share of life or less, or this share of mana or less; otherwise it comes after a fight. */
  rest: z
    .object({
      lifeAtMost: z.number().min(0).max(1).default(DD.rest.lifeAtMost),
      manaAtMost: z.number().min(0).max(1).default(DD.rest.manaAtMost),
    })
    .default({ ...DD.rest }),
  /** Columns between the hero and a room's feature (a shrine, a chest) where it stops to use it. */
  featureLead: z.number().int().min(0).max(12).default(1),
  /** An elite's life, damage and xp, as multiples of its base enemy's at the same depth (before its modifiers). */
  elite: z
    .object({
      life: z.number().min(1).max(10).default(ELITE_DEFAULTS.life),
      damage: z.number().min(1).max(10).default(ELITE_DEFAULTS.damage),
      xp: z.number().min(1).max(20).default(ELITE_DEFAULTS.xp),
    })
    .default({ ...ELITE_DEFAULTS }),
  /**
   * Bosses: columns between the hero and a boss when it enters (it waits unseen until then), seconds it stands
   * after entering before it fights, and where it waits in its room (a share of the room's width).
   */
  boss: z
    .object({
      entrance: z.number().int().min(4).max(50).default(BOSS_DEFAULTS.entrance),
      intro: z.number().min(0).max(5).default(BOSS_DEFAULTS.intro),
      at: z.number().min(0.2).max(0.8).default(BOSS_DEFAULTS.at),
    })
    .default({ ...BOSS_DEFAULTS }),
  /**
   * The sworn companion (`delve/companion.ts`): columns between it and the hero's back, rooms it stays down after it
   * falls (it returns on entering the `downRooms`-th room after), and the share of its life it returns with.
   */
  companion: z
    .object({
      gap: z.number().int().min(0).max(10).default(COMPANION_DEFAULTS.gap),
      downRooms: z.number().int().min(1).max(10).default(COMPANION_DEFAULTS.downRooms),
      returnLife: z.number().min(0.05).max(1).default(COMPANION_DEFAULTS.returnLife),
    })
    .default({ ...COMPANION_DEFAULTS }),
  /** Seconds after a potion before the next can be drunk (two presses never drink two by accident). */
  potionCooldown: z.number().min(0).max(30).default(1.5),
  /**
   * Skills and the potion that use themselves (`game/autoUse.ts`): a heal skill below `healBelow` of max life, the
   * potion below `potionBelow`; a shield, buff or summon when an enemy is within `supportReach` columns; a projectile
   * when one is within `projectileReach` (other attacks: their own range).
   */
  autoUse: z
    .object({
      healBelow: z.number().min(0).max(1).default(AD.healBelow),
      potionBelow: z.number().min(0).max(1).default(AD.potionBelow),
      supportReach: z.number().int().min(0).max(120).default(AD.supportReach),
      projectileReach: z.number().int().min(0).max(120).default(AD.projectileReach),
    })
    .default({ ...AD }),
  /** Drops: each rarity's relative chance, and the share of gold added per depth below the first. */
  loot: z
    .object({
      rarity: z
        .object({
          common: rarityWeight(RARITY_DEFAULTS.common),
          magic: rarityWeight(RARITY_DEFAULTS.magic),
          rare: rarityWeight(RARITY_DEFAULTS.rare),
          unique: rarityWeight(RARITY_DEFAULTS.unique),
        })
        .default({ ...RARITY_DEFAULTS }),
      goldPerDepth: z.number().min(0).max(10).default(LOOT_DEFAULTS.goldPerDepth),
    })
    .default({ rarity: { ...RARITY_DEFAULTS }, ...LOOT_DEFAULTS }),
  /**
   * Experience and levels (`game/xp.ts`): from level `l` to the next takes `xpBase × l^xpExponent` xp; `maxLevel`; skill
   * points per level above 1; gold one rank refunded at the Mentor costs, per hero level.
   */
  progression: z
    .object({
      xpBase: z.number().min(1).max(XP_LIMITS.maxBase).default(PD.xpBase),
      xpExponent: z.number().min(0).max(XP_LIMITS.maxExponent).default(PD.xpExponent),
      maxLevel: z.number().int().min(2).max(XP_LIMITS.maxLevel).default(PD.maxLevel),
      pointsPerLevel: z.number().int().min(0).max(10).default(PD.pointsPerLevel),
      refundGoldPerLevel: z.number().min(0).max(1000).default(PD.refundGoldPerLevel),
    })
    .default({ ...PD }),
  /**
   * What an item is worth to the town's vendors (`game/vendors.ts`): `(valueBase + valuePerIlvl × item level) ×` its
   * rarity's factor. Vendors buy at a share of it and sell at a multiple of it (their own data).
   */
  economy: z
    .object({
      valueBase: z.number().min(0).max(1e4).default(ED.valueBase),
      valuePerIlvl: z.number().min(0).max(1e4).default(ED.valuePerIlvl),
      rarity: z
        .object({
          common: rarityValue(ED.rarity.common),
          magic: rarityValue(ED.rarity.magic),
          rare: rarityValue(ED.rarity.rare),
          unique: rarityValue(ED.rarity.unique),
        })
        .default({ ...ED.rarity }),
    })
    .default({ valueBase: ED.valueBase, valuePerIlvl: ED.valuePerIlvl, rarity: { ...ED.rarity } }),
});
export type CoreConfig = z.infer<typeof CoreConfigSchema>;
