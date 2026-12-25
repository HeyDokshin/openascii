/** Schemas of core's content kinds (data files and script-registered entries). Pure: no world access. */

import { EffectSpecSchema, IdSchema, RefSchema, TagSchema, z, type Id, type Tag } from '@openascii/sdk';
import { BACKDROP, BACKDROP_GLYPHS } from '../look';
import { ELITE_LIMITS } from './elites';
import { SKILL_SLOTS } from './hero';
import { hasNumericParam } from './skillParams';

/** 0xRRGGBB as a number, or a `"#rrggbb"` string (stored as the number). */
export const ColorSchema = z.union([
  z.number().int().min(0).max(0xffffff),
  z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'must be "#rrggbb"')
    .transform((s) => Number.parseInt(s.slice(1), 16)),
]);

/** Stat id → value; keys must be qualified ids (`core:life`). */
export const StatValuesSchema = z
  .record(z.string(), z.number().finite())
  .refine((r) => Object.keys(r).every((k) => IdSchema.safeParse(k).success), 'stat keys must be qualified ids like "core:life"');

/** Bounds of enemy and attack numbers (mod data is untrusted). Times are in seconds, distances in columns. */
export const COMBAT_LIMITS = Object.freeze({
  maxLife: 1e7,
  maxDamage: 1e6,
  /** Seconds between two attacks of one creature. */
  minInterval: 0.1,
  maxInterval: 30,
  maxWindup: 10,
  maxRange: 80,
  /** Columns per second: every enemy moves, so none can hold a room forever. */
  minSpeed: 1,
  maxSpeed: 60,
  maxProjectileSpeed: 120,
  maxXp: 1e7,
  maxArmour: 1e6,
  /** Seconds a hazard warns before it strikes, and its width. */
  maxWarn: 10,
  maxHazardWidth: 30,
  /** Effects one attack may carry. */
  maxEffects: 8,
});

const L = COMBAT_LIMITS;

/** A flying thing an attack looses at its target: its model and speed (columns per second). */
const ProjectileSchema = z.object({ sprite: IdSchema, speed: z.number().min(1).max(L.maxProjectileSpeed) });

/** The hero's attack (its damage comes from its stats). */
const HeroAttackSchema = z
  .object({
    /** Columns between the hero and its target at most (melee: the gap between them). */
    range: z.number().min(0).max(L.maxRange),
    /** Seconds from one attack to the next at attack speed 1. */
    interval: z.number().min(L.minInterval).max(L.maxInterval),
    /** Seconds from the start of an attack to the blow (or the release of the projectile). */
    windup: z.number().min(0).max(L.maxWindup),
    projectile: ProjectileSchema.optional(),
  })
  .refine((a) => a.windup <= a.interval, 'windup must not be longer than interval');

/** A hero class, chosen when a character is created and fixed. */
export const ClassDefSchema = z.object({
  name: z.string().min(1),
  /** One or two sentences shown when choosing a class. */
  description: z.string().default(''),
  /** Stat id → the hero's value at level 1 (set on the hero's StatBlock with `setBase`). */
  base: StatValuesSchema,
  /** Stat id → added to `base` per level above 1. */
  growth: StatValuesSchema.default({}),
  /** The hero's sprite model; the class's own id when absent (`core:warden` is drawn by `sprites/warden.sprite`). */
  sprite: IdSchema.optional(),
  /**
   * The hero's own attack until a weapon gives one: reach, pace and, for a class that strikes from afar, the
   * projectile. Its damage is the hero's damage stats (`core:damage_<type>`).
   */
  attack: HeroAttackSchema.default({ range: 2, interval: 1, windup: 0.3 }),
  /** The `skills` a new hero of the class has in its slots (keys 1–3), in order. */
  skills: z.array(IdSchema).max(SKILL_SLOTS).default([]),
});
export type ClassDef = z.infer<typeof ClassDefSchema>;

/**
 * A damage type. Each type `ns:name` has a damage stat `ns:damage_<name>` and a resistance stat `ns:resist_<name>`
 * (see `game/stats.ts`); a mod adding a type adds those two stats too.
 */
export const DamageTypeDefSchema = z.object({
  name: z.string().min(1),
  /** Colour of its damage numbers and effects. */
  color: ColorSchema,
});
export type DamageTypeDef = z.infer<typeof DamageTypeDefSchema>;

