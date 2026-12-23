/**
 * `core:shop`: a vendor's post (`{ vendor }`: a `vendors` entry) — the Smith's and the Alchemist's, and any mod's vendor
 * that is only data. Lists, top down, its wares (its `stock`, rolled by `rollStock`: the same until the hero's next
 * delve; a place bought stays listed as sold, so a second press never buys the next one), the ranks of the potion it
 * brews, its tonics and its item services (sell, upgrade, reroll, salvage), each with its price — after selling and
 * salvaging, the same for every bag item marked as junk at once (with the count; asked once, done on a second
 * `confirm`, all or none: `sellMarked`, `salvageMarked`); the purse above;
 * the selected row described on the right (a ware with how wearing it would change the hero's stats).
 *
 * Keys (the frame channel): ↑/↓ choose; `confirm` buys a ware, a potion rank or a tonic (`game/vendors.ts`: refused
 * with the reason shown and nothing changed when it cannot be had), or opens the bag to do an item service on the
 * item chosen there (`core:bag` with `{ vendor, service }`); `back` returns to the town. Every purchase is written to
 * the slot and saved at once.
 *
 * Text is built when it opens, after every change and when the language changes; drawing builds no strings.
 */

import type { Id, InputMap, Screen } from '@openascii/sdk';
import type { Core } from '../core';
import { delveContext } from '../delve/context';
import { writeHero } from '../delve/flow';
import type { HeroSave, ItemInstance } from '../game/hero';
import { UPGRADE_LIMITS, markedCells, type ItemBase, type MaterialDef } from '../game/items';
import {
  VENDOR_LIMITS,
  buyStock,
  buyTonic,
  improvePotion,
  potionCost,
  potionNext,
  rollStock,
  salvageMarked,
  sellMarked,
  sellPrice,
  stockPrice,
  type Outcome,
  type ServiceDef,
  type TonicDef,
  type VendorDef,
} from '../game/vendors';
import { LOOK } from '../look';
import { BAG_SCREEN } from '../screens/ids';
import { ACCENT_FG, CURSOR_BG, DIM_FG, FRAME_FG, LABEL_FG, MARKER, TEXT_FG, drawFrame, hintRow } from '../screens/frame';
import { swallowTap } from '../screens/taps';
import { itemDetail, pushWrapped, type PaneLine } from '../screens/itemDetail';
import { itemName, modText, rarityFg } from '../screens/itemText';
import { codes, ellipsize, highlight, put } from '../screens/text';
import { contentText, t, textRevision, type CoreKey } from '../strings';
import { loadSlotHero } from './heroSlot';

const L = Object.freeze({
  titleW: 76,
  left: 2,
  purseY: 2,
  listY: 4,
  iconX: 4,
  nameX: 6,
  nameW: 24,
  priceEnd: 38,
  rowW: 36,
  sepX: 39,
  rightX: 41,
  rightW: 37,
  rightY: 2,
  rightLast: 24,
  messageY: 25,
  messageW: 76,
  /** Rows of the list that fit between its top and the message line. */
  view: 20,
});
/** Shown at the list's right edge above and below it when rows are out of sight. */
const MORE = Object.freeze({ above: '▲'.codePointAt(0)!, below: '▼'.codePointAt(0)! });
const SEP = '│'.codePointAt(0)!;
const PERCENT = 100;
const ELLIPSIS = '…';

type Row =
  | { kind: 'ware'; index: number }
  | { kind: 'potion'; svc: Extract<ServiceDef, { type: 'potion' }> }
  | { kind: 'tonic'; id: Id; def: TonicDef }
  | { kind: 'items'; index: number; svc: Extract<ServiceDef, { type: 'sell' | 'upgrade' | 'reroll' | 'salvage' }> }
  /** Selling or salvaging every bag item marked as junk at once (after the service it does). */
  | { kind: 'marked'; svc: Extract<ServiceDef, { type: 'sell' | 'salvage' }> };

interface Drawn {
  /** -1: a section's heading. */
  row: number;
  icon: number;
  iconFg: number;
  text: number[];
  fg: number;
  price: number[];
  priceFg: number;
}

