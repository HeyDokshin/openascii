/** `core:credits`: the project, the font and the licence notes. `back` or confirm returns. */

import type { Screen } from '@openascii/sdk';
import type { Core } from '../run/context';
import { ACCENT_FG, LABEL_FG, TEXT_FG, drawFrame, t } from './frame';
import { codes, putCentered } from './text';

const LINES: readonly [string, number][] = [
  ['OpenASCII', ACCENT_FG],
  ['an ASCII roguelike autoscroller', LABEL_FG],
  ['', 0],
  ['Game, code and lettering: the OpenASCII project.', TEXT_FG],
  ['Every name, character and piece of art is original.', TEXT_FG],
  ['', 0],
  ['Font: DejaVu Sans Mono', TEXT_FG],
  ['Bitstream Vera licence; DejaVu changes are public domain.', LABEL_FG],
  ['The licence text ships next to the font (LICENSE.txt).', LABEL_FG],
  ['', 0],
  ['Mods belong to their authors and carry their own licences.', LABEL_FG],
];
const TOP = 7;

export function creditsScreen(_c: Core): Omit<Screen, 'id'> {
  const title = codes(` ${t('credits.title')} `, 40);
  const hint = codes('Esc back', 76);
  const lines = LINES.map(([s]) => codes(s, 76));
  return {
    update(ctx) {
      ctx.input.consumeText();
      if (ctx.input.pressed('back') || ctx.input.pressed('confirm')) ctx.stack.pop();
    },
    draw(_ctx, g) {
      drawFrame(g, title, hint);
      for (let i = 0; i < lines.length; i++) putCentered(g, 0, g.cols, TOP + i, lines[i]!, LINES[i]![1]);
    },
  };
}
