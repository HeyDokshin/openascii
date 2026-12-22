/**
 * `core:fork`: the choice the hero waits for, as an overlay over the delve. At a fork it lists the room's doors by
 * what lies behind them (`door.<kind>`); at the stairs it offers Descend and Return to hub; at a room's feature
 * (`offer`) it is titled with the feature's name and lists what it offers (or its verb and Pass by, both with the
 * feature's description), with the description of the option under the cursor below them. The cursor starts on the best
 * option (`game/doors.ts`; Descend at the stairs), which is taken by itself when the countdown (`fork.seconds`) ends.
 * ←/→ (or ↑/↓) move the cursor (the delve marks the door under it) and stop the countdown for this choice (so does a
 * tap in the box off the options; the hint says so while it counts), confirm (or a tap on an option) takes it, `pause` opens the pause screen over it and `bag` the bag. The countdown stands still
 * under those, and while the window is portrait. While open it
 * holds the simulation (`core:pause`, then `core:resume` on exit). Text too long for the box is cut with a visible "…".
 */

import { box, type Id, type Screen } from '@openascii/sdk';
import type { Core } from '../core';
import { FIGHTER, SKILLS, type Fighter, type HeroSkills } from '../delve/components';
import { activeDelve, delveContext } from '../delve/context';
import { chooseOffer } from '../delve/features';
import { chooseDoor, descend, endDelve } from '../delve/flow';
import { bestDoor, bestOffer } from '../game/doors';
import type { RoomFeatureDef } from '../game/features';
import { LOOK } from '../look';
import { contentText, t } from '../strings';
import { createCountdown } from './countdown';
import { MARKER } from './frame';
import { BAG_SCREEN, PAUSE_SCREEN } from './ids';
import { tappedIn, tappedSpan } from './taps';
import { blank, codes, ellipsize, highlight, put, putCentered, wrap } from './text';

/**
 * The box of each mode. A fork's and the stairs' stay above the door labels (the odd doors' stand on row
 * `SCENE_ROWS.floor - 7`, see `doorLabelRow`); only an offer is taller, for the description of the option under the
 * cursor (up to `DESC_LINES` lines under the options), and it hides no label: the feature's name stands one row lower.
 */
export const FORK_BOXES = Object.freeze({
  fork: Object.freeze({ y: 3, h: 7, w: 64 }),
  stairs: Object.freeze({ y: 3, h: 7, w: 64 }),
  offer: Object.freeze({ y: 3, h: 9, w: 72 }),
});
const DESC_LINES = 2;
const OPTION_GAP = 3;
const CURSOR_BG = 0x2a2420;
const DESCEND = 0;

