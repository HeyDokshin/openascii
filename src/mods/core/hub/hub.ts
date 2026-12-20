/**
 * `core:hub`: where a loaded character lands. Shows the active character's name, class, level and gold, and the
 * hub's posts; ←/→ (or ↑/↓) move between posts, confirm opens one, `back` returns to the main menu. For now there are
 * three posts: a way into the Ashen Crypt at depth 1 (until the portal lets the player choose), the hero's gear and
 * bag (`core:bag`; the `bag` key opens it too) and "Leave to menu"; the town's vendors come later.
 *
 * On enter, and again when a delve or the bag returns to it, it reads the slot's hero (`loadSlotHero`: a character not
 * played yet gets a new hero, a runner-era one is migrated; a hero saved mid-delve ends that delve as closed, keeping
 * what was banked at its last stairs; items of mods that are not loaded are set aside, those whose mod is back
 * return) and, when that changed what is stored, writes it back at the current version and asks for a save. A character whose class is not loaded, or whose hero cannot be read, does not open the hub: the player is
 * told and the slot is left as it is.
 */

import type { Id, Screen, ScreenCtx } from '@openascii/sdk';
import type { Core } from '../core';
import { startDelve } from '../delve/start';
import type { ClassDef, DungeonDef } from '../game/defs';
import type { HeroSave } from '../game/hero';
import { BAG_SCREEN } from '../screens/ids';
import { loadSlotHero } from './heroSlot';
import { ACCENT_FG, CURSOR_BG, MARKER, TEXT_FG, drawFrame } from '../screens/frame';
import { codes, highlight, put } from '../screens/text';
import { contentText, t } from '../strings';

const TITLE_W = 76;
const INFO_X = 4;
const INFO_Y = 3;
const POSTS_X = 4;
const POSTS_Y = 7;
const POST_GAP = 2;
const POST_W = 30;

/** The dungeon the hub's way down leads into, at its first depth, until the portal offers a choice. */
const FIRST_DUNGEON = 'core:crypt' as Id;
const FIRST_DEPTH = 1;

/** A post of the hub: its label and what confirming it does. */
interface Post {
  label(c: Core): string;
  open(c: Core, ctx: ScreenCtx): void;
}

const POSTS: readonly Post[] = [
  {
    label(c) {
      const def = c.api.registries.get<DungeonDef>('dungeons', FIRST_DUNGEON);
      return t(c, 'hub.delve', { dungeon: def === undefined ? FIRST_DUNGEON : contentText(c, 'dungeons', FIRST_DUNGEON, 'name', def.name) });
    },
    open: (c) => void startDelve(c, { dungeon: FIRST_DUNGEON, depth: FIRST_DEPTH }),
  },
  { label: (c) => t(c, 'hub.hero'), open: (_c, ctx) => ctx.stack.push(BAG_SCREEN) },
  { label: (c) => t(c, 'hub.leave'), open: (_c, ctx) => ctx.stack.pop() },
];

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
    labels = POSTS.map((p) => codes(p.label(c), POST_W - 2));
  };

  const leave = (ctx: ScreenCtx, why: string): void => {
    api.log.warn(`core:hub: ${why}`);
    ctx.stack.pop();
  };

  /** Reads the active character's hero, writing back (and saving) what changed; leaves when the hub cannot open. */
  const load = (ctx: ScreenCtx): void => {
    hero = null;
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
    hero = loadSlotHero(c, slot);
    if (hero === null) {
      api.ui.notice(t(c, 'hub.unreadable', { name }));
      leave(ctx, `the hero of "${name}" cannot be read; it is kept as stored`);
      return;
    }
    build();
  };

  return {
    enter(ctx) {
      selected = 0;
      load(ctx);
    },
    resume(ctx) {
      load(ctx);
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
      if (input.pressed('confirm')) POSTS[selected]!.open(c, ctx);
      else if (input.pressed('bag')) ctx.stack.push(BAG_SCREEN);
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
