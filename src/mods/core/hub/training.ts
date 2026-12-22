/**
 * `core:training`: the sheet of what the Mentor sells for gold (`game/conveniences.ts`), opened from the Mentor
 * (`speed`, Tab, or a tap on its training line). A row per purchase: its name, what it does, and its price, "learned"
 * or why it cannot be bought yet; the gold the hero holds above them.
 *
 * Keys: ↑/↓ choose a row (a tap on a row chooses it and buys); `confirm` (or a tap on the hint row) buys the chosen
 * one, written to the slot and saved at once; the message line says what happened, or why not. Any other tap does
 * nothing. `back` returns to the Mentor.
 *
 * Text is built when the sheet opens, after a purchase and when the language changes; drawing builds no strings.
 */

import type { GridBuffer, Id, Screen, ScreenCtx } from '@openascii/sdk';
import type { Core } from '../core';
import { delveContext } from '../delve/context';
import { writeHero } from '../delve/flow';
import { CONVENIENCES, buyConvenience, whyNotBuy, type Convenience } from '../game/conveniences';
import type { HeroSave } from '../game/hero';
import { ACCENT_FG, BAD_FG, CURSOR_BG, DIM_FG, GOOD_FG, LABEL_FG, MARKER, TEXT_FG, drawFrame, hintRow } from '../screens/frame';
import { swallowTap, tappedRow } from '../screens/taps';
import { ellipsize, highlight, put, wrapRows } from '../screens/text';
import { t, textRevision } from '../strings';
import { loadSlotHero } from './heroSlot';

export const TRAINING_SCREEN = 'core:training' as Id;

/** Layout on the 80×30 grid (the frame takes rows 0..28, its hint row 27). */
const L = Object.freeze({
  titleW: 76,
  goldY: 2,
  /** The rows of purchases: one every `step` rows from `rowsY`, what it does under its name. */
  rowsY: 4,
  step: 4,
  descRows: 2,
  descW: 72,
  left: 2,
  nameX: 4,
  nameW: 40,
  /** The price, or why not, right-aligned to this column. */
  costEnd: 77,
  costW: 30,
  rowW: 75,
  messageY: 18,
  messageRows: 2,
  messageW: 74,
});

interface Row {
  name: number[];
  desc: number[][];
  cost: number[];
  costFg: number;
}

export function trainingScreen(c: Core): Omit<Screen, 'id'> {
  const api = c.api;
  let hero: HeroSave | null = null;
  let slotIndex = -1;
  let selected = 0;
  let revision = NaN;
  let title: number[] = [];
  let hint: number[] = [];
  let gold: number[] = [];
  let rows: Row[] = [];
  let message: number[][] = [];
  let messageText = '';
  let messageFg = TEXT_FG;

  const prices = (): Record<Convenience, number> => delveContext(c).config().conveniences;
  const nameOf = (what: Convenience): string => t(c, `training.${what}`);

  /** Everything that follows the hero and the language. */
  const build = (): void => {
    revision = textRevision(c);
    const h = hero;
    if (h === null) return;
    const price = prices();
    title = ellipsize(` ${t(c, 'training.title')} `, L.titleW);
    hint = ellipsize(t(c, 'training.hint'), L.titleW);
    gold = ellipsize(t(c, 'training.gold', { gold: h.gold }), L.descW);
    rows = CONVENIENCES.map((what) => {
      const why = whyNotBuy(h, what, price);
      const cost =
        why === 'owned'
          ? t(c, 'training.owned')
          : why === 'needs_speed2'
            ? t(c, 'training.after', { name: nameOf('speed2') })
            : t(c, why === 'gold' ? 'training.short' : 'training.price', { n: price[what] });
      return {
        name: ellipsize(nameOf(what), L.nameW),
        desc: wrapRows(t(c, `training.${what}_desc`), L.descW, L.descRows).map((l) => ellipsize(l, L.descW)),
        cost: ellipsize(cost, L.costW),
        costFg: why === null ? TEXT_FG : why === 'owned' ? GOOD_FG : why === 'gold' ? BAD_FG : DIM_FG,
      };
    });
    message = wrapRows(messageText, L.messageW, L.messageRows).map((l) => ellipsize(l, L.messageW));
  };

  /** Buys the selected row, or says why not; the hero is written only when it changed. */
  const buy = (): void => {
    const h = hero;
    if (h === null) return;
    const what = CONVENIENCES[selected]!;
    const cost = prices()[what];
    const why = buyConvenience(h, what, prices());
    messageFg = why === null ? GOOD_FG : BAD_FG;
    if (why === null) {
      messageText = t(c, 'training.bought', { name: nameOf(what), cost });
      if (slotIndex >= 0) writeHero(c, slotIndex, h);
    } else if (why === 'owned') messageText = t(c, 'training.refused_owned', { name: nameOf(what) });
    else if (why === 'needs_speed2') messageText = t(c, 'training.refused_needs', { name: nameOf('speed2') });
    else messageText = t(c, 'training.refused_gold', { cost, have: h.gold });
    build();
  };

  const leave = (ctx: ScreenCtx, why: string): void => {
    api.log.warn(`core:training: ${why}`);
    ctx.stack.pop();
  };

  return {
    enter(ctx) {
      hero = null;
      selected = 0;
      messageText = '';
      const slotSave = api.account.activeSlot();
      const index = api.account.activeSlotIndex();
      if (slotSave === null || index === null) return leave(ctx, 'no active character');
      hero = loadSlotHero(c, slotSave);
      if (hero === null) return leave(ctx, `the hero of "${slotSave.name}" cannot be read`);
      slotIndex = index;
      build();
    },
    update(ctx) {
      const input = ctx.input;
      input.consumeText();
      if (input.pressed('back')) {
        ctx.stack.pop();
        return;
      }
      // A tap on a row chooses it and buys; a tap on the hint row buys the chosen one; any other tap does nothing.
      const rowTap = tappedRow(input, L.left, L.rowsY, L.rowW, CONVENIENCES.length, L.step);
      const hintTap = swallowTap(input, hintRow(api.world.grid.rows));
      if (hero === null) return;
      const n = CONVENIENCES.length;
      if (input.pressed('up')) selected = (selected + n - 1) % n;
      else if (input.pressed('down')) selected = (selected + 1) % n;
      if (rowTap >= 0) selected = rowTap;
      if (rowTap >= 0 || hintTap || input.pressed('confirm')) buy();
    },
    draw(_ctx, g: GridBuffer) {
      if (hero === null) return;
      if (textRevision(c) !== revision) build();
      drawFrame(g, title, hint);
      put(g, L.left, L.goldY, gold, ACCENT_FG);
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i]!;
        const y = L.rowsY + i * L.step;
        put(g, L.nameX, y, r.name, TEXT_FG);
        put(g, L.costEnd - r.cost.length, y, r.cost, r.costFg);
        for (let k = 0; k < r.desc.length; k++) put(g, L.nameX, y + 1 + k, r.desc[k]!, LABEL_FG);
        if (i === selected) {
          g.set(L.left, y, MARKER, ACCENT_FG);
          highlight(g, L.left + 1, y, L.rowW, CURSOR_BG);
        }
      }
      for (let i = 0; i < message.length; i++) put(g, L.left, L.messageY + i, message[i]!, messageFg);
    },
    exit() {
      hero = null;
    },
  };
}
