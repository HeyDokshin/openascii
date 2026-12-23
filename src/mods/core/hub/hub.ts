/**
 * `core:hub`: the town where a loaded character lands. A small scene in the game's look (`town.ts`): houses under a
 * night sky, torches on their walls, and the hub's posts — the `vendors` entries, by `order` — standing in front of
 * them as their models, playing `idle`, each named below. The hero (its class's model, with what it wears) stands in
 * the street and walks to the post chosen. Above: the character's name, class and level, the experience into the level
 * with a bar, its gold and materials, unspent skill points and the tonics waiting for the next delve. Below: what the
 * chosen post does.
 *
 * Keys (the frame channel): ←/→ (or ↑/↓) choose a post (wrapping round); `confirm` opens its screen (the vendor's
 * `screen`, given `{ vendor }`: the Stash, the shop of the Smith and the Alchemist, the Campfire's bag, the Mentor,
 * the Portal, or a mod's own); `bag` opens the bag; `back` returns to the main menu. A post whose screen is not
 * registered, or throws as it opens, is not opened: the player is told, the town stays, and a mod's screen that threw
 * is reported (`host:mod_failed`). The hero starts by the Portal.
 *
 * On enter, and again whenever a screen above it closes, it reads the slot's hero (`loadSlotHero`: a character not
 * played yet gets a new hero, a runner-era one is migrated; a hero saved mid-delve ends that delve as closed; items of
 * mods that are not loaded are set aside, those whose mod is back return) and, when that changed what is stored, writes
 * it back and asks for a save. A character whose class is not loaded, or whose hero cannot be read, does not open the
 * hub: the player is told and the slot is left as it is. When a delve has just ended, its summary opens over the town
 * once, and only for the character the town showed (one taken in any other case, even a town that cannot open, is dropped).
 *
 * Text is built when the town opens, after the hero is read again and when the language changes; a frame builds none.
 */

import { MOD_FAILED_EVENT, play, type Id, type ModFailedEvent, type Screen, type ScreenCtx, type SpriteInstance, type SpriteScene } from '@openascii/sdk';
import { reducedMotion, type Core } from '../core';
import { delveContext } from '../delve/context';
import { dressHero, followBody } from '../delve/gear';
import type { ClassDef } from '../game/defs';
import type { HeroSave } from '../game/hero';
import type { MaterialDef } from '../game/items';
import { classTree, unspentPoints } from '../game/progression';
import type { TonicDef, VendorDef } from '../game/vendors';
import { xpForLevel } from '../game/xp';
import { LOOK } from '../look';
import { BAG_SCREEN, PORTAL_SCREEN, SUMMARY_SCREEN } from '../screens/ids';
import { ACCENT_FG, CURSOR_BG, GOOD_FG, LABEL_FG, TEXT_FG, drawFrame, hintRow } from '../screens/frame';
import { ellipsize, put } from '../screens/text';
import { contentText, t, textRevision } from '../strings';
import { loadSlotHero } from './heroSlot';
import { menuStrip, type TouchAction } from '../screens/touchMenu';
import { TOWN_CLIP, TOWN_LAYOUT, TOWN_ROWS, TownBackdrop, layoutPosts, torchSpots, type PostSpot } from './town';

const TITLE_W = 76;
const INFO_X = 3;
const INFO_Y = 2;
/** The experience bar, after the level line. */
const XP_BAR = Object.freeze({ gap: 2, w: 20 });
const FULL = '█'.codePointAt(0)!;
const EMPTY = '░'.codePointAt(0)!;
/** Rows of the posts' names and of the chosen post's line, and that line's width. */
const LABEL_Y = TOWN_ROWS.bottom;
const DESC_Y = 24;
const DESC_W = 74;
/** The hero walks this many columns a second, and stands this many columns left of the post chosen. */
const HERO = Object.freeze({ speed: 24, offset: -1 });
/** Most posts the town shows (the rest are warned about). */
const MAX_POSTS = 12;
/** Instances of the town's scene: posts, torches between them, the hero and its gear. */
const SCENE_SIZE = Object.freeze({ instances: 2 * MAX_POSTS + 8, max: 4 * MAX_POSTS + 16 });
const TORCH = 'core:torch' as Id;
const WALK = 'walk';
const IDLE = 'idle';
const FORCE = Object.freeze({ force: true });
/** Draw layers: torches, posts, the hero in front. */
const LAYER = Object.freeze({ torch: 0, post: 1, hero: 2 });

