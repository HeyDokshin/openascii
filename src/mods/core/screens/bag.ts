/**
 * `core:bag`: the hero's gear and bag. Opened from the hub (the Campfire's post, or the `bag` key) and from the delve
 * (the `bag` key, also at a fork, the stairs or a feature's choice), where it holds the simulation while open
 * (`core:pause` / `core:resume`); and by a vendor's item service (the Smith's sell, upgrade, reroll and salvage), when
 * it is opened with `{ vendor, service }` — the index of that service in the vendor's data.
 *
 * Left: the seven worn slots (label, glyph, name in its rarity's colour) and the bag, `BAG_SIZE` cells in a grid of
 * glyphs. Right: the selected item (`itemDetail`) — its name, its description and, for an item in the bag, how wearing
 * it would change the stats against what would come off for it (`wornFor`). With a service, the comparison gives way
 * to what the service offers for the item: its price, its cost and the materials held, what salvaging it gives, or
 * the affixes to choose from for a reroll. Names too long for their place end in a visible "…".
 *
 * Keys (the frame channel): arrows move (from the last worn slot down into the bag grid, from its top row up again);
 * `confirm` wears the selected bag item (what it replaces goes to the bag) or takes the worn one off; `junk` (J) marks
 * or unmarks a bag item as junk (a red × beside its glyph; the Smith sells or salvages every marked item at once);
 * `delete` (X) asks, and a second X throws the item away for good; `back` or `bag` closes. A refusal (the bag is full, the item's
 * mod is not loaded) is said on the message line. With a service, `confirm` does the service on the selected item
 * instead (`game/vendors.ts`): selling or salvaging a unique asks for a second `confirm`; a reroll first asks which
 * affix (↑/↓, `confirm`; `back` cancels the choice); X does nothing; a refusal says why and changes nothing.
 *
 * In the hub, every change is written to the slot and saved at once. In a delve the change is to the hero being
 * played (`ctx.heroSave`): its stats, attack and drawn gear follow at once (`applyGear`), and it is written at the
 * next checkpoint or at the end, like everything else found or changed in a delve. When it closes there, the hero
 * picks up what it reached and left on the floor of its room for want of a cell (`collectLoot`), before the
 * simulation goes on.
 *
 * Text is built when the screen opens, after every change and when the language changes; drawing builds no strings.
 */

import type { GridBuffer, Id, Screen } from '@openascii/sdk';
import type { Core } from '../core';
import { activeDelve, delveContext } from '../delve/context';
import { writeHero } from '../delve/flow';
import { applyGear } from '../delve/gear';
import { collectLoot } from '../delve/loot';
import { BAG_SIZE, EQUIP_SLOTS, type EquipSlot, type HeroSave, type ItemInstance } from '../game/hero';
import { UPGRADE_LIMITS, equip, removeItem, toggleJunk, unequip, type AffixDef, type ItemBase, type MaterialDef } from '../game/items';
import {
  reroll,
  rerollCost,
  salvage,
  salvageYield,
  sell,
  sellPrice,
  upgrade,
  upgradeCost,
  type Outcome,
  type Place,
  type ServiceDef,
  type VendorDef,
} from '../game/vendors';
import { loadSlotHero } from '../hub/heroSlot';
import { LOOK } from '../look';
import { contentText, t, textRevision, type CoreKey } from '../strings';
import { ACCENT_FG, CURSOR_BG, DIM_FG, FRAME_FG, LABEL_FG, MARKER, TEXT_FG, drawFrame, hintRow } from './frame';
import { swallowTap, tappedCell, tappedRow } from './taps';
import { menuStrip, type TouchAction } from './touchMenu';
import { itemDetail, pushWrapped, type PaneLine } from './itemDetail';
import { itemName, modText, rarityFg } from './itemText';
import { codes, ellipsize, highlight, put } from './text';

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
/** Drawn beside the glyph of a bag item marked as junk. */
const JUNK_MARK = '×'.codePointAt(0)!;
/** The item services the bag screen does. */
type ItemService = Extract<ServiceDef, { type: 'sell' | 'upgrade' | 'reroll' | 'salvage' }>;
const ITEM_SERVICES: readonly string[] = ['sell', 'upgrade', 'reroll', 'salvage'];

