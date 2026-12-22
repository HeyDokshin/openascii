/** What core's screens share for one simulation: the mod's api. Created once by core's entry. And the display setting they all read. */

import { DISPLAY_SETTINGS, DisplaySettingsSchema, type ModApi } from '@openascii/sdk';
import { CoreConfigSchema } from './config';
import { defineDelveComponents } from './delve/components';
import { createDelveContext } from './delve/context';
import { AiHandlerSchema } from './delve/ai';
import { BackdropDefSchema, ClassDefSchema, DamageTypeDefSchema, DungeonDefSchema, EnemyDefSchema, RoomDefSchema, SkillDefSchema } from './game/defs';
import { CompanionDefSchema } from './game/companion';
import { EnemyModifierDefSchema } from './game/elites';
import { RoomFeatureDefSchema } from './game/features';
import { AffixDefSchema, ItemBaseSchema, MaterialDefSchema, UniqueDefSchema } from './game/items';
import { FeatureHandlerSchema } from './delve/features';
import { BossMoveHandlerSchema } from './delve/boss';
import { BossDefSchema } from './game/bosses';
import { LootTableDefSchema } from './game/loot';
import { SkillTreeSchema } from './game/progression';
import { TonicDefSchema, VendorDefSchema } from './game/vendors';

export interface Core {
  readonly api: ModApi;
}

/** Whether the player asked for reduced motion (`$display`); screens read it when they open and when they are back on top. */
export function reducedMotion(c: Core): boolean {
  const display = DisplaySettingsSchema.safeParse(c.api.settings.get(DISPLAY_SETTINGS));
  return display.success && display.data.reducedMotion;
}

/**
 * Defines core's registry kinds (`classes`, `damage_types`, `dungeons`, `rooms`, `room_features`, `backdrops`, `enemies`,
 * `enemy_modifiers`, `bosses`, `skills`, `skill_trees`, the loot's `items`, `affixes`, `uniques`, `materials` and `loot_tables`, and `ai`,
 * `feature_handlers` and `boss_moves`, whose entries are functions; the hub's `vendors` and `tonics`; stats go into the SDK's `stats`), its settings, and the delve's
 * components and context on the api's simulation.
 */
export function createCore(api: ModApi): Core {
  api.registries.define('classes', ClassDefSchema);
  api.registries.define('damage_types', DamageTypeDefSchema);
  api.registries.define('dungeons', DungeonDefSchema);
  api.registries.define('rooms', RoomDefSchema);
  api.registries.define('room_features', RoomFeatureDefSchema);
  api.registries.define('backdrops', BackdropDefSchema);
  api.registries.define('enemies', EnemyDefSchema);
  api.registries.define('enemy_modifiers', EnemyModifierDefSchema);
  api.registries.define('skills', SkillDefSchema);
  api.registries.define('skill_trees', SkillTreeSchema);
  api.registries.define('items', ItemBaseSchema);
  api.registries.define('affixes', AffixDefSchema);
  api.registries.define('uniques', UniqueDefSchema);
  api.registries.define('materials', MaterialDefSchema);
  api.registries.define('loot_tables', LootTableDefSchema);
  api.registries.define('ai', AiHandlerSchema);
  api.registries.define('feature_handlers', FeatureHandlerSchema);
  api.registries.define('bosses', BossDefSchema);
  api.registries.define('boss_moves', BossMoveHandlerSchema);
  api.registries.define('vendors', VendorDefSchema);
  api.registries.define('tonics', TonicDefSchema);
  api.registries.define('companions', CompanionDefSchema);
  const core: Core = { api };
  defineDelveComponents(api.world.entities);
  createDelveContext(core, api.config.define(CoreConfigSchema));
  return core;
}
