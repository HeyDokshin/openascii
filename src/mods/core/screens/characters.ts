/**
 * `core:characters`: the character slots as cards (name, class, the hero's level and gold; "empty"
 * for free ones). Arrows move between cards. Enter on an occupied card makes it the active character;
 * on a free card it asks for a name (typed through the input's text channel: Backspace edits, Enter
 * confirms, Escape cancels), then opens `core:class_select`, which creates the character there and enters its hub.
 * Delete / X asks "Delete <name>? This cannot be undone." with Keep focused; only Delete deletes. A tap on a card
 * selects it as Enter would; a tap on the name dialog takes the name typed, or a default name when none was (a touch
 * screen has no keys); a tap on Keep or Delete takes it.
 * E exports the highlighted character to a file (`api.files.save`); I on a free card asks for such a
 * file (`api.files.open`) and imports it there. A character whose class is not loaded says it cannot play.
 */

import { MAX_NAME_LENGTH, SLOT_COUNT, box, type Screen, type SlotSave } from '@openascii/sdk';
import type { Core } from '../core';
import { ACCENT_FG, BAD_FG, CURSOR_BG, DIM_FG, FRAME_FG, GOOD_FG, HINT_FG, LABEL_FG, MARKER, TEXT_FG, drawFrame } from './frame';
import { localized, t } from '../strings';
import { CLASS_SELECT_SCREEN } from './ids';
import { className, heroLine } from './slot';
import { tappedIn, tappedSpan } from './taps';
import { menuStrip, type TouchAction } from './touchMenu';
import { blank, codes, highlight, put, putCentered } from './text';

const COLS = 2;
const CARD_X = [2, 41] as const;
const CARD_Y = 3;
const CARD_W = 37;
const CARD_H = 7;
const CARD_GAP = 1;
const MODAL_W = 46;
const MODAL_H = 8;
/** The delete question's options: the first one's text from this column of the modal, each this far from the last; a tap on one counts from `OPTION_PAD` cells before its text. */
const OPTION_X = 12;
const OPTION_STEP = 16;
const OPTION_PAD = 3;
const CURSOR_FG = 0xffffff;
const CURSOR = '_'.codePointAt(0)!;
const EXPORT_PREFIX = 'openascii-';
const EXPORT_FALLBACK = 'character';
const MIN_PRINTABLE = 32;
const DEL = 127;

type Mode = 'browse' | 'name' | 'confirm';

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The file a character is exported to: `openascii-<name in lower case, words joined by "-">.json`. */
export const exportFileName = (name: string): string =>
  `${EXPORT_PREFIX}${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || EXPORT_FALLBACK}.json`;

const cardX = (i: number): number => CARD_X[i % COLS]!;
const cardY = (i: number): number => CARD_Y + Math.floor(i / COLS) * (CARD_H + CARD_GAP);

interface Card {
  lines: number[][];
  fg: number[];
}

/** Deleting a character, as a touch button beside the menu's. */
const TOUCH_ACTIONS: readonly TouchAction[] = [{ action: 'delete', label: 'touch.delete' }];

