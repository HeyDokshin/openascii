/**
 * The delve's heads-up display, drawn over the scene: a top line (dungeon, depth, room of the floor, gold found, game
 * speed), the labels of the doors and stairs ahead, and a bottom panel (life and mana bars, the three skill slots,
 * potion charges, the keys). Over the scene: the name of the room's feature over its prop while the hero has it
 * ahead, the nearest elite's name (`Name «Epithet»`) over it, and the blessings and curses on the hero with the
 * seconds they have left (on the ceiling row). A boss that has entered has its life bar on the row under the ceiling
 * (`BOSS_BAR`): its name, the bar, and a pip per phase (filled for the phases it has reached); for a while after it
 * falls the row says so. That row is clear of the top line, the blessings and the choice boxes (which start a row
 * lower). Text is rebuilt only when what it shows changes; drawing allocates nothing.
 *
 * A skill slot (one row each, right of the bars) shows its key, icon and name: bright when it can be cast, in
 * torchlight while it winds up, dim while it cools down (a bar beside it fills as it comes back), with "no mana"
 * beside it when the hero is short of its cost (or "full life" for a refused heal). A name too long for its room is
 * cut with an ellipsis. The potion's charges sit under the bars; beside them, from `COMPANION.x`, the hero's companion:
 * its name (cut with an ellipsis) and its life bar, or its name dim and "down" while it is out (nothing when the hero
 * has none, or its companion is not loaded). A
 * refused key (cooldown, mana, busy, stunned, empty) blinks its slot; so does a refused potion. The last panel row shows
 * the keys (the speed key's part dim while the hero owns only 1×), or, when the player plays by touch and the app has no room for its strip beside the grid, the strip's
 * buttons (`touchSpans`: a tap there presses one; the delve screen reads it).
 */

import { TICK_HZ, box, type GridBuffer, type Id, type TouchButton } from '@openascii/sdk';
import type { SkillDef } from '../game/defs';
import type { Core } from '../core';
import type { EnemyDef } from '../game/defs';
import type { BossDef } from '../game/bosses';
import type { CompanionDef } from '../game/companion';
import type { EnemyModifierDef } from '../game/elites';
import type { RoomFeatureDef } from '../game/features';
import { ROOM_KINDS, type DungeonDef, type RoomKind } from '../game/defs';
import { SKILL_SLOTS } from '../game/hero';
import { STATS } from '../game/stats';
import { LOOK } from '../look';
import { MARKER } from '../screens/frame';
import { DELVE_SCREEN } from '../screens/ids';
import { clearCells, codes, ellipsize, highlight, put } from '../screens/text';
import { contentText, localized, t, textRevision } from '../strings';
import { keyOf } from '../screens/keys';
import { SCENE_ROWS } from './backdrop';
import { chosenSpeed, delveContext, ownedBy } from './context';
import { SKILLS, type DelveState, type HeroSkills, type SkillSlot } from './components';

/** The bottom panel: a box over rows `top`..`top + h - 1`. */
const PANEL = Object.freeze({ top: SCENE_ROWS.bottom, h: 6 });
const BAR = Object.freeze({ x: 8, w: 24, numbersX: 34 });
/** The skill slots, one row each: key, icon and name (`SLOT.label` columns), then the cooldown bar or "no mana". */
const SKILLS_X = 44;
const SLOT = Object.freeze({ label: 23, bar: 10 });
/** Columns of a slot's key ("1 ") and of its icon's room (up to two glyphs and a space). */
const KEY_W = 2;
/** Drawn in the cell after a key (its slot's or the potion's) when that slot or the potion uses itself. */
const AUTO_MARK = '•'.codePointAt(0)!;
const SPACE = 0x20;
const ICON_ROOM = 3;
const ELLIPSIS = '…';
const POTION_X = 2;
/** The companion on the potion's row: its name in at most `name` cells from column `x`, then its life bar (`bar` cells) after a `gap`. */
const COMPANION = Object.freeze({ x: 18, name: 14, gap: 1, bar: 8 });
/** A refused key blinks its slot for this many ticks, switching every `BLINK.every`. */
const BLINK = Object.freeze({ ticks: 24, every: 6 });
const REFUSED_BG = 0x4a1612;
const CASTING_BG = 0x3a2a18;
const TOP_W = 78;
/** What stands between the parts of the keys hint. */
const HINT_GAP = '   ';
/** Door labels stand this many rows above the floor line (above the door's top); every other door's one row higher, so neighbours' labels never overlap. */
const LABEL_RISE = 6;
const LABEL_W = 20;
/** Columns kept between two door labels of one row (the chosen one's marker and a blank on each side of it). */
const LABEL_GAP = 3;
/** The leftmost column of a door label: its marker stands two cells before it. */
const LABEL_MIN_X = 2;
/** The row of door `i`'s label (and of a feature's name or the stairs'); every other door's stands one row higher. */
export const doorLabelRow = (i: number): number => SCENE_ROWS.floor - LABEL_RISE - (i & 1);
const FULL = '█'.codePointAt(0)!;
const EMPTY = '░'.codePointAt(0)!;
const CURSOR_BG = 0x2a2420;
const NO_DOORS: readonly never[] = Object.freeze([]);
/**
 * An elite's name stands this many rows above its feet: over its aura and the head of the tallest enemy, and above
 * the torches (the rows above `LABEL_RISE`) and the door labels, so it never covers either.
 */
