/** `core:credits`: the project, the font and the licence notes. `back` or confirm returns. */

import type { Screen } from '@openascii/sdk';
import type { Core } from '../run/context';
import { ACCENT_FG, LABEL_FG, TEXT_FG, drawFrame } from './frame';
import { localized, t, type CoreKey } from '../strings';
import { codes, putCentered } from './text';

/** The lines: a string key (null = the game's name, '' = blank) and its colour. */
const LINES: readonly [CoreKey | '' | null, number][] = [
  [null, ACCENT_FG],
  ['title.subtitle', LABEL_FG],
  ['', 0],
  ['credits.made_by', TEXT_FG],
  ['credits.original', TEXT_FG],
  ['', 0],
  ['credits.font', TEXT_FG],
  ['credits.font_licence', LABEL_FG],
  ['credits.licence_file', LABEL_FG],
  ['', 0],
  ['credits.mods', LABEL_FG],
];
const NAME = 'OpenASCII';
const TOP = 7;

export function creditsScreen(c: Core): Omit<Screen, 'id'> {
  const strings = localized(c, () => ({
    title: codes(` ${t(c, 'credits.title')} `, 40),
    hint: codes(t(c, 'credits.hint'), 76),
    lines: LINES.map(([k]) => codes(k === null ? NAME : k === '' ? '' : t(c, k), 76)),
  }));
  return {
    update(ctx) {
      ctx.input.consumeText();
      if (ctx.input.pressed('back') || ctx.input.pressed('confirm')) ctx.stack.pop();
    },
    draw(_ctx, g) {
      const { title, hint, lines } = strings();
      drawFrame(g, title, hint);
      for (let i = 0; i < lines.length; i++) putCentered(g, 0, g.cols, TOP + i, lines[i]!, LINES[i]![1]);
    },
  };
}
