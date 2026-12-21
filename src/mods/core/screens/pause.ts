/**
 * `core:pause`: an overlay over the delve with Resume and Abandon delve. ↑/↓ choose, confirm (or a tap on one) acts, `back` resumes.
 * Abandoning ends the delve as `closed`: the hero returns to the hub with what was banked at the last stairs, and
 * what was found since is lost (the same as closing the game). While open it holds the simulation (`core:pause`, then
 * `core:resume` on exit).
 */

import { box, type Screen } from '@openascii/sdk';
import type { Core } from '../core';
import { endDelve } from '../delve/flow';
import { LOOK } from '../look';
import { localized, t, type CoreKey } from '../strings';
import { MARKER } from './frame';
import { tappedRow } from './taps';
import { blank, codes, put, wrap } from './text';

const BOX = Object.freeze({ w: 46, h: 11 });
const ITEMS: readonly CoreKey[] = ['pause.resume', 'pause.abandon'];
const ABANDON = 1;
const NOTE_ROWS = 3;

export function pauseScreen(c: Core): Omit<Screen, 'id'> {
  const inner = BOX.w - 4;
  const strings = localized(c, () => ({
    title: codes(` ${t(c, 'pause.title')} `, inner),
    items: ITEMS.map((k) => codes(t(c, k), inner - 2)),
    note: wrap(t(c, 'pause.abandon_note'), inner).slice(0, NOTE_ROWS).map((l) => codes(l, inner)),
    hint: codes(t(c, 'pause.hint'), inner),
  }));
  let selected = 0;

  return {
    opaque: false,
    enter() {
      selected = 0;
      c.api.events.emit('core:pause');
    },
    update(sc) {
      const input = sc.input;
      const n = ITEMS.length;
      if (input.pressed('up') || input.pressed('left')) selected = (selected + n - 1) % n;
      if (input.pressed('down') || input.pressed('right')) selected = (selected + 1) % n;
      if (input.pressed('back')) {
        sc.stack.pop();
        return;
      }
      const g = c.api.world.grid;
      const tapped = tappedRow(input, ((g.cols - BOX.w) >> 1) + 2, ((g.rows - BOX.h) >> 1) + 2, BOX.w - 4, n);
      // A tap off the options does nothing (it must not become a confirm that takes the option under the cursor).
      input.consumeTap();
      if (tapped >= 0) selected = tapped;
      else if (!input.pressed('confirm')) return;
      sc.stack.pop();
      if (selected === ABANDON) endDelve(c, 'closed');
    },
    draw(_sc, g) {
      const { title, items, note, hint } = strings();
      const x = (g.cols - BOX.w) >> 1;
      const y = (g.rows - BOX.h) >> 1;
      blank(g, x, y, BOX.w, BOX.h);
      box(g, x, y, BOX.w, BOX.h, undefined, LOOK.rust);
      put(g, x + 2, y, title, LOOK.torch);
      for (let i = 0; i < items.length; i++) {
        if (i === selected) g.set(x + 2, y + 2 + i, MARKER, LOOK.torch);
        put(g, x + 4, y + 2 + i, items[i]!, i === selected ? LOOK.torch : LOOK.bone);
      }
      for (let i = 0; i < note.length; i++) put(g, x + 2, y + 5 + i, note[i]!, LOOK.ash);
      put(g, x + 2, y + BOX.h - 2, hint, LOOK.ash);
    },
    exit() {
      c.api.events.emit('core:resume');
    },
  };
}
