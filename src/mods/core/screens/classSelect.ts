/**
 * `core:class_select` `{ slot, name }`: the classes of the `classes` registry (glyph, name) with the
 * highlighted one's description, base stats and starting weapons. Confirm creates the character in that
 * slot (it becomes active), requests a save and returns to Characters; `back` returns without creating.
 */

import { SLOT_COUNT, box, z, type Id, type Screen } from '@openascii/sdk';
import type { Core } from '../run/context';
import type { ClassDef } from '../run/defs';
import { ACCENT_FG, CURSOR_BG, FRAME_FG, LABEL_FG, MARKER, TEXT_FG, drawFrame } from './frame';
import { contentText, localized, t, type CoreKey } from '../strings';
import { codes, highlight, put, wrap } from './text';

const ParamsSchema = z.object({ slot: z.number().int().min(0).max(SLOT_COUNT - 1), name: z.string().min(1) });

const LIST_X = 4;
const LIST_Y = 4;
const LIST_W = 26;
const DETAIL_X = 32;
const DETAIL_Y = 3;
const DETAIL_W = 46;
const DETAIL_H = 18;
const STAT_LABEL_W = 14;
/** Stats listed for each class, with their labels' keys. */
const STATS: readonly [Id, CoreKey][] = [
  ['core:max_hp' as Id, 'stat.max_hp'],
  ['core:damage' as Id, 'stat.damage'],
  ['core:attack_rate' as Id, 'stat.attack_rate'],
  ['core:pickup_range' as Id, 'stat.pickup_range'],
  ['core:xp_gain' as Id, 'stat.xp_gain'],
  ['core:luck' as Id, 'stat.luck'],
];

/** A weapon id shown as a name: the `weapons.<name>.name` string of its mod, else from the id (`core:fire_bolt` → "Fire bolt"). */
const weaponName = (c: Core, id: Id): string => {
  const n = id.slice(id.indexOf(':') + 1).replace(/_/g, ' ');
  return contentText(c, 'weapons', id, 'name', n.charAt(0).toUpperCase() + n.slice(1));
};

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
      names = defs.map((d, i) => codes(`${d.glyph}  ${nameOf(i)}`, LIST_W - 2));
      details = [];
      detailFg = [];
      for (let i = 0; i < defs.length; i++) {
        const d = defs[i]!;
        const lines: [string, number][] = [[nameOf(i), ACCENT_FG], ['', 0]];
        for (const l of wrap(contentText(c, 'classes', ids[i]!, 'description', d.description), DETAIL_W - 4)) lines.push([l, TEXT_FG]);
        lines.push(['', 0]);
        for (const [stat, label] of STATS) {
          const v = d.baseStats[stat];
          if (v !== undefined) lines.push([`${t(c, label).padEnd(STAT_LABEL_W)}${v}`, LABEL_FG]);
        }
        const weapons = d.startingWeapons.map((w) => weaponName(c, w)).join(', ') || '—';
        lines.push([`${t(c, 'stat.weapons').padEnd(STAT_LABEL_W)}${weapons}`, LABEL_FG]);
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
      }
      ctx.stack.pop();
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
