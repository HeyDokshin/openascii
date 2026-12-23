/**
 * `core:stash`: the Stash's post, storage shared by every character of the account (`game/stash.ts`). Left: the hero's
 * bag (`BAG_SIZE` cells) above the stash (`STASH_SIZE` places), both as grids of glyphs in their rarity's colour;
 * right: the selected item (`itemDetail`, with how wearing it would change the hero's stats). Entries of mods that are
 * not loaded are kept aside by `reconcileStash` (when the hero is read) and never shown.
 *
 * Keys (the frame channel): arrows move (down from the bag's last row into the stash, up again); `confirm` moves the
 * selected item to the other side — a full stash or a full bag refuses, saying so; `back` returns to the town. Each
 * move changes the hero and the stash in one step and writes the hero into its slot, then asks for one save of the
 * account, which holds both: no save ever sees an item in both places, or in neither.
 *
 * Text is built when it opens, after every move and when the language changes; drawing builds no strings.
 */

import type { GridBuffer, Screen } from '@openascii/sdk';
import type { Core } from '../core';
import { writeHero } from '../delve/flow';
import { BAG_SIZE, type HeroSave, type ItemInstance } from '../game/hero';
import type { ItemBase } from '../game/items';
import { STASH_SIZE, fromStash, stashItems, toStash } from '../game/stash';
import { ACCENT_FG, CURSOR_BG, DIM_FG, FRAME_FG, LABEL_FG, MARKER, drawFrame, hintRow } from '../screens/frame';
import { swallowTap, tappedCell } from '../screens/taps';
import { itemDetail, type PaneLine } from '../screens/itemDetail';
import { itemName, rarityFg } from '../screens/itemText';
import { codes, ellipsize, highlight, put } from '../screens/text';
import { t, textRevision, type CoreKey } from '../strings';
import { loadSlotHero } from './heroSlot';

const L = Object.freeze({
  titleW: 76,
  left: 2,
  gridX: 4,
  cols: 8,
  cellW: 4,
  bagLabelY: 2,
  bagY: 3,
  stashLabelY: 7,
  stashY: 8,
  labelW: 36,
  sepX: 39,
  rightX: 41,
  rightW: 37,
  rightY: 2,
  rightLast: 24,
  messageY: 25,
  messageW: 76,
});
const BAG_ROWS = Math.ceil(BAG_SIZE / L.cols);
const STASH_ROWS = Math.ceil(STASH_SIZE / L.cols);
const SEP = '│'.codePointAt(0)!;
const EMPTY_CELL = '·'.codePointAt(0)!;
const UNKNOWN = '?'.codePointAt(0)!;

interface Cell {
  glyph: number;
  fg: number;
}