/** The kinds of room a fork's door can be labelled with (`door.<kind>` in the language files). */
export const ROOM_KINDS = ['fight', 'elite', 'shrine', 'treasure', 'cursed', 'rest', 'stairs', 'boss'] as const;
export type RoomKind = (typeof ROOM_KINDS)[number];

/** Columns a room may span. */
export const ROOM_WIDTH_LIMITS = Object.freeze({ min: 60, max: 240 });
/** Steps a floor may have (the generator clamps to this whatever the data says). */
export const FLOOR_ROOMS_LIMITS = Object.freeze({ min: 1, max: 30 });
/** Steps of a floor when a dungeon does not say. */
const DEFAULT_FLOOR_ROOMS: [number, number] = [5, 7];
/** The width of the plain stand-in rooms. */
const FALLBACK_ROOM_WIDTH = 100;

/** `[min, max]` of whole numbers within `lo..hi`, `min <= max`. */
const rangeOf = (lo: number, hi: number) =>
  z
    .tuple([z.number().int().min(lo).max(hi), z.number().int().min(lo).max(hi)])
    .refine(([a, b]) => a <= b, 'must be [min, max] with min <= max');

/** A room has at most `maxPacks` packs of at most `maxCount` enemies each (mod data is untrusted). */
export const PACK_LIMITS = Object.freeze({ maxPacks: 6, maxCount: 12 });

/** Modifiers of each enemy of an elite pack that does not say (every pack of an `elite` room is elite). */
export const DEFAULT_ELITE_MODIFIERS: Readonly<[number, number]> = Object.freeze([1, 2]);

/**
 * A group of enemies in a room: which (an id or a tag), how many, and where along the room (fractions of its width).
 * `elite`: every enemy of the pack is an elite with the same `[min, max]` modifiers (`enemy_modifiers`), drawn once
 * for the pack.
 */
const RoomPackSchema = z.object({
  enemies: RefSchema,
  count: rangeOf(1, PACK_LIMITS.maxCount),
  at: z
    .tuple([z.number().min(0).max(1), z.number().min(0).max(1)])
    .refine(([a, b]) => a <= b, 'must be [from, to] with from <= to'),
  elite: rangeOf(1, ELITE_LIMITS.maxModifiers).optional(),
});
export type RoomPack = z.infer<typeof RoomPackSchema>;

/** A room template: what the generator picks for a step of a floor. Referenced by dungeons through a tag. */
export const RoomDefSchema = z.object({
  kind: z.enum(ROOM_KINDS),
  /** Columns the room spans. */
  width: z.number().int().min(ROOM_WIDTH_LIMITS.min).max(ROOM_WIDTH_LIMITS.max),
  /** Enemy groups, there when the hero enters; a tag that matches nothing yields no enemies. In an `elite` room every pack is elite. */
  packs: z.array(RoomPackSchema).max(PACK_LIMITS.maxPacks).optional(),
  /** Enemy groups the room's feature lets loose (a cursed chest's), placed from the feature on (`at` of the room's width past it). */
  guardians: z.array(RoomPackSchema).max(PACK_LIMITS.maxPacks).optional(),
  /** A `room_features` entry (shrine, chest, …) standing in the room. */
  feature: RefSchema.optional(),
  /** Relative chance among the templates of the same kind; 0 never. */
  weight: z.number().min(0).default(1),
  /** The share of forks the template may be offered at (0..1); every fork when absent. */
  chance: z.number().min(0).max(1).optional(),
  /** The shallowest depth the template may appear on. */
  minDepth: z.number().int().min(1).optional(),
});
export type RoomDef = z.infer<typeof RoomDefSchema>;

/** Largest per-depth growth of life, damage and xp, and of item levels (with `depthScale`'s cap, depth maths stays finite). */
export const SCALING_MAX = 10;
export const ILVL_PER_DEPTH_MAX = 100;
const growth = (dflt: number, max = SCALING_MAX) => z.number().min(0).max(max).default(dflt);

