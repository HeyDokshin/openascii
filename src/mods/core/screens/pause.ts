/**
 * `core:pause`: an overlay over the frozen run with Resume and Abandon run. Up/down choose, confirm
 * acts, `back` resumes. Abandoning ends the run as a loss (`core:run_ended` `won: false`), which still
 * pays its reward. Pauses the run on enter (`core:pause`), resumes it on exit (`core:resume`) and flags
 * `run.pauseOpen` meanwhile. `core:pause_key` opens it on the `pause` action.
 */

import { box, type Id, type Screen, type World } from '@openascii/sdk';
import { endRun } from '../run/combat';
import { activeRun, currentRun, type Core } from '../run/context';
import { localized, t, type CoreKey } from '../strings';
import { blank, codes, put } from './text';

export const PAUSE_SCREEN = 'core:pause' as Id;
const BOX_W = 30;
const BOX_H = 8;
const ITEMS: readonly CoreKey[] = ['pause.resume', 'pause.abandon'];
const ABANDON = 1;
const FRAME_FG = 0xe0c060;
const ITEM_FG = 0xf0f0f0;
const HINT_FG = 0x707070;
const MARKER = '>'.codePointAt(0)!;

/**
 * `core:pause_key`: while a run is being played and none of core's screens is open over it
 * (`levelUpOpen` / `pauseOpen` / `summaryOpen`), the `pause` action opens the pause screen — but not
 * on the tick the pause screen closed, since the key that closed it (Escape is also `back`) is still pressed.
 */
export function pauseKeySystem(c: Core): (w: World) => void {
  return (w) => {
    const run = activeRun(c);
    if (run === undefined || run.levelUpOpen || run.pauseOpen || run.summaryOpen) return;
    if (!w.input.pressedTick('pause') || w.tickCount === c.pauseClosedTick) return;
    c.api.ui.push(PAUSE_SCREEN);
  };
}

export function pauseScreen(c: Core): Omit<Screen, 'id'> {
  const inner = BOX_W - 4;
  const strings = localized(c, () => ({
    title: codes(` ${t(c, 'pause.title')} `, inner),
    items: ITEMS.map((k) => codes(t(c, k), inner - 2)),
    hint: codes(t(c, 'pause.hint'), inner),
  }));
  let selected = 0;

  return {
    opaque: false,
    enter() {
      selected = 0;
      const run = currentRun(c);
      if (run !== undefined) run.pauseOpen = true;
      c.api.events.emit('core:pause');
    },
    update(ctx) {
      const n = ITEMS.length;
      if (ctx.input.pressed('up')) selected = (selected + n - 1) % n;
      if (ctx.input.pressed('down')) selected = (selected + 1) % n;
      if (ctx.input.pressed('back')) {
        ctx.stack.pop();
        return;
      }
      if (!ctx.input.pressed('confirm')) return;
      ctx.stack.pop();
      const run = currentRun(c);
      if (selected === ABANDON && run !== undefined) endRun(c.api.world, run, false);
    },
    draw(_ctx, g) {
      const { title, items, hint } = strings();
      const x = Math.floor((g.cols - BOX_W) / 2);
      const y = Math.floor((g.rows - BOX_H) / 2);
      blank(g, x, y, BOX_W, BOX_H);
      box(g, x, y, BOX_W, BOX_H, undefined, FRAME_FG);
      put(g, x + 2, y, title, FRAME_FG);
      for (let i = 0; i < items.length; i++) {
        if (i === selected) g.set(x + 2, y + 2 + i, MARKER, FRAME_FG);
        put(g, x + 4, y + 2 + i, items[i]!, ITEM_FG);
      }
      put(g, x + 2, y + BOX_H - 2, hint, HINT_FG);
    },
    exit() {
      const run = currentRun(c);
      if (run !== undefined) run.pauseOpen = false;
      c.pauseClosedTick = c.api.world.tickCount;
      c.api.events.emit('core:resume');
    },
  };
}
