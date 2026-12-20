/**
 * `core:bag`: the hero's gear and bag. Opened from the hub (its Hero post, or the `bag` key) and from the delve (the
 * `bag` key, also at a fork, the stairs or a feature's choice), where it holds the simulation while open (`core:pause` / `core:resume`).
 *
 * Left: the seven worn slots (label, glyph, name in its rarity's colour) and the bag, `BAG_SIZE` cells in a grid of
 * glyphs. Right: the selected item — its name, its description (`describeItem`: kind, blow, base and rolled
 * modifiers, on-hit effects, flavour) and, for an item in the bag, how wearing it would change the stats against what
 * would come off for it (`wornFor`: a ring into a free ring slot replaces nothing; a two-handed weapon
 * replaces the weapon and the off-hand). Names too long for their place end in a visible "…".
 *
 * Keys (the frame channel): arrows move (from the last worn slot down into the bag grid, from its top row up again);
 * `confirm` wears the selected bag item (what it replaces goes to the bag) or takes the worn one off; `delete` (X)
 * asks, and a second X throws the item away for good; `back` or `bag` closes. A refusal (the bag is full, the item's
 * mod is not loaded) is said on the message line.
 *
 * In the hub, every change is written to the slot and saved at once. In a delve the change is to the hero being
 * played (`ctx.heroSave`): its stats, attack and drawn gear follow at once (`applyGear`), and it is written at the
 * next checkpoint or at the end, like everything else found or changed in a delve. When it closes there, the hero
 * picks up what it reached and left on the floor of its room for want of a cell (`collectLoot`), before the
 * simulation goes on.
 *
 * Text is built when the screen opens, after every change and when the language changes; drawing builds no strings.
 */

import type { GridBuffer, Screen } from '@openascii/sdk';
import type { Core } from '../core';
import { activeDelve, delveContext } from '../delve/context';
import { writeHero } from '../delve/flow';
import { applyGear } from '../delve/gear';
import { collectLoot } from '../delve/loot';
import { BAG_SIZE, EQUIP_SLOTS, type EquipSlot, type HeroSave, type ItemInstance } from '../game/hero';
import { compareItems, equip, itemState, removeItem, unequip, wornFor, type ItemBase } from '../game/items';
import { loadSlotHero } from '../hub/heroSlot';
import { LOOK } from '../look';
import { t } from '../strings';
import { ACCENT_FG, BAD_FG, CURSOR_BG, DIM_FG, FRAME_FG, GOOD_FG, LABEL_FG, MARKER, drawFrame } from './frame';
import { deltaText, describeItem, itemName, rarityFg } from './itemText';
import { codes, ellipsize, highlight, put, wrap } from './text';

/** Layout on the 80×30 grid (the frame takes rows 0..28, its hint row 27). */
const L = Object.freeze({
  titleW: 76,
  left: 2,
  wornY: 2,
  slotX: 4,
  slotW: 11,
  iconX: 16,
  nameX: 18,
  nameW: 20,
  bagY: 11,
  gridY: 12,
  gridRowGap: 2,
  cols: 8,
  cellW: 4,
  sepX: 39,
  rightX: 41,
  rightW: 37,
  rightY: 2,
  rightLast: 24,
  messageY: 25,
  messageW: 76,
});
const WORN = EQUIP_SLOTS.length;
const SEP = '│'.codePointAt(0)!;
const EMPTY_CELL = '·'.codePointAt(0)!;
const UNKNOWN = '?'.codePointAt(0)!;

interface Row {
  label: number[];
  glyph: number;
  fg: number;
  name: number[];
}
interface Line {
  text: number[];
  fg: number;
}

const glyphOf = (base: ItemBase | undefined): number => (base === undefined || base.icon.length === 0 ? UNKNOWN : base.icon.codePointAt(0)!);

