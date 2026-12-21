/**
 * `core:delve`: the delve being played. Draws the scene (backdrop, props, creatures, particles) and the HUD; the
 * systems move everything. `pause` opens the pause screen, `bag` the bag (`core:bag`). A fork, stairs or feature choice whose screen went
 * away without a choice is opened again (no tick runs while it is pending, so nothing else would). When the delve is over (or there is none) it closes,
 * returning to the hub under it; closed while a delve is still in progress (e.g. removed after failing), it ends the
 * delve as `closed`. A hero whose entity another mod destroyed ends the delve as `closed` too (`delveBroken`).
 * The window turning to portrait (`host:orientation` `{ portrait: true }`) while it is on top opens the pause screen;
 * turning back does nothing: the player resumes.
 */

import type { Screen } from '@openascii/sdk';
import type { Core } from '../core';
import { SCENE_ROWS } from '../delve/backdrop';
import { activeDelve, choosing, delveContext } from '../delve/context';
import { delveBroken, endDelve } from '../delve/flow';
import { createHud } from '../delve/hud';
import { BAG_SCREEN, DELVE_SCREEN, FORK_SCREEN, PAUSE_SCREEN } from './ids';

/** `host:orientation`'s payload, as the app sends it. */
interface Orientation {
  portrait?: unknown;
}

export function delveScreen(c: Core): Omit<Screen, 'id'> {
  const ctx = delveContext(c);
  const hud = createHud(c);
  ctx.scene.clip = { x0: 0, y0: SCENE_ROWS.top, x1: c.api.world.grid.cols, y1: SCENE_ROWS.bottom };
  c.api.events.on('host:orientation', (p) => {
    if ((p as Orientation | undefined)?.portrait !== true) return;
    if (c.api.ui.top() === DELVE_SCREEN && activeDelve(ctx) !== undefined) c.api.ui.push(PAUSE_SCREEN);
  });
  return {
    update(sc) {
      const s = activeDelve(ctx);
      // Also when another mod destroyed the hero's entity (the delve then ends as closed).
      if (s === undefined || delveBroken(c, ctx)) {
        sc.stack.pop();
        return;
      }
      // A choice is pending and no tick runs until it is made: if its screen went away, it comes back.
      if (choosing(s) && !ctx.choiceOpen) {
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
