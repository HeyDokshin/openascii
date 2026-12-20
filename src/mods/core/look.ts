/**
 * The look of the game: named colours for the UI and the room backdrops, so screens and systems draw from one
 * palette instead of scattering literals.
 *
 * Conventions:
 * - Dark background (`shadow`), warm low-saturation colours: bone, rust, moss, torch, ash and stone. Only two
 *   colours may be strong: `blood` (danger, damage, low life) and `magic` (mana, spells, the one accent).
 *   Everything else stays under `NEON_LIMIT` (see `chroma`).
 * - Creatures colour themselves through their sprite palettes, by role (`body`, `shade`, `cloth`, `metal`, `wood`,
 *   `weapon`, `eye`, `glow`, `accent`, `blood`); recolours are `palettes` entries (`core:frost`, `core:plague`, ...).
 *   A role's base colour is the `core:base` palette.
 * - Backdrops are sparse and darker than anything that moves: a floor line on the creatures' anchor row, a few
 *   wall marks above it, torches and doors as sprites (`core:torch`, `core:door`, `core:stairs`) placed from room
 *   data. Backdrop cells use `BACKDROP` colours, which sit below every creature colour in brightness so a model
 *   always reads in front of the wall.
 */

/** Named colours (0xRRGGBB). */
export const LOOK = Object.freeze({
  /** Old bone, parchment: the main text colour. */
  bone: 0xd8cfb8,
  /** Rust and dried leather: frames, borders, labels. */
  rust: 0x8e4f30,
  /** Moss and verdigris: good news, healing, rest. */
  moss: 0x6a7a4a,
  /** Torchlight: highlights, the cursor, gold. */
  torch: 0xc8843c,
  /** Danger, damage, life. */
  blood: 0xb02a22,
  /** Mana, spells, rare things: the one magic accent. */
  magic: 0x7a62d0,
  /** The background. */
  shadow: 0x141210,
  /** Worked stone: walls, inactive text. */
  stone: 0x5a5650,
  /** Ash grey: hints, disabled entries. */
  ash: 0x8a857c,
});

export type LookColor = keyof typeof LOOK;

/** Colours of room backdrops: all darker than the creatures standing in front of them. */
export const BACKDROP = Object.freeze({
  /** Wall texture marks. */
  wall: 0x3a3530,
  /** Mortar lines and joints of masonry: barely above the background. */
  masonry: 0x26221e,
  /** The floor line under the creatures' feet. */
  floor: 0x5a5046,
  /** Cracks and pebbles on the floor line. */
  floorMark: 0x40382f,
  /** The mouth of a doorway or stair: near black. */
  opening: 0x0c0a08,
});

/** Glyphs of room backdrops: the floor line is one glyph repeated with marks mixed in; walls are sparse marks. */
export const BACKDROP_GLYPHS = Object.freeze({
  floor: '_',
  floorMarks: ".,_'",
  wallMarks: ".:'`",
});

/** Item names and glyphs by rarity: bone, a cold blue, old gold, and ember for the hand-made ones. */
export const RARITY_FG = Object.freeze({ common: LOOK.bone, magic: 0x7f96d0, rare: 0xd0b45a, unique: 0xd0743a });

/** The glyph of gold lying on the floor (in `torch`). */
export const GOLD_GLYPH = '$';

/** The look colours allowed to be strong; every other one stays under `NEON_LIMIT`. */
export const LOOK_STRONG: readonly LookColor[] = Object.freeze(['blood', 'magic']);

/**
 * Highest chroma (HSV saturation × value, which is (max − min) / 255 of the channels) a look colour may have;
 * above it a colour starts to read as neon on the dark background.
 */
export const NEON_LIMIT = 0.6;

/** HSV saturation × value of a 0xRRGGBB colour, 0..1. */
export function chroma(rgb: number): number {
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  return (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
}
