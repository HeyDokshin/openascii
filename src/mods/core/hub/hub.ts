/**
 * `core:hub`: where a loaded character lands. Shows the active character's name, class, level and gold, and the
 * hub's posts; ←/→ (or ↑/↓) move between posts, confirm opens one, `back` returns to the main menu. For now
 * there is one post, "Leave to menu"; the town's vendors and the portal come later.
 *
 * On enter it reads the slot's hero (`readHero`: a character not played yet gets a new hero, a runner-era one is
 * migrated) and stores it back at the current version. A character whose class is not loaded, or whose hero cannot
 * be read, does not open the hub: the player is told and the slot is left as it is.
 */

import { encode, type Id, type Screen, type ScreenCtx } from '@openascii/sdk';
import type { Core } from '../core';
import type { ClassDef } from '../game/defs';
import { HeroSaveDef, readHero, type HeroSave } from '../game/hero';
import { ACCENT_FG, CURSOR_BG, MARKER, TEXT_FG, drawFrame } from '../screens/frame';
import { codes, highlight, put } from '../screens/text';
import { contentText, t, type CoreKey } from '../strings';

const TITLE_W = 76;
const INFO_X = 4;
const INFO_Y = 3;
const POSTS_X = 4;
const POSTS_Y = 7;
const POST_GAP = 2;
const POST_W = 30;

/** A post of the hub: its label and what confirming it does. */
interface Post {
  readonly label: CoreKey;
  open(ctx: ScreenCtx): void;
}

const POSTS: readonly Post[] = [{ label: 'hub.leave', open: (ctx) => ctx.stack.pop() }];

export function hubScreen(c: Core): Omit<Screen, 'id'> {
  const api = c.api;
  let name = '';
  let classId = '' as Id;
  let cls: ClassDef | undefined;
  let hero: HeroSave | null = null;
  let selected = 0;
  /** The language revision the text below was built for. */
  let revision = NaN;
  let title: number[] = [];
  let info: number[] = [];
  let hint: number[] = [];
  let labels: number[][] = [];

  /** The text of the hub, built on enter and again only after the language changes. */
  const build = (): void => {
    revision = api.lang.revision();
    if (cls === undefined || hero === null) return;
    const className = contentText(c, 'classes', classId, 'name', cls.name);
    title = codes(` ${t(c, 'hub.title', { name, class: className, level: hero.level })} `, TITLE_W);
    info = codes(t(c, 'hub.gold', { gold: hero.gold }), TITLE_W);
    hint = codes(t(c, 'hub.hint'), TITLE_W);
    labels = POSTS.map((p) => codes(t(c, p.label), POST_W - 2));
  };

  const leave = (ctx: ScreenCtx, why: string): void => {
    api.log.warn(`core:hub: ${why}`);
    ctx.stack.pop();
  };

  return {
    enter(ctx) {
      hero = null;
      selected = 0;
      const slot = api.account.activeSlot();
      if (slot === null) {
        leave(ctx, 'no active character');
        return;
      }
      ({ name, classId } = slot);
      cls = api.registries.get<ClassDef>('classes', slot.classId);
      if (cls === undefined) {
        api.ui.notice(t(c, 'hub.no_class', { name, id: classId }));
        leave(ctx, `the class "${classId}" of "${name}" is not loaded`);
        return;
      }
      hero = readHero(slot.hero);
      if (hero === null) {
        api.ui.notice(t(c, 'hub.unreadable', { name }));
        leave(ctx, `the hero of "${name}" cannot be read; it is kept as stored`);
        return;
      }
      slot.hero = encode(HeroSaveDef, hero);
      build();
    },
    update(ctx) {
      const input = ctx.input;
      input.consumeText();
      if (input.pressed('back')) {
        ctx.stack.pop();
        return;
      }
      const n = POSTS.length;
      if (input.pressed('left') || input.pressed('up')) selected = (selected + n - 1) % n;
      if (input.pressed('right') || input.pressed('down')) selected = (selected + 1) % n;
      if (input.pressed('confirm')) POSTS[selected]!.open(ctx);
    },
    draw(_ctx, g) {
      if (hero === null) return;
      if (api.lang.revision() !== revision) build();
      drawFrame(g, title, hint);
      put(g, INFO_X, INFO_Y, info, ACCENT_FG);
      for (let i = 0; i < labels.length; i++) {
        const y = POSTS_Y + i * POST_GAP;
        const sel = i === selected;
        if (sel) g.set(POSTS_X, y, MARKER, ACCENT_FG);
        put(g, POSTS_X + 2, y, labels[i]!, sel ? ACCENT_FG : TEXT_FG);
        if (sel) highlight(g, POSTS_X - 1, y, POST_W, CURSOR_BG);
      }
    },
  };
}
