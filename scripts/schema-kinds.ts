/**
 * The registry kinds the modding guide documents, with the zod schemas their entries are validated
 * against. Read by `gen-schema-docs.mjs`; `tests/docs.test.ts` checks that this list matches the kinds
 * `core` and the SDK actually define, and that the guide's generated section is current.
 */

import { StatDefSchema } from '../src/engine/stats';
import { TreeDefSchema } from '../src/mods/core/meta/tree';
import {
  BiomeDefSchema,
  BossDefSchema,
  ClassDefSchema,
  EnemyDefSchema,
  HazardDefSchema,
  PickupDefSchema,
  RunDefSchema,
  SegmentDefSchema,
  SynergyDefSchema,
  UpgradeDefSchema,
  WeaponDefSchema,
} from '../src/mods/core/run/defs';
import { EffectSpecSchema, EmitterDefSchema, IdSchema, PaletteDefSchema, RefSchema, TagSchema, TweenPresetSchema, type z } from '../src/sdk/index';

export interface SchemaKind {
  kind: string;
  /** The mod (or `sdk`) that defines the kind. */
  owner: string;
  /** null for kinds whose entries are functions, which only scripts can add. */
  schema: z.ZodType | null;
  /** For function kinds: the function's signature. */
  fn?: string;
  /** For function kinds: how a script adds one (default `api.registries.add`). */
  register?: string;
  /** Shown instead of a listing, for kinds whose entries come from elsewhere (e.g. `.sprite` files). */
  note?: string;
}

/** Schemas shown by name instead of by their structure. */
export const NAMED_SCHEMAS: ReadonlyMap<z.ZodType, string> = new Map<z.ZodType, string>([
  [IdSchema, 'id'],
  [TagSchema, 'tag'],
  [RefSchema, 'id or tag'],
  [EffectSpecSchema, 'effect'],
]);

export const SCHEMA_KINDS: readonly SchemaKind[] = [
  { kind: 'stats', owner: 'sdk', schema: StatDefSchema },
  { kind: 'effects', owner: 'sdk', schema: null, fn: '(world, target, params, stacks) => void', register: 'api.effects.register' },
  {
    kind: 'sprites',
    owner: 'sdk',
    schema: null,
    note: 'Models read from the mod\'s `sprites/<name>.sprite` files (see [Sprites](#sprites)); data files and scripts cannot add these.',
  },
  { kind: 'palettes', owner: 'sdk', schema: PaletteDefSchema },
  { kind: 'emitters', owner: 'sdk', schema: EmitterDefSchema },
  {
    kind: 'sprite_effects',
    owner: 'sdk',
    schema: null,
    note: 'An object `{ apply(code, fg, cell, t, param, role) => number, glyph?(code, cell, t, param) => number, ticks }` (`ticks` a whole number, 0 = until removed), added by a script with `api.registries.add`; data files cannot add these. Core adds the built-ins (see [Sprites](#sprites)).',
  },
  { kind: 'tweens', owner: 'sdk', schema: TweenPresetSchema },
  { kind: 'classes', owner: 'core', schema: ClassDefSchema },
  { kind: 'biomes', owner: 'core', schema: BiomeDefSchema },
  { kind: 'enemies', owner: 'core', schema: EnemyDefSchema },
  { kind: 'behaviors', owner: 'core', schema: null, fn: '(world, enemy) => void' },
  { kind: 'weapons', owner: 'core', schema: WeaponDefSchema },
  { kind: 'segments', owner: 'core', schema: SegmentDefSchema },
  { kind: 'pickups', owner: 'core', schema: PickupDefSchema },
  { kind: 'hazards', owner: 'core', schema: HazardDefSchema },
  { kind: 'upgrades', owner: 'core', schema: UpgradeDefSchema },
  { kind: 'synergies', owner: 'core', schema: SynergyDefSchema },
  { kind: 'bosses', owner: 'core', schema: BossDefSchema },
  { kind: 'runs', owner: 'core', schema: RunDefSchema },
  { kind: 'trees', owner: 'core', schema: TreeDefSchema },
];
