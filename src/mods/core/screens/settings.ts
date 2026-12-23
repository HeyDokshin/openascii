/**
 * `core:settings`: a sidebar of sections — Controls, Display, then one per mod config schema — and the
 * chosen section's rows. Controls: Enter waits for a key ("press a key…", Escape cancels) and rebinds the
 * action's main key; a key already bound to another action swaps with it. Display and mod sections are
 * generated from their zod schema (see `schemaForm.ts`): ←/→ step numbers, Enter or ←/→ toggle booleans
 * and cycle enums, other kinds are read-only. Each section ends with "Reset section to defaults".
 * Every change goes through `api.settings` and requests a save. `back` leaves the rows, then the screen.
 */

import { DISPLAY_SETTINGS, DisplaySettingsSchema, box, z, type Screen } from '@openascii/sdk';
import type { Core } from '../core';
import { ACCENT_FG, CURSOR_BG, DIM_FG, FRAME_FG, HINT_FG, LABEL_FG, MARKER, TEXT_FG, drawFrame } from './frame';
import { localized, t, type CoreKey } from '../strings';
import { formFields, formatValue, getAt, humanize, setAt, stepNumber, type Field, type Path } from './schemaForm';
import { bindingsChanged, keyName } from './keys';
import { tappedRow } from './taps';
import { codes, highlight, put } from './text';

const SIDE_X = 1;
const SIDE_W = 22;
const PANE_X = 24;
const PANE_W = 55;
const TOP = 2;
const BOX_H = 25;
const LABEL_W = 30;
const VALUE_W = 20;
const INDENT = 2;
/** Labels of the `$display` fields. */
const DISPLAY_LABELS: Readonly<Record<string, CoreKey>> = {
  backend: 'settings.backend',
  reducedMotion: 'settings.reduced_motion',
  language: 'settings.language',
};
const LANGUAGE = 'language';
interface Section {
  title: number[];
  /** `$controls`, `$display` or a mod id. */
  id: string;
  note: number[];
}

type Row =
  | { kind: 'field'; field: Field }
  | { kind: 'action'; action: string }
  | { kind: 'reset' };

const CONTROLS = '$controls';

/**
 * The `$display` schema as Settings edits it: `language` becomes a choice of the loaded languages
 * (the current one included even when no mod has strings for it any more).
 */
function displayForm(c: Core): z.ZodType {
  const langs = c.api.lang.locales();
  const current = c.api.lang.locale();
  const options = langs.includes(current) ? langs : [...langs, current];
  return DisplaySettingsSchema.extend({ language: z.enum(options as [string, ...string[]]) });
}

