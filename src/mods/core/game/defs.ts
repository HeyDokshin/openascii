/** Schemas of core's content kinds (data files and script-registered entries). Pure: no world access. */

import { IdSchema, RefSchema, TagSchema, z, type Id, type Tag } from '@openascii/sdk';
import { BACKDROP, BACKDROP_GLYPHS } from '../look';

/** 0xRRGGBB as a number, or a `"#rrggbb"` string (stored as the number). */
export const ColorSchema = z.union([
  z.number().int().min(0).max(0xffffff),
  z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'must be "#rrggbb"')
    .transform((s) => Number.parseInt(s.slice(1), 16)),
]);

/** Stat id → value; keys must be qualified ids (`core:life`). */
const StatValuesSchema = z
  .record(z.string(), z.number().finite())
  .refine((r) => Object.keys(r).every((k) => IdSchema.safeParse(k).success), 'stat keys must be qualified ids like "core:life"');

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

/** A group of enemies in a room: which (an id or a tag), how many, and where along the room (fractions of its width). */
const RoomPackSchema = z.object({
  enemies: RefSchema,
  count: rangeOf(1, 50),
  at: z
    .tuple([z.number().min(0).max(1), z.number().min(0).max(1)])
    .refine(([a, b]) => a <= b, 'must be [from, to] with from <= to'),
});

/** A room template: what the generator picks for a step of a floor. Referenced by dungeons through a tag. */
export const RoomDefSchema = z.object({
  kind: z.enum(ROOM_KINDS),
  /** Columns the room spans. */
  width: z.number().int().min(ROOM_WIDTH_LIMITS.min).max(ROOM_WIDTH_LIMITS.max),
  /** Enemy groups; a tag that matches nothing yields no enemies. */
  packs: z.array(RoomPackSchema).optional(),
  /** A `room_features` entry (shrine, chest, …) standing in the room. */
  feature: RefSchema.optional(),
  /** Relative chance among the templates of the same kind; 0 never. */
  weight: z.number().min(0).default(1),
  /** The shallowest depth the template may appear on. */
  minDepth: z.number().int().min(1).optional(),
});
export type RoomDef = z.infer<typeof RoomDefSchema>;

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
      life: z.number().min(0).default(0.12),
      damage: z.number().min(0).default(0.08),
      ilvlPerDepth: z.number().min(0).default(1.5),
      xp: z.number().min(0).default(0.1),
    })
    .default({ life: 0.12, damage: 0.08, ilvlPerDepth: 1.5, xp: 0.1 }),
  /** What the rooms are drawn against. */
  backdrop: IdSchema,
  /** The palette the dungeon is drawn with; the sprite default when absent. */
  palette: IdSchema.optional(),
});
export type DungeonDef = z.infer<typeof DungeonDefSchema>;

/** The id of the plain room of `kind` that stands in when a dungeon has no usable template. */
export const fallbackRoomId = (kind: RoomKind): Id => `core:fallback_${kind}` as Id;

/** The tag every non-boss enemy is expected to be in: what the plain stand-in fights draw from. */
const FALLBACK_ENEMIES = '#core:enemies' as Tag;
/** Enemy counts `[min, max]` in the plain stand-in fight and elite rooms. */
const FALLBACK_PACK_COUNT: Partial<Record<RoomKind, [number, number]>> = { fight: [2, 4], elite: [3, 5] };

/** A plain room of `kind` (a pack of any enemies for fights, nothing else): what `fallbackRoomId(kind)` stands for. */
export function fallbackRoom(kind: RoomKind): RoomDef {
  const count = FALLBACK_PACK_COUNT[kind];
  const room: RoomDef = { kind, width: FALLBACK_ROOM_WIDTH, weight: 1 };
  if (count !== undefined) room.packs = [{ enemies: FALLBACK_ENEMIES, count, at: [0.3, 1] }];
  return room;
}

/** Largest masonry course (rows) and brick (columns). */
const SCENE_MAX_COURSE = 8;
const SCENE_MAX_BRICK = 30;

/** Glyphs, at least one; each code point is one choice. */
const GlyphsSchema = z.string().min(1);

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
});
export type BackdropDef = z.infer<typeof BackdropDefSchema>;