/** A dungeon: a pool of rooms (by tag), a boss rhythm, floor length and how monsters grow with depth. */
export const DungeonDefSchema = z.object({
  name: z.string().min(1),
  /** The tag of the room templates this dungeon is built from. */
  rooms: TagSchema,
  /** Every `bossEvery`-th floor ends in a boss room; 0 = never. */
  bossEvery: z.number().int().min(0).default(5),
  /** Boss ids or tags, in the order the boss floors come. */
  bosses: z.array(RefSchema).default([]),
  /** Steps of a floor, `[min, max]`, the final stairs (or boss) step included. */
  floorRooms: rangeOf(FLOOR_ROOMS_LIMITS.min, FLOOR_ROOMS_LIMITS.max).default(DEFAULT_FLOOR_ROOMS),
  /** Per-depth growth (read by enemy and loot code): fraction added to life, damage and xp per depth above 1; item levels added per depth. */
  scaling: z
    .object({
      life: growth(0.12),
      damage: growth(0.08),
      ilvlPerDepth: growth(1.5, ILVL_PER_DEPTH_MAX),
      xp: growth(0.1),
    })
    .default({ life: 0.12, damage: 0.08, ilvlPerDepth: 1.5, xp: 0.1 }),
  /** What the rooms are drawn against. */
  backdrop: IdSchema,
  /** The palette the dungeon is drawn with; the sprite default when absent. */
  palette: IdSchema.optional(),
  /** The portal opens it once the hero has reached `depth` of `dungeon`; absent: open from the start. */
  unlock: z.object({ dungeon: IdSchema, depth: z.number().int().min(1) }).optional(),
});
export type DungeonDef = z.infer<typeof DungeonDefSchema>;

/** The id of the plain room of `kind` that stands in when a dungeon has no usable template. */
export const fallbackRoomId = (kind: RoomKind): Id => `core:fallback_${kind}` as Id;

/** The tag every non-boss enemy is expected to be in: what the plain stand-in fights draw from. */
const FALLBACK_ENEMIES = '#core:enemies' as Tag;
/** Enemy counts `[min, max]` in the plain stand-in fight and elite rooms, and of a plain cursed chest's guardians. */
const FALLBACK_PACK_COUNT: Partial<Record<RoomKind, [number, number]>> = { fight: [2, 4], elite: [2, 3] };
const FALLBACK_GUARDIANS: [number, number] = [2, 3];
/** The feature of the plain stand-in room of each kind that has one: what its door promises. */
const FALLBACK_FEATURE: Partial<Record<RoomKind, Id>> = {
  shrine: 'core:blessing_shrine' as Id,
  treasure: 'core:treasure_chest' as Id,
  cursed: 'core:cursed_chest' as Id,
  rest: 'core:campfire' as Id,
  stairs: 'core:stairs_down' as Id,
};

/**
 * A plain room of `kind`: what `fallbackRoomId(kind)` stands for. What its door promises and nothing else: a pack of
 * any enemies for a fight (elite ones for an elite pack), core's feature of its kind (a cursed chest's guardians of
 * any enemies).
 */
export function fallbackRoom(kind: RoomKind): RoomDef {
  const count = FALLBACK_PACK_COUNT[kind];
  const room: RoomDef = { kind, width: FALLBACK_ROOM_WIDTH, weight: 1 };
  if (count !== undefined) room.packs = [{ enemies: FALLBACK_ENEMIES, count, at: [0.3, 1], ...(kind === 'elite' ? { elite: [DEFAULT_ELITE_MODIFIERS[0], DEFAULT_ELITE_MODIFIERS[1]] } : {}) }];
  const feature = FALLBACK_FEATURE[kind];
  if (feature !== undefined) room.feature = feature;
  if (kind === 'cursed') room.guardians = [{ enemies: FALLBACK_ENEMIES, count: FALLBACK_GUARDIANS, at: [0, 0.3] }];
  return room;
}

/** Largest masonry course (rows) and brick (columns). */
const SCENE_MAX_COURSE = 8;
const SCENE_MAX_BRICK = 30;

/** Glyphs, at least one; each code point is one choice. */
const GlyphsSchema = z.string().min(1);