export function settingsScreen(c: Core): Omit<Screen, 'id'> {
  const settings = c.api.settings;
  const strings = localized(c, () => ({
    title: codes(` ${t(c, 'settings.title')} `, 40),
    hintSidebar: codes(t(c, 'settings.hint_sidebar'), 76),
    hintRows: codes(t(c, 'settings.hint_rows'), 76),
    captureValue: codes(t(c, 'settings.capture'), VALUE_W),
    captureHint: codes(t(c, 'settings.capture_hint'), PANE_W - 4),
  }));
  /** A control action's name: core's `action.<name>` string, else the action humanized. */
  const actionName = (action: string): string => c.api.lang.find(`action.${action}`) ?? humanize(action);
  /** A field's label in section `id`: `$display`'s own, or the mod's `config.<path>` string (else humanized). */
  const fieldLabel = (id: string, path: Path): string | undefined =>
    id === DISPLAY_SETTINGS
      ? path.length === 1 && DISPLAY_LABELS[path[0]!] !== undefined
        ? t(c, DISPLAY_LABELS[path[0]!]!)
        : undefined
      : c.api.lang.find(`${id}:config.${path.join('.')}`);
  /** A value as shown: languages by their own name, booleans as on/off in the player's language. */
  const valueText = (id: string, f: Field, v: unknown): string =>
    id === DISPLAY_SETTINGS && 'path' in f && f.path[0] === LANGUAGE && typeof v === 'string'
      ? (c.api.lang.lookup(v, 'language.name') ?? v)
      : formatValue(v, t(c, 'settings.on'), t(c, 'settings.off'));
  let sections: Section[] = [];
  let section = 0;
  let focus: 'sidebar' | 'rows' | 'capture' = 'sidebar';
  let rows: Row[] = [];
  let labels: number[][] = [];
  let values: number[][] = [];
  let labelFg: number[] = [];
  let row = 0;
  let scroll = 0;

  const current = (): Section => sections[section]!;
  /** Rows the pane shows; Controls keeps its last row free for the hint shown while a key is awaited. */
  const visible = (): number => BOX_H - 2 - (current().note.length > 0 ? 2 : 0) - (current().id === CONTROLS ? 1 : 0);
  const selectable = (i: number): boolean => rows[i]!.kind !== 'field' || (rows[i] as { field: Field }).field.kind !== 'group';

  const buildRows = (): void => {
    const sec = current();
    rows = [];
    labels = [];
    values = [];
    labelFg = [];
    const add = (r: Row, label: string, value: string, fg: number, depth = 0): void => {
      rows.push(r);
      labels.push(codes(' '.repeat(depth * INDENT) + label, LABEL_W));
      values.push(codes(value, VALUE_W));
      labelFg.push(fg);
    };
    if (sec.id === CONTROLS) {
      const b = settings.bindings();
      for (const action of Object.keys(b)) add({ kind: 'action', action }, actionName(action), b[action]!.map(keyName).join(', '), TEXT_FG);
    } else {
      const schema = sec.id === DISPLAY_SETTINGS ? displayForm(c) : settings.schemas().get(sec.id);
      const fields = schema === undefined ? [] : formFields(schema, (path) => fieldLabel(sec.id, path));
      const v = settings.get(sec.id);
      for (const f of fields) {
        if (f.kind === 'group') add({ kind: 'field', field: f }, f.label, '', ACCENT_FG, f.depth);
        else add({ kind: 'field', field: f }, f.label, valueText(sec.id, f, getAt(v, f.path)), f.kind === 'readonly' ? DIM_FG : TEXT_FG, f.depth);
      }
    }
    add({ kind: 'reset' }, t(c, 'settings.reset'), '', LABEL_FG);
    if (row >= rows.length) row = rows.length - 1;
  };

  const openSection = (i: number): void => {
    section = i;
    row = 0;
    scroll = 0;
    buildRows();
    while (row < rows.length - 1 && !selectable(row)) row++;
  };

  const moveRow = (dir: number): void => {
    let i = row;
    do i += dir;
    while (i >= 0 && i < rows.length && !selectable(i));
    if (i >= 0 && i < rows.length) row = i;
    const vis = visible();
    if (row < scroll) scroll = row;
    if (row >= scroll + vis) scroll = row - vis + 1;
    // Keep a group heading above its first field in view.
    if (row > 0 && row - 1 < scroll && !selectable(row - 1)) scroll = row - 1;
  };

  const apply = (id: string, next: unknown): void => {
    const language = c.api.lang.locale();
    try {
      settings.set(id, next);
      c.api.account.requestSave();
    } catch (err) {
      c.api.ui.notice(t(c, 'settings.not_allowed', { why: err instanceof Error ? err.message.split('\n')[0]! : String(err) }));
    }
    if (c.api.lang.locale() !== language) buildSections();
    buildRows();
  };

  const change = (f: Field, dir: number, toggle: boolean): void => {
    const id = current().id;
    const v = settings.get(id);
    const now = 'path' in f ? getAt(v, f.path) : undefined;
    if (f.kind === 'number' && dir !== 0 && typeof now === 'number') apply(id, setAt(v, f.path, stepNumber(f, now, dir)));
    else if (f.kind === 'boolean' && (dir !== 0 || toggle)) apply(id, setAt(v, f.path, now !== true));
    else if (f.kind === 'enum' && (dir !== 0 || toggle)) {
      const n = f.options.length;
      const i = f.options.indexOf(String(now));
      apply(id, setAt(v, f.path, f.options[(i + (dir < 0 ? -1 : 1) + n) % n]));
    }
  };

  /**
   * Makes `key` the action's main key; another action holding it gets this action's old main key instead
   * (or just loses `key` when it has others). Never leaves an action without a key: when another action
   * would be left with none and there is no old key to give it, nothing changes and a notice says why.
   */
  const rebind = (action: string, key: string): void => {
    const all = settings.bindings();
    const mine = all[action]!;
    const old = mine[0];
    if (old === key) return;
    const changes: [string, string[]][] = [];
    for (const [other, codesOf] of Object.entries(all)) {
      if (other === action || !codesOf.includes(key)) continue;
      const rest = codesOf.filter((k) => k !== key);
      let next: string[];
      if (old !== undefined && !codesOf.includes(old)) next = codesOf.map((k) => (k === key ? old : k));
      else if (rest.length > 0) next = rest;
      else if (old !== undefined) next = [old];
      else {
        c.api.ui.notice(t(c, 'settings.would_unbind', { key: keyName(key), action: actionName(other) }));
        return;
      }
      changes.push([other, next]);
    }
    for (const [other, next] of changes) settings.rebind(other, next);
    settings.rebind(action, [key, ...mine.slice(1).filter((k) => k !== key)]);
    bindingsChanged();
    c.api.account.requestSave();
  };

  const reset = (): void => {
    const id = current().id;
    if (id === CONTROLS) {
      for (const [action, codesOf] of Object.entries(settings.defaultBindings())) settings.rebind(action, codesOf);
      bindingsChanged();
      c.api.account.requestSave();
      buildRows();
    } else apply(id, {});
  };

  /** The sidebar: Controls, Display, then each mod with a config schema (by name). */
  const buildSections = (): void => {
    const names = new Map(c.api.mods.loaded().map((m) => [m.id, m.name]));
    sections = [
      { title: codes(t(c, 'settings.controls'), SIDE_W - 4), id: CONTROLS, note: [] },
      { title: codes(t(c, 'settings.display'), SIDE_W - 4), id: DISPLAY_SETTINGS, note: codes(t(c, 'settings.display_note'), PANE_W - 4) },
    ];
    for (const id of settings.schemas().keys()) sections.push({ title: codes(names.get(id) ?? id, SIDE_W - 4), id, note: [] });
  };

  return {
    enter() {
      buildSections();
      focus = 'sidebar';
      openSection(0);
    },
    update(ctx) {
      const input = ctx.input;
      input.consumeText();
      if (focus === 'capture') {
        const key = input.consumeKey();
        // No keyboard (a phone): back, or a tap anywhere, stops waiting for a key.
        const tapped = input.consumeTap() !== null;
        if (key === null) {
          if (tapped || input.pressed('back')) {
            focus = 'rows';
            buildRows();
          }
          return;
        }
        const r = rows[row]!;
        if (key !== 'Escape' && r.kind === 'action') rebind(r.action, key);
        focus = 'rows';
        buildRows();
        return;
      }
      // A tap on a section opens it; a tap on a row of the pane puts the cursor there and acts, as confirm on it would;
      // a tap anywhere else does nothing (never the row under the cursor).
      const sectionTap = tappedRow(input, SIDE_X + 1, TOP + 1, SIDE_W - 2, Math.min(sections.length, BOX_H - 2));
      const paneY = TOP + 1 + (current().note.length > 0 ? 2 : 0);
      const paneTap = sectionTap >= 0 ? -1 : tappedRow(input, PANE_X + 1, paneY, PANE_W - 2, Math.min(visible(), rows.length - scroll));
      input.consumeTap();
      if (sectionTap >= 0) {
        focus = 'sidebar';
        if (sectionTap !== section) openSection(sectionTap);
        return;
      }
      let tapOk = false;
      if (paneTap >= 0) {
        if (!selectable(scroll + paneTap)) return;
        focus = 'rows';
        row = scroll + paneTap;
        tapOk = true;
      }
      if (focus === 'sidebar') {
        if (input.pressed('back')) ctx.stack.pop();
        else if (input.pressed('up')) openSection((section + sections.length - 1) % sections.length);
        else if (input.pressed('down')) openSection((section + 1) % sections.length);
        else if (input.pressed('confirm') || input.pressed('right')) focus = 'rows';
        return;
      }
      if (input.pressed('back')) {
        focus = 'sidebar';
        return;
      }
      if (input.pressed('up')) moveRow(-1);
      else if (input.pressed('down')) moveRow(1);
      const r = rows[row]!;
      const dir = input.pressed('left') ? -1 : input.pressed('right') ? 1 : 0;
      const ok = tapOk || input.pressed('confirm');
      if (r.kind === 'reset') {
        if (ok) reset();
      } else if (r.kind === 'action') {
        if (ok) {
          input.consumeKey();
          focus = 'capture';
        }
      } else if (dir !== 0 || ok) change(r.field, dir, ok);
    },
    draw(_ctx, g) {
      const { title, hintSidebar, hintRows, captureValue, captureHint } = strings();
      drawFrame(g, title, focus === 'sidebar' ? hintSidebar : hintRows);
      box(g, SIDE_X, TOP, SIDE_W, BOX_H, undefined, focus === 'sidebar' ? ACCENT_FG : FRAME_FG);
      for (let i = 0; i < sections.length && i < BOX_H - 2; i++) {
        const y = TOP + 1 + i;
        const sel = i === section;
        if (sel) g.set(SIDE_X + 1, y, MARKER, ACCENT_FG);
        put(g, SIDE_X + 3, y, sections[i]!.title, sel ? ACCENT_FG : TEXT_FG);
        if (sel && focus === 'sidebar') highlight(g, SIDE_X + 1, y, SIDE_W - 2, CURSOR_BG);
      }
      box(g, PANE_X, TOP, PANE_W, BOX_H, undefined, focus === 'sidebar' ? FRAME_FG : ACCENT_FG);
      const sec = current();
      let y = TOP + 1;
      if (sec.note.length > 0) {
        put(g, PANE_X + 2, y, sec.note, HINT_FG);
        y += 2;
      }
      const vis = visible();
      for (let i = scroll; i < rows.length && i < scroll + vis; i++, y++) {
        const sel = focus !== 'sidebar' && i === row;
        if (sel) g.set(PANE_X + 1, y, MARKER, ACCENT_FG);
        put(g, PANE_X + 3, y, labels[i]!, sel ? ACCENT_FG : labelFg[i]!);
        put(g, PANE_X + 4 + LABEL_W, y, sel && focus === 'capture' ? captureValue : values[i]!, sel ? ACCENT_FG : TEXT_FG);
        if (sel) highlight(g, PANE_X + 1, y, PANE_W - 2, CURSOR_BG);
      }
      if (focus === 'capture') put(g, PANE_X + 2, TOP + BOX_H - 2, captureHint, HINT_FG);
    },
  };
}
