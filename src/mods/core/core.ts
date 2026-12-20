/** What core's screens share for one simulation: the mod's api. Created once by core's entry. */

import type { ModApi } from '@openascii/sdk';
import { ClassDefSchema, DamageTypeDefSchema } from './game/defs';

export interface Core {
  readonly api: ModApi;
}

/** Defines core's registry kinds (`classes`, `damage_types`; stats go into the SDK's `stats`) on the api's simulation. */
export function createCore(api: ModApi): Core {
  api.registries.define('classes', ClassDefSchema);
  api.registries.define('damage_types', DamageTypeDefSchema);
  return { api };
}
