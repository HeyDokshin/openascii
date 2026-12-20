/**
 * Experience and levels. A hero holds its level and the experience gathered into it (`HeroSave.level`, `xp`);
 * `xpForLevel(l)` more takes it from level `l` to `l + 1`. Experience comes from what dies in a delve (each enemy's
 * `xp`, grown with depth; elites and bosses give more) and goes into the hero at once, inside the simulation: the same
 * delve gives the same level-ups on the same ticks whatever the game speed. Pure: no world access, no imports of
 * other game modules (the hero save's migration uses it).
 */

/** The numbers of the curve and of what a level gives (core's `progression` settings). */
export interface ProgressionConfig {
  /** Experience from level 1 to 2; from level `l` it is `xpBase × l^xpExponent`, rounded. */
  xpBase: number;
  xpExponent: number;
  /** The highest level; experience stops counting there. */
  maxLevel: number;
  /** Skill points each level above 1 gives. */
  pointsPerLevel: number;
  /** Gold one refunded rank costs at the Mentor, per hero level. */
  refundGoldPerLevel: number;
}

/**
 * The first numbers (a balance pass follows). A hero who plays a floor through gathers about 90 xp on the first
 * floors, 400 with the boss of the fifth, 200–350 on floors 6–9 and 700–900 with the tenth: this curve gives about a
 * level a floor on the first three or four, level 5 after the first boss, and a level every one to two floors past it.
 */
export const PROGRESSION_DEFAULTS: Readonly<ProgressionConfig> = Object.freeze({
  xpBase: 50,
  xpExponent: 1.25,
  maxLevel: 60,
  pointsPerLevel: 1,
  refundGoldPerLevel: 5,
});

/** Bounds of the curve's settings. */
export const XP_LIMITS = Object.freeze({ maxLevel: 200, maxBase: 1e6, maxExponent: 4 });

/** Experience from `level` to the next; Infinity at (or past) the highest level. At least 1. */
export function xpForLevel(level: number, cfg: ProgressionConfig): number {
  if (!(level < cfg.maxLevel)) return Infinity;
  return Math.max(1, Math.round(cfg.xpBase * Math.max(1, level) ** cfg.xpExponent));
}

/**
 * Adds `amount` experience to `h` (its `level` and `xp` into it): every level whose experience is reached is taken,
 * several at once if need be, and what is left over counts into the next. At the highest level experience stops
 * (`xp` stays 0). A non-finite or non-positive amount does nothing. Returns how many levels were reached (allocates
 * nothing: it runs on every kill).
 */
export function grantXp(h: { level: number; xp: number }, amount: number, cfg: ProgressionConfig): number {
  if (!(amount > 0) || !Number.isFinite(amount)) return 0;
  let levels = 0;
  h.xp += amount;
  for (let need = xpForLevel(h.level, cfg); h.xp >= need; need = xpForLevel(h.level, cfg)) {
    h.xp -= need;
    h.level++;
    levels++;
  }
  if (h.level >= cfg.maxLevel) h.xp = 0;
  return levels;
}

/** Skill points a hero of `level` has earned: `pointsPerLevel` for each level above 1. */
export const pointsEarned = (level: number, cfg: ProgressionConfig): number => Math.max(0, Math.floor(level) - 1) * Math.max(0, Math.floor(cfg.pointsPerLevel));
