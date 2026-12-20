/** Schemas of core's content kinds (data files and script-registered entries). */

import { EffectSpecSchema, IdSchema, RefSchema, TagSchema, z, type World } from '@openascii/sdk';

const Char = z.string().refine((s) => [...s].length === 1, 'must be a single character');

/** 0xRRGGBB as a number, or a `"#rrggbb"` string (stored as the number). */
export const ColorSchema = z.union([
  z.number().int().min(0).max(0xffffff),
  z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'must be "#rrggbb"')
    .transform((s) => Number.parseInt(s.slice(1), 16)),
]);

export const BiomeDefSchema = z.object({
  name: z.string().min(1),
  /** Cells per second everything that scrolls moves left. */
  scrollSpeed: z.number().finite().positive(),
  /** Cells of segments planned before the boss. */
  length: z.number().finite().positive(),
  /** Tag of the segments this biome is built from. */
  segments: TagSchema,
  /** The `bosses` entry fought once `length` cells are travelled (an unknown id: the biome is cleared without a fight). */
  boss: IdSchema,
  /** Role → colour, e.g. `enemy`, `hazard`, `projectile`, `xp`, `coin`, `heal`. */
  palette: z.record(z.string(), ColorSchema),
  /** Difficulty at the biome's start and end; segments need `minDifficulty` ≤ the current value. */
  difficulty: z.tuple([z.number().finite(), z.number().finite()]),
});
export type BiomeDef = z.infer<typeof BiomeDefSchema>;

/** A boss: multi-cell art fought at the end of a biome, whose behaviour changes with its hp. */
export const BossDefSchema = z.object({
  name: z.string().min(1),
  /** Art rows, drawn from its lane's row downward; spaces are transparent. */
  glyphs: z.array(z.string().min(1)).min(1),
  /** Colour; default: the biome palette's `boss`. */
  fg: ColorSchema.optional(),
  hp: z.number().finite().positive(),
  /** Lane its art starts on. */
  lane: z.number().int().min(0).default(0),
  /** Lanes it occupies for collisions, as offsets from `lane`. */
  lanes: z.array(z.number().int()).min(1).default([0]),
  /** XP in each shard of the burst it drops on death, one shard per lane. */
  xp: z.number().finite().min(0).default(0),
  /** Enemies `core:summon` calls (an id or a tag). */
  summon: RefSchema.optional(),
  /**
   * `behavior` (a `behaviors` entry) runs while hp / max hp is below `below`; the deepest such phase wins,
   * the first one applies before any does. Kept sorted by `below`, highest first.
   */
  phases: z
    .array(z.object({ below: z.number().finite().gt(0).max(1), behavior: IdSchema }))
    .min(1)
    .transform((ps) => [...ps].sort((a, b) => b.below - a.below)),
});
export type BossDef = z.infer<typeof BossDefSchema>;

/** A run: the biomes played in order, each ending with its boss. */
export const RunDefSchema = z.object({
  name: z.string().min(1),
  biomes: z.array(IdSchema).min(1),
});
export type RunDef = z.infer<typeof RunDefSchema>;

export const ClassDefSchema = z.object({
  name: z.string().min(1),
  /** One or two sentences shown when choosing a class. */
  description: z.string().default(''),
  /** One character drawn for the hero. */
  glyph: Char,
  /** Stat id → base value, applied with `setBase`. */
  baseStats: z.record(z.string(), z.number().finite()).refine(
    (r) => Object.keys(r).every((k) => IdSchema.safeParse(k).success),
    'stat keys must be qualified ids like "core:max_hp"',
  ),
  startingWeapons: z.array(IdSchema),
  abilities: z.array(IdSchema),
  /** The `trees` entry of permanent upgrades bought for characters of this class. */
  tree: IdSchema,
});
export type ClassDef = z.infer<typeof ClassDefSchema>;

export const EnemyDefSchema = z.object({
  glyph: Char,
  /** Colour; default: the biome palette's `enemy`. */
  fg: ColorSchema.optional(),
  hp: z.number().finite().positive(),
  /** Own leftward speed in cells/second, on top of the biome scroll. */
  speed: z.number().finite().min(0),
  contactDamage: z.number().finite().min(0),
  /** XP in the shard it drops. */
  xp: z.number().finite().min(0),
  /** Coins in the coin it may drop. */
  coin: z.number().finite().min(0),
  /** A `behaviors` entry run every tick. */
  behavior: IdSchema,
  tags: z.array(TagSchema).optional(),
});
export type EnemyDef = z.infer<typeof EnemyDefSchema>;

/** A behaviour: runs once per tick for each enemy that names it. */
export type Behavior = (w: World, enemy: number) => void;
export const BehaviorSchema = z.custom<Behavior>((v) => typeof v === 'function', 'a behavior must be a function');

