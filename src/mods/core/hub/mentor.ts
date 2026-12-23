/**
 * `core:mentor`: the Mentor's post in the hub, where the hero grows. Shows the class's skill tree (`classTree`) as a
 * canvas of nodes joined by their requirements, the hero's level, experience, unspent points and gold, the selected
 * node's full description (its rank, cost, requirements, the level it opens at, its text, and what it gives now and at
 * the next rank), the three skill keys and the companion.
 *
 * A node is drawn as its icon (a skill's own; `+` a passive, `»` an on-hit effect, `†` an on-kill one, `@` one that swears a
 * companion) and its rank `r/max`, in the colour of its state: locked (a requirement or the level missing: dim), available (it can be taken
 * when there is a point), taken (rank 1 or more, green) and maxed (gold). A requirement's line is lit once it is taken.
 *
 * Keys: arrows move the cursor to the nearest node that way; `confirm` takes a rank (a point, `canRank`); `delete`
 * (X) refunds one (`refundRank`: `respecCost` gold, not the last rank of a node a taken node needs; a learnt skill that
 * is forgotten leaves its key); `skill1`–`skill3` (1–3) put the selected node's skill on that key (only a skill the
 * hero knows; one on another key moves and the two swap; on that key already: the key is emptied); `auto` (T) turns
 * the selected skill's auto-use on or off (only a skill on a key: its key's flag) and `potion` (Q) the potion's; the
 * keys block marks what uses itself with "•" after the key. `companion` (C), or a tap on the keys block's companion
 * line, opens the companion's sheet (`core:companion`); `speed` (Tab), or a tap on the training line beside the keys,
 * opens the sheet of purchases (`core:training`); the hero is read again when either closes. Until auto-use is bought
 * there, `auto` and `potion` only say so and no mark is shown. Every change is
 * written to the slot and saved at once; the message line says what happened, or why not. `back` returns to the hub.
 *
 * Text is built when the screen opens, after every change and when the language changes; drawing builds no strings.
 * Names too long for their place end in a visible "…".
 */

import { box, type EffectSpec, type GridBuffer, type Id, type InputMap, type Screen, type ScreenCtx, type SpriteScene } from '@openascii/sdk';
import type { Core } from '../core';
import { delveContext } from '../delve/context';
import { AUTO_ACTION, POTION_ACTION, SKILL_ACTIONS } from '../delve/skills';
import { writeHero } from '../delve/flow';
import { recruitFromTree, type CompanionDef } from '../game/companion';
import type { ClassDef, SkillDef } from '../game/defs';
import { SKILL_SLOTS, type HeroSave } from '../game/hero';
import {
  TREE_LIMITS,
  assignSlot,
  classTree,
  knownSkills,
  prerequisitesTaken,
  rankOf,
  rankUp,
  refundRank,
  respecCost,
  skillRank,
  unspentPoints,
  type ClassTree,
  type RankRefusal,
  type RefundRefusal,
  type TreeNode,
} from '../game/progression';
import { castOf, isRecord } from '../game/skillParams';
import { slotClassSkills } from '../game/skills';
import { xpForLevel } from '../game/xp';
import { ACCENT_FG, BAD_FG, CURSOR_BG, DIM_FG, FRAME_FG, GOOD_FG, LABEL_FG, TEXT_FG, drawFrame, hintRow } from '../screens/frame';
import { COMPANION_SCREEN } from '../screens/ids';
import { swallowTap, tappedRow } from '../screens/taps';
import { menuStrip, type TouchAction } from '../screens/touchMenu';
import { modText } from '../screens/itemText';
import { codes, ellipsize, highlight, put, wrap, wrapRows } from '../screens/text';
import { contentText, t, textRevision, type CoreKey } from '../strings';
import { keyOf } from '../screens/keys';
import { LOOK } from '../look';
import { loadSlotHero } from './heroSlot';
import { TRAINING_SCREEN } from './training';

