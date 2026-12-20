/**
 * `core:fork`: the choice the hero waits for, as an overlay over the delve. At a fork it lists the room's doors by
 * what lies behind them (`door.<kind>`); at the stairs it offers Descend and Return to hub. ←/→ (or ↑/↓) move the
 * cursor (the delve marks the door under it), confirm takes it, `pause` opens the pause screen over it and `bag` the bag. While open it
 * holds the simulation (`core:pause`, then `core:resume` on exit).
 */

import { box, type Screen } from '@openascii/sdk';
import type { Core } from '../core';
import { activeDelve, delveContext } from '../delve/context';
import { chooseDoor, descend, endDelve } from '../delve/flow';
import { LOOK } from '../look';
import { t } from '../strings';
import { MARKER } from './frame';
import { BAG_SCREEN, PAUSE_SCREEN } from './ids';
import { blank, codes, highlight, put, putCentered } from './text';

const BOX = Object.freeze({ y: 3, h: 7, w: 64 });
const OPTION_GAP = 3;
const CURSOR_BG = 0x2a2420;
const DESCEND = 0;

export function forkScreen(c: Core): Omit<Screen, 'id'> {
  const ctx = delveContext(c);
  let title: number[] = [];
  let hint: number[] = [];
  let options: number[][] = [];
  let stairs = false;
  let pausing = false;

  return {
    opaque: false,
    enter() {
      ctx.choiceOpen = true;
      ctx.choiceCursor = 0;
      const s = activeDelve(ctx);
      stairs = s?.phase === 'stairs';
      const inner = BOX.w - 4;
      if (s === undefined) options = [];
      else if (stairs) {
        title = codes(` ${t(c, 'fork.stairs_title', { depth: s.depth + 1 })} `, inner);
        options = [codes(t(c, 'fork.descend'), inner), codes(t(c, 'fork.return'), inner)];
      } else {
        title = codes(` ${t(c, 'fork.title')} `, inner);
        options = s.floor.rooms[s.room]!.doors.map((d, i) => codes(`${i + 1} ${t(c, `door.${d.label}`)}`, inner));
      }
      hint = codes(t(c, 'fork.hint'), inner);
      pausing = true;
      c.api.events.emit('core:pause');
    },
    update(sc) {
      const input = sc.input;
      const n = options.length;
      if (n === 0 || activeDelve(ctx) === undefined) {
        sc.stack.pop();
        return;
      }
      if (input.pressed('pause')) {
        sc.stack.push(PAUSE_SCREEN);
        return;
      }
      if (input.pressed('bag')) {
        sc.stack.push(BAG_SCREEN);
        return;
      }
      if (input.pressed('left') || input.pressed('up')) ctx.choiceCursor = (ctx.choiceCursor + n - 1) % n;
      if (input.pressed('right') || input.pressed('down')) ctx.choiceCursor = (ctx.choiceCursor + 1) % n;
      if (!input.pressed('confirm')) return;
      const choice = ctx.choiceCursor;
      sc.stack.pop();
      if (!stairs) chooseDoor(c, choice);
      else if (choice === DESCEND) descend(c);
      else endDelve(c, 'left');
    },
    draw(_sc, g) {
      const x = (g.cols - BOX.w) >> 1;
      blank(g, x, BOX.y, BOX.w, BOX.h);
      box(g, x, BOX.y, BOX.w, BOX.h, undefined, LOOK.rust);
      putCentered(g, x, BOX.w, BOX.y, title, LOOK.torch);
      let total = 0;
      for (let i = 0; i < options.length; i++) total += options[i]!.length + OPTION_GAP;
      let ox = x + Math.max(2, (BOX.w - total + OPTION_GAP) >> 1);
      const y = BOX.y + 2;
      for (let i = 0; i < options.length; i++) {
        const o = options[i]!;
        const on = i === ctx.choiceCursor;
        if (on) g.set(ox - 1, y, MARKER, LOOK.torch);
        put(g, ox + 1, y, o, on ? LOOK.torch : LOOK.bone);
        if (on) highlight(g, ox - 1, y, o.length + 2, CURSOR_BG);
        ox += o.length + OPTION_GAP;
      }
      putCentered(g, x, BOX.w, BOX.y + BOX.h - 2, hint, LOOK.ash);
    },
    exit() {
      ctx.choiceOpen = false;
      if (!pausing) return;
      pausing = false;
      c.api.events.emit('core:resume');
    },
  };
}
