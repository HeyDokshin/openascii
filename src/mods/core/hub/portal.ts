/**
 * `core:portal`: the Portal's post. Lists the loaded dungeons (`portalDungeons`: a mod's dungeon appears by itself, one
 * whose mod is not loaded is absent) with the deepest depth the hero reached in each, or, for one still shut, what
 * opens it; and the depth to start from — any from 1 to the deepest reached (`startDepths`), the deepest first — with
 * the boss of that floor when it is a boss floor, and how often this hero has beaten it.
 *
 * Keys (the frame channel): ↑/↓ choose among the open dungeons, ←/→ the depth, `confirm` closes the Portal and starts
 * the delve there through `startDelve` (which resolves a checkpoint left by a closed delve first), `back` returns to
 * the town. A tap on an open dungeon starts there (from its deepest depth), one on the depth line's left or right half
 * is ← or →, one on the hint line is `confirm`; a tap anywhere else does nothing. Text is built when it opens, on
 * every choice and when the language changes; drawing builds none.
 */

import type { Id, Screen } from '@openascii/sdk';
import type { Core } from '../core';
import { startDelve } from '../delve/start';
import { bossOfFloor, type BossDef } from '../game/bosses';
import type { DungeonDef } from '../game/defs';
import type { HeroSave } from '../game/hero';
import { portalDungeons, startDepths, type PortalDungeon } from '../game/portal';
import { ACCENT_FG, CURSOR_BG, DIM_FG, LABEL_FG, MARKER, TEXT_FG, drawFrame, hintRow } from '../screens/frame';
import { swallowTap, tappedIn, tappedRow } from '../screens/taps';
import { ellipsize, highlight, put } from '../screens/text';
import { contentText, t, textRevision } from '../strings';
import { loadSlotHero } from './heroSlot';

const L = Object.freeze({ titleW: 76, x: 3, headY: 3, listY: 5, nameX: 5, nameW: 26, infoX: 33, infoW: 44, maxRows: 12, gap: 2, rowW: 74 });

/** The keys that move among the dungeons, and which way. */
const DIRS = [
  { key: 'up', dir: -1 },
  { key: 'down', dir: 1 },
] as const;

interface Row {
  d: PortalDungeon;
  name: number[];
  info: number[];
}

