/** `core:mods`: where mods are managed; for now it lists the loaded mods (id, version, name, built-in). `back` returns. */

import type { Screen } from '@openascii/sdk';
import type { Core } from '../run/context';
import { LABEL_FG, TEXT_FG, drawFrame, t } from './frame';
import { codes, put } from './text';

const X = 4;
const TOP = 3;
const ID_W = 20;
const VERSION_W = 12;
const NAME_W = 32;

export function modsScreen(c: Core): Omit<Screen, 'id'> {
  const title = codes(` ${t('mods.title')} `, 40);
  const hint = codes('Esc back', 76);
  const note = codes(t('mods.note'), 72);
  let rows: number[][] = [];
  return {
    enter() {
      rows = c.api.mods.loaded().map((m) =>
        codes(`${m.id.padEnd(ID_W)}${m.version.padEnd(VERSION_W)}${m.name.slice(0, NAME_W - 1).padEnd(NAME_W)}${m.builtIn ? t('mods.builtin') : ''}`, 72),
      );
    },
    update(ctx) {
      ctx.input.consumeText();
      if (ctx.input.pressed('back') || ctx.input.pressed('confirm')) ctx.stack.pop();
    },
    draw(_ctx, g) {
      drawFrame(g, title, hint);
      put(g, X, TOP, note, LABEL_FG);
      for (let i = 0; i < rows.length && TOP + 2 + i < g.rows - 4; i++) put(g, X, TOP + 2 + i, rows[i]!, TEXT_FG);
    },
  };
}
