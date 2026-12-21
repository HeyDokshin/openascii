/**
 * `core:mod_install`: the dialog the app opens with a `ModInstallOffer` when a zip is dropped on the game.
 * It shows what the mod is and adds, its problems, and below a rule, in rows nothing else can take, the verdict:
 * that it is data only, the fixed trust line (a script runs with full access to the page; focus then starts on
 * Cancel), or why it is refused. Text from the zip is length-capped and always follows a fixed label. Its `install.*` strings are
 * protected (`api.lang.protect`), so other mods' language files cannot reword them. Install stores it through
 * `api.mods.manager()`, then offers Reload now / Later. A zip that cannot be installed only has Close.
 * ←/→ (or ↑/↓) choose, Enter (or a tap on a button) acts, `back` cancels. While open it asks the game under it to pause
 * (`core:pause`, then `core:resume` on exit).
 */

import { box, type ModInstallOffer, type Screen, type ScreenCtx } from '@openascii/sdk';
import type { Core } from '../core';
import { ACCENT_FG, BAD_FG, CURSOR_BG, GOOD_FG, HINT_FG, LABEL_FG, MARKER, TEXT_FG } from './frame';
import { localized, t } from '../strings';
import { tappedSpan } from './taps';
import { blank, codes, highlight, put, wrap } from './text';

const BOX_W = 70;
const BOX_H = 24;
const INNER = BOX_W - 6;
/** Rows (from the top of the body) for what the mod is and adds; its content never goes past them. */
const CONTENT_ROWS = 11;
/** The rule between the content and the verdict, then the verdict rows: trust warning, data-only line or refusal. */
const RULE_ROW = CONTENT_ROWS;
const VERDICT_ROWS = 3;
const BODY_TOP = 2;
const DESCRIPTION_ROWS = 2;
const PROBLEM_ROWS = 3;
/** Longest manifest name, author and description (and dropped file name) shown, in characters. */
const MAX_NAME = 40;
const MAX_AUTHOR = 32;
const MAX_FILE = 32;
const MAX_DESCRIPTION = 140;
const BUTTON_GAP = 4;
const FRAME_FG = 0xe0c060;
const RULE = '─'.codePointAt(0)!;
const RULE_LEFT = '├'.codePointAt(0)!;
const RULE_RIGHT = '┤'.codePointAt(0)!;
const ELLIPSIS = '…';

