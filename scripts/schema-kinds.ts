/**
 * The registry kinds the modding guide documents, with the zod schemas their entries are validated
 * against. Read by `gen-schema-docs.mjs`; `tests/docs.test.ts` checks that this list matches the kinds
 * `core` and the SDK actually define, and that the guide's generated section is current.
 */

import { StatDefSchema } from '../src/engine/stats';
import { BackdropDefSchema, ClassDefSchema, DamageTypeDefSchema, DungeonDefSchema, EnemyDefSchema, RoomDefSchema, SkillDefSchema } from '../src/mods/core/game/defs';
import { BossDefSchema } from '../src/mods/core/game/bosses';
import { CompanionDefSchema } from '../src/mods/core/game/companion';
import { EnemyModifierDefSchema } from '../src/mods/core/game/elites';
import { RoomFeatureDefSchema } from '../src/mods/core/game/features';
import { AffixDefSchema, ItemBaseSchema, MaterialDefSchema, UniqueDefSchema } from '../src/mods/core/game/items';
import { LootTableDefSchema } from '../src/mods/core/game/loot';
import { SkillTreeSchema } from '../src/mods/core/game/progression';
import { TonicDefSchema, VendorDefSchema } from '../src/mods/core/game/vendors';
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
  { kind: 'damage_types', owner: 'core', schema: DamageTypeDefSchema },
  { kind: 'dungeons', owner: 'core', schema: DungeonDefSchema },
  { kind: 'rooms', owner: 'core', schema: RoomDefSchema },
  { kind: 'room_features', owner: 'core', schema: RoomFeatureDefSchema },
  { kind: 'backdrops', owner: 'core', schema: BackdropDefSchema },
  { kind: 'enemies', owner: 'core', schema: EnemyDefSchema },
  { kind: 'enemy_modifiers', owner: 'core', schema: EnemyModifierDefSchema },
  { kind: 'bosses', owner: 'core', schema: BossDefSchema },
  { kind: 'skills', owner: 'core', schema: SkillDefSchema },
  { kind: 'skill_trees', owner: 'core', schema: SkillTreeSchema },
  { kind: 'items', owner: 'core', schema: ItemBaseSchema },
  { kind: 'affixes', owner: 'core', schema: AffixDefSchema },
  { kind: 'uniques', owner: 'core', schema: UniqueDefSchema },
  { kind: 'materials', owner: 'core', schema: MaterialDefSchema },
  { kind: 'loot_tables', owner: 'core', schema: LootTableDefSchema },
  { kind: 'vendors', owner: 'core', schema: VendorDefSchema },
  { kind: 'tonics', owner: 'core', schema: TonicDefSchema },
  { kind: 'companions', owner: 'core', schema: CompanionDefSchema },
  { kind: 'ai', owner: 'core', schema: null, fn: '(world, entity) => void' },
  { kind: 'feature_handlers', owner: 'core', schema: null, fn: '(world, use) => void' },
  { kind: 'boss_moves', owner: 'core', schema: null, fn: '(world, call) => void' },
];