interface Row {
  label: number[];
  glyph: number;
  fg: number;
  name: number[];
}

const glyphOf = (base: ItemBase | undefined): number => (base === undefined || base.icon.length === 0 ? UNKNOWN : base.icon.codePointAt(0)!);

/** What a vendor opens the bag with: the vendor's id and which of its services. */
export interface BagParams {
  vendor?: Id;
  service?: number;
}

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
  /** The selection X (or a service's confirm) was pressed on once, or -1. */
  let dropping = -1;
  let message = '';
  let revision = NaN;
  let dirty = true;
  /** The vendor's service this bag does, if any; and, choosing a reroll, the affix chosen (-1: not choosing). */
  let vendorId = '' as Id;
  let vendor: VendorDef | null = null;
  let service: ItemService | null = null;
  let choosing = -1;
  const rerolls = api.rng('core:reroll');

  let title: number[] = [];
  let hint: number[] = [];
  let wornLabel: number[] = [];
  let bagLabel: number[] = [];
  const rows: Row[] = EQUIP_SLOTS.map(() => ({ label: [], glyph: 0, fg: 0, name: [] }));
  const cells = Array.from({ length: BAG_SIZE }, () => ({ glyph: EMPTY_CELL, fg: DIM_FG, junk: false }));
  let right: PaneLine[] = [];
  let messageText: number[] = [];

  const placeOf = (i: number): Place => (i < WORN ? { kind: 'worn', slot: EQUIP_SLOTS[i]! } : { kind: 'bag', cell: i - WORN });
  const itemAt = (i: number): ItemInstance | null => {
    if (hero === null) return null;
    return i < WORN ? (hero.equipped[EQUIP_SLOTS[i]!] ?? null) : (hero.bag[i - WORN] ?? null);
  };
  const money = (n: number): string => t(c, 'money', { n });
  const materialName = (id: Id): string => {
    const m = regs.get<MaterialDef>('materials', id);
    return m === undefined ? id : contentText(c, 'materials', id, 'name', m.name);
  };
  const vendorName = (): string => (vendor === null ? '' : contentText(c, 'vendors', vendorId, 'name', vendor.name));
  const economy = () => ctx.config().economy;

  /** What the service offers for `it`, below its description. */
  const offer = (h: HeroSave, it: ItemInstance, room: number): void => {
    const s = service;
    if (s === null) return;
    const push = (text: string, fg: number): void => pushWrapped(right, text, fg, L.rightW, room);
    if (right.length < room) right.push({ text: [], fg: LOOK.ash });
    if (s.type === 'sell') push(t(c, 'vendor.offer.sell', { price: money(sellPrice(it, s.share, economy())) }), ACCENT_FG);
    else if (s.type === 'upgrade') {
      if (it.upgrade >= UPGRADE_LIMITS.max) push(t(c, 'vendor.offer.maxed', { n: it.upgrade }), LOOK.ash);
      else {
        const cost = upgradeCost(it, s);
        push(t(c, 'vendor.offer.upgrade', { n: it.upgrade + 1, price: money(cost.gold) }), ACCENT_FG);
        if (cost.material !== undefined)
          push(t(c, 'vendor.offer.material', { material: materialName(cost.material), n: cost.materials, have: h.materials[cost.material] ?? 0 }), TEXT_FG);
      }
    } else if (s.type === 'reroll') {
      const cost = rerollCost(s);
      push(t(c, 'vendor.offer.reroll', { price: money(cost.gold) }), ACCENT_FG);
      push(t(c, 'vendor.offer.material', { material: materialName(cost.material), n: cost.materials, have: h.materials[cost.material] ?? 0 }), TEXT_FG);
      if (choosing >= 0) {
        push(t(c, 'vendor.offer.choose'), LABEL_FG);
        it.affixes.forEach((a, k) => {
          const def = regs.get<AffixDef>('affixes', a.id);
          const label = def === undefined ? a.id : `${contentText(c, 'affixes', a.id, 'name', def.name)}: ${def.mods.map((m, j) => modText(c, m.stat, m.op, a.rolls[j] ?? m.range[0])).join(', ')}`;
          push(`${k === choosing ? '> ' : '  '}${label}`, k === choosing ? ACCENT_FG : TEXT_FG);
        });
      }
    } else {
      push(t(c, 'vendor.offer.salvage'), ACCENT_FG);
      for (const y of salvageYield(it, s)) push(t(c, 'vendor.offer.yield', { material: materialName(y.material), n: y.amount }), TEXT_FG);
    }
  };

  const build = (): void => {
    revision = textRevision(c);
    dirty = false;
    const h = hero;
    if (h === null) return;
    if (service === null) {
      title = codes(` ${t(c, 'bag.title', { name })} `, L.titleW);
      hint = ellipsize(t(c, 'bag.hint'), L.titleW);
    } else {
      title = ellipsize(` ${t(c, 'bag.service_title', { vendor: vendorName(), service: t(c, `svc.${service.type}` as CoreKey) })} `, L.titleW);
      hint = ellipsize(t(c, 'bag.hint_service', { action: t(c, `svc.act.${service.type}` as CoreKey) }), L.titleW);
    }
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
      cells[k]!.junk = it?.junk === true;
    }
    const it = itemAt(selected);
    const room = L.rightLast - L.rightY + 1;
    right = itemDetail(c, h, it, service === null && selected >= WORN, L.rightW, room);
    if (it?.junk === true) pushWrapped(right, t(c, 'bag.junk_detail'), LOOK.blood, L.rightW, room);
    if (it !== null) offer(h, it, room);
    messageText = codes(message, L.messageW);
  };

  /** The hero changed: its gear follows in a delve; in the hub it is written and saved. */
  const changed = (): void => {
    if (hero === null) return;
    if (inDelve) applyGear(c, ctx);
    else if (slotIndex >= 0) writeHero(c, slotIndex, hero);
    dirty = true;
  };

  const say = (text: string): void => {
    message = text;
    dirty = true;
  };

  const refused = (r: Outcome): boolean => {
    if (r.ok) return false;
    say(t(c, `vendor.refused.${r.reason}` as CoreKey));
    return true;
  };

  /** The service on the selected item. */
  const serve = (s: ItemService): void => {
    const h = hero;
    const it = itemAt(selected);
    if (h === null) return;
    if (it === null) {
      say(t(c, 'vendor.refused.empty'));
      return;
    }
    const label = itemName(c, it);
    const place = placeOf(selected);
    if (s.type === 'reroll') {
      if (choosing < 0) {
        if (it.affixes.length === 0) say(t(c, 'vendor.refused.no_affix'));
        else {
          choosing = 0;
          dirty = true;
        }
        return;
      }
      const r = reroll(h, place, choosing, s, regs, rerolls);
      choosing = -1;
      dirty = true;
      if (refused(r)) return;
      say(t(c, 'vendor.rerolled', { item: itemName(c, it) }));
      changed();
      return;
    }
    // A unique is sold or salvaged only on a second confirm.
    if ((s.type === 'sell' || s.type === 'salvage') && it.rarity === 'unique' && place.kind === 'bag' && dropping !== selected) {
      dropping = selected;
      say(t(c, s.type === 'sell' ? 'vendor.confirm_sell' : 'vendor.confirm_salvage', { item: label }));
      return;
    }
    dropping = -1;
    if (s.type === 'sell') {
      const price = sellPrice(it, s.share, economy());
      if (refused(sell(h, place, price))) return;
      say(t(c, 'vendor.sold', { item: label, price: money(price) }));
    } else if (s.type === 'upgrade') {
      if (refused(upgrade(h, place, s, regs))) return;
      say(t(c, 'vendor.upgraded', { item: itemName(c, it) }));
    } else {
      const gives = salvageYield(it, s).map((y) => t(c, 'vendor.offer.yield', { material: materialName(y.material), n: y.amount }));
      if (refused(salvage(h, place, s))) return;
      say(t(c, 'vendor.salvaged', { item: label, list: gives.join(', ') }));
    }
    changed();
  };

  const act = (): void => {
    const h = hero;
    if (h === null) return;
    if (service !== null) {
      serve(service);
      return;
    }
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

  /** The junk key: marks or unmarks the selected bag item (worn ones cannot be). */
  const markJunk = (): void => {
    const h = hero;
    if (h === null || service !== null) return;
    dropping = -1;
    if (selected < WORN) {
      say(t(c, 'bag.junk_worn'));
      return;
    }
    const it = itemAt(selected);
    const on = toggleJunk(h, selected - WORN);
    if (it === null || on === null) return;
    say(t(c, on ? 'bag.junk_on' : 'bag.junk_off', { item: itemName(c, it) }));
    changed();
  };

  const drop = (): void => {
    const it = itemAt(selected);
    if (hero === null || it === null || service !== null) return;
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

  /** Up/down through the affixes being chosen for a reroll. */
  const chooseAffix = (d: number): void => {
    const n = itemAt(selected)?.affixes.length ?? 0;
    if (n === 0) return;
    choosing = (choosing + d + n) % n;
    dirty = true;
  };

  /** The vendor's item service named by `params`, or null (a bag without one). */
  const serviceOf = (params: BagParams | undefined): ItemService | null => {
    vendorId = (params?.vendor ?? '') as Id;
    vendor = params?.vendor === undefined ? null : (regs.get<VendorDef>('vendors', params.vendor) ?? null);
    const s = params?.service === undefined ? undefined : vendor?.services[params.service];
    return s !== undefined && ITEM_SERVICES.includes(s.type) ? (s as ItemService) : null;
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
      service = null;
      hero = ctx.heroSave;
      api.events.emit('core:pause');
    } else {
      hero = loadSlotHero(c, slot);
      slotIndex = index;
    }
    return hero !== null;
  };

  return {
    enter(sc, params) {
      selected = 0;
      dropping = -1;
      choosing = -1;
      message = '';
      dirty = true;
      service = serviceOf(params as BagParams | undefined);
      if (!open()) {
        api.log.warn('core:bag: no hero to show');
        sc.stack.pop();
        return;
      }
      menuStrip(c, TOUCH_ACTIONS);
    },
    update(sc) {
      const input = sc.input;
      input.consumeText();
      // A tap on a worn row or a bag cell puts the cursor there, a tap on the one under the cursor (or on the hint
      // row) acts; anywhere else it does nothing.
      let cellTap = -1;
      if (choosing < 0) {
        cellTap = tappedRow(input, L.slotX - 1, L.wornY + 1, L.nameX + L.nameW - L.slotX + 1, WORN);
        if (cellTap < 0) {
          cellTap = tappedCell(input, L.slotX, L.gridY, L.cellW, L.cols, BAG_SIZE, L.gridRowGap);
          if (cellTap >= 0) cellTap += WORN;
        }
      }
      const again = cellTap >= 0 && cellTap === selected;
      if (cellTap >= 0 && !again) {
        selected = cellTap;
        dropping = -1;
        message = '';
        dirty = true;
      }
      const hintTap = swallowTap(input, hintRow(c.api.world.grid.rows)) || again;
      if (choosing >= 0) {
        if (input.pressed('back')) {
          choosing = -1;
          dirty = true;
          return;
        }
        if (input.pressed('up')) chooseAffix(-1);
        if (input.pressed('down')) chooseAffix(1);
        if (hintTap || input.pressed('confirm')) act();
        return;
      }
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
      if (hintTap || input.pressed('confirm')) {
        if (service === null) {
          dropping = -1;
          message = '';
        }
        dirty = true;
        act();
      }
      if (input.pressed('delete')) drop();
      if (input.pressed('junk')) markJunk();
    },
    draw(_sc, g) {
      if (hero === null) return;
      if (dirty || textRevision(c) !== revision) build();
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
        if (cells[k]!.junk) g.set(x + 2, y, JUNK_MARK, LOOK.blood);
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

/** The bag's keys besides the menu's, as touch buttons. */
const TOUCH_ACTIONS: readonly TouchAction[] = [
  { action: 'junk', label: 'touch.junk' },
  { action: 'delete', label: 'touch.drop' },
];

/** The cursor on row `y`: the marker left of `x` and the highlight over `w` cells. */
function mark(g: GridBuffer, y: number, x: number, w: number): void {
  g.set(L.left, y, MARKER, ACCENT_FG);
  highlight(g, x, y, w, CURSOR_BG);
}