/** Layout on the 80×30 grid (the frame takes rows 0..28, its hint row 27). */
const L = Object.freeze({
  titleW: 60,
  headerX: 2,
  headerY: 1,
  headerW: 76,
  /** The tree canvas: a node every `cellW` columns and `cellH` rows from (x0, y0). */
  x0: 3,
  y0: 3,
  cellW: 8,
  cellH: 3,
  /** A node's token: `[ic]r/m`. */
  tokenW: 7,
  /** The description pane. */
  paneX: 51,
  paneY: 2,
  paneW: 27,
  paneH: 18,
  /** The skill keys, and the message beside them. */
  keysY: 20,
  keysX: 3,
  keyW: 29,
  msgX: 34,
  msgW: 36,
  msgRows: 3,
  /** The line that opens the sheet of purchases, under the message. */
  trainY: 25,
  trainW: 36,
  /** The Mentor himself, by the keys. */
  mentorX: 74,
  mentorY: 25,
  /** The second hint line, above the frame's. */
  hint2Y: 26,
});
const PANE_TEXT_W = L.paneW - 4;
/** Drawn after a key in the keys block when what is on it uses itself (as in the delve's HUD). */
const AUTO_MARK = '•'.codePointAt(0)!;
const SPACE = 0x20;
const PANE_ROWS = L.paneH - 2;

/** Glyphs of a node that teaches no skill, by what it grants. */
const GLYPH = Object.freeze({ mods: '+', onHit: '»', onKill: '†', companion: '@' });
/** The action that opens the companion's sheet. */
const COMPANION_ACTION = 'companion';
/** The Mentor's model (`core:mentor`), and the line glyphs by the directions they join (up 1, down 2, left 4, right 8). */
const MENTOR_SPRITE = 'core:mentor' as Id;
const LINES = ' │││─┘┐┤─└┌├─┴┬┼';
const UP = 1;
const DOWN = 2;
const LEFT = 4;
const RIGHT = 8;

/** Params shown as percentages, as multipliers, as seconds; the rest as plain numbers. */
const PCT_PARAMS: ReadonlySet<string> = new Set(['share', 'amount', 'life', 'mana', 'slow']);
const MUL_PARAMS: ReadonlySet<string> = new Set(['damage']);
const SEC_PARAMS: ReadonlySet<string> = new Set(['seconds']);
const PERCENT = 100;
const DECIMALS = 100;

type State = 'locked' | 'available' | 'taken' | 'maxed';
const STATE_FG: Readonly<Record<State, number>> = Object.freeze({ locked: DIM_FG, available: TEXT_FG, taken: GOOD_FG, maxed: ACCENT_FG });

interface Line {
  cps: number[];
  fg: number;
  /** A keys-block line whose slot (or the potion) uses itself: marked after its key. */
  auto?: boolean;
}

/** A node as drawn: its token and the nodes the arrows lead to from it (-1: none). */
/** The Mentor's refund, as a touch button beside the menu's. */
const TOUCH_ACTIONS: readonly TouchAction[] = [{ action: 'delete', label: 'touch.refund' }];

interface Drawn {
  node: TreeNode;
  x: number;
  y: number;
  token: number[];
  fg: number;
  move: { up: number; down: number; left: number; right: number };
}

const round = (v: number): number => Math.round(v * DECIMALS) / DECIMALS;

/** A param's value as shown: `25%`, `×1.45`, `1.5 s`, `4`. */
export function paramValue(c: Core, key: string, v: number): string {
  if (PCT_PARAMS.has(key)) return `${round(v * PERCENT)}%`;
  if (MUL_PARAMS.has(key)) return `×${round(v)}`;
  if (SEC_PARAMS.has(key)) return t(c, 'mentor.seconds', { n: round(v) });
  return String(round(v));
}

/** A param's label: core's `param.<key>`, else the key. */
export const paramLabel = (c: Core, key: string): string => c.api.lang.find(`param.${key}`) ?? key;

/** The first numeric value of param `key` among `specs` and the effects they cast. */
export function paramOf(specs: readonly EffectSpec[], key: string): number | undefined {
  for (const spec of specs) {
    const p = spec.params;
    if (!isRecord(p)) continue;
    if (typeof p[key] === 'number') return p[key];
    const cast = castOf(p);
    const inner = cast === null ? undefined : paramOf(cast, key);
    if (inner !== undefined) return inner;
  }
  return undefined;
}

/** An effect's name: core's `effect.<name>` for its own, else its id. */
const effectName = (c: Core, id: string): string => (id.startsWith('core:') ? (c.api.lang.find(`effect.${id.slice(5)}`) ?? id) : id);

