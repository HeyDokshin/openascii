/**
 * `core:delve`: the delve being played. Draws the scene (backdrop, props, creatures, particles) and the HUD; the
 * systems move everything. `pause` opens the pause screen, `bag` the bag (`core:bag`). A fork, stairs or feature choice whose screen went
 * away without a choice is opened again (no tick runs while it is pending, so nothing else would). When the delve is over (or there is none) it closes,
 * returning to the hub under it; closed while a delve is still in progress (e.g. removed after failing), it ends the
 * delve as `closed`. A hero whose entity another mod destroyed ends the delve as `closed` too (`delveBroken`).
 * The window turning to portrait (`host:orientation` `{ portrait: true }`) while it is on top opens the pause screen;
 * turning back does nothing: the player resumes.
 *
 * Touch: on top it sets the app's touch strip (`api.ui.touchStrip`: the three skills by their icons, potion, speed, bag,
 * pause, auto) and takes it away when it exits or opens another screen over itself. When the player plays by touch and
 * the app has no room for the strip beside the grid, the HUD draws the same buttons on its hint row and a tap there
 * presses the button's action, as its key would.
 */

import type { Screen, TouchButton } from '@openascii/sdk';
import { reducedMotion, type Core } from '../core';
import { SCENE_ROWS } from '../delve/backdrop';
import { activeDelve, choosing, delveContext } from '../delve/context';
import { delveBroken, endDelve } from '../delve/flow';
import { TOUCH_ROW, createHud, touchSpans } from '../delve/hud';
import { AUTO_ACTION } from '../delve/skills';
import type { SkillDef } from '../game/defs';
import { SKILL_SLOTS } from '../game/hero';
import { t, type CoreKey } from '../strings';
import { BAG_SCREEN, DELVE_SCREEN, FORK_SCREEN, PAUSE_SCREEN } from './ids';
import { tappedSpan } from './taps';

/** The touch strip after the skills: each action and its label's key. */
const STRIP_ACTIONS: readonly { action: string; label: CoreKey }[] = [
  { action: 'potion', label: 'touch.potion' },
  { action: 'speed', label: 'touch.speed' },
  { action: 'bag', label: 'touch.bag' },
  { action: 'pause', label: 'touch.pause' },
  { action: AUTO_ACTION, label: 'touch.auto' },
];
const STRIP_SIZE = SKILL_SLOTS + STRIP_ACTIONS.length;

/** `host:orientation`'s payload, as the app sends it. */
interface Orientation {
  portrait?: unknown;
}

export function delveScreen(c: Core): Omit<Screen, 'id'> {
  const ctx = delveContext(c);
  const hud = createHud(c);
  const spans = touchSpans(STRIP_SIZE);
  const actions = [...Array.from({ length: SKILL_SLOTS }, (_, i) => `skill${i + 1}`), ...STRIP_ACTIONS.map((a) => a.action)];
  ctx.scene.clip = { x0: 0, y0: SCENE_ROWS.top, x1: c.api.world.grid.cols, y1: SCENE_ROWS.bottom };

  /** The touch strip: each skill slot by its skill's icon (its number when empty), then the potion, speed, bag, pause and auto. */
  const showStrip = (): void => {
    const slots = ctx.heroSave?.skillSlots;
    const buttons: TouchButton[] = [];
    for (let i = 0; i < SKILL_SLOTS; i++) {
      const id = slots?.[i] ?? null;
      const def = id === null ? undefined : c.api.registries.get<SkillDef>('skills', id);
      buttons.push({ action: actions[i]!, label: def?.icon ?? `${i + 1}` });
    }
    for (const a of STRIP_ACTIONS) buttons.push({ action: a.action, label: t(c, a.label) });
    hud.setTouchButtons(buttons);
    c.api.ui.touchStrip(buttons);
  };
  /** The delve is on top (again): its strip, and the layers of its backdrop still or moving as Settings says now. */
  const onTop = (): void => {
    ctx.backdrop.still = reducedMotion(c);
    showStrip();
  };
  /** Another screen over the delve: the strip goes until the delve is on top again (`resume`). */
  const cover = (): void => c.api.ui.touchStrip(null);

  c.api.events.on('host:orientation', (p) => {
    if ((p as Orientation | undefined)?.portrait !== true) return;
    if (c.api.ui.top() !== DELVE_SCREEN || activeDelve(ctx) === undefined) return;
    cover();
    c.api.ui.push(PAUSE_SCREEN);
  });
  return {
    enter: onTop,
    resume: onTop,
    update(sc) {
      const s = activeDelve(ctx);
      // Also when another mod destroyed the hero's entity (the delve then ends as closed).
      if (s === undefined || delveBroken(c, ctx)) {
        sc.stack.pop();
        return;
      }
      // Touch with no room for the strip beside the grid: the HUD shows its buttons on the hint row, and a tap there
      // presses one. Any other tap is swallowed: as a confirm it would act on a screen opened over the delve now.
      const touch = c.api.ui.touch();
      if (touch.active && !touch.stripPlaced) {
        const i = tappedSpan(sc.input, TOUCH_ROW, 1, spans.starts, spans.widths);
        if (i >= 0) sc.input.press(actions[i]!);
      }
      sc.input.consumeTap();
      // A choice is pending and no tick runs until it is made: if its screen went away, it comes back.
      if (choosing(s) && !ctx.choiceOpen) {
        ctx.choiceOpen = true;
        cover();
        sc.stack.push(FORK_SCREEN);
        return;
      }
      if (sc.input.pressed('pause')) {
        cover();
        sc.stack.push(PAUSE_SCREEN);
      }
      // Not while the hero falls: the delve's outcome is already settled and written.
      else if (sc.input.pressed('bag') && s.phase !== 'dying') {
        cover();
        sc.stack.push(BAG_SCREEN);
      }
    },
    draw(_sc, g) {
      const s = activeDelve(ctx);
      if (s === undefined) return;
      ctx.scene.draw(g);
      hud.draw(g, s);
    },
    exit() {
      c.api.ui.touchStrip(null);
      endDelve(c, 'closed');
    },
  };
}