export function shopScreen(c: Core): Omit<Screen, 'id'> {
  const api = c.api;
  const regs = api.world.registries;
  const ctx = delveContext(c);
  let vendorId = '' as Id;
  let vendor: VendorDef | null = null;
  let hero: HeroSave | null = null;
  let slotIndex = -1;
  let rows: Row[] = [];
  let stock: (ItemInstance | null)[] = [];
  /** The wares as rolled before this visit's purchases (a place bought stays listed as sold). */
  let offered: (ItemInstance | null)[] = [];
  let selected = 0;
  let message = '';
  /** The marked row whose `confirm` was pressed once (the second one does it), or -1. */
  let pending = -1;
  let dirty = true;
  let revision = NaN;
  let title: number[] = [];
  let hint: number[] = [];
  let purse: number[] = [];
  let drawn: Drawn[] = [];
  /** Per drawn entry, its line in the whole list (a section after the first has a blank line before its heading), and the list's length in lines. */
  let lineOf: number[] = [];
  let lines = 0;
  /** The first line of the list in view. */
  let top = 0;
  let right: PaneLine[] = [];
  let messageText: number[] = [];

  const money = (n: number): string => t(c, 'money', { n });
  const named = (kind: string, id: Id, text: string | undefined): string => (text === undefined ? id : contentText(c, kind, id, 'name', text));
  const percent = (v: number): number => Math.round(v * PERCENT);
  const economy = () => ctx.config().economy;
  const stockCtx = () => ({ regs, rarityWeights: ctx.config().loot.rarity, slot: slotIndex });

  /** The rows of the vendor's data. */
  const listRows = (v: VendorDef): Row[] => {
    const out: Row[] = [];
    if (v.stock !== undefined) for (let i = 0; i < v.stock.size; i++) out.push({ kind: 'ware', index: i });
    v.services.forEach((s) => {
      if (s.type === 'potion') out.push({ kind: 'potion', svc: s });
      else if (s.type === 'tonics')
        for (const id of api.registries.resolve('tonics', s.tonics).slice(0, VENDOR_LIMITS.maxTonics)) {
          const def = regs.get<TonicDef>('tonics', id);
          if (def !== undefined) out.push({ kind: 'tonic', id, def });
        }
    });
    v.services.forEach((s, index) => {
      if (s.type === 'sell' || s.type === 'upgrade' || s.type === 'reroll' || s.type === 'salvage') out.push({ kind: 'items', index, svc: s });
      if (s.type === 'sell' || s.type === 'salvage') out.push({ kind: 'marked', svc: s });
    });
    return out;
  };

  /** A row's look: its icon, text and price. */
  const look = (h: HeroSave, r: Row, i: number): Drawn => {
    const d: Drawn = { row: i, icon: 0, iconFg: TEXT_FG, text: [], fg: TEXT_FG, price: [], priceFg: ACCENT_FG };
    if (r.kind === 'ware') {
      const it = offered[r.index] ?? null;
      const sold = it === null || stock[r.index] === null;
      if (it === null) {
        d.text = ellipsize(t(c, 'shop.sold'), L.nameW);
        d.fg = DIM_FG;
        return d;
      }
      d.icon = regs.get<ItemBase>('items', it.base)?.icon.codePointAt(0) ?? 0;
      d.iconFg = sold ? DIM_FG : rarityFg(it.rarity);
      d.text = ellipsize(itemName(c, it), L.nameW);
      d.fg = sold ? DIM_FG : rarityFg(it.rarity);
      d.price = codes(sold ? t(c, 'shop.sold') : String(stockPrice(it, vendor!.stock!, economy())), L.rowW);
      d.priceFg = sold ? DIM_FG : ACCENT_FG;
    } else if (r.kind === 'potion') {
      const heal = r.svc.field === 'heal';
      const now = h.potion[r.svc.field];
      const maxed = now >= r.svc.max;
      const from = heal ? percent(now) : now;
      const to = heal ? percent(potionNext(h, r.svc)) : potionNext(h, r.svc);
      d.text = ellipsize(t(c, `shop.svc.${r.svc.field}${maxed ? '_max' : ''}` as CoreKey, { from, to }), L.rowW - 2);
      d.price = maxed ? [] : codes(String(potionCost(h, r.svc)), L.rowW);
    } else if (r.kind === 'tonic') {
      d.icon = r.def.icon.codePointAt(0)!;
      d.iconFg = LOOK.moss;
      d.text = ellipsize(named('tonics', r.id, r.def.name), L.nameW);
      const held = h.tonics.includes(r.id);
      d.price = codes(held ? t(c, 'shop.carried') : String(r.def.price), L.rowW);
      d.priceFg = held ? LOOK.moss : ACCENT_FG;
    } else if (r.kind === 'marked') {
      const cells = markedCells(h);
      d.text = ellipsize(t(c, `shop.svc.${r.svc.type}_marked` as CoreKey, { n: cells.length }), L.rowW - 2);
      if (r.svc.type === 'sell' && cells.length > 0) d.price = codes(String(markedValue(h, r.svc.share)), L.rowW);
      if (cells.length === 0) d.fg = DIM_FG;
    } else d.text = ellipsize(`${t(c, `svc.${r.svc.type}` as CoreKey)}${ELLIPSIS}`, L.rowW - 2);
    return d;
  };

  /** What the Smith pays for every marked item. */
  const markedValue = (h: HeroSave, share: number): number => markedCells(h).reduce((n, k) => n + sellPrice(h.bag[k]!, share, economy()), 0);

  /** The right pane for row `r`. */
  const describe = (h: HeroSave, r: Row | undefined): PaneLine[] => {
    const room = L.rightLast - L.rightY + 1;
    if (r === undefined) {
      const out: PaneLine[] = [];
      pushWrapped(out, t(c, 'shop.nothing'), LOOK.ash, L.rightW, room);
      return out;
    }
    if (r.kind === 'ware') return itemDetail(c, h, stock[r.index] ?? offered[r.index] ?? null, true, L.rightW, room);
    const out: PaneLine[] = [];
    const push = (text: string, fg: number): void => pushWrapped(out, text, fg, L.rightW, room);
    if (r.kind === 'potion') push(t(c, `shop.desc.${r.svc.field}` as CoreKey), TEXT_FG);
    else if (r.kind === 'marked')
      push(t(c, `shop.desc.${r.svc.type}_marked` as CoreKey, { share: r.svc.type === 'sell' ? percent(r.svc.share) : 0 }), TEXT_FG);
    else if (r.kind === 'tonic') {
      out.push({ text: ellipsize(named('tonics', r.id, r.def.name), L.rightW), fg: LOOK.moss });
      if (r.def.desc !== '') push(contentText(c, 'tonics', r.id, 'desc', r.def.desc), LOOK.ash);
      for (const m of r.def.mods) push(modText(c, m.stat, m.op, m.value), LOOK.bone);
      push(t(c, 'shop.desc.tonic'), TEXT_FG);
    } else {
      const s = r.svc;
      if (s.type === 'sell') push(t(c, 'shop.desc.sell', { share: percent(s.share) }), TEXT_FG);
      else if (s.type === 'upgrade') push(t(c, 'shop.desc.upgrade', { step: percent(UPGRADE_LIMITS.step), max: UPGRADE_LIMITS.max }), TEXT_FG);
      else push(t(c, `shop.desc.${s.type}` as CoreKey), TEXT_FG);
    }
    return out;
  };

  const build = (): void => {
    revision = textRevision(c);
    dirty = false;
    const h = hero;
    const v = vendor;
    if (h === null || v === null) return;
    title = ellipsize(` ${named('vendors', vendorId, v.name)} `, L.titleW);
    hint = ellipsize(t(c, 'shop.hint'), L.titleW);
    const parts = [t(c, 'hub.gold', { gold: h.gold })];
    for (const [id, n] of Object.entries(h.materials) as [Id, number][]) parts.push(t(c, 'hub.material', { name: named('materials', id, regs.get<MaterialDef>('materials', id)?.name), n }));
    purse = ellipsize(parts.join('   '), L.titleW);
    drawn = [];
    let section = '';
    rows.forEach((r, i) => {
      const s = r.kind === 'ware' ? 'shop.wares' : 'shop.services';
      if (s !== section) {
        section = s;
        drawn.push({ row: -1, icon: 0, iconFg: 0, text: ellipsize(t(c, s), L.rowW), fg: LABEL_FG, price: [], priceFg: 0 });
      }
      drawn.push(look(h, r, i));
    });
    lineOf = [];
    lines = 0;
    for (const d of drawn) {
      if (d.row < 0 && lines > 0) lines++;
      lineOf.push(lines++);
    }
    // Scroll just enough to show the chosen row (with its section's heading when it is the section's first).
    const at = drawn.findIndex((d) => d.row === selected);
    if (at >= 0) {
      const line = lineOf[at]!;
      const first = drawn[at - 1]?.row === -1 ? line - 1 : line;
      if (first < top) top = first;
      else if (line >= top + L.view) top = line - L.view + 1;
    }
    top = Math.max(0, Math.min(top, lines - L.view));
    right = describe(h, rows[selected]);
    messageText = codes(message, L.messageW);
  };

  const say = (text: string): void => {
    message = text;
    dirty = true;
  };

  /** A purchase's outcome: written and said, or refused and said why. */
  const done = (r: Outcome | { ok: false; reason: string } | { ok: true }, said: () => string): void => {
    if (!r.ok) {
      say(t(c, `vendor.refused.${r.reason}` as CoreKey));
      return;
    }
    writeHero(c, slotIndex, hero!);
    say(said());
  };

  const act = (ctx2: { stack: { push(id: Id, params?: unknown): void } }): void => {
    const h = hero;
    const v = vendor;
    const r = rows[selected];
    if (h === null || v === null || r === undefined) return;
    if (r.kind !== 'marked') pending = -1;
    if (r.kind === 'marked') {
      marked(h, r.svc);
      dirty = true;
      return;
    }
    if (r.kind === 'ware') {
      const it = stock[r.index] ?? null;
      const price = it === null ? 0 : stockPrice(it, v.stock!, economy());
      done(buyStock(h, vendorId, r.index, stock, price), () => t(c, 'vendor.bought', { item: itemName(c, it!), price: money(price) }));
    } else if (r.kind === 'potion') done(improvePotion(h, r.svc), () => t(c, 'vendor.potion'));
    else if (r.kind === 'tonic') done(buyTonic(h, r.id, r.def), () => t(c, 'vendor.tonic', { tonic: named('tonics', r.id, r.def.name) }));
    else ctx2.stack.push(BAG_SCREEN, { vendor: vendorId, service: r.index });
    if (r.kind === 'ware') stock = rollStock(vendorId, v.stock!, h, stockCtx());
    dirty = true;
  };

  /** The row of the list tapped this frame (the tap consumed), or -1. */
  const tappedWare = (input: InputMap): number => {
    const tap = input.peekTap();
    if (tap === null || tap.col < L.left || tap.col > L.priceEnd || tap.row < L.listY || tap.row >= L.listY + L.view) return -1;
    for (let i = 0; i < drawn.length; i++) {
      if (drawn[i]!.row < 0 || L.listY + lineOf[i]! - top !== tap.row) continue;
      input.consumeTap();
      return drawn[i]!.row;
    }
    return -1;
  };

  /** Sells or salvages every marked item: the first `confirm` asks (saying how many, and for how much), the second does it. */
  const marked = (h: HeroSave, svc: Extract<ServiceDef, { type: 'sell' | 'salvage' }>): void => {
    const n = markedCells(h).length;
    if (n === 0) {
      pending = -1;
      say(t(c, 'vendor.refused.none_marked'));
      return;
    }
    if (pending !== selected) {
      pending = selected;
      const price = svc.type === 'sell' ? money(markedValue(h, svc.share)) : '';
      say(t(c, svc.type === 'sell' ? 'vendor.confirm_sell_marked' : 'vendor.confirm_salvage_marked', { n, price }));
      return;
    }
    pending = -1;
    if (svc.type === 'sell') {
      const r = sellMarked(h, (it) => sellPrice(it, svc.share, economy()));
      done(r, () => (r.ok ? t(c, 'vendor.sold_marked', { n: r.count, price: money(r.gold) }) : ''));
    } else {
      const r = salvageMarked(h, svc);
      const list = (gave: Record<Id, number>): string =>
        (Object.entries(gave) as [Id, number][]).map(([m, k]) => t(c, 'vendor.offer.yield', { material: named('materials', m, regs.get<MaterialDef>('materials', m)?.name), n: k })).join(', ');
      done(r, () => (r.ok ? t(c, 'vendor.salvaged_marked', { n: r.count, list: list(r.materials) }) : ''));
    }
  };

  /** Reads the hero (again, after the bag closes) and the vendor. */
  const load = (): boolean => {
    const slot = api.account.activeSlot();
    const index = api.account.activeSlotIndex();
    hero = slot === null ? null : loadSlotHero(c, slot);
    slotIndex = index ?? -1;
    dirty = true;
    // The wares left (the logic needs them whether or not the screen has been drawn).
    stock = hero === null || vendor?.stock === undefined ? [] : rollStock(vendorId, vendor.stock, hero, stockCtx());
    return hero !== null && vendor !== null && index !== null;
  };

  return {
    enter(sc, params) {
      vendorId = ((params as { vendor?: Id } | undefined)?.vendor ?? '') as Id;
      vendor = regs.get<VendorDef>('vendors', vendorId) ?? null;
      selected = 0;
      top = 0;
      message = '';
      pending = -1;
      if (!load()) {
        api.log.warn(`core:shop: no vendor "${vendorId}" or no hero to trade with`);
        sc.stack.pop();
        return;
      }
      rows = listRows(vendor!);
      offered = vendor!.stock === undefined ? [] : rollStock(vendorId, { ...vendor!.stock, size: vendor!.stock.size }, { ...hero!, shop: {} }, stockCtx());
    },
    resume() {
      load();
    },
    update(sc) {
      const input = sc.input;
      input.consumeText();
      // A tap on a row puts the cursor there, a tap on the row under the cursor (or on the hint row) buys; anywhere
      // else it does nothing.
      const rowTap = tappedWare(input);
      const again = rowTap >= 0 && rowTap === selected;
      if (rowTap >= 0 && !again) {
        selected = rowTap;
        message = '';
        pending = -1;
        dirty = true;
      }
      const hintTap = swallowTap(input, hintRow(c.api.world.grid.rows)) || again;
      if (input.pressed('back')) {
        sc.stack.pop();
        return;
      }
      const n = rows.length;
      if (n > 0 && input.pressed('up')) selected = (selected + n - 1) % n;
      if (n > 0 && input.pressed('down')) selected = (selected + 1) % n;
      if (input.pressed('up') || input.pressed('down')) {
        message = '';
        pending = -1;
        dirty = true;
      }
      if (hintTap || input.pressed('confirm')) act(sc);
    },
    draw(_sc, g) {
      if (hero === null) return;
      if (dirty || textRevision(c) !== revision) build();
      drawFrame(g, title, hint);
      for (let y = 1; y < L.messageY; y++) g.set(L.sepX, y, SEP, FRAME_FG);
      put(g, L.left, L.purseY, purse, ACCENT_FG);
      if (top > 0) g.set(L.priceEnd, L.listY - 1, MORE.above, ACCENT_FG);
      if (top + L.view < lines) g.set(L.priceEnd, L.listY + L.view, MORE.below, ACCENT_FG);
      for (let i = 0; i < drawn.length; i++) {
        const d = drawn[i]!;
        const y = L.listY + lineOf[i]! - top;
        if (y < L.listY || y >= L.listY + L.view) continue;
        if (d.row < 0) {
          put(g, L.left, y, d.text, d.fg);
          continue;
        }
        const sel = d.row === selected;
        if (d.icon !== 0) g.set(L.iconX, y, d.icon, d.iconFg);
        put(g, d.icon !== 0 ? L.nameX : L.iconX, y, d.text, d.fg);
        put(g, L.priceEnd - d.price.length, y, d.price, d.priceFg);
        if (sel) {
          g.set(L.left, y, MARKER, ACCENT_FG);
          highlight(g, L.left + 1, y, L.rowW, CURSOR_BG);
        }
      }
      for (let i = 0; i < right.length; i++) put(g, L.rightX, L.rightY + i, right[i]!.text, right[i]!.fg);
      put(g, L.left, L.messageY, messageText, ACCENT_FG);
    },
    exit() {
      hero = null;
    },
  };
}
