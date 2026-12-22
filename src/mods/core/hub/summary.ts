/**
 * `core:summary`: how the delve that just ended went, shown over the town (the hub opens it with the `DelveEnd` the
 * delve ended with — the same object `core:delve_end` carried, so every number here is what `settleDelve` did, never
 * counted again): where it was, how it ended (left by the stairs, fallen, abandoned), the depths started from and
 * reached, the time it took (simulation ticks as minutes and seconds), the foes and bosses slain, the levels gained,
 * and per kind what was found — gold, each material, items, experience — as kept and lost. An abandoned delve also says
 * the rule that took what was lost, and so does a fall when the settings let one take anything. After a fall, a hero who
 * can pay for a speed or auto-use it does not own is told that the Mentor sells them.
 *
 * `confirm` or `back` returns to the town, but not in the first `SUMMARY_GUARD` seconds: a key pressed for the delve
 * as it ended does not skip the summary unread.
 *
 * After a fall (unless `death.retrySeconds` is 0) the hero goes back in instead: the summary counts down, then closes
 * and starts a delve at depth 1 of `retryDungeon`; `confirm` does so at once, `back` closes to the town, and no other
 * key does anything (by touch, a tap on the hint row's "to the town", from its key's label on, is `back`; a tap
 * anywhere else goes in). The count stands still while the window is portrait. A delve that cannot start leaves the hero
 * in the town with `startDelve`'s notice.
 *
 * Text is built when it opens and when the language changes; drawing builds none.
 */

import { TICK_HZ, type Id, type Screen } from '@openascii/sdk';
import type { Core } from '../core';
import { delveContext, type DelveEnd } from '../delve/context';
import { startDelve } from '../delve/start';
import type { BossDef } from '../game/bosses';
import { CONVENIENCES, whyNotBuy } from '../game/conveniences';
import type { DungeonDef } from '../game/defs';
import { readHero, type HeroSave } from '../game/hero';
import type { MaterialDef } from '../game/items';
import { retryDungeon } from '../game/portal';
import { LOOK } from '../look';
import { createCountdown } from '../screens/countdown';
import { ACCENT_FG, BAD_FG, GOOD_FG, TEXT_FG, drawFrame, hintRow } from '../screens/frame';
import { keyVars } from '../screens/keys';
import { tappedSpan } from '../screens/taps';
import { codes, cut, ellipsize, put, wrap } from '../screens/text';
import { contentText, t, textRevision } from '../strings';

/** Seconds after it opens during which no key closes it. */
export const SUMMARY_GUARD = 0.75;

const L = Object.freeze({ titleW: 76, x: 4, y: 3, w: 72, last: 25 });
/** The column `drawFrame` writes the hint from. */
const HINT_X = 2;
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
  /** The hint row's "to the town" while a retry is pending, as `tappedSpan` takes it: its first column and width. */
  const townStart = [0];
  const townWidth = [0];
  let lines: Line[] = [];
  /** The dungeon the hero goes back into, or null: this summary waits for a key to the town. */
  let retry: Id | null = null;
  const countdown = createCountdown();
  /** The countdown's line, and the seconds it was built for (0: not built). */
  let countLine: number[] = [];
  let countShown = 0;
  /** Whether the window is portrait: the game is covered by the app's notice then, so nothing starts unseen. */
  let portrait = false;
  api.events.on('host:orientation', (p) => {
    portrait = (p as { portrait?: unknown } | undefined)?.portrait === true;
  });

  const named = (kind: string, id: Id, fallback: string | undefined): string => (fallback === undefined ? id : contentText(c, kind, id, 'name', fallback));

  const dungeonName = (id: Id): string => named('dungeons', id, regs.get<DungeonDef>('dungeons', id)?.name);

  /** The active character's hero as saved, or null. */
  const savedHero = (): HeroSave | null => {
    const slot = api.account.activeSlot();
    return slot === null ? null : readHero(slot.hero);
  };

  /** Whether the hero has the gold for something the Mentor sells that it does not own. */
  const canTrain = (): boolean => {
    const hero = savedHero();
    const prices = delveContext(c).config().conveniences;
    return hero !== null && CONVENIENCES.some((what) => whyNotBuy(hero, what, prices) === null);
  };

  /** Where the hero of the active character, as saved, goes back in after `e`; null when it does not. */
  const retryTarget = (e: DelveEnd): Id | null => {
    if (e.reason !== 'died' || delveContext(c).config().death.retrySeconds <= 0) return null;
    const hero = savedHero();
    return hero === null ? null : retryDungeon(regs, hero, e.dungeon);
  };

  const build = (): void => {
    countShown = 0;
    revision = textRevision(c);
    const e = end;
    if (e === null) return;
    const dungeon = dungeonName(e.dungeon);
    title = ellipsize(` ${t(c, e.reason === 'left' ? 'summary.left' : e.reason === 'died' ? 'summary.died' : 'summary.closed', { dungeon })} `, L.titleW);
    const hintText = cut(t(c, retry === null ? 'summary.hint' : 'summary.hint_retry'), L.titleW);
    hint = codes(hintText, L.titleW);
    // The last button of the line: its key's label and the words after it.
    const at = retry === null ? -1 : hintText.lastIndexOf(keyVars(c).k_back!);
    const before = at < 0 ? hint.length : [...hintText.slice(0, at)].length;
    townStart[0] = HINT_X + before;
    townWidth[0] = hint.length - before;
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
    if (e.reason === 'died' && canTrain()) {
      gap();
      add(t(c, 'summary.training'), ACCENT_FG);
    }
    const share = Math.round(delveContext(c).config().death.lossShare * PERCENT);
    if (e.reason === 'closed' || (e.reason === 'died' && share > 0)) {
      gap();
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
      retry = retryTarget(end);
      countdown.start(retry === null ? 0 : delveContext(c).config().death.retrySeconds);
      build();
    },
    update(ctx, dt) {
      const input = ctx.input;
      input.consumeText();
      shown += dt;
      const guarded = shown < SUMMARY_GUARD;
      // Read within the guard too: a tap on it must not become the `confirm` that goes in.
      const town = retry !== null && tappedSpan(input, hintRow(api.world.grid.rows), 1, townStart, townWidth) === 0;
      if (!guarded && (town || input.pressed('back'))) {
        ctx.stack.pop();
        return;
      }
      const go = !guarded && input.pressed('confirm');
      if (retry === null) {
        if (go) ctx.stack.pop();
        return;
      }
      if (!go && (portrait || !countdown.step(dt))) return;
      const dungeon = retry;
      ctx.stack.pop();
      startDelve(c, { dungeon, depth: 1 });
    },
    draw(_ctx, g) {
      if (end === null) return;
      if (textRevision(c) !== revision) build();
      drawFrame(g, title, hint);
      for (let i = 0; i < lines.length; i++) put(g, L.x, L.y + i, lines[i]!.text, lines[i]!.fg);
      const left = countdown.left();
      if (retry !== null && left > 0) {
        if (left !== countShown) {
          countShown = left;
          countLine = ellipsize(t(c, 'summary.retry', { dungeon: dungeonName(retry), n: left }), L.w);
        }
        put(g, L.x, L.last, countLine, ACCENT_FG);
      }
    },
    exit() {
      end = null;
      retry = null;
      countdown.stop();
    },
  };
}