/** A post of the town: its vendor, where it stands, its name as drawn. */
/** The town's bag, as a touch button beside the menu's. */
const TOUCH_ACTIONS: readonly TouchAction[] = [{ action: 'bag', label: 'touch.bag' }];

interface Post extends PostSpot {
  def: VendorDef;
  label: number[];
}

export function hubScreen(c: Core): Omit<Screen, 'id'> {
  const api = c.api;
  const regs = api.world.registries;
  let name = '';
  let classId = '' as Id;
  let cls: ClassDef | undefined;
  let hero: HeroSave | null = null;
  /** The slot the town last showed (a delve's summary belongs to its character only). */
  let shownSlot: number | null = null;
  let selected = 0;
  /** The language revision the text below was built for. */
  let revision = NaN;
  let title: number[] = [];
  let purse: number[] = [];
  let progress: number[] = [];
  let points: number[] = [];
  let tonics: number[] = [];
  let xpFill = 0;
  let hint: number[] = [];
  let descs: number[][] = [];
  let posts: Post[] = [];
  let scene: SpriteScene | null = null;
  const backdrop = new TownBackdrop();
  let body: SpriteInstance | null = null;
  const gear: SpriteInstance[] = [];
  const rng = api.rng('hub');
  const onEvent = (): void => {};

  /** The text of the hub, built on enter and again only after the language changes. */
  const build = (): void => {
    revision = textRevision(c);
    if (cls === undefined || hero === null) return;
    const className = contentText(c, 'classes', classId, 'name', cls.name);
    title = ellipsize(` ${t(c, 'hub.title', { name, class: className, level: hero.level })} `, TITLE_W);
    const parts = [t(c, 'hub.gold', { gold: hero.gold })];
    for (const [id, n] of Object.entries(hero.materials) as [Id, number][]) {
      const m = regs.get<MaterialDef>('materials', id);
      parts.push(t(c, 'hub.material', { name: m === undefined ? id : contentText(c, 'materials', id, 'name', m.name), n }));
    }
    purse = ellipsize(parts.join('   '), TITLE_W);
    const cfg = delveContext(c).config().progression;
    const need = xpForLevel(hero.level, cfg);
    progress = ellipsize(t(c, 'hub.progress', { level: hero.level, xp: need === Infinity ? t(c, 'hub.xp_max') : `${Math.floor(hero.xp)}/${need}` }), TITLE_W);
    xpFill = need === Infinity ? XP_BAR.w : Math.floor((Math.min(hero.xp, need) / need) * XP_BAR.w);
    const n = unspentPoints(hero, classTree(regs, classId), cfg);
    points = n > 0 ? ellipsize(t(c, 'hub.points', { n }), TITLE_W) : [];
    const ready = hero.tonics.flatMap((id) => {
      const def = regs.get<TonicDef>('tonics', id);
      return def === undefined ? [] : [contentText(c, 'tonics', id, 'name', def.name)];
    });
    tonics = ready.length > 0 ? ellipsize(t(c, 'hub.tonics', { list: ready.join(', ') }), TITLE_W) : [];
    hint = ellipsize(t(c, 'hub.hint'), TITLE_W);
    for (const p of posts) p.label = ellipsize(contentText(c, 'vendors', p.id, 'name', p.def.name), TOWN_LAYOUT.spacing - 1);
    descs = posts.map((p) => ellipsize(contentText(c, 'vendors', p.id, 'desc', p.def.desc), DESC_W));
  };

  /** The posts from the `vendors` registry, laid out, with their models in a new scene. */
  const setUpTown = (): void => {
    const defs = regs.ids('vendors').map((id) => ({ id, def: regs.get<VendorDef>('vendors', id)! }));
    // By order; registration order among equals (the sort is stable).
    defs.sort((a, b) => a.def.order - b.def.order);
    if (defs.length > MAX_POSTS) api.log.warn(`core:hub: ${defs.length} posts; the town shows the first ${MAX_POSTS}`);
    const shown = defs.slice(0, MAX_POSTS);
    const { spots, width } = layoutPosts(
      shown.map((d) => ({ id: d.id, x: d.def.x })),
      api.world.grid.cols,
    );
    posts = spots.map((s, i) => ({ ...s, def: shown[i]!.def, label: [] }));
    scene = api.sprites.scene({ instances: SCENE_SIZE.instances, particles: 1, maxInstances: SCENE_SIZE.max });
    scene.clip = { x0: 1, y0: TOWN_CLIP.top, x1: api.world.grid.cols - 1, y1: TOWN_CLIP.bottom };
    scene.worldMin = 0;
    scene.worldMax = width;
    backdrop.layout(spots, width);
    scene.backdrop = backdrop;
    for (const x of torchSpots(spots)) {
      const m = api.sprites.model(TORCH);
      const inst = scene.add(m, api.sprites.palette(m));
      inst.x = x;
      inst.y = TOWN_ROWS.roof + TOWN_LAYOUT.torchRise + 2;
      inst.layer = LAYER.torch;
    }
    for (const p of posts) {
      const m = api.sprites.model(p.def.sprite);
      const inst = scene.add(m, api.sprites.palette(m, p.def.palette));
      inst.x = p.x;
      inst.y = TOWN_ROWS.posts;
      inst.layer = LAYER.post;
    }
    selected = Math.max(0, posts.findIndex((p) => p.def.screen === PORTAL_SCREEN));
    body = null;
    gear.length = 0;
    classId = '' as Id;
  };

  const spotOf = (i: number): number => (posts[i]?.x ?? TOWN_LAYOUT.first) + HERO.offset;

  /** The hero's model with what it wears (placed by the chosen post when it is new). */
  const dress = (): void => {
    if (scene === null || cls === undefined || hero === null) return;
    if (body === null) {
      const m = api.sprites.model((cls.sprite ?? classId) as Id);
      body = scene.add(m, api.sprites.palette(m));
      body.y = TOWN_ROWS.hero;
      body.layer = LAYER.hero;
      body.x = spotOf(selected);
      scene.follow(body.x);
    }
    dressHero(c, scene, body, hero, gear);
  };

  const leave = (ctx: ScreenCtx, why: string): void => {
    api.log.warn(`core:hub: ${why}`);
    ctx.stack.pop();
  };

  /** Reads the active character's hero (and how the layers move now), writing back (and saving) what changed; leaves when the hub cannot open. */
  const load = (ctx: ScreenCtx): boolean => {
    backdrop.still = reducedMotion(c);
    hero = null;
    const slot = api.account.activeSlot();
    if (slot === null) {
      leave(ctx, 'no active character');
      return false;
    }
    if (slot.classId !== classId && body !== null && scene !== null) {
      // Another character (or class): another model.
      for (const g of gear) scene.remove(g);
      gear.length = 0;
      scene.remove(body);
      body = null;
    }
    ({ name, classId } = slot);
    cls = api.registries.get<ClassDef>('classes', slot.classId);
    if (cls === undefined) {
      api.ui.notice(t(c, 'hub.no_class', { name, id: classId }));
      leave(ctx, `the class "${classId}" of "${name}" is not loaded`);
      return false;
    }
    hero = loadSlotHero(c, slot);
    if (hero === null) {
      api.ui.notice(t(c, 'hub.unreadable', { name }));
      leave(ctx, `the hero of "${name}" cannot be read; it is kept as stored`);
      return false;
    }
    shownSlot = api.account.activeSlotIndex();
    build();
    dress();
    return true;
  };

  /** Opens post `p`'s screen; a screen that is missing or throws as it opens leaves the town as it is. */
  const open = (ctx: ScreenCtx, p: Post): void => {
    try {
      ctx.stack.push(p.def.screen, { vendor: p.id });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      const opened = ctx.stack.top() === p.def.screen;
      api.log.warn(`core:hub: the post ${p.id} (screen ${p.def.screen}) cannot open: ${why}`);
      api.ui.notice(t(c, 'hub.post_closed', { post: contentText(c, 'vendors', p.id, 'name', p.def.name) }));
      if (!opened) return;
      try {
        ctx.stack.pop();
      } catch (e) {
        api.log.warn(`core:hub: closing the failed screen ${p.def.screen} failed too: ${e instanceof Error ? e.message : String(e)}`);
      }
      const mod = p.def.screen.slice(0, p.def.screen.indexOf(':'));
      if (mod !== api.modId) {
        const event: ModFailedEvent = { mod, reason: t(c, 'mods.failure_post', { id: p.def.screen, why }) };
        api.events.emit(MOD_FAILED_EVENT, event);
      }
    }
  };

  /** Moves the hero toward the chosen post by `dt` seconds of walking: walking while it goes, idle once there. */
  const walk = (dt: number): void => {
    if (body === null) return;
    const d = spotOf(selected) - body.x;
    const step = HERO.speed * dt;
    if (Math.abs(d) <= step) {
      body.x += d;
      if (body.anim.action === WALK) play(body.anim, body.model, IDLE, FORCE);
    } else {
      body.x += Math.sign(d) * step;
      body.facing = d < 0 ? -1 : 1;
      play(body.anim, body.model, WALK);
    }
    scene?.follow(body.x);
  };

  return {
    enter(ctx) {
      // A summary left from a delve that ended with no town below belongs to no one here.
      delveContext(c).lastEnd = null;
      setUpTown();
      if (load(ctx)) menuStrip(c, TOUCH_ACTIONS);
    },
    resume(ctx) {
      // Taken at once, whatever follows: a summary is shown once, and only over the character that delved.
      const d = delveContext(c);
      const end = d.lastEnd;
      d.lastEnd = null;
      const theirs = end !== null && shownSlot !== null && api.account.activeSlotIndex() === shownSlot;
      if (!load(ctx)) return;
      menuStrip(c, TOUCH_ACTIONS);
      if (end !== null && theirs) ctx.stack.push(SUMMARY_SCREEN, end);
    },
    update(ctx, dt) {
      const input = ctx.input;
      input.consumeText();
      if (input.pressed('back')) {
        ctx.stack.pop();
        return;
      }
      const n = posts.length;
      if (n > 0) {
        if (input.pressed('left') || input.pressed('up')) selected = (selected + n - 1) % n;
        if (input.pressed('right') || input.pressed('down')) selected = (selected + 1) % n;
      }
      // A tap on a post walks the hero there; a tap on the post it stands at (or anywhere else) opens it, as confirm.
      const tap = input.peekTap();
      if (tap !== null && tap.row > 0 && tap.row < hintRow(api.world.grid.rows)) {
        const at = tap.col + (scene?.camX ?? 0);
        for (let i = 0; i < n; i++) {
          if (i === selected || Math.abs(posts[i]!.x - at) > TOWN_LAYOUT.spacing >> 1) continue;
          selected = i;
          input.consumeTap();
          break;
        }
      }
      walk(dt);
      followBody(gear, body);
      scene?.step(rng, onEvent);
      if (input.pressed('confirm') && posts[selected] !== undefined) open(ctx, posts[selected]!);
      else if (input.pressed('bag')) ctx.stack.push(BAG_SCREEN);
    },
    draw(_ctx, g) {
      if (hero === null) return;
      if (textRevision(c) !== revision) build();
      drawFrame(g, title, hint);
      put(g, INFO_X, INFO_Y, progress, TEXT_FG);
      const bx = INFO_X + progress.length + XP_BAR.gap;
      for (let i = 0; i < XP_BAR.w; i++) g.set(bx + i, INFO_Y, i < xpFill ? FULL : EMPTY, i < xpFill ? LOOK.torch : LOOK.stone);
      put(g, INFO_X, INFO_Y + 1, purse, ACCENT_FG);
      put(g, INFO_X, INFO_Y + 2, points, GOOD_FG);
      put(g, INFO_X, INFO_Y + 2 + (points.length > 0 ? 1 : 0), tonics, LOOK.moss);
      scene?.draw(g);
      const cam = scene?.camX ?? 0;
      const x1 = g.cols - 1;
      for (let i = 0; i < posts.length; i++) {
        const p = posts[i]!;
        const sel = i === selected;
        const start = p.x - cam - (p.label.length >> 1);
        for (let k = 0; k < p.label.length; k++) {
          const x = start + k;
          if (x >= 1 && x < x1) g.set(x, LABEL_Y, p.label[k]!, sel ? ACCENT_FG : LABEL_FG, sel ? CURSOR_BG : undefined);
        }
      }
      const desc = descs[selected];
      if (desc !== undefined) put(g, INFO_X, DESC_Y, desc, TEXT_FG);
    },
  };
}