/** Bounds of a backdrop's layers (`rows` are screen rows of the scene, first and last of a band). */
export const LAYER_LIMITS = Object.freeze({
  motifs: 8,
  lines: 15,
  width: 24,
  gap: 80,
  bands: 4,
  /** Rows the deep and far layers and the wall's own motifs may use: the wall, under the ceiling's two rows and above the floor line. */
  far: Object.freeze([Object.freeze([3, 17] as const)]),
  /** Rows the near layer may use: under the ceiling and well below the feet (hazard marks lie on row 19). */
  near: Object.freeze([Object.freeze([1, 2] as const), Object.freeze([20, 23] as const)]),
  /** The most a near layer may move for each column the camera does. */
  scroll: 3,
});

/** The cell of a `props` motif that is a hole in the wall: the far and deep layers show through it. */
export const HOLE = '□';

/** A motif: 1..15 lines of at most 24 cells (`\n` between them), of visible characters; a space is see-through. */
const MotifSchema = z
  .string()
  .regex(/\S/, 'a motif needs a visible character')
  .refine((m) => !/(?![ \n])[\s\p{C}]/u.test(m), 'a motif holds visible characters, spaces and line breaks only')
  .refine((m) => m.split('\n').length <= LAYER_LIMITS.lines, `a motif has at most ${LAYER_LIMITS.lines} lines`)
  .refine((m) => m.split('\n').every((line) => [...line].length <= LAYER_LIMITS.width), `a motif's line has at most ${LAYER_LIMITS.width} cells`);

/**
 * A layer of whole motifs scattered along the corridor: beyond the wall (`sky`, `deep`, `far`), on it (`props`) or in front of
 * the fight (`near`). `density` is the share (0..1) of its places that hold a motif, `gap` the blank columns a place
 * has besides its widest motif (0, with motifs of one width and density 1: an unbroken picture). `color` draws every
 * character but those `tints` gives a colour of their own (a lit window, embers). `rows` are the bands of rows it may use: a motif
 * stands on the last row of the first band tall enough for it (blank lines in a motif count, so they lift it or keep
 * it out of a lower band). `scroll` is how far it moves for each column the camera does.
 */
export const LayerSchema = z
  .object({
    glyphs: z.array(MotifSchema).min(1).max(LAYER_LIMITS.motifs),
    density: z.number().min(0).max(1),
    color: ColorSchema,
    tints: z.record(z.string().refine((k) => [...k].length === 1, 'a tint is for one character'), ColorSchema).optional(),
    gap: z.number().int().min(0).max(LAYER_LIMITS.gap).default(2),
    rows: z
      .array(z.tuple([z.number().int(), z.number().int()]).refine(([from, to]) => from <= to, 'a band of rows is [first, last]'))
      .min(1)
      .max(LAYER_LIMITS.bands),
    scroll: z.number().min(0).max(LAYER_LIMITS.scroll).default(1),
  })
  .refine((l) => l.glyphs.every((m) => l.rows.some(([from, to]) => to - from + 1 >= m.split('\n').length)), 'every motif must fit in one of the bands of `rows`');
export type Layer = z.infer<typeof LayerSchema>;

/** Whether every band of `l` lies in one of `allowed`. */
const inRows = (l: Layer, allowed: readonly (readonly [number, number])[]): boolean => l.rows.every(([from, to]) => allowed.some(([a, b]) => from >= a && to <= b));

/** A layer beyond the wall: rows 3..17, slower than the camera (the slower, the farther off it looks). */
export const FarLayerSchema = LayerSchema.refine((l) => inRows(l, LAYER_LIMITS.far), 'a far layer uses rows 3..17 only').refine((l) => l.scroll <= 1, 'a far layer scrolls 0..1');
/** What stands on the wall itself: rows 3..17, moving with it. */
export const PropLayerSchema = LayerSchema.refine((l) => inRows(l, LAYER_LIMITS.far), 'props use rows 3..17 only').refine((l) => l.scroll === 1, 'props move with the wall (scroll 1)');
/** A layer in front of the fight: rows 1..2 and 20..23, with the ground (1) or faster than the camera. */
export const NearLayerSchema = LayerSchema.refine((l) => inRows(l, LAYER_LIMITS.near), 'a near layer uses rows 1..2 and 20..23 only').refine((l) => l.scroll >= 1, `a near layer scrolls 1..${LAYER_LIMITS.scroll}`);