export function forkScreen(c: Core): Omit<Screen, 'id'> {
  const ctx = delveContext(c);
  let title: number[] = [];
  let hint: number[] = [];
  let options: number[][] = [];
  /** Per option, its description's lines (an offer's). */
  let descs: number[][][] = [];
  let mode: keyof typeof FORK_BOXES = 'fork';
  /** Where each option stands on its row (its marker's column) and how many cells a tap on it covers. */
  let starts: number[] = [];
  let widths: number[] = [];
  let pausing = false;
  const countdown = createCountdown();
  /** The countdown's line, and the seconds it was built for (0: not built). */
  let countLine: number[] = [];
  let countShown = 0;
  /** Whether the window is portrait: the game is covered by the app's notice then, so nothing is chosen unseen. */
  let portrait = false;
  c.api.events.on('host:orientation', (p) => {
    portrait = (p as { portrait?: unknown } | undefined)?.portrait === true;
  });
  /** The hero as `bestDoor` sees it: what it has left of its life and its potion. */
  const doorHero = { lifeShare: 1, charges: 0 };
  const bestForkDoor = (doors: readonly { label: string }[]): number => {
    const entities = c.api.world.entities;
    const body = entities.component<Fighter>(FIGHTER).get(ctx.hero);
    doorHero.lifeShare = body === undefined || body.maxLife <= 0 ? 1 : body.life / body.maxLife;
    doorHero.charges = entities.component<HeroSkills>(SKILLS).get(ctx.hero)?.potions ?? 0;
    return bestDoor(doors.map((d) => ({ kind: d.label })), doorHero, ctx.config());
  };
  const feature = (id: Id): RoomFeatureDef | undefined => c.api.registries.get<RoomFeatureDef>('room_features', id);

  return {
    opaque: false,
    enter() {
      ctx.choiceOpen = true;
      const s = activeDelve(ctx);
      mode = s?.phase === 'stairs' ? 'stairs' : s?.phase === 'offer' ? 'offer' : 'fork';
      const inner = FORK_BOXES[mode].w - 4;
      descs = [];
      let best = DESCEND;
      if (s === undefined) options = [];
      else if (mode === 'stairs') {
        title = ellipsize(` ${t(c, 'fork.stairs_title', { depth: s.depth + 1 })} `, inner);
        options = [codes(t(c, 'fork.descend'), inner), codes(t(c, 'fork.return'), inner)];
      } else if (mode === 'offer') {
        const own = s.feature === '' ? undefined : feature(s.feature);
        title = ellipsize(` ${own === undefined ? s.feature : contentText(c, 'room_features', s.feature as Id, 'name', own.name)} `, inner);
        const labels: string[] = [];
        const texts: string[] = [];
        const defs: { auto?: boolean }[] = [];
        for (const id of ctx.offer.options) {
          const def = feature(id);
          defs.push(def ?? {});
          const asked = id === s.feature && own?.ask === true && own.offer === undefined;
          const verb = def?.verb === undefined ? t(c, 'feature.use') : contentText(c, 'room_features', id, 'verb', def.verb);
          labels.push(def === undefined ? id : asked ? verb : contentText(c, 'room_features', id, 'name', def.name));
          texts.push(def === undefined ? '' : contentText(c, 'room_features', id, 'desc', def.desc));
        }
        if (ctx.offer.pass) {
          // Asked whether to use the feature: the warning of its description stands with either option.
          labels.push(t(c, 'feature.pass'));
          texts.push(texts[0] ?? '');
        }
        best = bestOffer(defs, ctx.offer.pass);
        const room = Math.max(4, Math.floor((inner - OPTION_GAP * (labels.length - 1)) / Math.max(1, labels.length)) - 2);
        options = labels.map((l, i) => ellipsize(`${i + 1} ${l}`, room));
        descs = texts.map((d) => {
          const lines = wrap(d, inner);
          const kept = lines.slice(0, DESC_LINES);
          if (lines.length > DESC_LINES) kept[DESC_LINES - 1] = `${kept[DESC_LINES - 1]} ${lines.slice(DESC_LINES).join(' ')}`;
          return kept.map((line) => ellipsize(line, inner));
        });
      } else {
        title = ellipsize(` ${t(c, 'fork.title')} `, inner);
        const doors = s.floor.rooms[s.room]!.doors;
        options = doors.map((d, i) => codes(`${i + 1} ${t(c, `door.${d.label}`)}`, inner));
        best = bestForkDoor(doors);
      }
      const BOX = FORK_BOXES[mode];
      let total = 0;
      for (let i = 0; i < options.length; i++) total += options[i]!.length + OPTION_GAP;
      let ox = ((c.api.world.grid.cols - BOX.w) >> 1) + Math.max(2, (BOX.w - total + OPTION_GAP) >> 1);
      starts = [];
      widths = [];
      for (let i = 0; i < options.length; i++) {
        starts.push(ox - 1);
        widths.push(options[i]!.length + OPTION_GAP);
        ox += options[i]!.length + OPTION_GAP;
      }
      // Asked to use something that has a price, the best option is to pass by: a reflexive Enter never opens it.
      ctx.choiceCursor = best;
      countdown.start(ctx.config().fork.seconds);
      countShown = 0;
      hint = ellipsize(t(c, countdown.left() > 0 ? 'fork.hint_count' : 'fork.hint'), inner);
      pausing = true;
      c.api.events.emit('core:pause');
    },
    update(sc, dt) {
      const input = sc.input;
      const n = options.length;
      if (n === 0 || activeDelve(ctx) === undefined) {
        sc.stack.pop();
        return;
      }
      if (input.pressed('pause')) {
        sc.stack.push(PAUSE_SCREEN);
        return;
      }
      if (input.pressed('bag')) {
        sc.stack.push(BAG_SCREEN);
        return;
      }
      const back = input.pressed('left') || input.pressed('up');
      const on = input.pressed('right') || input.pressed('down');
      if (back) ctx.choiceCursor = (ctx.choiceCursor + n - 1) % n;
      if (on) ctx.choiceCursor = (ctx.choiceCursor + 1) % n;
      if (back || on) countdown.stop();
      const tapped = tappedSpan(input, FORK_BOXES[mode].y + 2, 1, starts, widths);
      // A tap in the box off the options stops the count, as a cursor move does.
      const box = FORK_BOXES[mode];
      if (tapped < 0 && tappedIn(input, (c.api.world.grid.cols - box.w) >> 1, box.y, box.w, box.h)) countdown.stop();
      // A tap off the options takes nothing (it must not become a confirm that takes the option under the cursor).
      input.consumeTap();
      if (tapped >= 0) ctx.choiceCursor = tapped;
      else if (!input.pressed('confirm') && (portrait || !countdown.step(dt))) return;
      const choice = ctx.choiceCursor;
      sc.stack.pop();
      if (mode === 'fork') chooseDoor(c, choice);
      else if (mode === 'offer') chooseOffer(c, choice);
      else if (choice === DESCEND) descend(c);
      else endDelve(c, 'left');
    },
    draw(_sc, g) {
      const BOX = FORK_BOXES[mode];
      const x = (g.cols - BOX.w) >> 1;
      blank(g, x, BOX.y, BOX.w, BOX.h);
      box(g, x, BOX.y, BOX.w, BOX.h, undefined, LOOK.rust);
      putCentered(g, x, BOX.w, BOX.y, title, LOOK.torch);
      const y = BOX.y + 2;
      for (let i = 0; i < options.length; i++) {
        const o = options[i]!;
        const ox = starts[i]! + 1;
        const on = i === ctx.choiceCursor;
        if (on) g.set(ox - 1, y, MARKER, LOOK.torch);
        put(g, ox + 1, y, o, on ? LOOK.torch : LOOK.bone);
        if (on) highlight(g, ox - 1, y, o.length + 2, CURSOR_BG);
      }
      const desc = descs[ctx.choiceCursor];
      if (desc !== undefined) for (let i = 0; i < desc.length; i++) putCentered(g, x, BOX.w, y + 2 + i, desc[i]!, LOOK.ash);
      const left = countdown.left();
      if (left > 0) {
        if (left !== countShown) {
          countShown = left;
          countLine = ellipsize(t(c, 'fork.countdown', { n: left }), BOX.w - 4);
        }
        putCentered(g, x, BOX.w, BOX.y + BOX.h - 3, countLine, LOOK.ash);
      }
      putCentered(g, x, BOX.w, BOX.y + BOX.h - 2, hint, LOOK.ash);
    },
    exit() {
      ctx.choiceOpen = false;
      if (!pausing) return;
      pausing = false;
      c.api.events.emit('core:resume');
    },
  };
}
