/**
 * `core:mods`: every mod with its version, status (loaded / failed / disabled / pending) and kind
 * (built-in / script / data), the selected mod's problems (load errors, data errors, failures at play time),
 * and the entries several mods patch. With the app's mod manager (`api.mods.manager()`): Enter on an
 * installed mod opens Enable/Disable, Move up, Move down, Remove; `delete` removes (after a Keep/Remove
 * question); the last row applies the changes by reloading. Without one the list is read-only.
 */

import { box, type GridBuffer, type ModListing, type ModManager, type Screen } from '@openascii/sdk';
import type { Core } from '../run/context';
import { ACCENT_FG, BAD_FG, CURSOR_BG, DIM_FG, GOOD_FG, LABEL_FG, MARKER, TEXT_FG, drawFrame } from './frame';
import { localized, t, type CoreKey } from '../strings';
import { blank, codes, highlight, put, wrap } from './text';

const X = 3;
const ROW_X = X + 2;
const NOTE_Y = 2;
const HEADER_Y = 4;
const LIST_Y = 5;
const LIST_ROWS = 9;
const APPLY_Y = LIST_Y + LIST_ROWS;
const PROBLEMS_Y = APPLY_Y + 2;
const PROBLEM_ROWS = 4;
const CONFLICTS_Y = PROBLEMS_Y + PROBLEM_ROWS + 2;
const CONFLICT_ROWS = 3;
const WIDTH = 74;
const NAME_W = 28;
const VERSION_W = 10;
const STATUS_W = 10;
const MENU_W = 24;
const QUESTION_W = 50;
const QUESTION_H = 8;
const OVERLAY_FG = 0xe0c060;

const STATUS_FG: Record<ModListing['status'], number> = { loaded: TEXT_FG, failed: BAD_FG, disabled: DIM_FG, pending: ACCENT_FG };

type MenuAction = 'toggle' | 'up' | 'down' | 'remove' | 'back';
const MENU: readonly MenuAction[] = ['toggle', 'up', 'down', 'remove', 'back'];

const STATUS_KEY: Record<ModListing['status'], CoreKey> = {
  loaded: 'mods.status_loaded',
  failed: 'mods.status_failed',
  disabled: 'mods.status_disabled',
  pending: 'mods.status_pending',
};
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

interface Line {
  cps: number[];
  fg: number;
}

/** Up to `max` lines; when there are more, the last one says how many are left out. */
function capped(c: Core, lines: string[], max: number, fg: number): Line[] {
  const out = lines.slice(0, max).map((l) => ({ cps: codes(l, WIDTH - 2), fg }));
  if (lines.length > max) out[max - 1] = { cps: codes(t(c, 'mods.more', { n: lines.length - max + 1 }), WIDTH - 2), fg };
  return out;
}