const ELITE_RISE = 9;
/**
 * Most cells of a feature's or an elite's name over the scene: room for the longest base name with two of the longest
 * epithets (`Rimebound Skeleton «Plaguebearer» «Bloodleech»`) in an 80-column line.
 */
const NAME_W = 48;
/**
 * The boss's life bar on the row under the ceiling (the choice boxes start a row lower): its name in at most `name`
 * cells, `gap`, the bar of `bar` cells, a space and a pip per phase; after it falls, `bannerTicks` of its fall.
 */
const BOSS_BAR = Object.freeze({ row: SCENE_ROWS.top + 1, name: 26, gap: 2, bar: 36, bannerTicks: 3 * TICK_HZ });
const PIP_ON = '◆'.codePointAt(0)!;
const PIP_OFF = '◇'.codePointAt(0)!;
/** Blessings on the ceiling row: from this column, this far apart, each at most `w` cells. */
const BLESSINGS = Object.freeze({ x: 1, gap: 2, w: 24 });

/** The panel's hint row: the keys, or the touch buttons when the app has no room for its strip beside the grid. */
export const TOUCH_ROW = PANEL.top + PANEL.h - 2;
/** The touch buttons share the hint row from column `x`, `w` cells, evenly; each is drawn on `bg` with a cell of gap after it. */
const TOUCH = Object.freeze({ x: 1, w: 78, gap: 1, bg: 0x2a2420 });

/** Where touch button `i` of `n` stands on the hint row: its first column and its width (a tap there presses it). */
export function touchSpans(n: number): { starts: number[]; widths: number[] } {
  const w = Math.floor(TOUCH.w / Math.max(1, n));
  const x0 = TOUCH.x + ((TOUCH.w - w * n) >> 1);
  return { starts: Array.from({ length: n }, (_, i) => x0 + i * w), widths: Array.from({ length: n }, () => w) };
}

/** Cells a slot's name has after its key and its icon (`icon`: the skill's glyphs); one is kept free before the bar. */
export const slotNameRoom = (icon: string): number => SLOT.label - 1 - KEY_W - Math.min(ICON_ROOM, [...icon].length + 1);

/**
 * Writes a label over the scene at column `x` (kept within the screen, a cell from its edge) on row `y`, on a cleared
 * strip with a blank cell on each side so that it never runs into a prop beside it (a torch, a door); returns the column used.
 */
function caption(g: GridBuffer, x: number, y: number, cps: readonly number[], fg: number): number {
  const at = Math.max(1, Math.min(x, g.cols - cps.length - 1));
  clearCells(g, at - 1, y, cps.length + 2);
  put(g, at, y, cps, fg);
  return at;
}

/** `name` as code points in at most `room` cells; one that does not fit is cut with a visible ellipsis. */
function fitName(name: string, room: number): number[] {
  const all = [...name];
  if (all.length <= room) return codes(name, room);
  return codes(`${all.slice(0, Math.max(0, room - 1)).join('')}${ELLIPSIS}`, room);
}