/**
 * What a dungeon's rooms are drawn against: a ceiling, sparse wall marks, the floor line the creatures stand on, the
 * ground below it, and torches along the wall. Every cell is picked from the world column and row, so the walls
 * scroll with the corridor and look the same each time. Colours default to the look's backdrop colours, which sit
 * below every creature colour in brightness.
 */
export const BackdropDefSchema = z.object({
  /** Ceiling row glyphs (one picked per column). */
  ceiling: GlyphsSchema.default('▀'),
  /** Wall marks, and the share (0..1) of wall cells that get one. */
  wallMarks: GlyphsSchema.default(BACKDROP_GLYPHS.wallMarks),
  wallDensity: z.number().min(0).max(1).default(0.05),
  /** The floor line's glyph, its marks and the share of floor cells marked. */
  floor: GlyphsSchema.default(BACKDROP_GLYPHS.floor),
  floorMarks: GlyphsSchema.default(BACKDROP_GLYPHS.floorMarks),
  floorMarkDensity: z.number().min(0).max(1).default(0.15),
  /** Marks on the ground below the floor line, and their share. */
  groundMarks: GlyphsSchema.default('.,'),
  groundDensity: z.number().min(0).max(1).default(0.04),
  /**
   * Masonry drawn faintly over the wall: mortar lines every `course` rows (0 = none) and joints every `brick` columns,
   * shifted by half a brick on every other course.
   */
  masonry: z
    .object({ course: z.number().int().min(0).max(SCENE_MAX_COURSE).default(0), brick: z.number().int().min(2).max(SCENE_MAX_BRICK).default(8) })
    .default({ course: 0, brick: 8 }),
  /** Upright beams from ceiling to floor every this many columns (0 = none), e.g. a mine's timbering. */
  beamEvery: z.number().int().min(0).max(ROOM_WIDTH_LIMITS.max).default(0),
  colors: z
    .object({
      ceiling: ColorSchema.default(BACKDROP.wall),
      wall: ColorSchema.default(BACKDROP.wall),
      masonry: ColorSchema.default(BACKDROP.masonry),
      beam: ColorSchema.default(BACKDROP.wall),
      floor: ColorSchema.default(BACKDROP.floor),
      floorMark: ColorSchema.default(BACKDROP.floorMark),
      ground: ColorSchema.default(BACKDROP.floorMark),
    })
    .default({
      ceiling: BACKDROP.wall,
      wall: BACKDROP.wall,
      masonry: BACKDROP.masonry,
      beam: BACKDROP.wall,
      floor: BACKDROP.floor,
      floorMark: BACKDROP.floorMark,
      ground: BACKDROP.floorMark,
    }),
  /** A torch (`core:torch`) on the wall every this many columns of a room; 0 = none. */
  torchEvery: z.number().int().min(0).max(ROOM_WIDTH_LIMITS.max).default(36),
  /** The torches' palette (a palette name of the torch model, or a `palettes` entry); its first when absent. */
  torchPalette: z.string().min(1).optional(),
  /**
   * Whether the wall hides what is beyond it: `sky`, `deep` and `far` then show only through the holes (`HOLE`) of its
   * `props`. When false there is no wall in the way (a wood, a cavern): they show everywhere.
   */
  solid: z.boolean().default(false),
  /** Motifs beyond the wall, farthest first (each with a greater `scroll` than the one before; a moon stands still at 0); none when absent. */
  sky: FarLayerSchema.optional(),
  deep: FarLayerSchema.optional(),
  far: FarLayerSchema.optional(),
  /** Motifs on the wall, over its masonry, marks and beams: arches, windows, timber, trunks; none when absent. */
  props: PropLayerSchema.optional(),
  /** Motifs nearer than the fight, drawn last but never over a creature, a number or the HUD; none when absent. */
  near: NearLayerSchema.optional(),
});
export type BackdropDef = z.infer<typeof BackdropDefSchema>;

/**
 * An enemy's attack. Melee without `projectile` and `hazard`; `projectile`: loosed at the target, it hits the first
 * unit of the other side it reaches; `hazard`: a telegraphed spot under the target that warns for `warn` seconds,
 * then strikes whoever stands within `width` columns. `cast`: effects applied to whoever the attack damages (poison,
 * chill, …).
 */