export function mentorScreen(c: Core): Omit<Screen, 'id'> {
  const api = c.api;
  let hero: HeroSave | null = null;
  let cls: ClassDef | undefined;
  let classId = '' as Id;
  let slotIndex = -1;
  let tree: ClassTree | null = null;
  let drawn: Drawn[] = [];
  let selected = 0;
  /** Canvas line cells: x, y, glyph, colour. */
  let lineCells: number[] = [];
  let title: number[] = [];
  let header: number[] = [];
  let hint: number[] = [];
  let hint2: number[] = [];
  let pane: Line[] = [];
  let keys: Line[] = [];
  let training: number[] = [];
  let message: Line[] = [];
  let messageText = '';
  let messageFg = TEXT_FG;
  let revision = NaN;
  let scene: SpriteScene | null = null;
  const rng = api.rng('mentor');
  const onEvent = (): void => {};

  const name = (n: TreeNode): string => contentText(c, 'skill_nodes', n.id, 'name', n.name);
  const companionName = (id: Id): string => {
    const def = api.registries.get<CompanionDef>('companions', id);
    return def === undefined ? id : contentText(c, 'companions', id, 'name', def.name);
  };
  const skillName = (id: Id): string => {
    const def = api.registries.get<SkillDef>('skills', id);
    return def === undefined ? id : contentText(c, 'skills', id, 'name', def.name);
  };

  const stateOf = (n: TreeNode): State => {
    const h = hero!;
    const r = rankOf(h, n.id);
    if (r >= n.max) return 'maxed';
    if (r > 0) return 'taken';
    return h.level >= n.minLevel && prerequisitesTaken(h, tree!, n.id) ? 'available' : 'locked';
  };

  const glyphOf = (n: TreeNode): string => {
    const sk = n.grants.skill;
    if (sk !== undefined) {
      const icon = api.registries.get<SkillDef>('skills', sk)?.icon ?? '?';
      return [...icon].length === 1 ? `${icon} ` : icon;
    }
    if (n.grants.companion !== undefined) return `${GLYPH.companion} `;
    if ((n.grants.mods?.length ?? 0) > 0) return `${GLYPH.mods} `;
    return (n.grants.onHit?.length ?? 0) > 0 ? `${GLYPH.onHit} ` : `${GLYPH.onKill} `;
  };

  /** Arrow targets: the nearest node that way (along the move first, then across it). */
  const neighbours = (): void => {
    const pick = (i: number, dx: number, dy: number): number => {
      const a = drawn[i]!.node.pos;
      let best = -1;
      let bestScore = Infinity;
      for (let j = 0; j < drawn.length; j++) {
        if (j === i) continue;
        const b = drawn[j]!.node.pos;
        const along = (b[0] - a[0]) * dx + (b[1] - a[1]) * dy;
        if (along <= 0) continue;
        const across = Math.abs((b[0] - a[0]) * dy) + Math.abs((b[1] - a[1]) * dx);
        const score = along * 2 + across * 3;
        if (score < bestScore) {
          bestScore = score;
          best = j;
        }
      }
      return best;
    };
    for (let i = 0; i < drawn.length; i++) drawn[i]!.move = { up: pick(i, 0, -1), down: pick(i, 0, 1), left: pick(i, -1, 0), right: pick(i, 1, 0) };
  };

  /**
   * The canvas lines of every requirement. From a node on a row above: down from the required node, across above the
   * dependent, into it. From a node on the same row or below: up from the required node's top (or, on the same row,
   * across the row under both) into the dependent from below.
   */
  const buildLines = (): void => {
    const w = TREE_LIMITS.cols * L.cellW;
    const hgt = TREE_LIMITS.rows * L.cellH;
    const bits = new Uint8Array(w * hgt);
    const lit = new Uint8Array(w * hgt);
    const mark = (x: number, y: number, b: number, on: boolean): void => {
      if (x < 0 || y < 0 || x >= w || y >= hgt) return;
      bits[y * w + x]! |= b;
      if (on) lit[y * w + x] = 1;
    };
    const at = new Map(drawn.map((d) => [d.node.id, d]));
    for (const d of drawn) {
      for (const req of tree!.requires.get(d.node.id)!) {
        const from = at.get(req);
        if (from === undefined) continue;
        const on = rankOf(hero!, req) > 0;
        const fx = from.x - L.x0 + 1;
        const fy = from.y - L.y0;
        const tx = d.x - L.x0 + 1;
        const ty = d.y - L.y0;
        const dir = tx > fx ? 1 : -1;
        if (ty > fy) {
          const turn = ty - 1;
          for (let y = fy + 1; y < turn; y++) mark(fx, y, UP | DOWN, on);
          if (tx === fx) {
            mark(fx, turn, UP | DOWN, on);
            continue;
          }
          mark(fx, turn, UP | (dir > 0 ? RIGHT : LEFT), on);
          for (let x = fx + dir; x !== tx; x += dir) mark(x, turn, LEFT | RIGHT, on);
          mark(tx, turn, DOWN | (dir > 0 ? LEFT : RIGHT), on);
        } else if (ty < fy) {
          // Up from the required node to the row under the dependent, across, and up into it.
          const turn = ty + 1;
          for (let y = turn + 1; y < fy; y++) mark(fx, y, UP | DOWN, on);
          if (tx === fx) {
            mark(fx, turn, UP | DOWN, on);
            continue;
          }
          mark(fx, turn, DOWN | (dir > 0 ? RIGHT : LEFT), on);
          for (let x = fx + dir; x !== tx; x += dir) mark(x, turn, LEFT | RIGHT, on);
          mark(tx, turn, UP | (dir > 0 ? LEFT : RIGHT), on);
        } else {
          // The same row: along the row under both.
          const turn = fy + 1;
          mark(fx, turn, UP | (dir > 0 ? RIGHT : LEFT), on);
          for (let x = fx + dir; x !== tx; x += dir) mark(x, turn, LEFT | RIGHT, on);
          mark(tx, turn, UP | (dir > 0 ? LEFT : RIGHT), on);
        }
      }
    }
    lineCells = [];
    for (let i = 0; i < bits.length; i++) {
      if (bits[i] === 0) continue;
      lineCells.push(L.x0 + (i % w), L.y0 + Math.floor(i / w), LINES.codePointAt(bits[i]!)!, lit[i] === 1 ? LABEL_FG : FRAME_FG);
    }
  };

  /** The selected node's description, in the pane. */
  const buildPane = (): void => {
    pane = [];
    const d = drawn[selected];
    if (d === undefined) {
      for (const l of wrap(t(c, 'mentor.no_tree'), PANE_TEXT_W)) pane.push({ cps: codes(l, PANE_TEXT_W), fg: TEXT_FG });
      return;
    }
    const h = hero!;
    const n = d.node;
    const r = rankOf(h, n.id);
    const add = (s: string, fg: number): void => {
      for (const l of wrap(s, PANE_TEXT_W)) pane.push({ cps: codes(l, PANE_TEXT_W), fg });
    };
    pane.push({ cps: ellipsize(name(n), PANE_TEXT_W), fg: STATE_FG[stateOf(n)] === DIM_FG ? TEXT_FG : STATE_FG[stateOf(n)] });
    add(t(c, 'mentor.rank', { rank: r, max: n.max }), LABEL_FG);
    add(t(c, 'mentor.cost', { cost: n.cost }), LABEL_FG);
    const reqs = tree!.requires.get(n.id)!;
    const absent = tree!.missing.get(n.id) ?? [];
    if (reqs.length + absent.length > 0)
      add(t(c, 'mentor.needs', { nodes: [...reqs.map((q) => name(tree!.byId.get(q)!)), ...absent].join(', ') }), prerequisitesTaken(h, tree!, n.id) ? LABEL_FG : BAD_FG);
    if (n.minLevel > 1) add(t(c, 'mentor.min_level', { level: n.minLevel }), h.level < n.minLevel ? BAD_FG : LABEL_FG);
    pane.push({ cps: [], fg: 0 });
    add(contentText(c, 'skill_nodes', n.id, 'desc', n.desc), TEXT_FG);
    pane.push({ cps: [], fg: 0 });
    if (n.grants.companion !== undefined) add(t(c, 'mentor.grants_companion', { companion: companionName(n.grants.companion) }), ACCENT_FG);
    const next = r < n.max;
    const sk = n.grants.skill;
    if (sk !== undefined) {
      const def = api.registries.get<SkillDef>('skills', sk);
      const now = skillRank(h, tree!, sk);
      const innate = tree!.innate.has(sk);
      add(t(c, 'mentor.skill', { skill: skillName(sk) }), ACCENT_FG);
      add(next ? t(c, 'mentor.skill_rank', { now: now === 0 ? '—' : now, next: now + 1 }) : t(c, 'mentor.skill_rank_max', { now }), LABEL_FG);
      for (const [key, per] of Object.entries(def?.ranks?.perRank ?? {})) {
        const base = paramOf(def!.effects, key);
        if (base === undefined) continue;
        const at = (rank: number): string => paramValue(c, key, base + per * (rank - 1));
        const label = paramLabel(c, key);
        add(next ? t(c, 'mentor.change', { what: label, now: now === 0 ? '—' : at(now), next: at(now + 1) }) : t(c, 'mentor.change_max', { what: label, now: at(now) }), TEXT_FG);
      }
      if (!innate && r === 0) add(t(c, 'mentor.teaches'), LABEL_FG);
    }
    for (const m of n.grants.mods ?? []) {
      if (r > 0) add(t(c, 'mentor.now', { what: modText(c, m.stat, m.op, m.value * r) }), TEXT_FG);
      if (next) add(t(c, 'mentor.next', { what: modText(c, m.stat, m.op, m.value * (r + 1)) }), r > 0 ? LABEL_FG : TEXT_FG);
    }
    for (const kind of ['onHit', 'onKill'] as const) {
      const specs = n.grants[kind];
      if (specs === undefined) continue;
      add(t(c, kind === 'onHit' ? 'mentor.on_hit' : 'mentor.on_kill', { effects: specs.map((s) => effectName(c, s.effect)).join(', ') }), ACCENT_FG);
      for (const [key, per] of Object.entries(n.grants.perRank ?? {})) {
        const base = paramOf(specs, key);
        if (base === undefined) continue;
        const at = (rank: number): string => paramValue(c, key, base + per * (rank - 1));
        const label = paramLabel(c, key);
        add(next ? t(c, 'mentor.change', { what: label, now: r === 0 ? '—' : at(r), next: at(r + 1) }) : t(c, 'mentor.change_max', { what: label, now: at(r) }), TEXT_FG);
      }
    }
    if (pane.length > PANE_ROWS) {
      pane.length = PANE_ROWS;
      const last = pane[PANE_ROWS - 1]!;
      last.cps = ellipsize(`${String.fromCodePoint(...last.cps)}…`, PANE_TEXT_W);
    }
  };

  const buildKeys = (): void => {
    const h = hero!;
    const known = knownSkills(h, tree!);
    keys = [{ cps: ellipsize(t(c, 'mentor.keys'), L.keyW), fg: LABEL_FG }];
    for (let i = 0; i < SKILL_SLOTS; i++) {
      const sk = h.skillSlots[i] ?? null;
      const def = sk === null ? undefined : api.registries.get<SkillDef>('skills', sk);
      const label = sk === null ? t(c, 'mentor.key_empty') : def === undefined ? t(c, 'mentor.key_missing') : `${def.icon.padEnd(2)} ${skillName(sk)}`;
      keys.push({
        cps: ellipsize(`${i + 1}  ${label}`, L.keyW),
        fg: sk === null ? DIM_FG : def === undefined || !known.includes(sk) ? BAD_FG : TEXT_FG,
        auto: h.conveniences.autoUse && sk !== null && h.auto.skills[i] === true,
      });
    }
    keys.push({ cps: ellipsize(`${keyOf(c, POTION_ACTION)}  ${t(c, 'mentor.key_potion')}`, L.keyW), fg: TEXT_FG, auto: h.conveniences.autoUse && h.auto.potion });
    // The companion's line, last: its key and the companion's name (a tap on it opens the sheet too).
    const sworn = h.companion.id;
    const mate = sworn === null ? undefined : api.registries.get<CompanionDef>('companions', sworn);
    keys.push({
      cps: ellipsize(`${keyOf(c, COMPANION_ACTION)}  ${sworn === null ? t(c, 'mentor.key_companion_none') : companionName(sworn)}`, L.keyW),
      fg: sworn === null ? DIM_FG : mate === undefined ? BAD_FG : TEXT_FG,
    });
  };

  const buildMessage = (): void => {
    message = wrapRows(messageText, L.msgW, L.msgRows).map((l) => ({ cps: ellipsize(l, L.msgW), fg: messageFg }));
  };

  /** Everything that follows the hero and the language: header, tokens, lines, pane, keys, hints. */
  const build = (): void => {
    revision = textRevision(c);
    const h = hero;
    if (h === null || tree === null || cls === undefined) return;
    const cfg = delveContext(c).config().progression;
    const need = xpForLevel(h.level, cfg);
    const className = contentText(c, 'classes', classId, 'name', cls.name);
    title = ellipsize(` ${t(c, 'mentor.title', { class: className })} `, L.titleW);
    const pts = unspentPoints(h, tree, cfg);
    header = ellipsize(
      t(c, 'mentor.header', { level: h.level, xp: need === Infinity ? t(c, 'mentor.xp_max') : `${Math.floor(h.xp)}/${need}`, points: pts, gold: h.gold }),
      L.headerW,
    );
    hint = ellipsize(t(c, 'mentor.hint', { gold: respecCost(h, cfg) }), L.headerW);
    hint2 = ellipsize(t(c, 'mentor.hint_keys'), L.headerW);
    training = ellipsize(t(c, 'mentor.training'), L.trainW);
    for (const d of drawn) {
      const n = d.node;
      d.token = codes(`[${glyphOf(n)}]${rankOf(h, n.id)}/${n.max}`, L.tokenW);
      d.fg = STATE_FG[stateOf(n)];
    }
    buildLines();
    buildPane();
    buildKeys();
    buildMessage();
  };

  const say = (text: string, fg: number): void => {
    messageText = text;
    messageFg = fg;
  };

  /** Shows what an action did (its message); stores the hero first when the action changed it. */
  const changed = (stored: boolean): void => {
    if (stored && hero !== null && slotIndex >= 0) writeHero(c, slotIndex, hero);
    build();
  };

  const RANK_WHY: Readonly<Record<RankRefusal, CoreKey>> = Object.freeze({
    unknown: 'mentor.why_unknown',
    maxed: 'mentor.why_maxed',
    level: 'mentor.why_level',
    requires: 'mentor.why_requires',
    points: 'mentor.why_points',
  });
  const REFUND_WHY: Readonly<Record<RefundRefusal, CoreKey>> = Object.freeze({
    unknown: 'mentor.why_unknown',
    none: 'mentor.why_none',
    required: 'mentor.why_required',
    gold: 'mentor.why_gold',
    sworn: 'mentor.refund_sworn',
  });

  const take = (): void => {
    const d = drawn[selected];
    if (d === undefined || hero === null) return;
    const cfg = delveContext(c).config().progression;
    const why = rankUp(hero, tree!, d.node.id, cfg);
    if (why !== null) say(t(c, RANK_WHY[why], { level: d.node.minLevel, cost: d.node.cost }), BAD_FG);
    else {
      // A node that brings a companion swears it at once (as loading the hero would).
      recruitFromTree(hero, tree!);
      say(t(c, 'mentor.took', { node: name(d.node), rank: rankOf(hero, d.node.id) }), GOOD_FG);
    }
    changed(why === null);
  };

  /** The node tapped this frame (the tap consumed), or -1. */
  const tappedNode = (input: InputMap): number => {
    const tap = input.peekTap();
    if (tap === null) return -1;
    for (let i = 0; i < drawn.length; i++) {
      const d = drawn[i]!;
      if (tap.row !== d.y || tap.col < d.x || tap.col >= d.x + L.tokenW) continue;
      input.consumeTap();
      return i;
    }
    return -1;
  };

  const refund = (): void => {
    const d = drawn[selected];
    if (d === undefined || hero === null) return;
    const cfg = delveContext(c).config().progression;
    const cost = respecCost(hero, cfg);
    const why = refundRank(hero, tree!, d.node.id, cfg);
    if (why !== null) say(t(c, REFUND_WHY[why], { gold: cost }), BAD_FG);
    else say(t(c, 'mentor.refunded', { node: name(d.node), gold: cost }), GOOD_FG);
    changed(why === null);
  };

  const slot = (i: number): void => {
    const d = drawn[selected];
    if (d === undefined || hero === null) return;
    const sk = d.node.grants.skill;
    let stored = false;
    if (sk === undefined) say(t(c, 'mentor.why_no_skill'), BAD_FG);
    else {
      const was = hero.skillSlots[i] ?? null;
      const why = assignSlot(hero, tree!, i, sk);
      stored = why === null;
      if (why !== null) say(t(c, 'mentor.why_not_known', { skill: skillName(sk) }), BAD_FG);
      else if (was === sk) say(t(c, 'mentor.key_cleared', { key: i + 1 }), TEXT_FG);
      else say(t(c, 'mentor.key_set', { skill: skillName(sk), key: i + 1 }), GOOD_FG);
    }
    changed(stored);
  };

  /** Says where auto-use is learnt when the hero has not bought it. */
  const untrained = (): boolean => {
    if (hero?.conveniences.autoUse !== false) return false;
    api.ui.notice(t(c, 'convenience.need_auto'));
    return true;
  };

  /** Turns the auto-use of the key holding the selected node's skill on or off. */
  const toggleAuto = (): void => {
    const d = drawn[selected];
    if (d === undefined || hero === null || untrained()) return;
    const sk = d.node.grants.skill;
    const i = sk === undefined ? -1 : hero.skillSlots.indexOf(sk);
    if (sk === undefined) say(t(c, 'mentor.why_no_skill'), BAD_FG);
    else if (i < 0) say(t(c, 'mentor.auto_not_slotted', { skill: skillName(sk) }), BAD_FG);
    else {
      const on = !hero.auto.skills[i];
      hero.auto.skills[i] = on;
      say(t(c, on ? 'mentor.auto_on' : 'mentor.auto_off', { skill: skillName(sk), key: i + 1 }), on ? GOOD_FG : TEXT_FG);
    }
    changed(i >= 0);
  };

  const togglePotion = (): void => {
    if (hero === null || untrained()) return;
    hero.auto.potion = !hero.auto.potion;
    say(t(c, hero.auto.potion ? 'mentor.potion_auto_on' : 'mentor.potion_auto_off'), hero.auto.potion ? GOOD_FG : TEXT_FG);
    changed(true);
  };

  const leave = (ctx: ScreenCtx, why: string): void => {
    api.log.warn(`core:mentor: ${why}`);
    ctx.stack.pop();
  };

  return {
    enter(ctx) {
      hero = null;
      messageText = '';
      const slotSave = api.account.activeSlot();
      const index = api.account.activeSlotIndex();
      if (slotSave === null || index === null) return leave(ctx, 'no active character');
      cls = api.registries.get<ClassDef>('classes', slotSave.classId);
      if (cls === undefined) return leave(ctx, `the class "${slotSave.classId}" is not loaded`);
      hero = loadSlotHero(c, slotSave);
      if (hero === null) return leave(ctx, `the hero of "${slotSave.name}" cannot be read`);
      slotIndex = index;
      // A hero not played yet has its class's skills on its keys from the first look at them.
      if (slotClassSkills(hero, cls)) writeHero(c, index, hero);
      classId = slotSave.classId;
      tree = classTree(api.world.registries, classId);
      if (tree.problems.length > 0) api.log.warn(`the skill tree of ${classId}: ${tree.problems.join('; ')}`);
      drawn = tree.nodes.map((node) => ({
        node,
        x: L.x0 + node.pos[0] * L.cellW,
        y: L.y0 + node.pos[1] * L.cellH,
        token: [],
        fg: TEXT_FG,
        move: { up: -1, down: -1, left: -1, right: -1 },
      }));
      // Reading order: row by row, so the cursor starts at the top left.
      drawn.sort((a, b) => a.y - b.y || a.x - b.x);
      neighbours();
      selected = 0;
      if (scene === null) scene = api.sprites.scene({ instances: 1, particles: 1, maxInstances: 1 });
      scene.clear();
      const model = api.sprites.model(MENTOR_SPRITE);
      const mentor = scene.add(model, api.sprites.palette(model));
      mentor.x = L.mentorX;
      mentor.y = L.mentorY;
      mentor.facing = -1;
      build();
      menuStrip(c, TOUCH_ACTIONS);
    },
    resume(ctx) {
      // A sheet spent marks and ranks, or gold: the hero is read again, so what is written next keeps them.
      const slotSave = api.account.activeSlot();
      hero = slotSave === null ? null : loadSlotHero(c, slotSave);
      if (hero === null) return leave(ctx, 'the hero cannot be read again');
      build();
      menuStrip(c, TOUCH_ACTIONS);
    },
    update(ctx) {
      const input = ctx.input;
      input.consumeText();
      if (input.pressed('back')) {
        ctx.stack.pop();
        return;
      }
      // The keys block's companion line (its last) opens the sheet; any other tap takes a rank only on the hint row,
      // and anywhere else does nothing (never a rank of the node under the cursor).
      const sheetTap = hero !== null && tappedRow(input, L.keysX, L.keysY + keys.length - 1, L.keyW, 1) === 0;
      const trainTap = hero !== null && tappedRow(input, L.msgX, L.trainY, L.trainW, 1) === 0;
      // A tap on a node puts the cursor there; a tap on the node under the cursor takes a rank, as the hint row does.
      const nodeTap = hero === null ? -1 : tappedNode(input);
      const again = nodeTap >= 0 && nodeTap === selected;
      if (nodeTap >= 0 && !again) {
        selected = nodeTap;
        buildPane();
      }
      const hintTap = swallowTap(input, hintRow(c.api.world.grid.rows)) || again;
      if (hero === null) return;
      if (sheetTap || input.pressed(COMPANION_ACTION)) {
        ctx.stack.push(COMPANION_SCREEN);
        return;
      }
      if (trainTap || input.pressed('speed')) {
        ctx.stack.push(TRAINING_SCREEN);
        return;
      }
      scene?.step(rng, onEvent);
      const d = drawn[selected];
      let moved = -1;
      if (d !== undefined) {
        if (input.pressed('up')) moved = d.move.up;
        else if (input.pressed('down')) moved = d.move.down;
        else if (input.pressed('left')) moved = d.move.left;
        else if (input.pressed('right')) moved = d.move.right;
      }
      if (moved >= 0) {
        selected = moved;
        buildPane();
      }
      if (hintTap || input.pressed('confirm')) take();
      else if (input.pressed('delete')) refund();
      else if (input.pressed(AUTO_ACTION)) toggleAuto();
      else if (input.pressed(POTION_ACTION)) togglePotion();
      else
        for (let i = 0; i < SKILL_SLOTS; i++)
          if (input.pressed(SKILL_ACTIONS[i]!)) {
            slot(i);
            break;
          }
    },
    draw(_ctx, g: GridBuffer) {
      if (hero === null) return;
      if (textRevision(c) !== revision) build();
      drawFrame(g, title, hint);
      put(g, 2, L.hint2Y, hint2, LABEL_FG);
      put(g, L.headerX, L.headerY, header, ACCENT_FG);
      for (let i = 0; i < lineCells.length; i += 4) g.set(lineCells[i]!, lineCells[i + 1]!, lineCells[i + 2]!, lineCells[i + 3]!);
      for (let i = 0; i < drawn.length; i++) {
        const d = drawn[i]!;
        put(g, d.x, d.y, d.token, d.fg);
        if (i === selected) highlight(g, d.x, d.y, L.tokenW, CURSOR_BG);
      }
      box(g, L.paneX, L.paneY, L.paneW, L.paneH, undefined, FRAME_FG);
      for (let i = 0; i < pane.length; i++) put(g, L.paneX + 2, L.paneY + 1 + i, pane[i]!.cps, pane[i]!.fg);
      for (let i = 0; i < keys.length; i++) {
        const line = keys[i]!;
        put(g, L.keysX, L.keysY + i, line.cps, line.fg);
        if (line.auto === true && line.cps[1] === SPACE) g.set(L.keysX + 1, L.keysY + i, AUTO_MARK, LOOK.torch);
      }
      for (let i = 0; i < message.length; i++) put(g, L.msgX, L.keysY + 1 + i, message[i]!.cps, message[i]!.fg);
      put(g, L.msgX, L.trainY, training, ACCENT_FG);
      scene?.draw(g);
    },
    exit() {
      scene?.clear();
    },
  };
}
