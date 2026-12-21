/**
 * `core:companion`: the companion's sheet, opened from the Mentor (`companion`, C). Shows the companion the hero has
 * sworn — its name and model (playing `idle`), its level (the hero's), its life and damage now, its description, its
 * ability's name, rank and description — then its three lines of ranks (`COMPANION_LINES`: vigour, arms and the
 * ability), each with its rank `r/max`, what the next rank gives (`+12% life: 60 → 67`, the ability's grown params) and
 * what it costs in Oath Marks, and the marks the hero holds. Every number comes from `game/companion.ts`
 * (`companionStats`, `rankCost`, `canBuyRank`): the screen decides nothing.
 *
 * Keys: ↑/↓ choose a line (a tap on a line chooses it and buys); `confirm` (or a tap on the hint row) buys the chosen
 * line's next rank (`buyRank`), written to the slot and saved at once; the message line says what happened, or why
 * not. Any other tap does nothing: a stray tap never spends a mark. `back` returns to the Mentor.
 *
 * A hero with no companion is told how to recruit one (its class's node that brings one); a hero whose companion's
 * mod is not loaded sees its id and its saved ranks, kept untouched, and that it returns when its mod does.
 *
 * Text is built when the sheet opens, after a purchase and when the language changes; drawing builds no strings.
 */

import type { GridBuffer, Id, Screen, ScreenCtx, SpriteScene } from '@openascii/sdk';
import type { Core } from '../core';
import { writeHero } from '../delve/flow';
import { COMPANION_LINES, OATH_MARK, buyRank, canBuyRank, companionStats, rankCost, type CompanionDef, type CompanionLine, type CompanionRefusal } from '../game/companion';
import type { HeroSave } from '../game/hero';
import { classTree } from '../game/progression';
import { ACCENT_FG, BAD_FG, CURSOR_BG, DIM_FG, GOOD_FG, LABEL_FG, MARKER, TEXT_FG, drawFrame, hintRow } from '../screens/frame';
import { swallowTap, tappedRow } from '../screens/taps';
import { codes, ellipsize, highlight, put, wrapRows } from '../screens/text';
import { contentText, t, textRevision, type CoreKey } from '../strings';
import { loadSlotHero } from './heroSlot';
import { paramLabel, paramOf, paramValue } from './mentor';

/** Layout on the 80×30 grid (the frame takes rows 0..28, its hint row 27). */
const L = Object.freeze({
  titleW: 76,
  /** The model's anchor (the middle of its feet). */
  modelX: 7,
  modelY: 6,
  /** The text beside the model. */
  textX: 14,
  textW: 63,
  nameY: 2,
  statsY: 3,
  descY: 4,
  descRows: 3,
  abilityY: 8,
  abilityDescRows: 2,
  /** The lines of ranks: a line every `lineStep` rows from `linesY`, its next-rank text wrapping onto its second row. */
  ranksY: 12,
  linesY: 13,
  lineStep: 2,
  left: 2,
  labelX: 4,
  labelW: 18,
  rankX: 23,
  rankW: 6,
  nextX: 30,
  nextW: 36,
  /** The cost, right-aligned to this column. */
  costEnd: 77,
  rowW: 75,
  marksY: 20,
  messageY: 22,
  messageRows: 3,
  messageW: 74,
  /** The text of a hero with no companion, or of one whose mod is not loaded. */
  noteY: 3,
  noteRows: 6,
  noteW: 74,
});

/** Shares shown as percentages; numbers shown with at most this many decimals. */
const PERCENT = 100;
const DECIMALS = 10;
const round = (v: number): number => Math.round(v * DECIMALS) / DECIMALS;

/** The text keys of the refusals. */
const WHY: Readonly<Record<CompanionRefusal, CoreKey>> = Object.freeze({
  none: 'companion.refused_none',
  unknown: 'companion.refused_unknown',
  maxed: 'companion.refused_maxed',
  marks: 'companion.refused_marks',
});

