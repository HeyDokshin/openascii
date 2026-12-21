/**
 * `core:summary`: how the delve that just ended went, shown over the town (the hub opens it with the `DelveEnd` the
 * delve ended with — the same object `core:delve_end` carried, so every number here is what `settleDelve` did, never
 * counted again): where it was, how it ended (left by the stairs, fallen, abandoned), the depths started from and
 * reached, the time it took (simulation ticks as minutes and seconds), the foes and bosses slain, the levels gained,
 * and per kind what was found — gold, each material, items, experience — as kept and lost. A fall and an abandoned delve
 * also say the rule that took what was lost.
 *
 * `confirm` or `back` returns to the town, but not in the first `SUMMARY_GUARD` seconds: a key pressed for the delve
 * as it ended does not skip the summary unread.
 *
 * Text is built when it opens and when the language changes; drawing builds none.
 */

import { TICK_HZ, type Id, type Screen } from '@openascii/sdk';
import type { Core } from '../core';
import { delveContext, type DelveEnd } from '../delve/context';
import type { BossDef } from '../game/bosses';
import type { DungeonDef } from '../game/defs';
import type { MaterialDef } from '../game/items';
import { LOOK } from '../look';
import { ACCENT_FG, BAD_FG, GOOD_FG, TEXT_FG, drawFrame } from '../screens/frame';
import { codes, ellipsize, put, wrap } from '../screens/text';
import { contentText, t, textRevision } from '../strings';

/** Seconds after it opens during which no key closes it. */
export const SUMMARY_GUARD = 0.75;

const L = Object.freeze({ titleW: 76, x: 4, y: 3, w: 72, last: 25 });
const PERCENT = 100;
const SECONDS_PER_MINUTE = 60;

interface Line {
  text: number[];
  fg: number;
}

export function summaryScreen(c: Core): Omit<Screen, 'id'> {
  const api = c.api;
  const regs = api.world.registries;
  let end: DelveEnd | null = null;
  let shown = 0;
  let revision = NaN;
  let title: number[] = [];
  let hint: number[] = [];
  let lines: Line[] = [];

  const named = (kind: string, id: Id, fallback: string | undefined): string => (fallback === undefined ? id : contentText(c, kind, id, 'name', fallback));

  const build = (): void => {
    revision = textRevision(c);
    const e = end;
    if (e === null) return;
    const dungeon = named('dungeons', e.dungeon, regs.get<DungeonDef>('dungeons', e.dungeon)?.name);
    title = ellipsize(` ${t(c, e.reason === 'left' ? 'summary.left' : e.reason === 'died' ? 'summary.died' : 'summary.closed', { dungeon })} `, L.titleW);
    hint = ellipsize(t(c, 'summary.hint'), L.titleW);
    lines = [];
    const add = (text: string, fg: number): void => {
      for (const line of wrap(text, L.w)) if (lines.length < L.last - L.y) lines.push({ text: codes(line, L.w), fg });
    };
    const gap = (): void => {
      if (lines.length < L.last - L.y) lines.push({ text: [], fg: TEXT_FG });
    };
    add(e.startDepth === e.depth ? t(c, 'summary.depth_one', { depth: e.depth }) : t(c, 'summary.depth', { from: e.startDepth, to: e.depth }), TEXT_FG);
    const seconds = Math.floor(e.ticks / TICK_HZ);
    add(t(c, 'summary.time', { time: `${Math.floor(seconds / SECONDS_PER_MINUTE)}:${String(seconds % SECONDS_PER_MINUTE).padStart(2, '0')}` }), TEXT_FG);
    add(t(c, 'summary.kills', { n: e.kills }), TEXT_FG);
    if (e.levels > 0) add(t(c, 'summary.levels', { n: e.levels }), GOOD_FG);
    if (e.bosses.length > 0) add(t(c, 'summary.bosses', { list: e.bosses.map((id) => named('bosses', id, regs.get<BossDef>('bosses', id)?.name)).join(', ') }), ACCENT_FG);
    gap();
    const tally = (what: string, kept: number, lost: number): void =>
      add(lost > 0 ? t(c, 'summary.kept_lost', { what, kept, lost }) : t(c, 'summary.kept', { what, kept }), lost > 0 ? BAD_FG : TEXT_FG);
    tally(t(c, 'summary.gold'), e.kept.gold, e.lost.gold);
    const materials = new Set([...Object.keys(e.kept.materials), ...Object.keys(e.lost.materials)] as Id[]);
    for (const id of materials) tally(named('materials', id, regs.get<MaterialDef>('materials', id)?.name), e.kept.materials[id] ?? 0, e.lost.materials[id] ?? 0);
    tally(t(c, 'summary.items'), e.kept.items, e.lost.items);
    tally(t(c, 'summary.xp'), Math.floor(e.kept.xp), Math.floor(e.lost.xp));
    if (e.reason !== 'left') {
      gap();
      const share = Math.round(delveContext(c).config().deathLossShare * PERCENT);
      add(e.reason === 'died' ? t(c, 'summary.died_rule', { share }) : t(c, 'summary.closed_rule'), LOOK.ash);
    }
  };

  return {
    enter(ctx, params) {
      end = (params ?? null) as DelveEnd | null;
      shown = 0;
      if (end === null) {
        ctx.stack.pop();
        return;
      }
      build();
    },
    update(ctx, dt) {
      const input = ctx.input;
      input.consumeText();
      shown += dt;
      if (shown < SUMMARY_GUARD) return;
      if (input.pressed('confirm') || input.pressed('back')) ctx.stack.pop();
    },
    draw(_ctx, g) {
      if (end === null) return;
      if (textRevision(c) !== revision) build();
      drawFrame(g, title, hint);
      for (let i = 0; i < lines.length; i++) put(g, L.x, L.y + i, lines[i]!.text, lines[i]!.fg);
    },
    exit() {
      end = null;
    },
  };
}