export function modsScreen(c: Core): Omit<Screen, 'id'> {
  const strings = localized(c, () => ({
    title: codes(` ${t(c, 'mods.title')} `, 40),
    hintManaged: codes(t(c, 'mods.hint'), 76),
    hintReadonly: codes(t(c, 'mods.hint_readonly'), 76),
    noteManaged: codes(t(c, 'mods.note'), WIDTH),
    noteReadonly: codes(t(c, 'mods.note_readonly'), WIDTH),
    header: codes(
      `    ${t(c, 'mods.col_name').padEnd(NAME_W)} ${t(c, 'mods.col_version').padEnd(VERSION_W)} ${t(c, 'mods.col_status').padEnd(STATUS_W)} ${t(c, 'mods.col_kind')}`,
      WIDTH,
    ),
    problemsTitle: codes(t(c, 'mods.problems'), WIDTH),
    conflictsTitle: codes(t(c, 'mods.conflicts'), WIDTH),
    noProblems: [{ cps: codes(t(c, 'mods.no_problems'), WIDTH), fg: DIM_FG }],
    noConflicts: [{ cps: codes(t(c, 'mods.no_conflicts'), WIDTH), fg: DIM_FG }],
    keep: codes(t(c, 'mods.keep'), MENU_W),
    removeLabel: codes(t(c, 'mods.remove'), MENU_W),
    removeNote: codes(t(c, 'mods.remove_note'), QUESTION_W - 6),
    menuLabels: {
      toggle: [],
      up: codes(t(c, 'mods.move_up'), MENU_W - 6),
      down: codes(t(c, 'mods.move_down'), MENU_W - 6),
      remove: codes(t(c, 'mods.remove'), MENU_W - 6),
      back: codes(t(c, 'mods.back'), MENU_W - 6),
    } as Record<MenuAction, number[]>,
    enableLabel: codes(t(c, 'mods.enable'), MENU_W - 6),
    disableLabel: codes(t(c, 'mods.disable'), MENU_W - 6),
  }));

  let manager: ModManager | null = null;
  let items: readonly ModListing[] = [];
  let rows: Line[] = [];
  let apply: Line = { cps: [], fg: TEXT_FG };
  let problems: Line[] = [];
  let conflicts: Line[] = [];
  let question: number[] = [];
  let selected = 0;
  let scroll = 0;
  let mode: 'list' | 'menu' | 'remove' = 'list';
  let choice = 0;

  /** Rows: the mods, then (with a manager) the Apply row. */
  const rowCount = (): number => items.length + (manager !== null ? 1 : 0);
  const current = (): ModListing | undefined => items[selected];

  const select = (i: number): void => {
    selected = Math.max(0, Math.min(rowCount() - 1, i));
    if (selected < scroll) scroll = selected;
    if (selected >= scroll + LIST_ROWS && selected < items.length) scroll = selected - LIST_ROWS + 1;
    const m = current();
    const lines = m === undefined ? [] : m.errors.flatMap((e) => wrap(e, WIDTH - 2));
    problems = lines.length > 0 ? capped(c, lines, PROBLEM_ROWS, BAD_FG) : strings().noProblems;
  };

  const refresh = (keepId?: string): void => {
    manager = c.api.mods.manager();
    items = manager?.list() ?? c.api.mods.loaded().map((m) => ({ ...m, enabled: true, hasScript: false, status: 'loaded' as const, errors: [] }));
    rows = items.map((m) => {
      const mark = m.builtIn ? '   ' : m.enabled ? '[x]' : '[ ]';
      const kind = m.builtIn ? t(c, 'mods.builtin') : m.hasScript ? t(c, 'mods.script') : t(c, 'mods.data');
      const status = t(c, STATUS_KEY[m.status]).slice(0, STATUS_W).padEnd(STATUS_W);
      const row = `${mark} ${m.name.slice(0, NAME_W).padEnd(NAME_W)} ${m.version.slice(0, VERSION_W).padEnd(VERSION_W)} ${status} ${kind}`;
      return { cps: codes(row, WIDTH), fg: STATUS_FG[m.status] };
    });
    const changed = manager?.changed() ?? false;
    apply = { cps: codes(changed ? t(c, 'mods.apply') : t(c, 'mods.apply_none'), WIDTH), fg: changed ? GOOD_FG : LABEL_FG };
    const all = manager?.conflicts() ?? [];
    conflicts = all.length > 0 ? capped(c, all.map((k) => `${k.id} (${k.kind}): ${k.sources.join(' → ')}`), CONFLICT_ROWS, TEXT_FG) : strings().noConflicts;
    const at = keepId === undefined ? -1 : items.findIndex((m) => m.id === keepId);
    select(at >= 0 ? at : selected);
  };

  const askRemove = (m: ModListing): void => {
    question = codes(t(c, 'mods.remove_q', { name: m.name }), QUESTION_W - 6);
    mode = 'remove';
    choice = 0;
  };

  const runMenu = (action: MenuAction, m: ModListing): void => {
    mode = 'list';
    if (manager === null) return;
    if (action === 'toggle') manager.setEnabled(m.id, !m.enabled);
    else if (action === 'up') manager.move(m.id, -1);
    else if (action === 'down') manager.move(m.id, 1);
    else if (action === 'remove') {
      askRemove(m);
      return;
    }
    refresh(m.id);
  };

  const remove = (m: ModListing): void => {
    mode = 'list';
    manager?.remove(m.id).then(
      () => refresh(),
      (err: unknown) => c.api.ui.notice(t(c, 'mods.remove_failed', { why: message(err) })),
    );
  };

  /** Top-left of the last overlay drawn (kept in variables so drawing does not allocate). */
  let ox = 0;
  let oy = 0;
  const overlay = (g: GridBuffer, w: number, h: number): void => {
    ox = Math.floor((g.cols - w) / 2);
    oy = Math.floor((g.rows - 1 - h) / 2);
    blank(g, ox, oy, w, h);
    box(g, ox, oy, w, h, undefined, OVERLAY_FG);
  };

  const marked = (g: GridBuffer, y: number): void => {
    g.set(X, y, MARKER, ACCENT_FG);
    highlight(g, X, y, WIDTH + 2, CURSOR_BG);
  };

  return {
    enter() {
      mode = 'list';
      selected = 0;
      scroll = 0;
      refresh();
    },
    resume() {
      refresh(current()?.id);
    },
    update(ctx) {
      const input = ctx.input;
      input.consumeText();
      const m = current();
      if (mode === 'menu' && m !== undefined) {
        if (input.pressed('back')) mode = 'list';
        else if (input.pressed('up')) choice = (choice + MENU.length - 1) % MENU.length;
        else if (input.pressed('down')) choice = (choice + 1) % MENU.length;
        else if (input.pressed('confirm')) runMenu(MENU[choice]!, m);
        return;
      }
      if (mode === 'remove' && m !== undefined) {
        if (input.pressed('back')) mode = 'list';
        else if (input.pressed('left') || input.pressed('right') || input.pressed('up') || input.pressed('down')) choice = 1 - choice;
        else if (input.pressed('confirm')) {
          if (choice === 1) remove(m);
          else mode = 'list';
        }
        return;
      }
      mode = 'list';
      if (input.pressed('back')) {
        ctx.stack.pop();
        return;
      }
      if (input.pressed('up')) select(selected - 1);
      if (input.pressed('down')) select(selected + 1);
      if (manager === null) return;
      if (selected === items.length) {
        if (input.pressed('confirm')) manager.reload();
        return;
      }
      if (m === undefined || m.builtIn) return;
      if (input.pressed('confirm')) {
        mode = 'menu';
        choice = 0;
      } else if (input.pressed('delete')) askRemove(m);
    },
    draw(_ctx, g) {
      const { title, hintManaged, hintReadonly, noteManaged, noteReadonly, header, problemsTitle, conflictsTitle } = strings();
      const { keep, removeLabel, removeNote, menuLabels, enableLabel, disableLabel } = strings();
      drawFrame(g, title, manager !== null ? hintManaged : hintReadonly);
      put(g, X, NOTE_Y, manager !== null ? noteManaged : noteReadonly, LABEL_FG);
      put(g, ROW_X, HEADER_Y, header, DIM_FG);
      for (let i = scroll; i < rows.length && i < scroll + LIST_ROWS; i++) {
        const y = LIST_Y + i - scroll;
        put(g, ROW_X, y, rows[i]!.cps, rows[i]!.fg);
        if (i === selected) marked(g, y);
      }
      if (manager !== null) {
        put(g, ROW_X, APPLY_Y, apply.cps, apply.fg);
        if (selected === items.length) marked(g, APPLY_Y);
      }
      if (selected < items.length) {
        put(g, X, PROBLEMS_Y, problemsTitle, LABEL_FG);
        for (let i = 0; i < problems.length; i++) put(g, ROW_X, PROBLEMS_Y + 1 + i, problems[i]!.cps, problems[i]!.fg);
      }
      put(g, X, CONFLICTS_Y, conflictsTitle, LABEL_FG);
      for (let i = 0; i < conflicts.length; i++) put(g, ROW_X, CONFLICTS_Y + 1 + i, conflicts[i]!.cps, conflicts[i]!.fg);

      const m = current();
      if (mode === 'menu' && m !== undefined) {
        overlay(g, MENU_W, MENU.length + 2);
        for (let i = 0; i < MENU.length; i++) {
          const a = MENU[i]!;
          const label = a === 'toggle' ? (m.enabled ? disableLabel : enableLabel) : menuLabels[a];
          put(g, ox + 4, oy + 1 + i, label, i === choice ? ACCENT_FG : TEXT_FG);
          if (i === choice) g.set(ox + 2, oy + 1 + i, MARKER, ACCENT_FG);
        }
      } else if (mode === 'remove' && m !== undefined) {
        overlay(g, QUESTION_W, QUESTION_H);
        put(g, ox + 3, oy + 2, question, ACCENT_FG);
        put(g, ox + 3, oy + 3, removeNote, LABEL_FG);
        put(g, ox + 5, oy + 5, keep, choice === 0 ? ACCENT_FG : TEXT_FG);
        put(g, ox + 20, oy + 5, removeLabel, choice === 1 ? ACCENT_FG : TEXT_FG);
        g.set(choice === 0 ? ox + 3 : ox + 18, oy + 5, MARKER, ACCENT_FG);
      }
    },
  };
}
