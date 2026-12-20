/**
 * `core:class_select` `{ slot, name }`: the classes of the `classes` registry with the highlighted one's
 * description and level-1 stats. Confirm creates the character in that slot (it becomes active), requests a
 * save and enters its hub in place of Characters; `back` returns to Characters without creating.
 */

import { SLOT_COUNT, box, z, type Id, type Screen } from '@openascii/sdk';
import type { Core } from '../core';
import type { ClassDef } from '../game/defs';
import { isShareStat } from '../game/stats';
import { ACCENT_FG, CURSOR_BG, FRAME_FG, LABEL_FG, MARKER, TEXT_FG, drawFrame } from './frame';
import { contentText, localized, t } from '../strings';
import { HUB_SCREEN } from './ids';
import { codes, highlight, put, wrap } from './text';

const ParamsSchema = z.object({ slot: z.number().int().min(0).max(SLOT_COUNT - 1), name: z.string().min(1) });

const LIST_X = 4;
const LIST_Y = 4;
const LIST_W = 26;
const DETAIL_X = 32;
const DETAIL_Y = 3;
const DETAIL_W = 46;
const DETAIL_H = 18;
const STAT_LABEL_W = 16;
const PERCENT = 100;

/** A stat id as a label: the `stat.<name>` string of its mod (`core:life` → core's `stat.life`), else the id. */
const statLabel = (c: Core, stat: Id): string => {
  const colon = stat.indexOf(':');
  const ns = stat.slice(0, colon);
  const key = `stat.${stat.slice(colon + 1)}`;
  return c.api.lang.find(ns === c.api.modId ? key : `${ns}:${key}`) ?? stat;
};

const statValue = (stat: Id, v: number): string => (isShareStat(stat) ? `${Math.round(v * PERCENT)}%` : `${v}`);

export function classSelectScreen(c: Core): Omit<Screen, 'id'> {
  const strings = localized(c, () => ({ hint: codes(t(c, 'classes.hint'), 76) }));
  let title: number[] = [];
  let ids: readonly Id[] = [];
  let names: number[][] = [];
  let details: number[][][] = [];
  let detailFg: number[][] = [];
  let selected = 0;
  let slot = 0;
  let charName = '';

  return {
    enter(_ctx, params) {
      ({ slot, name: charName } = ParamsSchema.parse(params));
      title = codes(` ${t(c, 'classes.title', { name: charName })} `, 70);
      ids = c.api.world.registries.ids('classes');
      const defs = ids.map((id) => c.api.registries.get<ClassDef>('classes', id)!);
      const nameOf = (i: number): string => contentText(c, 'classes', ids[i]!, 'name', defs[i]!.name);
      names = defs.map((_d, i) => codes(nameOf(i), LIST_W - 2));
      details = [];
      detailFg = [];
      for (let i = 0; i < defs.length; i++) {
        const d = defs[i]!;
        const lines: [string, number][] = [[nameOf(i), ACCENT_FG], ['', 0]];
        for (const l of wrap(contentText(c, 'classes', ids[i]!, 'description', d.description), DETAIL_W - 4)) lines.push([l, TEXT_FG]);
        lines.push(['', 0]);
        for (const [stat, v] of Object.entries(d.base) as [Id, number][]) lines.push([`${statLabel(c, stat).padEnd(STAT_LABEL_W)}${statValue(stat, v)}`, LABEL_FG]);
        details.push(lines.map(([l]) => codes(l, DETAIL_W - 4)));
        detailFg.push(lines.map(([, fg]) => fg));
      }
      selected = 0;
    },
    update(ctx) {
      const input = ctx.input;
      input.consumeText();
      if (input.pressed('back')) {
        ctx.stack.pop();
        return;
      }
      const n = ids.length;
      if (n === 0) return;
      if (input.pressed('up')) selected = (selected + n - 1) % n;
      if (input.pressed('down')) selected = (selected + 1) % n;
      if (!input.pressed('confirm')) return;
      try {
        c.api.account.createSlot(slot, charName, ids[selected]!);
        c.api.account.requestSave();
      } catch (err) {
        c.api.ui.notice(t(c, 'classes.create_failed', { why: err instanceof Error ? err.message : String(err) }));
        ctx.stack.pop();
        return;
      }
      // The new character plays at once: Characters gives way to its hub, which returns to the menu.
      ctx.stack.pop();
      ctx.stack.replace(HUB_SCREEN);
    },
    draw(_ctx, g) {
      drawFrame(g, title, strings().hint);
      for (let i = 0; i < names.length; i++) {
        const y = LIST_Y + i * 2;
        const sel = i === selected;
        if (sel) g.set(LIST_X, y, MARKER, ACCENT_FG);
        put(g, LIST_X + 2, y, names[i]!, sel ? ACCENT_FG : TEXT_FG);
        if (sel) highlight(g, LIST_X - 1, y, LIST_W, CURSOR_BG);
      }
      if (details.length === 0) return;
      box(g, DETAIL_X, DETAIL_Y, DETAIL_W, DETAIL_H, undefined, FRAME_FG);
      const lines = details[selected]!;
      const fg = detailFg[selected]!;
      for (let i = 0; i < lines.length && i < DETAIL_H - 2; i++) put(g, DETAIL_X + 2, DETAIL_Y + 1 + i, lines[i]!, fg[i]!);
    },
  };
}