interface Numbers {
  revision: number;
  dungeon: string;
  depth: number;
  step: number;
  steps: number;
  gold: number;
  speed: number;
  life: number;
  maxLife: number;
  mana: number;
  maxMana: number;
  charges: number;
}

/** The text of a slot, made for the skill entry it shows. */
interface SlotLabel {
  def: SkillDef | null;
  id: Id | null;
  revision: number;
  key: number[];
  icon: number[];
  name: number[];
  color: number;
}

export interface Hud {
  draw(g: GridBuffer, s: DelveState): void;
  /** The touch buttons drawn over the hint row while touch is active and the app's strip has no room beside the grid. */
  setTouchButtons(buttons: readonly TouchButton[]): void;
}

export function createHud(c: Core): Hud {
  const api = c.api;
  const ctx = delveContext(c);
  /** The speed key's part of the keys hint and the cells before it, to draw it dim on its own. */
  const speedPart = (): { at: number; cps: number[] } => {
    const hint = t(c, 'delve.hint');
    const start = `${keyOf(c, 'speed')} `;
    const part = hint.split(HINT_GAP).find((p) => p.startsWith(start)) ?? '';
    const at = [...hint.slice(0, hint.indexOf(part))].length;
    return { at, cps: codes(part, Math.max(0, TOP_W - at)) };
  };
  const fixed = localized(c, () => ({
    speedHint: speedPart(),
    life: codes(t(c, 'delve.life'), BAR.x - 2),
    mana: codes(t(c, 'delve.mana'), BAR.x - 2),
    hint: codes(t(c, 'delve.hint'), TOP_W),
    skills: Array.from({ length: SKILL_SLOTS }, (_, i) => codes(t(c, 'delve.skill_empty', { n: i + 1 }), SLOT.label)),
    // Each slot's key as bound now (`skill1`…): a longer name than fits is cut.
    keys: Array.from({ length: SKILL_SLOTS }, (_, i) => codes(`${keyOf(c, `skill${i + 1}`)} `, KEY_W)),
    noMana: codes(t(c, 'delve.no_mana'), SLOT.bar),
    fullLife: codes(t(c, 'delve.full_life'), SLOT.bar),
    down: codes(t(c, 'companion.down'), COMPANION.bar),
    doors: Object.fromEntries(ROOM_KINDS.map((k) => [k, codes(t(c, `door.${k}`), LABEL_W - 2)])) as Record<RoomKind, number[]>,
  }));
  const last: Numbers = { revision: NaN, dungeon: '', depth: NaN, step: NaN, steps: NaN, gold: NaN, speed: NaN, life: NaN, maxLife: NaN, mana: NaN, maxMana: NaN, charges: NaN };
  const skillStore = api.world.entities.component<HeroSkills>(SKILLS);
  const labels: SlotLabel[] = Array.from({ length: SKILL_SLOTS }, () => ({ def: null, id: null, revision: NaN, key: [], icon: [], name: [], color: LOOK.magic }));
  let left: number[] = [];
  let right: number[] = [];
  /** The touch buttons' labels, centred in their spans (`touchSpans`). */
  let touchLabels: number[][] = [];
  let touchAt: number[] = [];
  let touchStart: number[] = [];
  let touchW: number[] = [];
  let lifeText: number[] = [];
  let manaText: number[] = [];
  let potion: number[] = [];
  /** The cell of the potion's text after its key (where its auto mark goes), or -1 when that cell is not blank. */
  let potionMark = -1;
  /** The cells the potion's text has: fewer when the companion's line shares its row. */
  let potionRoom = 0;
  /** The companion's name, made for `companionFor` in language `companionRevision`. */
  let companionName: number[] = [];
  let companionFor = '';
  let companionRevision = NaN;
  /** "1 Fight", … per door of the room shown, rebuilt when the room changes. */
  let doorLabels: number[][] = [];
  /** Per door label, the column it is drawn from this frame. */
  const labelXs: number[] = [];
  let labelsFor = -1;
  let labelsRevision = NaN;
  /** The feature's name over its prop, made for `featureFor` in language `featureRevision`. */
  let featureName: number[] = [];
  let featureFor = '';
  let featureRevision = NaN;
  /** The nearest elite's name, made for entity `eliteFor`. */
  let eliteName: number[] = [];
  let eliteFor = 0;
  let eliteRevision = NaN;
  /** The boss's name (for the bar) and the line of its fall, made for `bossFor` in language `bossRevision`. */
  let bossName: number[] = [];
  let bossBanner: number[] = [];
  let bossFor = '';
  let bossRevision = NaN;
  const bossTexts = (id: Id): void => {
    const rev = textRevision(c);
    if (bossFor === id && bossRevision === rev) return;
    bossFor = id;
    bossRevision = rev;
    const def = api.registries.get<BossDef>('bosses', id);
    const name = def === undefined ? id : contentText(c, 'bosses', id, 'name', def.name);
    bossName = fitName(name, BOSS_BAR.name);
    bossBanner = ellipsize(t(c, 'boss.slain', { name }), TOP_W);
  };

  /**
   * Where each door's label stands: centred on its door, inside the screen and clear of the other labels of its row
   * (every second door's), however close together or far outside the screen the doors are. Returns how many there are.
   */
  const placeLabels = (cols: number, cam: number): number => {
    const n = Math.min(doorLabels.length, ctx.doorXs.length);
    // From the right: each inside the screen and before the next of its row.
    for (let i = n - 1; i >= 0; i--) {
      const w = doorLabels[i]!.length;
      const x = Math.min(Math.round(ctx.doorXs[i]!) - cam - (w >> 1), cols - w - 1);
      labelXs[i] = i + 2 < n ? Math.min(x, labelXs[i + 2]! - w - LABEL_GAP) : x;
    }
    // From the left: none pushed off the screen or onto the one before.
    for (let i = 0; i < n; i++) labelXs[i] = Math.max(labelXs[i]!, i >= 2 ? labelXs[i - 2]! + doorLabels[i - 2]!.length + LABEL_GAP : LABEL_MIN_X);
    return n;
  };

  /** The boss whose fall is told now, or ''. */
  const fallenBoss = (): Id | '' => (ctx.bossFell.won && api.world.tickCount - ctx.bossFell.at < BOSS_BAR.bannerTicks ? ctx.bossFell.def : '');
  // The rows written over the scene below: the backdrop's near layer leaves them alone while something is on them.
  ctx.backdrop.hudRow = (row) => {
    if (row === SCENE_ROWS.top) {
      for (let i = 0; i < ctx.blessings.length; i++) if (ctx.blessings[i]!.active) return true;
      return false;
    }
    if (row !== BOSS_BAR.row) return false;
    const ids = ctx.bossQuery.ids;
    for (let k = 0; k < ids.length; k++) if (ctx.bosses.get(ids[k]!)!.awake) return true;
    return fallenBoss() !== '';
  };

  /** The life bar of the boss that has entered (if any), or the line of the one that just fell. */
  const drawBoss = (g: GridBuffer): void => {
    const ids = ctx.bossQuery.ids;
    for (let k = 0; k < ids.length; k++) {
      const e = ids[k]!;
      const b = ctx.bosses.get(e)!;
      const f = ctx.fighters.get(e);
      if (!b.awake || f === undefined) continue;
      bossTexts(b.def);
      const def = api.registries.get<BossDef>('bosses', b.def);
      const phases = def?.phases.length ?? 1;
      const w = bossName.length + BOSS_BAR.gap + BOSS_BAR.bar + 1 + phases;
      const x = (g.cols - w) >> 1;
      const y = BOSS_BAR.row;
      clearCells(g, x - 1, y, w + 2);
      put(g, x, y, bossName, def?.color ?? LOOK.bone);
      const bx = x + bossName.length + BOSS_BAR.gap;
      const full = Math.ceil(Math.max(0, Math.min(1, f.life / Math.max(1, f.maxLife))) * BOSS_BAR.bar);
      for (let i = 0; i < BOSS_BAR.bar; i++) g.set(bx + i, y, i < full ? FULL : EMPTY, i < full ? LOOK.blood : LOOK.stone);
      for (let i = 0; i < phases; i++) g.set(bx + BOSS_BAR.bar + 1 + i, y, i <= b.phase ? PIP_ON : PIP_OFF, i <= b.phase ? LOOK.torch : LOOK.stone);
      return;
    }
    const fell = fallenBoss();
    if (fell === '') return;
    bossTexts(fell);
    caption(g, (g.cols - bossBanner.length) >> 1, BOSS_BAR.row, bossBanner, LOOK.torch);
  };
  /** Each blessing slot's text, made for its feature, seconds left and language. */
  const blessingTexts = ctx.blessings.map(() => ({ feature: '', secs: NaN, revision: NaN, text: [] as number[] }));

  const featureLabel = (id: Id): number[] => {
    const rev = textRevision(c);
    if (featureFor === id && featureRevision === rev) return featureName;
    featureFor = id;
    featureRevision = rev;
    const def = api.registries.get<RoomFeatureDef>('room_features', id);
    featureName = ellipsize(def === undefined ? '' : contentText(c, 'room_features', id, 'name', def.name), NAME_W);
    return featureName;
  };

  const eliteLabel = (e: number): number[] => {
    const rev = textRevision(c);
    if (eliteFor === e && eliteRevision === rev) return eliteName;
    eliteFor = e;
    eliteRevision = rev;
    const el = ctx.elites.get(e);
    const def = ctx.fighters.get(e)?.def;
    const enemy = def === undefined ? undefined : api.registries.get<EnemyDef>('enemies', def);
    if (el === undefined || def === undefined || enemy === undefined) return (eliteName = []);
    const epithets: string[] = [];
    for (let i = 0; i < el.count; i++) {
      const m = api.registries.get<EnemyModifierDef>('enemy_modifiers', el.mods[i]!);
      if (m !== undefined) epithets.push(t(c, 'elite.epithet', { affix: contentText(c, 'enemy_modifiers', el.mods[i]!, 'nameAffix', m.nameAffix) }));
    }
    eliteName = ellipsize(t(c, 'elite.name', { name: contentText(c, 'enemies', def, 'name', enemy.name), epithets: epithets.join(' ') }), NAME_W);
    return eliteName;
  };

  /** Blessing slot `i`'s text, made again only when its feature, its whole seconds left or the language changed. */
  const blessingText = (i: number): number[] => {
    const b = ctx.blessings[i]!;
    const cache = blessingTexts[i]!;
    const secs = b.ticks < 0 ? -1 : Math.ceil(b.ticks / TICK_HZ);
    const rev = textRevision(c);
    if (cache.feature === b.feature && cache.secs === secs && cache.revision === rev) return cache.text;
    cache.feature = b.feature;
    cache.secs = secs;
    cache.revision = rev;
    const def = api.registries.get<RoomFeatureDef>('room_features', b.feature);
    const name = def === undefined ? b.feature : contentText(c, 'room_features', b.feature, 'name', def.name);
    cache.text = ellipsize(secs < 0 ? name : t(c, 'delve.blessing', { name, s: secs }), BLESSINGS.w);
    return cache.text;
  };

  /** The top line's texts: made again only when the dungeon, depth, room, gold, speed or the language changed. */
  const rebuildTop = (s: DelveState, speed: number): void => {
    last.revision = textRevision(c);
    last.dungeon = s.dungeon;
    last.depth = s.depth;
    last.step = s.step;
    last.steps = s.steps;
    last.gold = s.found.gold;
    last.speed = speed;
    const def = api.registries.get<DungeonDef>('dungeons', s.dungeon as Id);
    const name = def === undefined ? s.dungeon : contentText(c, 'dungeons', s.dungeon, 'name', def.name);
    left = codes(` ${t(c, 'delve.where', { dungeon: name, depth: s.depth, step: s.step, steps: s.steps })}`, TOP_W);
    right = codes(`${t(c, 'delve.found', { gold: s.found.gold })}   ${t(c, 'delve.speed', { n: speed })} `, TOP_W);
  };

  /** Each bar's number, and the potion's text, made again only when their own numbers (or the language) changed. */
  const rebuildLife = (life: number, maxLife: number): void => {
    last.life = life;
    last.maxLife = maxLife;
    lifeText = codes(`${Math.ceil(life)}/${Math.round(maxLife)}`, SKILLS_X - BAR.numbersX - 1);
  };
  const rebuildMana = (mana: number, maxMana: number): void => {
    last.mana = mana;
    last.maxMana = maxMana;
    manaText = codes(`${mana}/${maxMana}`, SKILLS_X - BAR.numbersX - 1);
  };
  const rebuildPotion = (charges: number, room: number): void => {
    last.charges = charges;
    potionRoom = room;
    const text = t(c, 'delve.potion', { n: charges });
    potion = ellipsize(text, room);
    const key = keyOf(c, 'potion');
    const at = text.indexOf(key);
    potionMark = at < 0 ? -1 : [...text.slice(0, at)].length + [...key].length;
    if (potion[potionMark] !== SPACE) potionMark = -1;
  };

  /** Slot `i`'s label, made again only when its skill entry or the language changed. */
  const labelOf = (i: number, slot: SkillSlot): SlotLabel => {
    const l = labels[i]!;
    const rev = textRevision(c);
    if (l.def === slot.def && l.id === slot.id && l.revision === rev) return l;
    l.def = slot.def;
    l.id = slot.id;
    l.revision = rev;
    const def = slot.def;
    if (def === null || slot.id === null) return l;
    l.key = fixed().keys[i]!;
    l.icon = codes(`${def.icon} `, ICON_ROOM);
    l.name = fitName(contentText(c, 'skills', slot.id, 'name', def.name), SLOT.label - 1 - l.key.length - l.icon.length);
    l.color = def.color ?? LOOK.magic;
    return l;
  };

  const blinking = (at: number): boolean => {
    const age = api.world.tickCount - at;
    return age >= 0 && age < BLINK.ticks && Math.floor(age / BLINK.every) % 2 === 0;
  };

  /** Slot `i` at column x of `row`: its label, then its cooldown bar or "no mana". */
  const drawSlot = (g: GridBuffer, x: number, row: number, i: number, k: HeroSkills): void => {
    const f = fixed();
    const slot = k.slots[i]!;
    if (slot.def === null) {
      put(g, x, row, f.skills[i]!, LOOK.stone);
      if (blinking(slot.refusedAt)) highlight(g, x, row, SLOT.label, REFUSED_BG);
      return;
    }
    const l = labelOf(i, slot);
    const casting = k.casting === i;
    const cooling = slot.cooldown > 0;
    const short = k.mana < slot.def.cost;
    const ready = !cooling && !short;
    put(g, x, row, l.key, casting ? LOOK.torch : ready ? LOOK.bone : LOOK.stone);
    if (ctx.heroSave?.conveniences.autoUse === true && ctx.heroSave.auto.skills[i] === true && l.key[KEY_W - 1] === SPACE) g.set(x + KEY_W - 1, row, AUTO_MARK, LOOK.torch);
    put(g, x + l.key.length, row, l.icon, ready || casting ? l.color : LOOK.stone);
    put(g, x + l.key.length + l.icon.length, row, l.name, casting ? LOOK.torch : ready ? LOOK.bone : LOOK.stone);
    if (casting) highlight(g, x, row, SLOT.label, CASTING_BG);
    else if (blinking(slot.refusedAt)) highlight(g, x, row, SLOT.label, REFUSED_BG);
    const bx = x + SLOT.label + 1;
    if (cooling) {
      const back = slot.cooldownTotal > 0 ? Math.round(SLOT.bar * (1 - slot.cooldown / slot.cooldownTotal)) : SLOT.bar;
      for (let i2 = 0; i2 < SLOT.bar; i2++) g.set(bx + i2, row, i2 < back ? FULL : EMPTY, i2 < back ? LOOK.ash : LOOK.stone);
    } else if (short) put(g, bx, row, f.noMana, LOOK.blood);
    else if (slot.refusal === 'full' && blinking(slot.refusedAt)) put(g, bx, row, f.fullLife, LOOK.ash);
  };

  const bar = (g: GridBuffer, y: number, share: number, fg: number): void => {
    const full = Math.round(Math.max(0, Math.min(1, share)) * BAR.w);
    for (let i = 0; i < BAR.w; i++) g.set(BAR.x + i, y, i < full ? FULL : EMPTY, i < full ? fg : LOOK.stone);
  };

  return {
    setTouchButtons(buttons) {
      const spans = touchSpans(buttons.length);
      touchStart = spans.starts;
      touchW = spans.widths;
      touchLabels = buttons.map((b, i) => ellipsize(b.label, spans.widths[i]! - TOUCH.gap));
      touchAt = buttons.map((_b, i) => spans.starts[i]! + ((spans.widths[i]! - TOUCH.gap - touchLabels[i]!.length) >> 1));
    },
    draw(g, s) {
      const f = fixed();
      const stats = api.world.entities.alive(ctx.hero) ? api.world.stats(ctx.hero) : null;
      const hf = ctx.fighters.get(ctx.hero);
      const maxLife = hf?.maxLife ?? 0;
      const life = Math.max(0, hf?.life ?? 0);
      const k = ctx.hero !== 0 ? skillStore.get(ctx.hero) : undefined;
      const maxMana = Math.round(stats?.get(STATS.mana) ?? 0);
      const mana = Math.floor(k?.mana ?? 0);
      const charges = k?.potions ?? 0;
      const speed = chosenSpeed(ctx);
      const revised = last.revision !== textRevision(c);
      if (
        revised ||
        last.dungeon !== s.dungeon ||
        last.depth !== s.depth ||
        last.step !== s.step ||
        last.steps !== s.steps ||
        last.gold !== s.found.gold ||
        last.speed !== speed
      )
        rebuildTop(s, speed);
      if (revised || last.life !== life || last.maxLife !== maxLife) rebuildLife(life, maxLife);
      if (revised || last.mana !== mana || last.maxMana !== maxMana) rebuildMana(mana, maxMana);
      const sworn = ctx.heroSave?.companion.id ?? null;
      const mate = sworn === null ? undefined : api.registries.get<CompanionDef>('companions', sworn);
      const room = mate === undefined ? BAR.numbersX - POTION_X : COMPANION.x - POTION_X - 1;
      if (revised || last.charges !== charges || potionRoom !== room) rebuildPotion(charges, room);
      if (mate !== undefined && (companionFor !== sworn || companionRevision !== textRevision(c))) {
        companionFor = sworn!;
        companionRevision = textRevision(c);
        companionName = fitName(contentText(c, 'companions', sworn!, 'name', mate.name), COMPANION.name);
      }

      // Top line.
      put(g, 0, 0, left, LOOK.bone);
      put(g, g.cols - right.length, 0, right, LOOK.torch);

      // Labels over the doors (or the stairs) of the room ahead.
      const doors = s.floor.rooms[s.room]?.doors ?? NO_DOORS;
      if (labelsFor !== s.room + s.step * 1000 || labelsRevision !== textRevision(c)) {
        labelsFor = s.room + s.step * 1000;
        labelsRevision = textRevision(c);
        doorLabels = doors.length > 1 ? doors.map((d, i) => [...codes(`${i + 1} `, 2), ...f.doors[d.label]]) : [];
      }
      const y = doorLabelRow(0);
      const cam = ctx.scene.camX;
      const placed = placeLabels(g.cols, cam);
      for (let i = 0; i < placed; i++) {
        // Once a door is taken, only its label stays.
        if (s.next >= 0 && ctx.doorXs[i] !== s.doorX) continue;
        const label = doorLabels[i]!;
        const ly = doorLabelRow(i);
        const chosen = ctx.choiceOpen && s.phase === 'fork' && ctx.choiceCursor === i;
        const at = caption(g, labelXs[i]!, ly, label, chosen ? LOOK.torch : LOOK.bone);
        if (chosen) {
          g.set(at - 2, ly, MARKER, LOOK.torch);
          highlight(g, at - 2, ly, label.length + 3, CURSOR_BG);
        }
      }
      if (doors.length === 0) {
        const label = f.doors.stairs;
        caption(g, Math.round(s.roomEnd) - cam - (label.length >> 1), y, label, LOOK.bone);
      }
      // The room's feature, while the hero has it ahead.
      if (s.feature !== '' && s.featureStep === 'ahead') {
        const label = featureLabel(s.feature);
        caption(g, Math.round(s.featureX) - cam - (label.length >> 1), y, label, LOOK.bone);
      }
      // The nearest elite's name.
      const order = ctx.arena.order;
      for (let i = 0; i < order.length; i++) {
        const e = order[i]!;
        if (ctx.elites.get(e) === undefined) continue;
        const sprite = ctx.units.get(e)?.sprite;
        if (sprite === null || sprite === undefined) break;
        // One that has not come into view yet (or has left it) is not named at the edge of the screen.
        const centre = Math.round(sprite.x) - cam;
        if (centre < 0 || centre >= g.cols) continue;
        const label = eliteLabel(e);
        caption(g, centre - (label.length >> 1), sprite.y - ELITE_RISE, label, LOOK.torch);
        break;
      }
      drawBoss(g);
      // Blessings and curses on the hero.
      let bx = BLESSINGS.x;
      for (let i = 0; i < ctx.blessings.length; i++) {
        const b = ctx.blessings[i]!;
        if (!b.active) continue;
        const text = blessingText(i);
        if (bx + text.length > g.cols) break;
        put(g, bx, SCENE_ROWS.top, text, b.curse ? LOOK.blood : LOOK.torch);
        bx += text.length + BLESSINGS.gap;
      }

      // Bottom panel.
      box(g, 0, PANEL.top, g.cols, PANEL.h, undefined, LOOK.rust);
      const row = PANEL.top + 1;
      put(g, 2, row, f.life, LOOK.ash);
      bar(g, row, maxLife > 0 ? life / maxLife : 0, LOOK.blood);
      put(g, BAR.numbersX, row, lifeText, LOOK.bone);
      put(g, 2, row + 1, f.mana, LOOK.ash);
      bar(g, row + 1, maxMana > 0 ? (k?.mana ?? 0) / maxMana : 0, LOOK.magic);
      put(g, BAR.numbersX, row + 1, manaText, LOOK.bone);
      if (k !== undefined) for (let i = 0; i < k.slots.length && i < SKILL_SLOTS; i++) drawSlot(g, SKILLS_X, row + i, i, k);
      else for (let i = 0; i < f.skills.length; i++) put(g, SKILLS_X, row + i, f.skills[i]!, LOOK.stone);
      const potionRow = row + 2;
      put(g, POTION_X, potionRow, potion, charges > 0 && (k?.potionCooldown ?? 0) === 0 ? LOOK.moss : LOOK.stone);
      if (potionMark >= 0 && ctx.heroSave?.conveniences.autoUse === true && ctx.heroSave.auto.potion) g.set(POTION_X + potionMark, potionRow, AUTO_MARK, LOOK.torch);
      if (k !== undefined && blinking(k.potionRefusedAt)) highlight(g, POTION_X, potionRow, potion.length, REFUSED_BG);
      if (mate !== undefined) {
        const cf = ctx.companion === 0 ? undefined : ctx.fighters.get(ctx.companion);
        const bx = COMPANION.x + COMPANION.name + COMPANION.gap;
        put(g, COMPANION.x, potionRow, companionName, cf === undefined ? LOOK.stone : LOOK.bone);
        if (cf === undefined) put(g, bx, potionRow, f.down, LOOK.stone);
        else {
          const full = Math.round(Math.min(1, Math.max(0, cf.life / Math.max(1, cf.maxLife))) * COMPANION.bar);
          for (let i = 0; i < COMPANION.bar; i++) g.set(bx + i, potionRow, i < full ? FULL : EMPTY, i < full ? LOOK.moss : LOOK.stone);
        }
      }
      // Only while the delve is on top (it reads their taps): under a choice or the pause screen the keys show.
      const touch = api.ui.touch();
      if (!touch.active || touch.stripPlaced || touchLabels.length === 0 || api.ui.top() !== DELVE_SCREEN) {
        put(g, 2, TOUCH_ROW, f.hint, LOOK.ash);
        const owned = ownedBy(ctx);
        if (!owned.speed2 && !owned.speed3) put(g, 2 + f.speedHint.at, TOUCH_ROW, f.speedHint.cps, LOOK.stone);
      } else
        for (let i = 0; i < touchLabels.length; i++) {
          put(g, touchAt[i]!, TOUCH_ROW, touchLabels[i]!, LOOK.bone);
          highlight(g, touchStart[i]!, TOUCH_ROW, touchW[i]! - TOUCH.gap, TOUCH.bg);
        }
    },
  };
}