export const EnemyAttackSchema = z
  .object({
    damage: z.number().min(0).max(L.maxDamage),
    type: IdSchema,
    interval: z.number().min(L.minInterval).max(L.maxInterval),
    range: z.number().min(0).max(L.maxRange),
    windup: z.number().min(0).max(L.maxWindup),
    projectile: ProjectileSchema.optional(),
    hazard: z.object({ warn: z.number().min(1 / 60).max(L.maxWarn), width: z.number().int().min(1).max(L.maxHazardWidth) }).optional(),
    cast: z.array(EffectSpecSchema).max(L.maxEffects).optional(),
  })
  .refine((a) => a.windup <= a.interval, 'windup must not be longer than interval')
  .refine((a) => a.projectile === undefined || a.hazard === undefined, 'an attack has a projectile or a hazard, not both');
export type EnemyAttack = z.infer<typeof EnemyAttackSchema>;

/** The ai an enemy without a usable one gets, by how it attacks. */
export const DEFAULT_AI = Object.freeze({ melee: 'core:melee' as Id, ranged: 'core:ranged' as Id, caster: 'core:caster' as Id });

/** The `ai`s that do more than walk and strike: what they do besides is in `delve/behaviours.ts`, with the enemy's `behaviour` numbers. */
export const BEHAVIOUR_AI = Object.freeze({
  bomber: 'core:bomber' as Id,
  splitter: 'core:splitter' as Id,
  lurker: 'core:lurker' as Id,
  charger: 'core:charger' as Id,
  warder: 'core:warder' as Id,
  mender: 'core:mender' as Id,
});

/** Bounds of the behaviours' numbers (mod data is untrusted), besides `COMBAT_LIMITS`. */
export const BEHAVIOUR_LIMITS = Object.freeze({
  /** Multiples of the attack's damage. */
  maxDamage: 10,
  /** Columns per second of a rush. */
  maxRush: 120,
  /** How many a splitter leaves, and the least share of its life each has. */
  maxSplit: 4,
  minShare: 0.05,
});

const B = BEHAVIOUR_LIMITS;
const seconds = (max: number, dflt: number) => z.number().min(0).max(max).default(dflt);
const columns = (dflt: number) => z.number().min(0).max(L.maxRange).default(dflt);
const shareOf = (dflt: number) => z.number().min(0).max(1).default(dflt);

/** The numbers of core's behaviours, each read by the `ai` of its kind; seconds and columns. */
const BehaviourSchema = z.object({
  /** `core:charger`: from how far it rushes, its wind-up, its pace, and how long it recovers. */
  charge: z.object({ from: columns(24), windup: seconds(L.maxWindup, 0.9), speed: z.number().min(L.minSpeed).max(B.maxRush).default(60), recover: seconds(L.maxInterval, 2.5) }).optional(),
  /** `core:bomber`: the hazard where it falls; `damage` times its attack's. */
  burst: z
    .object({
      width: z.number().int().min(1).max(L.maxHazardWidth).default(9),
      warn: z.number().min(1 / 60).max(L.maxWarn).default(0.6),
      damage: z.number().min(0).max(B.maxDamage).default(1.5),
    })
    .optional(),
  /** `core:warder`: the share of damage it takes off those behind it (a blow still does 1, also at a share of 1). */
  guard: z.object({ share: shareOf(0.5) }).optional(),
  /** `core:mender`: every so often a share of life to an ally below a share of its own, within range; how far it keeps from the hero. */
  mend: z.object({ every: z.number().min(L.minInterval).max(L.maxInterval).default(5), share: shareOf(0.2), below: shareOf(0.8), range: columns(30), keep: columns(16) }).optional(),
  /** `core:splitter`: how many it leaves, their shares of its life and damage, and their model (its own when absent). */
  split: z.object({ count: z.number().int().min(1).max(B.maxSplit).default(2), life: z.number().min(B.minShare).max(1).default(0.4), damage: shareOf(0.5), sprite: IdSchema.optional() }).optional(),
  /** `core:lurker`: how near the hero comes before it rises; its first blow's wind-up, and that blow's damage times its attack's. */
  lurk: z.object({ reach: columns(7), damage: z.number().min(0).max(B.maxDamage).default(2), windup: seconds(L.maxWindup, 0.5) }).optional(),
});
/** Every behaviour's numbers when the enemy's data does not say. */
export const BEHAVIOUR_DEFAULTS = Object.freeze(BehaviourSchema.parse({ charge: {}, burst: {}, guard: {}, mend: {}, split: {}, lurk: {} }) as Required<z.infer<typeof BehaviourSchema>>);

