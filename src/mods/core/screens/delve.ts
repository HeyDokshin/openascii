/**
 * `core:delve`: the delve being played. Draws the scene (backdrop, props, creatures, particles) and the HUD; the
 * systems move everything. `pause` opens the pause screen, `bag` the bag (`core:bag`). A fork or stairs choice whose screen went away without a
 * choice is opened again (no tick runs while it is pending, so nothing else would). When the delve is over (or there is none) it closes,
 * returning to the hub under it; closed while a delve is still in progress (e.g. removed after failing), it ends the
 * delve as `closed`.
 */

import type { Screen } from '@openascii/sdk';
import type { Core } from '../core';
import { SCENE_ROWS } from '../delve/backdrop';
import { activeDelve, delveContext } from '../delve/context';
import { endDelve } from '../delve/flow';
import { createHud } from '../delve/hud';
import { BAG_SCREEN, FORK_SCREEN, PAUSE_SCREEN } from './ids';

export function delveScreen(c: Core): Omit<Screen, 'id'> {
  const ctx = delveContext(c);
  const hud = createHud(c);
  ctx.scene.clip = { x0: 0, y0: SCENE_ROWS.top, x1: c.api.world.grid.cols, y1: SCENE_ROWS.bottom };
  return {
    update(sc) {
      const s = activeDelve(ctx);
      if (s === undefined) {
        sc.stack.pop();
        return;
      }
      // A choice is pending and no tick runs until it is made: if its screen went away, it comes back.
      if ((s.phase === 'fork' || s.phase === 'stairs') && !ctx.choiceOpen) {
        ctx.choiceOpen = true;
        sc.stack.push(FORK_SCREEN);
        return;
      }
      if (sc.input.pressed('pause')) sc.stack.push(PAUSE_SCREEN);
      // Not while the hero falls: the delve's outcome is already settled and written.
      else if (sc.input.pressed('bag') && s.phase !== 'dying') sc.stack.push(BAG_SCREEN);
    },
    draw(_sc, g) {
      const s = activeDelve(ctx);
      if (s === undefined) return;
      ctx.scene.draw(g);
      hud.draw(g, s);
    },
    exit() {
      endDelve(c, 'closed');
    },
  };
}
