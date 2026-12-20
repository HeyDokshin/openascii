/** Core's entry: registers the run's config, content kinds, components, behaviours, systems and events through the SDK. */

import type { ModApi } from '@openascii/sdk';
import { behaviorsSystem, laneChaser, march, shooter } from './run/behaviors';
import { collideSystem, projectilesSystem, weaponsSystem } from './run/combat';
import { createCore, runEntity } from './run/context';
import { drawSystem } from './run/draw';
import { registerEffects } from './run/effects';
import { heroSystem } from './run/hero';
import { pickupsSystem } from './run/pickups';
import { scrollSystem } from './run/scroll';
import { spawnSystem } from './run/spawn';
import { StartRunOptsSchema, startRun } from './run/start';
import { LEVEL_UP_SCREEN, levelUpSystem } from './run/upgrades';
import { xpSystem } from './run/xp';
import { levelUpScreen } from './screens/levelUp';
import { runScreen } from './screens/run';

export default function main(api: ModApi): void {
  const core = createCore(api);
  api.registries.add('behaviors', 'march', march);
  api.registries.add('behaviors', 'lane_chaser', laneChaser(core));
  api.registries.add('behaviors', 'shooter', shooter(core));
  api.systems.add('input', 100, heroSystem(core));
  api.systems.add('spawn', 150, spawnSystem(core));
  api.systems.add('scroll', 200, scrollSystem(core));
  api.systems.add('behaviors', 250, behaviorsSystem(core));
  api.systems.add('weapons', 300, weaponsSystem(core));
  api.systems.add('projectiles', 350, projectilesSystem(core));
  api.systems.add('collide', 400, collideSystem(core));
  api.systems.add('pickups', 450, pickupsSystem(core));
  api.systems.add('xp', 500, xpSystem(core));
  api.systems.add('levelup', 550, levelUpSystem(core));
  const draw = drawSystem(core);
  api.systems.add('draw', 900, draw);
  registerEffects(core);
  api.ui.screen('run', runScreen(core, draw));
  api.ui.screen(LEVEL_UP_SCREEN, levelUpScreen(core));
  const currentRun = () => {
    const e = runEntity(core);
    return e === 0 ? undefined : core.run.get(e);
  };
  api.events.on('core:level_up', () => {
    const run = currentRun();
    if (run !== undefined) run.pendingLevelUps++;
  });
  api.events.on('core:pause', () => {
    const run = currentRun();
    if (run !== undefined) run.paused++;
  });
  api.events.on('core:resume', () => {
    const run = currentRun();
    if (run !== undefined && run.paused > 0) run.paused--;
  });
  api.events.on('core:start_run', (opts) => startRun(api.world, StartRunOptsSchema.parse(opts)));
}
