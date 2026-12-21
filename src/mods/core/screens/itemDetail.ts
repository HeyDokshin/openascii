/**
 * The description pane of an item, shared by the screens that list items (the bag, the shop, the stash): its name in
 * its rarity's colour, its description (`describeItem`) and, when asked, how wearing it would change the hero's stats
 * against what would come off for it (`wornFor`). Lines are wrapped to the pane and cut to its rows; built when the
 * selection or the item changes, never per frame.
 */

import type { Core } from '../core';
import type { HeroSave, ItemInstance } from '../game/hero';
import { compareItems, itemState, wornFor } from '../game/items';
import { LOOK } from '../look';
import { t } from '../strings';
import { BAD_FG, GOOD_FG, LABEL_FG } from './frame';
import { deltaText, describeItem, itemName, rarityFg } from './itemText';
import { codes, ellipsize, wrap } from './text';

/** A line of the pane: its code points and colour. */
export interface PaneLine {
  text: number[];
  fg: number;
}

/** Appends `text`, wrapped to `width`, to `out` while it has fewer than `rows` lines. */
export function pushWrapped(out: PaneLine[], text: string, fg: number, width: number, rows: number): void {
  for (const line of wrap(text, width)) if (out.length < rows) out.push({ text: codes(line, width), fg });
}

/**
 * The pane for `it` (null: "Nothing here."), `width` wide and at most `rows` long; with `compare`, a comparison against
 * what `hero` wears (for an item that is not worn).
 */
export function itemDetail(c: Core, hero: HeroSave, it: ItemInstance | null, compare: boolean, width: number, rows: number): PaneLine[] {
  const out: PaneLine[] = [];
  if (it === null) {
    pushWrapped(out, t(c, 'bag.nothing'), LOOK.ash, width, rows);
    return out;
  }
  const regs = c.api.world.registries;
  out.push({ text: ellipsize(itemName(c, it), width), fg: rarityFg(it.rarity) });
  for (const line of describeItem(c, it)) pushWrapped(out, line.text, line.fg, width, rows);
  if (!compare || itemState(it, regs) !== 'ok') return out;
  const current = wornFor(hero, it, regs);
  if (out.length < rows) out.push({ text: [], fg: LOOK.ash });
  const against =
    current.length === 0
      ? t(c, 'bag.compare_none')
      : current.length === 1
        ? t(c, 'bag.compare', { item: itemName(c, current[0]!) })
        : t(c, 'bag.compare_two', { item: itemName(c, current[0]!), other: itemName(c, current[1]!) });
  pushWrapped(out, against, LABEL_FG, width, rows);
  const deltas = compareItems(it, current, regs);
  if (deltas.length === 0) pushWrapped(out, t(c, 'bag.same'), LOOK.ash, width, rows);
  for (const d of deltas) pushWrapped(out, deltaText(c, d), d.delta > 0 ? GOOD_FG : BAD_FG, width, rows);
  return out;
}
