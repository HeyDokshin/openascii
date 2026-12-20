/**
 * `core:title`: the game's name in block letters, a subtitle, a blinking "Press Enter" (steady with
 * reduced motion) and the version line. Confirm opens the main menu; the title stays beneath it.
 */

import { DisplaySettingsSchema, type Screen } from '@openascii/sdk';
import type { Core } from '../run/context';
import { DIM_FG, HINT_FG, TEXT_FG } from './frame';
import { localized, t } from '../strings';
import { codes, put, putCentered } from './text';
import { MAIN_MENU_SCREEN } from './ids';

const ROWS = 5;
/** Original 5×5 block lettering for the letters of the name. */
const LETTERS: Readonly<Record<string, readonly string[]>> = {
  O: [' ███ ', '█   █', '█   █', '█   █', ' ███ '],
  P: ['████ ', '█   █', '████ ', '█    ', '█    '],
  E: ['█████', '█    ', '████ ', '█    ', '█████'],
  N: ['█   █', '██  █', '█ █ █', '█  ██', '█   █'],
  A: [' ███ ', '█   █', '█████', '█   █', '█   █'],
  S: [' ████', '█    ', ' ███ ', '    █', '████ '],
  C: [' ████', '█    ', '█    ', '█    ', ' ████'],
  I: ['█████', '  █  ', '  █  ', '  █  ', '█████'],
};
const NAME = 'OPENASCII';
/** Row colours of the lettering, top to bottom. */
const ROW_FG = [0xffe08a, 0xf2c94c, 0xe8a83a, 0xd9822f, 0xc45c2a] as const;
const ART_TOP = 6;
/** Seconds the prompt is shown, then hidden, while blinking. */
const BLINK_ON = 0.8;
const BLINK_OFF = 0.4;

/** The name as rows of block letters (one space between letters). */
export function titleArt(name = NAME): string[] {
  const rows: string[] = [];
  for (let r = 0; r < ROWS; r++) rows.push([...name].map((ch) => LETTERS[ch]?.[r] ?? '     ').join(' '));
  return rows;
}

export function titleScreen(c: Core): Omit<Screen, 'id'> {
  const art = titleArt().map((row) => codes(row, 80));
  const strings = localized(c, () => ({ subtitle: codes(t(c, 'title.subtitle'), 60), press: codes(t(c, 'title.press'), 30) }));
  let version: number[] = [];
  let time = 0;
  let steady = false;

  return {
    enter() {
      const core = c.api.mods.loaded().find((m) => m.id === 'core');
      version = codes(`v${core?.version ?? '?'} · SDK ${c.api.sdkVersion}`, 60);
      const display = DisplaySettingsSchema.safeParse(c.api.settings.get('$display'));
      steady = display.success && display.data.reducedMotion;
      time = 0;
    },
    resume() {
      time = 0;
    },
    update(ctx, dt) {
      ctx.input.consumeText();
      time = (time + dt) % (BLINK_ON + BLINK_OFF);
      if (ctx.input.pressed('confirm')) ctx.stack.push(MAIN_MENU_SCREEN);
    },
    draw(_ctx, g) {
      const { subtitle, press } = strings();
      for (let r = 0; r < art.length; r++) putCentered(g, 0, g.cols, ART_TOP + r, art[r]!, ROW_FG[r]!);
      putCentered(g, 0, g.cols, ART_TOP + ROWS + 2, subtitle, TEXT_FG);
      if (steady || time < BLINK_ON) putCentered(g, 0, g.cols, ART_TOP + ROWS + 7, press, HINT_FG);
      put(g, 2, g.rows - 2, version, DIM_FG);
    },
  };
}