export function portalScreen(c: Core): Omit<Screen, 'id'> {
  const api = c.api;
  const regs = api.world.registries;
  let hero: HeroSave | null = null;
  let rows: Row[] = [];
  let selected = 0;
  let depth = 1;
  let revision = NaN;
  let title: number[] = [];
  let hint: number[] = [];
  let head: number[] = [];
  let depthLine: number[] = [];
  let bossLine: number[] = [];

  const dungeonName = (id: Id, def: DungeonDef | undefined): string => (def === undefined ? id : contentText(c, 'dungeons', id, 'name', def.name));

  const build = (): void => {
    revision = textRevision(c);
    const h = hero;
    if (h === null) return;
    title = ellipsize(` ${t(c, 'portal.title')} `, L.titleW);
    hint = ellipsize(t(c, 'portal.hint'), L.titleW);
    head = ellipsize(t(c, 'portal.dungeons'), L.rowW);
    rows = portalDungeons(regs, h)
      .slice(0, L.maxRows)
      .map((d) => {
        const u = d.unlock;
        const info = d.open
          ? t(c, 'portal.deepest', { depth: startDepths(h, d.id) })
          : t(c, 'portal.locked', { depth: u!.depth, dungeon: dungeonName(u!.dungeon, regs.get<DungeonDef>('dungeons', u!.dungeon)) });
        return { d, name: ellipsize(dungeonName(d.id, d.def), L.nameW), info: ellipsize(info, L.infoW) };
      });
    describeDepth();
  };

  /** The depth line and the boss of that floor. */
  const describeDepth = (): void => {
    const row = rows[selected];
    if (row === undefined || !row.d.open) {
      depthLine = [];
      bossLine = [];
      return;
    }
    depthLine = ellipsize(t(c, 'portal.depth', { depth }), L.rowW);
    const ref = bossOfFloor(row.d.def, depth);
    const ids = ref === undefined ? [] : api.registries.resolve('bosses', ref);
    if (ref === undefined) bossLine = [];
    else if (ids.length === 1) {
      const id = ids[0]!;
      const def = regs.get<BossDef>('bosses', id);
      const boss = def === undefined ? id : contentText(c, 'bosses', id, 'name', def.name);
      const won = hero?.bossKills[id] ?? 0;
      bossLine = ellipsize(won > 0 ? t(c, 'portal.boss_won', { boss, n: won }) : t(c, 'portal.boss', { boss }), L.rowW);
    } else bossLine = ellipsize(t(c, 'portal.boss', { boss: t(c, 'portal.boss_any') }), L.rowW);
  };

  /** Chooses row `i` (an open dungeon), starting from its deepest depth. */
  const choose = (i: number): void => {
    selected = i;
    const row = rows[i];
    depth = row === undefined || hero === null ? 1 : startDepths(hero, row.d.id);
    describeDepth();
  };

  /** The next open dungeon from the selected one in direction `dir`, or the selected one. */
  const step = (dir: number): number => {
    for (let k = 1; k < rows.length; k++) {
      const i = (selected + dir * k + rows.length * k) % rows.length;
      if (rows[i]!.d.open) return i;
    }
    return selected;
  };

  return {
    enter(ctx) {
      const slot = api.account.activeSlot();
      hero = slot === null ? null : loadSlotHero(c, slot);
      if (hero === null) {
        ctx.stack.pop();
        return;
      }
      build();
      choose(Math.max(0, rows.findIndex((r) => r.d.open)));
    },
    update(ctx) {
      const input = ctx.input;
      input.consumeText();
      if (input.pressed('back')) {
        ctx.stack.pop();
        return;
      }
      // Another dungeon starts from its deepest depth; staying on the same one keeps the depth chosen.
      for (const dir of DIRS) {
        if (!input.pressed(dir.key)) continue;
        const next = step(dir.dir);
        if (next !== selected) choose(next);
      }
      // A tap on an open dungeon starts there, from its deepest depth; on a shut one it does nothing.
      const tapped = tappedRow(input, L.x - 1, L.listY, L.rowW + 1, rows.length);
      if (tapped >= 0 && !rows[tapped]!.d.open) return;
      if (tapped >= 0 && tapped !== selected) choose(tapped);
      const row = rows[selected];
      if (row === undefined || !row.d.open || hero === null) {
        input.consumeTap();
        return;
      }
      const deepest = startDepths(hero, row.d.id);
      // A tap on the depth line's left half is ←, on its right half →.
      const depthY = L.listY + rows.length + L.gap;
      const half = L.rowW >> 1;
      const less = tappedIn(input, L.x - 1, depthY, half + 1, 1);
      const more = !less && tappedIn(input, L.x + half, depthY, L.rowW - half, 1);
      if ((less || input.pressed('left')) && depth > 1) {
        depth--;
        describeDepth();
      }
      if ((more || input.pressed('right')) && depth < deepest) {
        depth++;
        describeDepth();
      }
      // Any other tap is swallowed (left alone it would become a confirm and start a delve); one on the hint line confirms.
      const hintTap = swallowTap(input, hintRow(api.world.grid.rows));
      if (tapped >= 0 || hintTap || input.pressed('confirm')) {
        ctx.stack.pop();
        startDelve(c, { dungeon: row.d.id, depth });
      }
    },
    draw(_ctx, g) {
      if (hero === null) return;
      if (textRevision(c) !== revision) build();
      drawFrame(g, title, hint);
      put(g, L.x, L.headY, head, LABEL_FG);
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i]!;
        const y = L.listY + i;
        const sel = i === selected;
        if (sel) g.set(L.x, y, MARKER, ACCENT_FG);
        put(g, L.nameX, y, r.name, !r.d.open ? DIM_FG : sel ? ACCENT_FG : TEXT_FG);
        put(g, L.infoX, y, r.info, r.d.open ? LABEL_FG : DIM_FG);
        if (sel) highlight(g, L.x - 1, y, L.rowW + 1, CURSOR_BG);
      }
      const y = L.listY + rows.length + L.gap;
      put(g, L.x, y, depthLine, ACCENT_FG);
      put(g, L.x, y + 1, bossLine, TEXT_FG);
    },
    exit() {
      hero = null;
    },
  };
}