export function bagScreen(c: Core): Omit<Screen, 'id'> {
  const api = c.api;
  const ctx = delveContext(c);
  const regs = api.world.registries;
  let hero: HeroSave | null = null;
  /** In a delve: the simulation is held and the hero is the one being played. */
  let inDelve = false;
  let slotIndex = -1;
  let name = '';
  /** 0..WORN-1 a worn slot, then the bag cells. */
  let selected = 0;
  /** The selection X was pressed on once, or -1. */
  let dropping = -1;
  let message = '';
  let revision = NaN;
  let dirty = true;

  let title: number[] = [];
  let hint: number[] = [];
  let wornLabel: number[] = [];
  let bagLabel: number[] = [];
  const rows: Row[] = EQUIP_SLOTS.map(() => ({ label: [], glyph: 0, fg: 0, name: [] }));
  const cells = Array.from({ length: BAG_SIZE }, () => ({ glyph: EMPTY_CELL, fg: DIM_FG }));
  let right: Line[] = [];
  let messageText: number[] = [];

  const itemAt = (i: number): ItemInstance | null => {
    if (hero === null) return null;
    return i < WORN ? (hero.equipped[EQUIP_SLOTS[i]!] ?? null) : (hero.bag[i - WORN] ?? null);
  };

  const build = (): void => {
    revision = api.lang.revision();
    dirty = false;
    const h = hero;
    if (h === null) return;
    title = codes(` ${t(c, 'bag.title', { name })} `, L.titleW);
    hint = codes(t(c, 'bag.hint'), L.titleW);
    wornLabel = codes(t(c, 'bag.worn'), L.nameX + L.nameW - L.left);
    bagLabel = codes(t(c, 'bag.bag', { n: h.bag.filter((x) => x !== null).length, size: BAG_SIZE }), L.nameX + L.nameW - L.left);
    for (let i = 0; i < WORN; i++) {
      const slot: EquipSlot = EQUIP_SLOTS[i]!;
      const it = h.equipped[slot];
      const r = rows[i]!;
      r.label = ellipsize(t(c, `slot.${slot === 'ring1' || slot === 'ring2' ? 'ring' : slot}`), L.slotW);
      r.glyph = it === undefined ? EMPTY_CELL : glyphOf(regs.get<ItemBase>('items', it.base));
      r.fg = it === undefined ? DIM_FG : rarityFg(it.rarity);
      r.name = it === undefined ? [] : ellipsize(itemName(c, it), L.nameW);
    }
    for (let k = 0; k < BAG_SIZE; k++) {
      const it = h.bag[k] ?? null;
      cells[k]!.glyph = it === null ? EMPTY_CELL : glyphOf(regs.get<ItemBase>('items', it.base));
      cells[k]!.fg = it === null ? DIM_FG : rarityFg(it.rarity);
    }
    right = [];
    const it = itemAt(selected);
    const room = L.rightLast - L.rightY + 1;
    const push = (text: string, fg: number): void => {
      for (const line of wrap(text, L.rightW)) if (right.length < room) right.push({ text: codes(line, L.rightW), fg });
    };
    if (it === null) push(t(c, 'bag.nothing'), LOOK.ash);
    else {
      right.push({ text: ellipsize(itemName(c, it), L.rightW), fg: rarityFg(it.rarity) });
      for (const line of describeItem(c, it)) push(line.text, line.fg);
      if (selected >= WORN && itemState(it, regs) === 'ok') {
        const current = wornFor(h, it, regs);
        if (right.length < room) right.push({ text: [], fg: LOOK.ash });
        const against =
          current.length === 0
            ? t(c, 'bag.compare_none')
            : current.length === 1
              ? t(c, 'bag.compare', { item: itemName(c, current[0]!) })
              : t(c, 'bag.compare_two', { item: itemName(c, current[0]!), other: itemName(c, current[1]!) });
        for (const line of wrap(against, L.rightW)) if (right.length < room) right.push({ text: codes(line, L.rightW), fg: LABEL_FG });
        const deltas = compareItems(it, current, regs);
        if (deltas.length === 0) push(t(c, 'bag.same'), LOOK.ash);
        for (const d of deltas) push(deltaText(c, d), d.delta > 0 ? GOOD_FG : BAD_FG);
      }
    }
    messageText = codes(message, L.messageW);
  };

  /** The hero changed: its gear follows in a delve; in the hub it is written and saved. */
  const changed = (): void => {
    if (hero === null) return;
    if (inDelve) applyGear(c, ctx);
    else if (slotIndex >= 0) writeHero(c, slotIndex, hero);
    dirty = true;
  };

  const act = (): void => {
    const h = hero;
    if (h === null) return;
    if (selected < WORN) {
      const r = unequip(h, EQUIP_SLOTS[selected]!);
      if (r.ok) changed();
      else if (r.reason === 'bag_full') say(t(c, 'bag.full'));
      return;
    }
    const r = equip(h, selected - WORN, regs);
    if (r.ok) changed();
    else if (r.reason === 'bag_full') say(t(c, 'bag.full'));
    else if (r.reason === 'missing') say(t(c, 'bag.cannot_wear'));
  };

  const say = (text: string): void => {
    message = text;
    dirty = true;
  };

  const drop = (): void => {
    const it = itemAt(selected);
    if (hero === null || it === null) return;
    const label = itemName(c, it);
    if (dropping !== selected) {
      dropping = selected;
      say(t(c, 'bag.confirm_drop', { item: label }));
      return;
    }
    dropping = -1;
    removeItem(hero, it);
    message = t(c, 'bag.dropped', { item: label });
    changed();
  };

  const move = (dx: number, dy: number): void => {
    let s = selected;
    if (s < WORN) {
      if (dy < 0) s = Math.max(0, s - 1);
      else if (dy > 0) s = s + 1 < WORN ? s + 1 : WORN;
    } else {
      const k = s - WORN;
      const col = k % L.cols;
      if (dx < 0 && col > 0) s--;
      else if (dx > 0 && col < L.cols - 1 && k + 1 < BAG_SIZE) s++;
      else if (dy < 0) s = k < L.cols ? WORN - 1 : s - L.cols;
      else if (dy > 0 && k + L.cols < BAG_SIZE) s += L.cols;
    }
    if (s === selected) return;
    selected = s;
    dropping = -1;
    message = '';
    dirty = true;
  };

  const open = (): boolean => {
    hero = null;
    inDelve = false;
    slotIndex = -1;
    const index = api.account.activeSlotIndex();
    const slot = api.account.activeSlot();
    if (index === null || slot === null) return false;
    name = slot.name;
    if (activeDelve(ctx) !== undefined && ctx.heroSave !== null) {
      inDelve = true;
      hero = ctx.heroSave;
      api.events.emit('core:pause');
    } else {
      hero = loadSlotHero(c, slot);
      slotIndex = index;
    }
    return hero !== null;
  };

  return {
    enter(sc) {
      selected = 0;
      dropping = -1;
      message = '';
      dirty = true;
      if (!open()) {
        api.log.warn('core:bag: no hero to show');
        sc.stack.pop();
      }
    },
    update(sc) {
      const input = sc.input;
      input.consumeText();
      if (input.pressed('back') || input.pressed('bag')) {
        sc.stack.pop();
        return;
      }
      // The delve ended under it (another mod, a death that was already playing): nothing to show.
      if (inDelve && activeDelve(ctx) === undefined) {
        sc.stack.pop();
        return;
      }
      if (input.pressed('up')) move(0, -1);
      if (input.pressed('down')) move(0, 1);
      if (input.pressed('left')) move(-1, 0);
      if (input.pressed('right')) move(1, 0);
      if (input.pressed('confirm')) {
        dropping = -1;
        message = '';
        dirty = true;
        act();
      }
      if (input.pressed('delete')) drop();
    },
    draw(_sc, g) {
      if (hero === null) return;
      if (dirty || api.lang.revision() !== revision) build();
      drawFrame(g, title, hint);
      for (let y = 1; y < L.messageY; y++) g.set(L.sepX, y, SEP, FRAME_FG);
      put(g, L.left, L.wornY, wornLabel, LABEL_FG);
      for (let i = 0; i < WORN; i++) {
        const r = rows[i]!;
        const y = L.wornY + 1 + i;
        put(g, L.slotX, y, r.label, LABEL_FG);
        g.set(L.iconX, y, r.glyph, r.fg);
        put(g, L.nameX, y, r.name, r.fg);
        if (i === selected) mark(g, y, L.slotX - 1, L.nameX + L.nameW - L.slotX + 1);
      }
      put(g, L.left, L.bagY, bagLabel, LABEL_FG);
      for (let k = 0; k < BAG_SIZE; k++) {
        const x = L.slotX + (k % L.cols) * L.cellW;
        const y = L.gridY + Math.floor(k / L.cols) * L.gridRowGap;
        g.set(x + 1, y, cells[k]!.glyph, cells[k]!.fg);
        if (k + WORN === selected) mark(g, y, x, L.cellW - 1);
      }
      for (let i = 0; i < right.length; i++) put(g, L.rightX, L.rightY + i, right[i]!.text, right[i]!.fg);
      put(g, L.left, L.messageY, messageText, ACCENT_FG);
    },
    exit() {
      if (inDelve) {
        // A cell freed lets the hero take what it left on the floor of the room, before anything else happens.
        collectLoot(c);
        api.events.emit('core:resume');
      }
      hero = null;
    },
  };
}

/** The cursor on row `y`: the marker left of `x` and the highlight over `w` cells. */
function mark(g: GridBuffer, y: number, x: number, w: number): void {
  g.set(L.left, y, MARKER, ACCENT_FG);
  highlight(g, x, y, w, CURSOR_BG);
}
