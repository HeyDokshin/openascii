/**
 * The delve's heads-up display, drawn over the scene: a top line (dungeon, depth, room of the floor, gold found, game
 * speed), the labels of the doors and stairs ahead, and a bottom panel (life and mana bars, the three skill slots,
 * potion charges, the keys). Text is rebuilt only when what it shows changes; drawing allocates nothing.
 */

import { box, type GridBuffer, type Id } from '@openascii/sdk';
import type { Core } from '../core';
import { ROOM_KINDS, type DungeonDef, type RoomKind } from '../game/defs';
import { SKILL_SLOTS } from '../game/hero';
import { STATS } from '../game/stats';
import { LOOK } from '../look';
import { MARKER } from '../screens/frame';
import { codes, highlight, put } from '../screens/text';
import { contentText, localized, t } from '../strings';
import { SCENE_ROWS } from './backdrop';
import { chosenSpeed, delveContext } from './context';
import type { DelveState } from './components';

/** The bottom panel: a box over rows `top`..`top + h - 1`. */
const PANEL = Object.freeze({ top: SCENE_ROWS.bottom, h: 6 });
const BAR = Object.freeze({ x: 8, w: 24, numbersX: 34 });
const SKILLS_X = 46;
const SKILL_W = 8;
const TOP_W = 78;
/** Door labels stand this many rows above the floor line (above the door's top); every other door's one row higher, so neighbours' labels never overlap. */
const LABEL_RISE = 6;
const LABEL_W = 20;
const FULL = '█'.codePointAt(0)!;
const EMPTY = '░'.codePointAt(0)!;
const CURSOR_BG = 0x2a2420;
const NO_DOORS: readonly never[] = Object.freeze([]);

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
  charges: number;
}

export interface Hud {
  draw(g: GridBuffer, s: DelveState): void;
}

