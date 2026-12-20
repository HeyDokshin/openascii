/** Schemas of core's content kinds (data files and script-registered entries). Pure: no world access. */

import { IdSchema, z } from '@openascii/sdk';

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