/**
 * A monster. Its numbers are those of depth 1; the dungeon's `scaling` grows life, damage and xp with depth.
 * Mechanics pick enemies by tag (`#core:undead`, …); every non-boss enemy should also be in `#core:enemies`.
 */
export const EnemyDefSchema = z.object({
  name: z.string().min(1),
  /** Its model. */
  sprite: IdSchema,
  /** A palette name of the model or a `palettes` entry (`core:frost`); the model's first when absent. */
  palette: z.string().min(1).optional(),
  life: z.number().min(1).max(L.maxLife),
  /** An `ai` entry: how it moves and when it attacks. */
  ai: IdSchema.default(DEFAULT_AI.melee),
  /** The numbers of its `ai`, when that is one of core's behaviours that has any. */
  behaviour: BehaviourSchema.optional(),
  attack: EnemyAttackSchema,
  /** Columns per second. */
  speed: z.number().min(L.minSpeed).max(L.maxSpeed),
  xp: z.number().min(0).max(L.maxXp),
  /** What it drops (a loot table; read once loot exists). */
  loot: RefSchema.optional(),
  /** Damage type id → resistance (a share), set on its `core:resist_<type>` stat. */
  resist: StatValuesSchema.optional(),
  armour: z.number().min(0).max(L.maxArmour).optional(),
  /** The particles a blow raises from it (an `emitters` entry): blood by default; bone dust, sparks, slime… */
  hitEmitter: IdSchema.default('core:blood' as Id),
});
export type EnemyDef = z.infer<typeof EnemyDefSchema>;

/**
 * Bounds of skill data (mod data is untrusted). Times in seconds, distances in columns; `maxDamage` is a multiple of
 * the caster's own blow, shield and heal amounts are shares of its max life.
 */
export const SKILL_LIMITS = Object.freeze({
  maxCost: 1000,
  maxCooldown: 120,
  maxWindup: 5,
  maxEffects: 8,
  maxRank: 20,
  maxDamage: 50,
  maxRange: 80,
  maxSeconds: 60,
  maxShield: 2,
  maxSummons: 4,
  maxProjectiles: 5,
  maxProjectileSpeed: COMBAT_LIMITS.maxProjectileSpeed,
  /** A buff's flat or percentage value, and its largest multiplier. */
  maxBuff: 1e4,
  maxBuffMul: 10,
});
const S = SKILL_LIMITS;

/** A number within `lo..hi`: refused outside it (`strict`, for data as it loads), or pulled into it (for params after rank scaling). */
const within = (lo: number, hi: number, strict: boolean) =>
  strict ? z.number().min(lo).max(hi) : z.number().finite().transform((v) => Math.min(hi, Math.max(lo, v)));

/**
 * The params of core's skill effects, refused out of bounds (`strict`) or pulled into them. Damage effects deal
 * `damage` times the caster's blow, as damage `type` when given (else as the blow's own types), and put `cast` on
 * whoever they damage; `emitter` is their burst.
 */