export function createHud(c: Core): Hud {
  const api = c.api;
  const ctx = delveContext(c);
  const fixed = localized(c, () => ({
    life: codes(t(c, 'delve.life'), BAR.x - 2),
    mana: codes(t(c, 'delve.mana'), BAR.x - 2),
    hint: codes(t(c, 'delve.hint'), TOP_W),
    skills: Array.from({ length: SKILL_SLOTS }, (_, i) => codes(t(c, 'delve.skill_empty', { n: i + 1 }), SKILL_W - 1)),
    doors: Object.fromEntries(ROOM_KINDS.map((k) => [k, codes(t(c, `door.${k}`), LABEL_W - 2)])) as Record<RoomKind, number[]>,
  }));
  const last: Numbers = { revision: NaN, dungeon: '', depth: NaN, step: NaN, steps: NaN, gold: NaN, speed: NaN, life: NaN, maxLife: NaN, mana: NaN, charges: NaN };
  let left: number[] = [];
  let right: number[] = [];
  let lifeText: number[] = [];
  let manaText: number[] = [];
  let potion: number[] = [];
  /** "1 Fight", … per door of the room shown, rebuilt when the room changes. */
  let doorLabels: number[][] = [];
  let labelsFor = -1;
  let labelsRevision = NaN;

  const rebuild = (s: DelveState, speed: number, life: number, maxLife: number, mana: number, charges: number): void => {
    last.revision = api.lang.revision();
    last.dungeon = s.dungeon;
    last.depth = s.depth;
    last.step = s.step;
    last.steps = s.steps;
    last.gold = s.found.gold;
    last.speed = speed;
    last.life = life;
    last.maxLife = maxLife;
    last.mana = mana;
    last.charges = charges;
    const def = api.registries.get<DungeonDef>('dungeons', s.dungeon as Id);
    const name = def === undefined ? s.dungeon : contentText(c, 'dungeons', s.dungeon, 'name', def.name);
    left = codes(` ${t(c, 'delve.where', { dungeon: name, depth: s.depth, step: s.step, steps: s.steps })}`, TOP_W);
    right = codes(`${t(c, 'delve.found', { gold: s.found.gold })}   ${t(c, 'delve.speed', { n: speed })} `, TOP_W);
    lifeText = codes(`${Math.ceil(life)}/${Math.round(maxLife)}`, SKILLS_X - BAR.numbersX - 1);
    manaText = codes(`${Math.round(mana)}/${Math.round(mana)}`, SKILLS_X - BAR.numbersX - 1);
    potion = codes(t(c, 'delve.potion', { n: charges }), TOP_W - SKILLS_X);
  };

  const bar = (g: GridBuffer, y: number, share: number, fg: number): void => {
    const full = Math.round(Math.max(0, Math.min(1, share)) * BAR.w);
    for (let i = 0; i < BAR.w; i++) g.set(BAR.x + i, y, i < full ? FULL : EMPTY, i < full ? fg : LOOK.stone);
  };

  return {
    draw(g, s) {
      const f = fixed();
      const stats = ctx.hero !== 0 ? api.world.stats(ctx.hero) : null;
      const hf = ctx.fighters.get(ctx.hero);
      const maxLife = hf?.maxLife ?? 0;
      const life = Math.max(0, hf?.life ?? 0);
      const mana = stats?.get(STATS.mana) ?? 0;
      const charges = ctx.heroSave?.potion.charges ?? 0;
      const speed = chosenSpeed(ctx);
      if (
        last.revision !== api.lang.revision() ||
        last.dungeon !== s.dungeon ||
        last.depth !== s.depth ||
        last.step !== s.step ||
        last.steps !== s.steps ||
        last.gold !== s.found.gold ||
        last.speed !== speed ||
        last.life !== life ||
        last.maxLife !== maxLife ||
        last.mana !== mana ||
        last.charges !== charges
      )
        rebuild(s, speed, life, maxLife, mana, charges);

      // Top line.
      put(g, 0, 0, left, LOOK.bone);
      put(g, g.cols - right.length, 0, right, LOOK.torch);

      // Labels over the doors (or the stairs) of the room ahead.
      const doors = s.floor.rooms[s.room]?.doors ?? NO_DOORS;
      if (labelsFor !== s.room + s.step * 1000 || labelsRevision !== api.lang.revision()) {
        labelsFor = s.room + s.step * 1000;
        labelsRevision = api.lang.revision();
        doorLabels = doors.length > 1 ? doors.map((d, i) => [...codes(`${i + 1} `, 2), ...f.doors[d.label]]) : [];
      }
      const y = SCENE_ROWS.floor - LABEL_RISE;
      const cam = ctx.scene.camX;
      for (let i = 0; i < doorLabels.length && i < ctx.doorXs.length; i++) {
        // Once a door is taken, only its label stays.
        if (s.next >= 0 && ctx.doorXs[i] !== s.doorX) continue;
        const label = doorLabels[i]!;
        const ly = y - (i & 1);
        const x = Math.round(ctx.doorXs[i]!) - cam - (label.length >> 1);
        const chosen = ctx.choiceOpen && s.phase === 'fork' && ctx.choiceCursor === i;
        if (chosen) g.set(x - 2, ly, MARKER, LOOK.torch);
        put(g, x, ly, label, chosen ? LOOK.torch : LOOK.bone);
        if (chosen) highlight(g, x - 2, ly, label.length + 3, CURSOR_BG);
      }
      if (doors.length === 0) {
        const label = f.doors.stairs;
        put(g, Math.round(s.roomEnd) - cam - (label.length >> 1), y, label, LOOK.bone);
      }

      // Bottom panel.
      box(g, 0, PANEL.top, g.cols, PANEL.h, undefined, LOOK.rust);
      const row = PANEL.top + 1;
      put(g, 2, row, f.life, LOOK.ash);
      bar(g, row, maxLife > 0 ? life / maxLife : 0, LOOK.blood);
      put(g, BAR.numbersX, row, lifeText, LOOK.bone);
      put(g, 2, row + 1, f.mana, LOOK.ash);
      bar(g, row + 1, mana > 0 ? 1 : 0, LOOK.magic);
      put(g, BAR.numbersX, row + 1, manaText, LOOK.bone);
      for (let i = 0; i < f.skills.length; i++) put(g, SKILLS_X + i * SKILL_W, row, f.skills[i]!, LOOK.stone);
      put(g, SKILLS_X, row + 1, potion, LOOK.moss);
      put(g, 2, PANEL.top + PANEL.h - 2, f.hint, LOOK.ash);
    },
  };
}
