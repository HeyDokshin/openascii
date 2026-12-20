/**
 * `core:run`: the screen a run is played on. Simulation systems handle its input; the screen
 * redraws the run so overlays (level-up, pause) can be stacked over it.
 */

import type { Screen, World } from '@openascii/sdk';
import type { Core } from '../run/context';

export function runScreen(c: Core, drawRun: (w: World) => void): Omit<Screen, 'id'> {
  return {
    update() {},
    draw() {
      drawRun(c.api.world);
    },
  };
}