interface Row {
  label: number[];
  rank: number[];
  next: number[][];
  cost: number[];
  costFg: number;
}

interface Text {
  cps: number[];
  fg: number;
}

export function companionScreen(c: Core): Omit<Screen, 'id'> {
  const api = c.api;
  let hero: HeroSave | null = null;
  let def: CompanionDef | undefined;
  let slotIndex = -1;
  let classId = '' as Id;
  let selected = 0;
  let revision = NaN;
  let title: number[] = [];
  let hint: number[] = [];
  let top: Text[] = [];
  let ranksTitle: number[] = [];
  let rows: Row[] = [];
  let marks: number[] = [];
  let message: Text[] = [];
  let messageText = '';
  let messageFg = TEXT_FG;
  let scene: SpriteScene | null = null;
  const rng = api.rng('companion_sheet');
  const onEvent = (): void => {};

  const companionName = (id: Id, d: CompanionDef): string => contentText(c, 'companions', id, 'name', d.name);
  const lineName = (line: CompanionLine): string => {
    if (line === 'vigour') return t(c, 'companion.vigour');
    if (line === 'arms') return t(c, 'companion.arms');
    return def === undefined ? t(c, 'companion.ability_unknown') : contentText(c, 'companions', hero!.companion.id!, 'ability.name', def.ability.name);
  };

  /** The params of the ability that grow with its rank, at rank `rank` (1 or more). */
  const abilityAt = (h: HeroSave, d: CompanionDef, rank: number): Map<string, string> => {
    const effects = companionStats(d, h.level, { ...h.companion, ability: rank }).abilityEffects;
    const out = new Map<string, string>();
    for (const key of Object.keys(d.ability.perRank)) {
      const v = paramOf(effects, key);
      if (v !== undefined) out.set(key, paramValue(c, key, v));
    }
    return out;
  };

  /** What the next rank of `line` gives. */
  const nextText = (h: HeroSave, d: CompanionDef, line: CompanionLine, rank: number): string => {
    if (rank >= d.ranks[line].max) return t(c, 'companion.line_maxed');
    if (line === 'vigour' || line === 'arms') {
      const now = companionStats(d, h.level, h.companion);
      const next = companionStats(d, h.level, { ...h.companion, [line]: rank + 1 });
      const pct = round(d.ranks[line].perRank * PERCENT);
      return line === 'vigour'
        ? t(c, 'companion.next_vigour', { pct, now: Math.round(now.life), next: Math.round(next.life) })
        : t(c, 'companion.next_arms', { pct, now: round(now.damage), next: round(next.damage) });
    }
    const after = abilityAt(h, d, rank + 1);
    if (rank === 0) return t(c, 'companion.learns', { params: [...after].map(([key, value]) => t(c, 'companion.param_first', { what: paramLabel(c, key), value })).join(', ') });
    const now = abilityAt(h, d, rank);
    return [...after].map(([key, next]) => t(c, 'companion.param', { what: paramLabel(c, key), now: now.get(key) ?? '—', next })).join(', ');
  };

  const addWrapped = (out: Text[], s: string, rowsMax: number, fg: number, w: number = L.textW): void => {
    for (const l of wrapRows(s, w, rowsMax)) out.push({ cps: ellipsize(l, w), fg });
  };

  /** Everything that follows the hero and the language. */
  const build = (): void => {
    revision = textRevision(c);
    const h = hero;
    if (h === null) return;
    title = ellipsize(` ${t(c, 'companion.title')} `, L.titleW);
    hint = ellipsize(t(c, h.companion.id === null ? 'companion.hint_none' : 'companion.hint'), L.titleW);
    marks = ellipsize(t(c, 'companion.marks', { n: h.materials[OATH_MARK] ?? 0 }), L.textW);
    top = [];
    rows = [];
    const id = h.companion.id;
    if (id === null) {
      // How to recruit one: the class's node that brings a companion.
      const node = classTree(api.world.registries, classId).nodes.find((n) => n.grants.companion !== undefined);
      if (node === undefined) addWrapped(top, t(c, 'companion.no_node'), L.noteRows, TEXT_FG, L.noteW);
      else {
        const mate = api.registries.get<CompanionDef>('companions', node.grants.companion!);
        addWrapped(top, t(c, 'companion.none'), 1, ACCENT_FG, L.noteW);
        top.push({ cps: [], fg: 0 });
        const recruit = t(c, 'companion.recruit', {
          node: contentText(c, 'skill_nodes', node.id, 'name', node.name),
          level: node.minLevel,
          companion: mate === undefined ? node.grants.companion! : companionName(node.grants.companion!, mate),
        });
        addWrapped(top, recruit, L.noteRows - 2, TEXT_FG, L.noteW);
      }
      buildMessage();
      return;
    }
    ranksTitle = ellipsize(t(c, 'companion.ranks'), L.textW);
    if (def === undefined) {
      top.push({ cps: ellipsize(id, L.noteW), fg: BAD_FG });
      addWrapped(top, t(c, 'companion.unknown'), L.noteRows - 1, TEXT_FG, L.noteW);
      for (const line of COMPANION_LINES)
        rows.push({ label: ellipsize(lineName(line), L.labelW), rank: ellipsize(`${h.companion[line]}/?`, L.rankW), next: [], cost: [], costFg: DIM_FG });
      buildMessage();
      return;
    }
    const d = def;
    const st = companionStats(d, h.level, h.companion);
    top.push({ cps: ellipsize(companionName(id, d), L.textW), fg: ACCENT_FG });
    top.push({ cps: ellipsize(t(c, 'companion.stats', { level: h.level, life: Math.round(st.life), damage: round(st.damage) }), L.textW), fg: TEXT_FG });
    addWrapped(top, contentText(c, 'companions', id, 'desc', d.desc), L.descRows, LABEL_FG);
    while (top.length < L.abilityY - L.nameY) top.push({ cps: [], fg: 0 });
    top.push({ cps: ellipsize(t(c, 'companion.ability', { ability: lineName('ability'), rank: st.abilityRank, max: d.ranks.ability.max }), L.textW), fg: st.abilityRank > 0 ? GOOD_FG : TEXT_FG });
    addWrapped(top, contentText(c, 'companions', id, 'ability.desc', d.ability.desc), L.abilityDescRows, LABEL_FG);
    for (const line of COMPANION_LINES) {
      const rank = Math.min(d.ranks[line].max, Math.max(0, Math.floor(h.companion[line])));
      const maxed = rank >= d.ranks[line].max;
      const cost = rankCost(d, line, rank);
      rows.push({
        label: ellipsize(lineName(line), L.labelW),
        rank: ellipsize(`${rank}/${d.ranks[line].max}`, L.rankW),
        next: wrapRows(nextText(h, d, line, rank), L.nextW, L.lineStep).map((l) => ellipsize(l, L.nextW)),
        cost: maxed ? codes('—', 1) : ellipsize(t(c, 'companion.cost', { n: cost }), L.costEnd - L.nextX - L.nextW - 1),
        costFg: maxed ? DIM_FG : canBuyRank(h, d, line) === null ? TEXT_FG : BAD_FG,
      });
    }
    buildMessage();
  };

  const buildMessage = (): void => {
    message = wrapRows(messageText, L.messageW, L.messageRows).map((l) => ({ cps: ellipsize(l, L.messageW), fg: messageFg }));
  };

  /** Buys the next rank of the selected line, or says why not; the hero is written only when it changed. */
  const buy = (): void => {
    const h = hero;
    if (h === null || h.companion.id === null) return;
    const line = COMPANION_LINES[selected]!;
    const rank = Math.max(0, Math.floor(h.companion[line]));
    const cost = def === undefined ? 0 : rankCost(def, line, rank);
    const have = h.materials[OATH_MARK] ?? 0;
    const why = buyRank(h, def, line);
    if (why !== null) {
      messageText = t(c, WHY[why], { line: lineName(line), cost, have });
      messageFg = BAD_FG;
    } else {
      messageText = t(c, 'companion.bought', { line: lineName(line), rank: h.companion[line], cost });
      messageFg = GOOD_FG;
      if (slotIndex >= 0) writeHero(c, slotIndex, h);
    }
    build();
  };

  const leave = (ctx: ScreenCtx, why: string): void => {
    api.log.warn(`core:companion: ${why}`);
    ctx.stack.pop();
  };

  return {
    enter(ctx) {
      hero = null;
      selected = 0;
      messageText = '';
      const slotSave = api.account.activeSlot();
      const index = api.account.activeSlotIndex();
      if (slotSave === null || index === null) return leave(ctx, 'no active character');
      hero = loadSlotHero(c, slotSave);
      if (hero === null) return leave(ctx, `the hero of "${slotSave.name}" cannot be read`);
      slotIndex = index;
      classId = slotSave.classId;
      const id = hero.companion.id;
      def = id === null ? undefined : api.registries.get<CompanionDef>('companions', id);
      if (scene === null) scene = api.sprites.scene({ instances: 1, particles: 1, maxInstances: 1 });
      scene.clear();
      if (def !== undefined) {
        const model = api.sprites.model(def.sprite);
        const mate = scene.add(model, api.sprites.palette(model, def.palette));
        mate.x = L.modelX;
        mate.y = L.modelY;
        mate.facing = 1;
      }
      build();
    },
    update(ctx) {
      const input = ctx.input;
      input.consumeText();
      if (input.pressed('back')) {
        ctx.stack.pop();
        return;
      }
      // A tap on a line chooses it and buys; a tap on the hint row buys the chosen line; any other tap does nothing.
      const lines = hero === null || hero.companion.id === null ? 0 : COMPANION_LINES.length;
      const rowTap = lines === 0 ? -1 : tappedRow(input, L.left, L.linesY, L.rowW, lines, L.lineStep);
      const hintTap = swallowTap(input, hintRow(api.world.grid.rows));
      if (hero === null) return;
      scene?.step(rng, onEvent);
      if (lines === 0) return;
      if (input.pressed('up')) selected = (selected + lines - 1) % lines;
      else if (input.pressed('down')) selected = (selected + 1) % lines;
      if (rowTap >= 0) selected = rowTap;
      if (rowTap >= 0 || hintTap || input.pressed('confirm')) buy();
    },
    draw(_ctx, g: GridBuffer) {
      if (hero === null) return;
      if (textRevision(c) !== revision) build();
      drawFrame(g, title, hint);
      const beside = hero.companion.id !== null && def !== undefined;
      const x = beside ? L.textX : L.left;
      const y0 = beside ? L.nameY : L.noteY;
      for (let i = 0; i < top.length; i++) put(g, x, y0 + i, top[i]!.cps, top[i]!.fg);
      if (hero.companion.id !== null) put(g, L.left, L.ranksY, ranksTitle, LABEL_FG);
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i]!;
        const y = L.linesY + i * L.lineStep;
        put(g, L.labelX, y, r.label, TEXT_FG);
        put(g, L.rankX, y, r.rank, LABEL_FG);
        for (let k = 0; k < r.next.length; k++) put(g, L.nextX, y + k, r.next[k]!, TEXT_FG);
        put(g, L.costEnd - r.cost.length, y, r.cost, r.costFg);
        if (i === selected) {
          g.set(L.left, y, MARKER, ACCENT_FG);
          highlight(g, L.left + 1, y, L.rowW, CURSOR_BG);
        }
      }
      put(g, L.left, L.marksY, marks, ACCENT_FG);
      for (let i = 0; i < message.length; i++) put(g, L.left, L.messageY + i, message[i]!.cps, message[i]!.fg);
      scene?.draw(g);
    },
    exit() {
      scene?.clear();
      hero = null;
    },
  };
}