export function stashScreen(c: Core): Omit<Screen, 'id'> {
  const api = c.api;
  const regs = api.world.registries;
  let hero: HeroSave | null = null;
  let slotIndex = -1;
  let stash: (ItemInstance | null)[] = [];
  /** 0..BAG_SIZE-1 a bag cell, then the stash's places. */
  let selected = 0;
  let message = '';
  let dirty = true;
  let revision = NaN;
  let title: number[] = [];
  let hint: number[] = [];
  let bagLabel: number[] = [];
  let stashLabel: number[] = [];
  let right: PaneLine[] = [];
  let messageText: number[] = [];
  const bagCells: Cell[] = Array.from({ length: BAG_SIZE }, () => ({ glyph: EMPTY_CELL, fg: DIM_FG }));
  const stashCells: Cell[] = Array.from({ length: STASH_SIZE }, () => ({ glyph: EMPTY_CELL, fg: DIM_FG }));

  const glyph = (it: ItemInstance | null): Cell => {
    if (it === null) return { glyph: EMPTY_CELL, fg: DIM_FG };
    const base = regs.get<ItemBase>('items', it.base);
    return { glyph: base === undefined || base.icon.length === 0 ? UNKNOWN : base.icon.codePointAt(0)!, fg: rarityFg(it.rarity) };
  };
  const itemAt = (i: number): ItemInstance | null => (hero === null ? null : i < BAG_SIZE ? (hero.bag[i] ?? null) : (stash[i - BAG_SIZE] ?? null));

  const build = (): void => {
    revision = textRevision(c);
    dirty = false;
    const h = hero;
    if (h === null) return;
    title = ellipsize(` ${t(c, 'stash.title')} `, L.titleW);
    hint = ellipsize(t(c, 'stash.hint'), L.titleW);
    bagLabel = ellipsize(t(c, 'bag.bag', { n: h.bag.filter((x) => x !== null).length, size: BAG_SIZE }), L.labelW);
    stashLabel = ellipsize(t(c, 'stash.count', { n: stash.length, size: STASH_SIZE }), L.labelW);
    for (let k = 0; k < BAG_SIZE; k++) Object.assign(bagCells[k]!, glyph(h.bag[k] ?? null));
    for (let k = 0; k < STASH_SIZE; k++) Object.assign(stashCells[k]!, glyph(stash[k] ?? null));
    right = itemDetail(c, h, itemAt(selected), true, L.rightW, L.rightLast - L.rightY + 1);
    messageText = codes(message, L.messageW);
  };

  const say = (text: string): void => {
    message = text;
    dirty = true;
  };

  const act = (): void => {
    const h = hero;
    if (h === null) return;
    const it = itemAt(selected);
    if (it === null) {
      say(t(c, 'vendor.refused.empty'));
      return;
    }
    const label = itemName(c, it);
    const r = selected < BAG_SIZE ? toStash(h, selected, api.account.stash()) : fromStash(h, selected - BAG_SIZE, api.account.stash());
    if (!r.ok) {
      say(t(c, `vendor.refused.${r.reason}` as CoreKey));
      return;
    }
    // The hero and the stash changed together: one write, one save.
    writeHero(c, slotIndex, h);
    stash = stashItems(api.account.stash());
    say(t(c, selected < BAG_SIZE ? 'stash.put' : 'stash.took', { item: label }));
  };

  const move = (dx: number, dy: number): void => {
    const inBag = selected < BAG_SIZE;
    const k = inBag ? selected : selected - BAG_SIZE;
    const col = k % L.cols;
    let row = Math.floor(k / L.cols) + (inBag ? 0 : BAG_ROWS);
    let c2 = col;
    if (dx !== 0) c2 = Math.min(L.cols - 1, Math.max(0, col + dx));
    if (dy !== 0) row = Math.min(BAG_ROWS + STASH_ROWS - 1, Math.max(0, row + dy));
    const next = row < BAG_ROWS ? row * L.cols + c2 : BAG_SIZE + (row - BAG_ROWS) * L.cols + c2;
    if (next === selected) return;
    selected = next;
    message = '';
    dirty = true;
  };

  return {
    enter(ctx) {
      selected = 0;
      message = '';
      dirty = true;
      const slot = api.account.activeSlot();
      const index = api.account.activeSlotIndex();
      hero = slot === null ? null : loadSlotHero(c, slot);
      slotIndex = index ?? -1;
      // Read here, not when drawn: the keys act on it whether or not a frame has been drawn.
      stash = stashItems(api.account.stash());
      if (hero === null || index === null) ctx.stack.pop();
    },
    update(ctx) {
      const input = ctx.input;
      input.consumeText();
      // A tap on a cell puts the cursor there, a tap on the cell under the cursor (or on the hint row) moves its item;
      // anywhere else it does nothing.
      let cellTap = tappedCell(input, L.gridX, L.bagY, L.cellW, L.cols, BAG_SIZE);
      if (cellTap < 0) {
        cellTap = tappedCell(input, L.gridX, L.stashY, L.cellW, L.cols, STASH_SIZE);
        if (cellTap >= 0) cellTap += BAG_SIZE;
      }
      const again = cellTap >= 0 && cellTap === selected;
      if (cellTap >= 0 && !again) {
        selected = cellTap;
        message = '';
        dirty = true;
      }
      const hintTap = swallowTap(input, hintRow(c.api.world.grid.rows)) || again;
      if (input.pressed('back')) {
        ctx.stack.pop();
        return;
      }
      if (input.pressed('up')) move(0, -1);
      if (input.pressed('down')) move(0, 1);
      if (input.pressed('left')) move(-1, 0);
      if (input.pressed('right')) move(1, 0);
      if (hintTap || input.pressed('confirm')) act();
    },
    draw(_ctx, g) {
      if (hero === null) return;
      if (dirty || textRevision(c) !== revision) build();
      drawFrame(g, title, hint);
      for (let y = 1; y < L.messageY; y++) g.set(L.sepX, y, SEP, FRAME_FG);
      put(g, L.left, L.bagLabelY, bagLabel, LABEL_FG);
      put(g, L.left, L.stashLabelY, stashLabel, LABEL_FG);
      grid(g, bagCells, L.bagY, 0);
      grid(g, stashCells, L.stashY, BAG_SIZE);
      for (let i = 0; i < right.length; i++) put(g, L.rightX, L.rightY + i, right[i]!.text, right[i]!.fg);
      put(g, L.left, L.messageY, messageText, ACCENT_FG);
    },
    exit() {
      hero = null;
    },
  };

  /** A grid of `cells` from row `y`; `first` is the selection index of its first cell. */
  function grid(g: GridBuffer, cells: readonly Cell[], y: number, first: number): void {
    for (let k = 0; k < cells.length; k++) {
      const x = L.gridX + (k % L.cols) * L.cellW;
      const row = y + Math.floor(k / L.cols);
      g.set(x + 1, row, cells[k]!.glyph, cells[k]!.fg);
      if (k + first === selected) {
        g.set(L.left, row, MARKER, ACCENT_FG);
        highlight(g, x, row, L.cellW - 1, CURSOR_BG);
      }
    }
  }
}