/** Mod-supplied text on one line, at most `max` characters (cut with "…"). */
const clip = (s: string, max: number): string => {
  const chars = [...s.replace(/\s+/g, ' ').trim()];
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}${ELLIPSIS}`;
};

type Action = 'install' | 'cancel' | 'reload' | 'later' | 'close';
type State = 'ask' | 'busy' | 'done' | 'failed';

interface Line {
  cps: number[];
  fg: number;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function modInstallScreen(c: Core): Omit<Screen, 'id'> {
  const strings = localized(c, () => ({
    title: codes(` ${t(c, 'install.title')} `, INNER),
    hint: codes(t(c, 'install.hint'), INNER),
    labels: {
      install: codes(t(c, 'install.install'), INNER),
      cancel: codes(t(c, 'install.cancel'), INNER),
      reload: codes(t(c, 'install.reload'), INNER),
      later: codes(t(c, 'install.later'), INNER),
      close: codes(t(c, 'install.close'), INNER),
    } as Record<Action, number[]>,
  }));
  let offer: ModInstallOffer | null = null;
  let body: Line[] = [];
  let verdict: Line[] = [];
  let status: Line = { cps: [], fg: TEXT_FG };
  let state: State = 'ask';
  let buttons: Action[] = [];
  let selected = 0;
  /** Whether this dialog asked the game under it to pause (and so resumes it on exit). */
  let pausing = false;

  const setState = (next: State, text = '', fg = TEXT_FG): void => {
    state = next;
    status = { cps: codes(text, INNER), fg };
    if (next === 'ask') buttons = offer?.refused !== undefined ? ['close'] : ['install', 'cancel'];
    else if (next === 'done') buttons = ['reload', 'later'];
    else if (next === 'failed') buttons = ['close'];
    else buttons = [];
    selected = next === 'ask' && offer?.hasScript === true && buttons.length > 1 ? buttons.indexOf('cancel') : 0;
  };

  /**
   * What the mod is and adds, cut to `CONTENT_ROWS`. Manifest text always follows a fixed label and is
   * length-capped, so it cannot pass for the dialog's own lines; the verdict is drawn apart (`verdictOf`).
   */
  const describe = (o: ModInstallOffer): Line[] => {
    const lines: Line[] = [];
    const add = (s: string, fg: number): void => void lines.push({ cps: codes(s, INNER), fg });
    const m = o.manifest;
    const file = clip(o.file, MAX_FILE);
    add(t(c, 'install.name', { name: clip(m.name, MAX_NAME), version: m.version, id: m.id }), ACCENT_FG);
    add(m.author !== undefined ? t(c, 'install.by', { author: clip(m.author, MAX_AUTHOR), file }) : t(c, 'install.from', { file }), LABEL_FG);
    if (m.description !== undefined && m.description.trim() !== '') {
      const label = t(c, 'install.description');
      const indent = ' '.repeat([...label].length + 1);
      const text = wrap(clip(m.description, MAX_DESCRIPTION), INNER - indent.length);
      if (text.length > DESCRIPTION_ROWS) text[DESCRIPTION_ROWS - 1] = clip(`${text[DESCRIPTION_ROWS - 1]!}${ELLIPSIS}`, INNER - indent.length);
      text.slice(0, DESCRIPTION_ROWS).forEach((l, i) => add(`${i === 0 ? `${label} ` : indent}${l}`, TEXT_FG));
    }
    add('', TEXT_FG);
    if (o.replaces !== undefined) add(t(c, 'install.replaces', { version: o.replaces }), ACCENT_FG);
    const adds = Object.entries(o.adds).map(([kind, n]) => `${n} ${kind}`);
    add(adds.length > 0 ? t(c, 'install.adds', { list: adds.join(', ') }) : t(c, 'install.adds_none'), TEXT_FG);
    if (o.patches.length > 0) add(t(c, 'install.patches', { list: o.patches.join(', ') }), TEXT_FG);
    // Problems take the rows left (at most `PROBLEM_ROWS`), the last one saying how many did not fit.
    const room = CONTENT_ROWS - lines.length - 1;
    if (o.problems.length > 0 && room > 0) {
      add(t(c, 'install.problems'), BAD_FG);
      const fit = Math.min(room, PROBLEM_ROWS);
      const shown = o.problems.length <= fit ? o.problems.length : fit - 1;
      for (const p of o.problems.slice(0, shown)) add(`  ${p}`, BAD_FG);
      if (shown < o.problems.length) add(`  ${t(c, 'install.more', { n: o.problems.length - shown })}`, BAD_FG);
    }
    return lines.slice(0, CONTENT_ROWS);
  };

  /** The verdict, in its own rows below the content: the refusal, the script-trust warning or the data-only line. */
  const verdictOf = (o: ModInstallOffer): Line[] => {
    const text = o.refused ?? t(c, o.hasScript ? 'install.trust' : 'install.data_only');
    const fg = o.refused === undefined && !o.hasScript ? GOOD_FG : BAD_FG;
    return wrap(text, INNER)
      .slice(0, VERDICT_ROWS)
      .map((l) => ({ cps: codes(l, INNER), fg }));
  };

  const act = (ctx: ScreenCtx, action: Action): void => {
    const manager = c.api.mods.manager();
    if (action === 'cancel' || action === 'later' || action === 'close') ctx.stack.pop();
    else if (action === 'reload') {
      setState('busy', t(c, 'install.reloading'));
      manager?.reload();
    } else if (offer !== null) {
      if (manager === null) {
        setState('failed', t(c, 'install.failed', { why: t(c, 'install.unmanaged') }), BAD_FG);
        return;
      }
      const mine = offer;
      const m = mine.manifest;
      setState('busy', t(c, 'install.busy'));
      // A result that arrives after the dialog closed or moved on to a newer offer changes nothing here.
      manager.install(mine).then(
        () => offer === mine && setState('done', t(c, 'install.done', { name: m.name, version: m.version }), GOOD_FG),
        (err: unknown) => offer === mine && setState('failed', t(c, 'install.failed', { why: message(err) }), BAD_FG),
      );
    }
  };

  /** The button tapped this frame (the tap consumed), or -1. */
  const tappedButton = (input: ScreenCtx['input']): number => {
    const g = c.api.world.grid;
    const { labels } = strings();
    const starts: number[] = [];
    const widths: number[] = [];
    let bx = Math.floor((g.cols - BOX_W) / 2) + 3;
    for (const b of buttons) {
      const w = labels[b].length + 2;
      starts.push(bx);
      widths.push(w);
      bx += w + BUTTON_GAP;
    }
    return tappedSpan(input, Math.floor((g.rows - 1 - BOX_H) / 2) + BOX_H - 4, 1, starts, widths);
  };

  return {
    opaque: false,
    enter(ctx, params) {
      const o = params as ModInstallOffer | undefined;
      if (typeof o !== 'object' || o === null || typeof o.manifest !== 'object') {
        c.api.log.warn('core:mod_install opened without an install offer');
        ctx.stack.pop();
        return;
      }
      offer = o;
      body = describe(o);
      verdict = verdictOf(o);
      setState('ask');
      pausing = true;
      c.api.events.emit('core:pause');
    },
    update(ctx) {
      const input = ctx.input;
      input.consumeText();
      if (state === 'busy') return;
      const n = buttons.length;
      if (input.pressed('left') || input.pressed('up')) selected = (selected + n - 1) % n;
      if (input.pressed('right') || input.pressed('down')) selected = (selected + 1) % n;
      const tapped = input.peekTap() === null ? -1 : tappedButton(input);
      if (tapped >= 0) selected = tapped;
      if (input.pressed('back')) ctx.stack.pop();
      else if (tapped >= 0 || input.pressed('confirm')) act(ctx, buttons[selected]!);
    },
    draw(_ctx, g) {
      const x = Math.floor((g.cols - BOX_W) / 2);
      const y = Math.floor((g.rows - 1 - BOX_H) / 2);
      blank(g, x, y, BOX_W, BOX_H);
      box(g, x, y, BOX_W, BOX_H, undefined, FRAME_FG);
      const { title, hint, labels } = strings();
      put(g, x + 2, y, title, FRAME_FG);
      for (let i = 0; i < body.length; i++) put(g, x + 3, y + BODY_TOP + i, body[i]!.cps, body[i]!.fg);
      const ry = y + BODY_TOP + RULE_ROW;
      g.set(x, ry, RULE_LEFT, FRAME_FG);
      for (let cx = x + 1; cx < x + BOX_W - 1; cx++) g.set(cx, ry, RULE, FRAME_FG);
      g.set(x + BOX_W - 1, ry, RULE_RIGHT, FRAME_FG);
      for (let i = 0; i < verdict.length; i++) put(g, x + 3, ry + 1 + i, verdict[i]!.cps, verdict[i]!.fg);
      put(g, x + 3, y + BOX_H - 6, status.cps, status.fg);
      let bx = x + 3;
      const by = y + BOX_H - 4;
      for (let i = 0; i < buttons.length; i++) {
        const label = labels[buttons[i]!];
        put(g, bx + 2, by, label, i === selected ? ACCENT_FG : TEXT_FG);
        if (i === selected) {
          g.set(bx, by, MARKER, ACCENT_FG);
          highlight(g, bx, by, label.length + 2, CURSOR_BG);
        }
        bx += label.length + 2 + BUTTON_GAP;
      }
      put(g, x + 3, y + BOX_H - 2, hint, HINT_FG);
    },
    exit() {
      offer = null;
      if (!pausing) return;
      pausing = false;
      c.api.events.emit('core:resume');
    },
  };
}
