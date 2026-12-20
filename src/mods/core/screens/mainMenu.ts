/**
 * `core:main_menu`: every mod's menu entries (`api.ui.menuEntries()`, disabled ones dimmed and skipped)
 * and a side panel with the active character. Confirm opens the highlighted entry's screen (one that
 * cannot be opened is reported with a notice and the menu stays), `back`
 * returns to the title. `core:play` is the Play entry's screen: it starts a run for the active
 * character on `core:run`, or opens Characters when there are none yet.
 */

import { box, menuLabel, type MenuEntry, type Screen, type SlotSave } from '@openascii/sdk';
import type { Core } from '../run/context';
import type { ClassDef } from '../run/defs';
import { currentRun } from '../run/context';
import { ACCENT_FG, CURSOR_BG, DIM_FG, FRAME_FG, HINT_FG, LABEL_FG, MARKER, TEXT_FG, drawFrame } from './frame';
import { contentText, localized, t } from '../strings';
import { CHARACTERS_SCREEN, RUN_SCREEN } from './ids';
import { codes, highlight, put, wrap } from './text';

const MENU_X = 6;
const MENU_Y = 6;
const MENU_W = 24;
const PANEL_X = 38;
const PANEL_Y = 4;
const PANEL_W = 38;
const PANEL_H = 12;
/** Upper bound of a run's seed drawn for Play. */
const SEED_RANGE = 0x7fffffff;

/** The active slot if its class is loaded (so a run can start), else null. */
export function playableSlot(c: Core): SlotSave | null {
  const slot = c.api.account.activeSlot();
  if (slot === null || c.api.registries.get<ClassDef>('classes', slot.classId) === undefined) return null;
  return slot;
}

export const hasNoSlots = (c: Core): boolean => c.api.account.slots().every((s) => s === null);

export function mainMenuScreen(c: Core): Omit<Screen, 'id'> {
  const title = codes(' OpenASCII ', 40);
  const strings = localized(c, () => ({ hint: codes(t(c, 'menu.hint'), 76), panelTitle: codes(` ${t(c, 'menu.panel')} `, PANEL_W - 4) }));
  let entries: readonly MenuEntry[] = [];
  let names: string[] = [];
  let labels: number[][] = [];
  let enabled: boolean[] = [];
  let selected = -1;
  let panel: number[][] = [];
  let panelFg: number[] = [];

  const refresh = (): void => {
    entries = c.api.ui.menuEntries();
    names = entries.map((e) => {
      try {
        return menuLabel(e);
      } catch (err) {
        c.api.log.warn(`menu entry for "${e.screen}": label() threw: ${err instanceof Error ? err.message : String(err)}`);
        return e.screen;
      }
    });
    labels = names.map((l) => codes(l, MENU_W - 2));
    enabled = entries.map((e, i) => {
      try {
        return e.enabled === undefined || e.enabled();
      } catch (err) {
        c.api.log.warn(`menu entry "${names[i]}": enabled() threw: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    });
    if (selected < 0 || selected >= entries.length || !enabled[selected]) selected = enabled.indexOf(true);

    const lines: [string, number][] = [];
    const slot = c.api.account.activeSlot();
    if (slot === null) {
      lines.push([t(c, 'menu.none'), TEXT_FG]);
      for (const l of wrap(t(c, 'menu.none_hint'), PANEL_W - 4)) lines.push([l, LABEL_FG]);
    } else {
      const cls = c.api.registries.get<ClassDef>('classes', slot.classId);
      const className = cls === undefined ? slot.classId : contentText(c, 'classes', slot.classId, 'name', cls.name);
      lines.push([slot.name, TEXT_FG], [className, LABEL_FG], ['', 0], [`✦ ${slot.metaCurrency}`, ACCENT_FG]);
      const s = slot.stats;
      lines.push([t(c, 'slot.stats', { runs: s.runs, wins: s.wins, best: s.bestDistance }), LABEL_FG]);
      if (cls === undefined) for (const l of wrap(t(c, 'menu.missing_class'), PANEL_W - 4)) lines.push([l, DIM_FG]);
    }
    panel = lines.map(([l]) => codes(l, PANEL_W - 4));
    panelFg = lines.map(([, fg]) => fg);
  };

  const move = (dir: number): void => {
    const n = entries.length;
    if (selected < 0) return;
    let i = selected;
    for (let k = 0; k < n; k++) {
      i = (i + dir + n) % n;
      if (enabled[i]) break;
    }
    selected = i;
  };

  return {
    enter: refresh,
    resume: refresh,
    update(ctx) {
      ctx.input.consumeText();
      if (ctx.input.pressed('back')) {
        ctx.stack.pop();
        return;
      }
      if (ctx.input.pressed('up')) move(-1);
      if (ctx.input.pressed('down')) move(1);
      if (!ctx.input.pressed('confirm') || selected < 0) return;
      const entry = entries[selected]!;
      try {
        ctx.stack.push(entry.screen);
      } catch (err) {
        c.api.log.warn(`menu entry "${names[selected]}" (${entry.owner}) could not open "${entry.screen}":`, err);
        c.api.ui.notice(t(c, 'menu.open_failed', { label: names[selected]!, why: err instanceof Error ? err.message : String(err) }));
      }
    },
    draw(_ctx, g) {
      const { hint, panelTitle } = strings();
      drawFrame(g, title, hint);
      for (let i = 0; i < labels.length; i++) {
        const y = MENU_Y + i * 2;
        const on = enabled[i]!;
        if (i === selected) {
          g.set(MENU_X, y, MARKER, ACCENT_FG);
          put(g, MENU_X + 2, y, labels[i]!, ACCENT_FG);
          highlight(g, MENU_X - 1, y, MENU_W, CURSOR_BG);
        } else put(g, MENU_X + 2, y, labels[i]!, on ? TEXT_FG : DIM_FG);
      }
      box(g, PANEL_X, PANEL_Y, PANEL_W, PANEL_H, undefined, FRAME_FG);
      put(g, PANEL_X + 2, PANEL_Y, panelTitle, HINT_FG);
      for (let i = 0; i < panel.length && i < PANEL_H - 2; i++) put(g, PANEL_X + 2, PANEL_Y + 1 + i, panel[i]!, panelFg[i]!);
    },
  };
}

/**
 * `core:play`: on enter, opens Characters when there are no characters at all; otherwise starts a run for
 * the active character (a fresh seed, its slot index) and becomes `core:run`. If the run cannot start
 * (the reason is shown as a notice by `core:start_run`), it closes and the menu stays.
 */
export function playScreen(c: Core): Omit<Screen, 'id'> {
  const seeds = c.api.rng('run_seeds');
  return {
    enter(ctx) {
      if (hasNoSlots(c)) {
        ctx.stack.replace(CHARACTERS_SCREEN);
        return;
      }
      const slot = playableSlot(c);
      const index = c.api.account.activeSlotIndex();
      if (slot === null || index === null) {
        ctx.stack.pop();
        return;
      }
      c.api.events.emit('core:start_run', { classId: slot.classId, seed: seeds.int(SEED_RANGE), slot: index });
      const run = currentRun(c);
      if (run !== undefined && !run.ended && run.slot === index && run.classId === slot.classId) ctx.stack.replace(RUN_SCREEN);
      else ctx.stack.pop();
    },
    update() {},
    draw() {},
  };
}
