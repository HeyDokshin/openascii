/** Core's entry: registers the run's config, content kinds, components, systems and events through the SDK. */

import type { ModApi } from '@openascii/sdk';
import { createCore } from './run/context';
import { drawSystem } from './run/draw';
import { heroSystem } from './run/hero';
import { scrollSystem } from './run/scroll';
import { StartRunOptsSchema, startRun } from './run/start';

export default function main(api: ModApi): void {
  const core = createCore(api);
  api.systems.add('input', 100, heroSystem(core));
  api.systems.add('scroll', 200, scrollSystem(core));
  api.systems.add('draw', 900, drawSystem(core));
  api.events.on('core:start_run', (opts) => startRun(api.world, StartRunOptsSchema.parse(opts)));
}