function skillEffectParams(strict: boolean) {
  const n = (lo: number, hi: number) => within(lo, hi, strict);
  const blow = {
    damage: n(0, S.maxDamage),
    type: IdSchema.optional(),
    cast: z.array(EffectSpecSchema).max(S.maxEffects).optional(),
    emitter: IdSchema.optional(),
  };
  const seconds = n(1 / 60, S.maxSeconds);
  const whole = (lo: number, hi: number) => (strict ? z.number().int().min(lo).max(hi) : z.number().finite().transform((v) => Math.min(hi, Math.max(lo, Math.round(v)))));
  return {
    /** Every foe within `range` columns of the caster. */
    'core:damage_area': z.object({ range: n(0, S.maxRange), ...blow }),
    /** The nearest foe within `range` columns. */
    'core:damage_target': z.object({ range: n(0, S.maxRange), ...blow }),
    /** `count` projectiles of model `sprite` (palette `palette`) loosed at the foes at `speed` columns per second. */
    'core:projectile': z.object({
      sprite: IdSchema,
      palette: z.string().min(1).optional(),
      speed: n(1, S.maxProjectileSpeed),
      count: whole(1, S.maxProjectiles).default(1),
      ...blow,
    }),
    /** Absorbs `amount` (a share of max life) of damage for `seconds`. */
    'core:shield': z.object({ amount: n(0, S.maxShield), seconds }),
    /** Heals `share` of max life. */
    'core:heal': z.object({ share: n(0, 1) }),
    /** A stat modifier for `seconds`. */
    'core:buff': z
      .object({ stat: IdSchema, op: z.enum(['flat', 'add_pct', 'mul']), value: n(-S.maxBuff, S.maxBuff), seconds })
      .refine((b) => b.op !== 'mul' || (b.value > 0 && b.value <= S.maxBuffMul), `a "mul" buff's value must be above 0 and at most ${S.maxBuffMul}`),
    /** `count` allies of `enemies` entry `enemy` at the caster's side for `seconds`. */
    'core:summon': z.object({ enemy: IdSchema, count: whole(1, S.maxSummons).default(1), seconds }),
    /** The target stands helpless for `seconds`. */
    'core:stun': z.object({ seconds }),
    /** Cast by the hero's companion: blows aimed at the hero land on it for `seconds` (`delve/companion.ts`); by anyone else, nothing. */
    'core:taunt': z.object({ seconds }),
  } as const;
}

/** Core's skill effect ids → their params, refused out of bounds (checked when skill data loads). */
export const SKILL_EFFECT_PARAMS = skillEffectParams(true);
/** The same, pulled into bounds (read by the handlers, after rank scaling). */
export const SKILL_EFFECT_PARAMS_CLAMPED = skillEffectParams(false);
export type SkillEffectId = keyof typeof SKILL_EFFECT_PARAMS;

export const isCoreSkillEffect = (id: string): id is SkillEffectId => Object.hasOwn(SKILL_EFFECT_PARAMS, id);

/**
 * An active skill, cast with a key (1–3) when slotted. It costs `cost` mana, winds up for `windup` seconds (the
 * hero's `anim` action is played so its `hit` frame shows then), then its `effects` land in order, from the caster;
 * then it cools down for `cooldown` seconds. `ranks.perRank` adds to the named numeric params of its effects per rank
 * above 1. `class`: the class (an id or a tag of classes) whose mentor teaches it.
 */
export const SkillDefSchema = z
  .object({
    name: z.string().min(1),
    desc: z.string().default(''),
    class: RefSchema.optional(),
    cost: z.number().min(0).max(S.maxCost),
    cooldown: z.number().min(0).max(S.maxCooldown),
    windup: z.number().min(0.02).max(S.maxWindup).default(0.3),
    anim: z.enum(['attack', 'cast']).default('cast'),
    effects: z.array(EffectSpecSchema).min(1).max(S.maxEffects),
    ranks: z.object({ perRank: z.record(z.string(), z.number().finite().min(-S.maxBuff).max(S.maxBuff)) }).optional(),
    /** One or two glyphs shown in the HUD. */
    icon: z.string().refine((s) => [...s].length >= 1 && [...s].length <= 2, 'must be one or two glyphs'),
    /** The icon's colour; the magic accent when absent. */
    color: ColorSchema.optional(),
    /** Particles raised at the caster during the wind-up (an `emitters` entry). */
    emitter: IdSchema.optional(),
  })
  .superRefine((def, ctx) => {
    for (const key of Object.keys(def.ranks?.perRank ?? {}))
      if (!hasNumericParam(def.effects, key)) ctx.addIssue({ code: 'custom', path: ['ranks', 'perRank', key], message: 'names no numeric param of any effect (nor of one they cast)' });
    def.effects.forEach((spec, i) => {
      if (!isCoreSkillEffect(spec.effect)) return;
      const r = SKILL_EFFECT_PARAMS[spec.effect].safeParse(spec.params ?? {});
      if (!r.success)
        for (const issue of r.error.issues) ctx.addIssue({ code: 'custom', path: ['effects', i, 'params', ...issue.path.map(String)], message: issue.message });
    });
  });
export type SkillDef = z.infer<typeof SkillDefSchema>;
