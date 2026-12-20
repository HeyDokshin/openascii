/**
 * `core:hub`: where a loaded character lands. Shows the active character's name, class and level, its experience
 * into the level (with a bar), its unspent skill points and gold, and the hub's posts; ←/→ (or ↑/↓) move between
 * posts, confirm opens one, `back` returns to the main menu. For now there are four posts: a way into the Ashen Crypt
 * at depth 1 (until the portal lets the player choose), the hero's gear and bag (`core:bag`; the `bag` key opens it
 * too), the Mentor (`core:mentor`: the skill tree and the skill keys; the Mentor stands by his post, drawn with the
 * `core:mentor` sprite) and "Leave to menu"; the town's other vendors come later.
 *
 * On enter, and again when a delve or the bag returns to it, it reads the slot's hero (`loadSlotHero`: a character not
 * played yet gets a new hero, a runner-era one is migrated; a hero saved mid-delve ends that delve as closed, keeping
 * what was banked at its last stairs; items of mods that are not loaded are set aside, those whose mod is back
 * return) and, when that changed what is stored, writes it back at the current version and asks for a save. A character whose class is not loaded, or whose hero cannot be read, does not open the hub: the player is
 * told and the slot is left as it is.
 */

import type { Id, Screen, ScreenCtx, SpriteScene } from '@openascii/sdk';
import type { Core } from '../core';
import { startDelve } from '../delve/start';
import type { ClassDef, DungeonDef } from '../game/defs';
import type { HeroSave } from '../game/hero';
import { delveContext } from '../delve/context';
import { classTree, unspentPoints } from '../game/progression';
import { xpForLevel } from '../game/xp';
import { LOOK } from '../look';
import { BAG_SCREEN, MENTOR_SCREEN } from '../screens/ids';
import { loadSlotHero } from './heroSlot';
import { ACCENT_FG, CURSOR_BG, GOOD_FG, MARKER, TEXT_FG, drawFrame } from '../screens/frame';
import { ellipsize, highlight, put } from '../screens/text';
import { contentText, t } from '../strings';

const TITLE_W = 76;
const INFO_X = 4;
const INFO_Y = 2;
/** The experience bar, after the level line. */
const XP_BAR = Object.freeze({ gap: 2, w: 20 });
const FULL = '█'.codePointAt(0)!;
const EMPTY = '░'.codePointAt(0)!;
const POSTS_X = 4;
const POSTS_Y = 7;
const POST_GAP = 2;
const POST_W = 36;
/** The Mentor stands by his post: his model, and the column of his feet. */
const MENTOR = Object.freeze({ sprite: 'core:mentor' as Id, x: POSTS_X + POST_W + 4, post: 2 });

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
  { label: (c) => t(c, 'hub.mentor'), open: (_c, ctx) => ctx.stack.push(MENTOR_SCREEN) },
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
  let progress: number[] = [];
  let points: number[] = [];
  /** Filled cells of the experience bar. */
  let xpFill = 0;
  let hint: number[] = [];
  let labels: number[][] = [];
  let scene: SpriteScene | null = null;
  const rng = api.rng('hub');
  const onEvent = (): void => {};

  /** The text of the hub, built on enter and again only after the language changes. */
  const build = (): void => {
    revision = api.lang.revision();
    if (cls === undefined || hero === null) return;
    const className = contentText(c, 'classes', classId, 'name', cls.name);
    title = ellipsize(` ${t(c, 'hub.title', { name, class: className, level: hero.level })} `, TITLE_W);
    info = ellipsize(t(c, 'hub.gold', { gold: hero.gold }), TITLE_W);
    const cfg = delveContext(c).config().progression;
    const need = xpForLevel(hero.level, cfg);
    progress = ellipsize(t(c, 'hub.progress', { level: hero.level, xp: need === Infinity ? t(c, 'hub.xp_max') : `${Math.floor(hero.xp)}/${need}` }), TITLE_W);
    xpFill = need === Infinity ? XP_BAR.w : Math.floor((Math.min(hero.xp, need) / need) * XP_BAR.w);
    const n = unspentPoints(hero, classTree(api.world.registries, classId), cfg);
    points = n > 0 ? ellipsize(t(c, 'hub.points', { n }), TITLE_W) : [];
    hint = ellipsize(t(c, 'hub.hint'), TITLE_W);
    labels = POSTS.map((p) => ellipsize(p.label(c), POST_W - 2));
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
    if (scene === null) {
      scene = api.sprites.scene({ instances: 1, particles: 1, maxInstances: 1 });
      const model = api.sprites.model(MENTOR.sprite);
      const mentor = scene.add(model, api.sprites.palette(model));
      mentor.x = MENTOR.x;
      mentor.y = POSTS_Y + MENTOR.post * POST_GAP + 1;
      mentor.facing = -1;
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
      scene?.step(rng, onEvent);
      if (input.pressed('confirm')) POSTS[selected]!.open(c, ctx);
      else if (input.pressed('bag')) ctx.stack.push(BAG_SCREEN);
    },
    draw(_ctx, g) {
      if (hero === null) return;
      if (api.lang.revision() !== revision) build();
      drawFrame(g, title, hint);
      put(g, INFO_X, INFO_Y, progress, TEXT_FG);
      const bx = INFO_X + progress.length + XP_BAR.gap;
      for (let i = 0; i < XP_BAR.w; i++) g.set(bx + i, INFO_Y, i < xpFill ? FULL : EMPTY, i < xpFill ? LOOK.torch : LOOK.stone);
      put(g, INFO_X, INFO_Y + 1, info, ACCENT_FG);
      put(g, INFO_X, INFO_Y + 2, points, GOOD_FG);
      for (let i = 0; i < labels.length; i++) {
        const y = POSTS_Y + i * POST_GAP;
        const sel = i === selected;
        if (sel) g.set(POSTS_X, y, MARKER, ACCENT_FG);
        put(g, POSTS_X + 2, y, labels[i]!, sel ? ACCENT_FG : TEXT_FG);
        if (sel) highlight(g, POSTS_X - 1, y, POST_W, CURSOR_BG);
      }
      scene?.draw(g);
    },
  };
}