export function charactersScreen(c: Core): Omit<Screen, 'id'> {
  const strings = localized(c, () => ({
    title: codes(` ${t(c, 'chars.title')} `, 40),
    hint: codes(t(c, 'chars.hint'), 76),
    active: codes(t(c, 'chars.active'), 12),
    newTitle: codes(` ${t(c, 'chars.new')} `, MODAL_W - 4),
    namePrompt: codes(t(c, 'chars.name_prompt'), 10),
    nameHint: codes(t(c, 'chars.name_hint'), MODAL_W - 4),
    warning: codes(t(c, 'chars.delete_warning'), MODAL_W - 4),
    options: [codes(t(c, 'chars.keep'), 10), codes(t(c, 'chars.delete'), 10)],
  }));
  const grid = c.api.world.grid;
  const modalX = (): number => Math.floor((grid.cols - MODAL_W) / 2);
  const modalY = (): number => Math.floor((grid.rows - MODAL_H) / 2);
  /** Where a tap takes each delete option (one per option: Keep, Delete). */
  const optionStarts = [0, 0];
  const optionWidths = [OPTION_STEP - 2, OPTION_STEP - 2];
  for (let o = 0; o < optionStarts.length; o++) optionStarts[o] = modalX() + OPTION_X + o * OPTION_STEP - OPTION_PAD;
  let cards: Card[] = [];
  let cursor = 0;
  let mode: Mode = 'browse';
  let name = '';
  let nameCps: number[] = [];
  /** The delete question, on one line when it fits, else two. */
  let question: number[] = [];
  let question2: number[] = [];
  /** 0 = Keep, 1 = Delete. */
  let choice = 0;

  const cardOf = (slot: SlotSave | null, i: number): Card => {
    const w = CARD_W - 4;
    if (slot === null) return { lines: [codes(`${i + 1}`, 2), codes(t(c, 'chars.empty'), w), [], codes(t(c, 'chars.empty_hint'), w)], fg: [DIM_FG, DIM_FG, DIM_FG, DIM_FG] };
    const cls = className(c, slot);
    return {
      lines: [
        codes(`${i + 1}  ${slot.name}`, w),
        codes(cls ?? t(c, 'chars.not_loaded', { id: slot.classId }), w - strings().active.length - 1),
        codes(heroLine(c, slot), w),
        cls === undefined
          ? codes(t(c, 'chars.unplayable'), w)
          : slot.parked.length > 0
            ? codes(t(c, 'chars.parked', { n: slot.parked.length }), w)
            : [],
      ],
      fg: [TEXT_FG, cls === undefined ? BAD_FG : LABEL_FG, ACCENT_FG, cls === undefined ? BAD_FG : DIM_FG],
    };
  };

  const refresh = (): void => {
    const slots = c.api.account.slots();
    cards = [];
    for (let i = 0; i < SLOT_COUNT; i++) cards.push(cardOf(slots[i] ?? null, i));
  };

  const reset = (): void => {
    mode = 'browse';
    const slots = c.api.account.slots();
    const free = slots.indexOf(null);
    cursor = c.api.account.activeSlotIndex() ?? (free >= 0 ? free : 0);
    refresh();
  };

  const exportAt = (index: number, slot: SlotSave): void => {
    try {
      const file = exportFileName(slot.name);
      c.api.files.save(file, c.api.account.exportSlot(index));
      c.api.ui.notice(t(c, 'chars.exported', { name: slot.name, file }));
    } catch (err) {
      c.api.ui.notice(t(c, 'chars.export_failed', { why: message(err) }));
    }
  };

  /**
   * Asks for a file and imports it into free slot `index` once it is read. A new request supersedes an
   * earlier one (a browser may never answer a picker that was dismissed), whose answer is then ignored.
   */
  let request = 0;
  const importAt = (index: number): void => {
    const mine = ++request;
    const fail = (err: unknown): void => {
      if (mine === request) c.api.ui.notice(t(c, 'chars.import_failed', { why: message(err) }));
    };
    c.api.files.open().then((text) => {
      if (text === null || mine !== request) return;
      try {
        const warnings = c.api.account.importSlot(index, text);
        for (const w of warnings) c.api.log.warn(`import: ${w}`);
        c.api.account.requestSave();
        const name = c.api.account.slots()[index]!.name;
        c.api.ui.notice(t(c, warnings.length > 0 ? 'chars.imported_parked' : 'chars.imported', { name }));
        refresh();
      } catch (err) {
        fail(err);
      }
    }, fail);
  };

  const setName = (s: string): void => {
    name = s;
    nameCps = codes(s, MAX_NAME_LENGTH);
  };

  const moveCursor = (dx: number, dy: number): void => {
    const rows = Math.ceil(SLOT_COUNT / COLS);
    const col = (cursor % COLS + dx + COLS) % COLS;
    const row = (Math.floor(cursor / COLS) + dy + rows) % rows;
    const next = row * COLS + col;
    if (next < SLOT_COUNT) cursor = next;
  };

  const typeName = (text: string): string | null => {
    let s = name;
    for (const ch of text) {
      if (ch === '\b') s = [...s].slice(0, -1).join('');
      else if (ch === '\n') {
        if (s.trim().length > 0) return s.trim();
      } else {
        const cp = ch.codePointAt(0)!;
        if (cp >= MIN_PRINTABLE && cp !== DEL && s.length + ch.length <= MAX_NAME_LENGTH) s += ch;
      }
    }
    setName(s);
    return null;
  };

  return {
    enter() {
      reset();
      menuStrip(c, TOUCH_ACTIONS);
    },
    resume() {
      reset();
      menuStrip(c, TOUCH_ACTIONS);
    },
    update(ctx) {
      const input = ctx.input;
      const text = input.consumeText();
      const slots = c.api.account.slots();
      if (mode === 'name') {
        if (input.pressed('back')) {
          mode = 'browse';
          return;
        }
        // A tap, or confirm pressed by no key (the touch strip's OK), takes the name typed, or a default one when none
        // was (a touch screen has no keys); Enter and Space stay with the typing.
        const tapped = tappedIn(input, modalX(), modalY(), MODAL_W, MODAL_H) || (input.pressed('confirm') && input.consumeKey() === null);
        const done = typeName(text) ?? (tapped ? name.trim() || t(c, 'chars.default_name') : null);
        if (done !== null) {
          mode = 'browse';
          ctx.stack.push(CLASS_SELECT_SCREEN, { slot: cursor, name: done });
        }
        return;
      }
      if (mode === 'confirm') {
        const tapped = tappedSpan(input, modalY() + 5, 1, optionStarts, optionWidths);
        if (tapped >= 0) choice = tapped;
        if (input.pressed('back')) mode = 'browse';
        else if (input.pressed('left') || input.pressed('right') || input.pressed('up') || input.pressed('down')) choice = 1 - choice;
        else if (tapped >= 0 || input.pressed('confirm')) {
          if (choice === 1 && slots[cursor] !== null) {
            c.api.account.deleteSlot(cursor);
            c.api.account.requestSave();
            refresh();
          }
          mode = 'browse';
        }
        return;
      }
      if (input.pressed('back')) {
        ctx.stack.pop();
        return;
      }
      if (input.pressed('left')) moveCursor(-1, 0);
      if (input.pressed('right')) moveCursor(1, 0);
      if (input.pressed('up')) moveCursor(0, -1);
      if (input.pressed('down')) moveCursor(0, 1);
      // A tap on a card selects it, as confirm on it would.
      let tapped = false;
      for (let i = 0; i < SLOT_COUNT && !tapped; i++) {
        if (!tappedIn(input, cardX(i), cardY(i), CARD_W, CARD_H)) continue;
        cursor = i;
        tapped = true;
      }
      const slot = slots[cursor] ?? null;
      if (tapped || input.pressed('confirm')) {
        if (slot === null) {
          mode = 'name';
          setName('');
        } else if (c.api.account.activeSlotIndex() !== cursor) {
          c.api.account.setActiveSlot(cursor);
          c.api.account.requestSave();
        }
      } else if (input.pressed('export')) {
        if (slot !== null) exportAt(cursor, slot);
      } else if (input.pressed('import')) {
        if (slot === null) importAt(cursor);
        else c.api.ui.notice(t(c, 'chars.import_empty'));
      } else if (input.pressed('delete') && slot !== null) {
        mode = 'confirm';
        choice = 0;
        const ask = t(c, 'chars.delete_q', { name: slot.name });
        const whole = `${ask} ${t(c, 'chars.delete_warning')}`;
        const fits = [...whole].length <= MODAL_W - 4;
        question = codes(fits ? whole : ask, MODAL_W - 4);
        question2 = fits ? [] : strings().warning;
      }
    },
    draw(_ctx, g) {
      const { title, hint, active, newTitle, namePrompt, nameHint, options } = strings();
      drawFrame(g, title, hint);
      const activeIndex = c.api.account.activeSlotIndex();
      for (let i = 0; i < cards.length; i++) {
        const x = cardX(i);
        const y = cardY(i);
        const sel = i === cursor;
        box(g, x, y, CARD_W, CARD_H, undefined, sel ? ACCENT_FG : FRAME_FG);
        const card = cards[i]!;
        for (let l = 0; l < card.lines.length; l++) put(g, x + 2, y + 1 + l, card.lines[l]!, card.fg[l]!);
        if (i === activeIndex) put(g, x + CARD_W - 2 - active.length, y + 2, active, GOOD_FG);
        if (sel) {
          g.set(x + 1, y + 1, MARKER, ACCENT_FG);
          for (let l = 1; l < CARD_H - 1; l++) highlight(g, x + 1, y + l, CARD_W - 2, CURSOR_BG);
        }
      }
      if (mode === 'browse') return;
      const x = modalX();
      const y = modalY();
      blank(g, x, y, MODAL_W, MODAL_H);
      if (mode === 'name') {
        box(g, x, y, MODAL_W, MODAL_H, undefined, ACCENT_FG);
        put(g, x + 2, y, newTitle, ACCENT_FG);
        put(g, x + 2, y + 2, namePrompt, LABEL_FG);
        put(g, x + 2 + namePrompt.length + 1, y + 2, nameCps, CURSOR_FG);
        g.set(x + 3 + namePrompt.length + nameCps.length, y + 2, CURSOR, ACCENT_FG);
        put(g, x + 2, y + MODAL_H - 2, nameHint, HINT_FG);
        return;
      }
      box(g, x, y, MODAL_W, MODAL_H, undefined, BAD_FG);
      putCentered(g, x, MODAL_W, y + 2, question, TEXT_FG);
      putCentered(g, x, MODAL_W, y + 3, question2, TEXT_FG);
      for (let o = 0; o < options.length; o++) {
        const ox = x + OPTION_X + o * OPTION_STEP;
        const sel = o === choice;
        if (sel) g.set(ox - 2, y + 5, MARKER, o === 1 ? BAD_FG : ACCENT_FG);
        put(g, ox, y + 5, options[o]!, sel ? (o === 1 ? BAD_FG : ACCENT_FG) : LABEL_FG);
        if (sel) highlight(g, ox - OPTION_PAD, y + 5, options[o]!.length + 5, CURSOR_BG);
      }
    },
  };
}
