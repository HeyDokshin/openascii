/**
 * `core:class_select` `{ slot, name }`: the classes of the `classes` registry (glyph, name) with the
 * highlighted one's description, base stats and starting weapons. Confirm creates the character in that
 * slot (it becomes active), requests a save and returns to Characters; `back` returns without creating.
 */

import { SLOT_COUNT, box, z, type Id, type Screen } from '@openascii/sdk';
import type { Core } from '../run/context';
import type { ClassDef } from '../run/defs';
import { ACCENT_FG, CURSOR_BG, FRAME_FG, LABEL_FG, MARKER, TEXT_FG, drawFrame, t } from './frame';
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
/** Stats listed for each class, with their labels. */
const STATS: readonly [Id, string][] = [
  ['core:max_hp' as Id, 'Health'],
  ['core:damage' as Id, 'Damage'],
  ['core:attack_rate' as Id, 'Attack rate'],
  ['core:pickup_range' as Id, 'Pickup range'],
  ['core:xp_gain' as Id, 'XP gain'],
  ['core:luck' as Id, 'Luck'],
];

/** A weapon id shown as a name: `core:fire_bolt` → "Fire bolt". */
const weaponName = (id: Id): string => {
  const n = id.slice(id.indexOf(':') + 1).replace(/_/g, ' ');
  return n.charAt(0).toUpperCase() + n.slice(1);
};

export function classSelectScreen(c: Core): Omit<Screen, 'id'> {
  const hint = codes(t('classes.hint'), 76);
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
      title = codes(` ${t('classes.title')} ${charName} `, 70);
      ids = c.api.world.registries.ids('classes');
      const defs = ids.map((id) => c.api.registries.get<ClassDef>('classes', id)!);
      names = defs.map((d) => codes(`${d.glyph}  ${d.name}`, LIST_W - 2));
      details = [];
      detailFg = [];
      for (const d of defs) {
        const lines: [string, number][] = [[d.name, ACCENT_FG], ['', 0]];
        for (const l of wrap(d.description, DETAIL_W - 4)) lines.push([l, TEXT_FG]);
        lines.push(['', 0]);
        for (const [stat, label] of STATS) {
          const v = d.baseStats[stat];
          if (v !== undefined) lines.push([`${label.padEnd(STAT_LABEL_W)}${v}`, LABEL_FG]);
        }
        lines.push([`${'Weapons'.padEnd(STAT_LABEL_W)}${d.startingWeapons.map(weaponName).join(', ') || '—'}`, LABEL_FG]);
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
        c.api.ui.notice(`Could not create the character: ${err instanceof Error ? err.message : String(err)}`);
      }
      ctx.stack.pop();
    },
    draw(_ctx, g) {
      drawFrame(g, title, hint);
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
