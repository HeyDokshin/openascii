/**
 * `core:mod_install`: the dialog the app opens with a `ModInstallOffer` when a zip is dropped on the game.
 * It shows what the mod is and adds, its problems, and either that it is data only or the fixed trust line
 * (a script runs with full access to the page; focus then starts on Cancel). Its `install.*` strings are
 * protected (`api.lang.protect`), so other mods' language files cannot reword them. Install stores it through
 * `api.mods.manager()`, then offers Reload now / Later. A zip that cannot be installed only has Close.
 * ←/→ (or ↑/↓) choose, Enter acts, `back` cancels. Pauses a run under it while open.
 */

import { box, type ModInstallOffer, type Screen, type ScreenCtx } from '@openascii/sdk';
import type { Core } from '../run/context';
import { ACCENT_FG, BAD_FG, CURSOR_BG, GOOD_FG, HINT_FG, LABEL_FG, MARKER, TEXT_FG } from './frame';
import { localized, t } from '../strings';
import { blank, codes, highlight, put, wrap } from './text';

const BOX_W = 70;
const BOX_H = 22;
const INNER = BOX_W - 6;
/** Body rows between the title and the status line. */
const BODY_ROWS = 13;
const DESCRIPTION_ROWS = 2;
const PROBLEM_ROWS = 3;
const BUTTON_GAP = 4;
const FRAME_FG = 0xe0c060;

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
  let status: Line = { cps: [], fg: TEXT_FG };
  let state: State = 'ask';
  let buttons: Action[] = [];
  let selected = 0;
  /** Whether this dialog paused the run under it (and so resumes it on exit). */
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

  const describe = (o: ModInstallOffer): Line[] => {
    const lines: Line[] = [];
    const add = (s: string, fg: number): void => void lines.push({ cps: codes(s, INNER), fg });
    const m = o.manifest;
    add(`${m.name} ${m.version}  (${m.id})`, ACCENT_FG);
    add(m.author !== undefined ? t(c, 'install.by', { author: m.author, file: o.file }) : t(c, 'install.from', { file: o.file }), LABEL_FG);
    for (const l of wrap(m.description ?? '', INNER).slice(0, DESCRIPTION_ROWS)) add(l, TEXT_FG);
    add('', TEXT_FG);
    if (o.replaces !== undefined) add(t(c, 'install.replaces', { version: o.replaces }), ACCENT_FG);
    const adds = Object.entries(o.adds).map(([kind, n]) => `${n} ${kind}`);
    add(adds.length > 0 ? t(c, 'install.adds', { list: adds.join(', ') }) : t(c, 'install.adds_none'), TEXT_FG);
    if (o.patches.length > 0) add(t(c, 'install.patches', { list: o.patches.join(', ') }), TEXT_FG);
    if (o.problems.length > 0) {
      add(t(c, 'install.problems'), BAD_FG);
      for (const p of o.problems.slice(0, PROBLEM_ROWS)) add(`  ${p}`, BAD_FG);
      if (o.problems.length > PROBLEM_ROWS) add(`  ${t(c, 'mods.more', { n: o.problems.length - PROBLEM_ROWS })}`, BAD_FG);
    }
    add('', TEXT_FG);
    if (o.refused !== undefined) for (const l of wrap(o.refused, INNER)) add(l, BAD_FG);
    else if (o.hasScript) for (const l of wrap(t(c, 'install.trust'), INNER)) add(l, BAD_FG);
    else add(t(c, 'install.data_only'), GOOD_FG);
    return lines.slice(0, BODY_ROWS);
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
      const m = offer.manifest;
      setState('busy', t(c, 'install.busy'));
      manager.install(offer).then(
        () => setState('done', t(c, 'install.done', { name: m.name, version: m.version }), GOOD_FG),
        (err: unknown) => setState('failed', t(c, 'install.failed', { why: message(err) }), BAD_FG),
      );
    }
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
      if (input.pressed('back')) ctx.stack.pop();
      else if (input.pressed('confirm')) act(ctx, buttons[selected]!);
    },
    draw(_ctx, g) {
      const x = Math.floor((g.cols - BOX_W) / 2);
      const y = Math.floor((g.rows - 1 - BOX_H) / 2);
      blank(g, x, y, BOX_W, BOX_H);
      box(g, x, y, BOX_W, BOX_H, undefined, FRAME_FG);
      const { title, hint, labels } = strings();
      put(g, x + 2, y, title, FRAME_FG);
      for (let i = 0; i < body.length; i++) put(g, x + 3, y + 2 + i, body[i]!.cps, body[i]!.fg);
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
      // The key that closed the dialog (Escape is also `pause`) must not open the pause screen on the next tick.
      c.pauseClosedTick = c.api.world.tickCount;
      c.api.events.emit('core:resume');
    },
  };
}