export const WeaponDefSchema = z.object({
  cooldownTicks: z.number().finite().positive(),
  damage: z.number().finite().min(0),
  projectile: z.object({
    glyph: Char,
    /** Cells/second to the right. */
    speed: z.number().finite().positive(),
    /** Extra enemies one projectile can hit. */
    pierce: z.number().int().min(0),
  }),
  /** `lane`: only enemies in the hero's lane; `nearest`: the nearest enemy ahead, down its lane. */
  targeting: z.enum(['lane', 'nearest']),
  /** `levels[n]`: effects applied when the weapon goes from level n + 1 to n + 2; max level is `levels.length + 1`. */
  levels: z.array(z.array(EffectSpecSchema)),
  /** At max level, while the hero owns `requires` (an upgrade id, or any upgrade carrying that tag), becomes `id`. */
  evolvesTo: z.object({ id: IdSchema, requires: RefSchema }).optional(),
});
export type WeaponDef = z.infer<typeof WeaponDefSchema>;

export const PickupKindSchema = z.enum(['xp', 'coin', 'heal']);
export type PickupKind = z.infer<typeof PickupKindSchema>;

export const PickupDefSchema = z.object({
  glyph: Char,
  /** Colour; default: the biome palette entry named after `kind`. */
  fg: ColorSchema.optional(),
  kind: PickupKindSchema,
  amount: z.number().finite().positive(),
});
export type PickupDef = z.infer<typeof PickupDefSchema>;

export const HazardDefSchema = z.object({
  glyph: Char,
  /** Colour; default: the biome palette's `hazard`. */
  fg: ColorSchema.optional(),
  /** Dealt once, the first time the hero touches it. */
  contactDamage: z.number().finite().min(0),
});
export type HazardDef = z.infer<typeof HazardDefSchema>;

export const SpawnKindSchema = z.enum(['enemy', 'hazard', 'pickup']);
export type SpawnKind = z.infer<typeof SpawnKindSchema>;

export const SegmentDefSchema = z
  .object({
    /** Cells of world this segment spans. */
    length: z.number().finite().positive(),
    /** Relative pick weight among the segments that qualify. */
    weight: z.number().finite().positive().default(1),
    /** Picked only once the biome's difficulty has reached this. */
    minDifficulty: z.number().finite().default(0),
    spawns: z.array(
      z.object({
        /** Cells from the segment's start. */
        at: z.number().finite().min(0),
        lane: z.union([z.number().int().min(0), z.literal('any')]),
        ref: RefSchema,
        kind: SpawnKindSchema,
      }),
    ),
  })
  .refine((s) => s.spawns.every((sp) => sp.at < s.length), 'every spawn needs at < length')
  // Spawning walks the list in order, so keep it sorted by `at` (patches may append anywhere).
  .transform((s) => ({ ...s, spawns: [...s.spawns].sort((a, b) => a.at - b.at) }));
export type SegmentDef = z.infer<typeof SegmentDefSchema>;

export const RaritySchema = z.enum(['common', 'rare', 'epic']);
export type Rarity = z.infer<typeof RaritySchema>;

/** An in-run upgrade offered on level-up; taking it again adds a stack (up to `maxStacks`). */
export const UpgradeDefSchema = z.object({
  name: z.string().min(1),
  desc: z.string(),
  rarity: RaritySchema,
  /** Relative offer weight, before the rarity factor. */
  weight: z.number().finite().min(0).default(1),
  maxStacks: z.number().int().min(1).default(1),
  /** Counted by synergies and matched by tag refs in `requires` / `excludes` / weapon `evolvesTo`. */
  tags: z.array(TagSchema).default([]),
  /** Offered only while every ref is owned (an id, or any owned upgrade carrying the tag). */
  requires: z.array(RefSchema).optional(),
  /** Not offered while any ref is owned; owned upgrades' `excludes` also rule this one out. */
  excludes: z.array(RefSchema).optional(),
  /** A weapon id or tag: offered only while the hero owns a matching weapon below its max level (for upgrades that level weapons). */
  requiresWeapon: RefSchema.optional(),
  /** Applied on every take, with `stacks` = the new total. */
  effects: z.array(EffectSpecSchema),
});
export type UpgradeDef = z.infer<typeof UpgradeDefSchema>;

/** Applied once, when the hero first owns `threshold` distinct upgrades carrying `tag`. */
export const SynergyDefSchema = z.object({
  name: z.string().min(1),
  tag: TagSchema,
  threshold: z.number().int().min(1),
  effects: z.array(EffectSpecSchema),
});
export type SynergyDef = z.infer<typeof SynergyDefSchema>;
