/** What core's screens share for one simulation: the mod's api. Created once by core's entry. */

import type { ModApi } from '@openascii/sdk';
import { CoreConfigSchema } from './config';
import { defineDelveComponents } from './delve/components';
import { createDelveContext } from './delve/context';
import { AiHandlerSchema } from './delve/ai';
import { BackdropDefSchema, ClassDefSchema, DamageTypeDefSchema, DungeonDefSchema, EnemyDefSchema, RoomDefSchema, SkillDefSchema } from './game/defs';

export interface Core {
  readonly api: ModApi;
}

/**
 * Defines core's registry kinds (`classes`, `damage_types`, `dungeons`, `rooms`, `backdrops`, `enemies`, `skills`, and `ai`, whose
 * entries are functions; stats go into the SDK's `stats`), its settings, and the delve's components and context on
 * the api's simulation.
 */
export function createCore(api: ModApi): Core {
  api.registries.define('classes', ClassDefSchema);
  api.registries.define('damage_types', DamageTypeDefSchema);
  api.registries.define('dungeons', DungeonDefSchema);
  api.registries.define('rooms', RoomDefSchema);
  api.registries.define('backdrops', BackdropDefSchema);
  api.registries.define('enemies', EnemyDefSchema);
  api.registries.define('skills', SkillDefSchema);
  api.registries.define('ai', AiHandlerSchema);
  const core: Core = { api };
  defineDelveComponents(api.world.entities);
  createDelveContext(core, api.config.define(CoreConfigSchema));
  return core;
}
