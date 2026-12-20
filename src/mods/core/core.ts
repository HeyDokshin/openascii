/** What core's screens share for one simulation: the mod's api. Created once by core's entry. */

import type { ModApi } from '@openascii/sdk';
import { ClassDefSchema, DamageTypeDefSchema, DungeonDefSchema, RoomDefSchema } from './game/defs';

export interface Core {
  readonly api: ModApi;
}

/** Defines core's registry kinds (`classes`, `damage_types`, `dungeons`, `rooms`; stats go into the SDK's `stats`) on the api's simulation. */
export function createCore(api: ModApi): Core {
  api.registries.define('classes', ClassDefSchema);
  api.registries.define('damage_types', DamageTypeDefSchema);
  api.registries.define('dungeons', DungeonDefSchema);
  api.registries.define('rooms', RoomDefSchema);
  return { api };
}
