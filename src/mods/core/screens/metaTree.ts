/**
 * `core:meta_tree` (Upgrades): the active character's class tree. Nodes sit at their `pos` on a canvas,
 * joined to their prerequisites by box-drawing lines, each labelled with its name. Arrows move to the
 * nearest node in that direction (a connected one first); a panel shows the highlighted node's name,
 * description, cost and why it cannot be bought. Confirm buys it and requests a save; `back` returns.
 */

import { box, type Screen, type SlotSave } from '@openascii/sdk';
import { buyNode, canBuy, missingRequires, nodeKey, owns, treeOf, type Tree } from '../meta/tree';
import type { Core } from '../run/context';
import type { ClassDef } from '../run/defs';
import { ACCENT_FG, BAD_FG, CURSOR_BG, DIM_FG, FRAME_FG, GOOD_FG, LABEL_FG, TEXT_FG, drawFrame } from './frame';
import { contentText, localized, t } from '../strings';
import { codes, highlight, put, wrap } from './text';

const CANVAS_X = 2;
const CANVAS_Y = 4;
const NODE_W = 3;
/** Cells between a node's box and its label. */
const LABEL_GAP = 1;
const LABEL_MAX = 8;
const PANEL_X = 56;
const PANEL_Y = 3;
const PANEL_W = 22;
const PANEL_H = 22;
const LINE_FG = 0x4a4a5a;
const AFFORD_FG = ACCENT_FG;
const COSTLY_FG = 0xa0a0a0;
const SPACE = 32;
/** A row is about twice as tall as a column is wide: row distances count double when choosing a neighbour. */
const ROW_ASPECT = 2;

const N = 1;
const E = 2;
const S = 4;
const W = 8;
/** Box-drawing glyph per N/E/S/W mask. */
const LINE_GLYPH: readonly string[] = [' ', '│', '─', '└', '│', '│', '┌', '├', '─', '┘', '─', '┴', '┐', '┤', '┬', '┼'];

/** Canvas size of a tree: room for every node, its label and its connectors. */
export function canvasSize(tree: Tree): { w: number; h: number } {
  let w = 0;
  let h = 0;
  for (const n of tree.nodes) {
    w = Math.max(w, n.pos[0] + NODE_W + LABEL_GAP + LABEL_MAX + 1);
    h = Math.max(h, n.pos[1] + 1);
  }
  return { w, h };
}

/**
 * Connector directions per canvas cell (N=1, E=2, S=4, W=8): from each prerequisite's centre down to the
 * row two above its dependent, across to the dependent's centre column, and down into it.
 */
export function connectorMask(tree: Tree, w: number, h: number): Uint8Array {
  const mask = new Uint8Array(w * h);
  const link = (x0: number, y0: number, x1: number, y1: number): void => {
    if (x1 === x0 + 1) {
      mask[y0 * w + x0]! |= E;
      mask[y1 * w + x1]! |= W;
    } else if (x1 === x0 - 1) {
      mask[y0 * w + x0]! |= W;
      mask[y1 * w + x1]! |= E;
    } else if (y1 === y0 + 1) {
      mask[y0 * w + x0]! |= S;
      mask[y1 * w + x1]! |= N;
    } else {
      mask[y0 * w + x0]! |= N;
      mask[y1 * w + x1]! |= S;
    }
  };
  const byId = new Map(tree.nodes.map((n) => [n.id, n]));
  for (const child of tree.nodes) {
    const cx = child.pos[0] + 1;
    const cy = child.pos[1];
    for (const r of child.requires) {
      const parent = byId.get(r)!;
      let x = parent.pos[0] + 1;
      let y = parent.pos[1];
      const mid = Math.max(y + 1, cy - 2);
      const path: [number, number][] = [];
      while (y < mid) path.push([x, ++y]);
      while (x !== cx) path.push([(x += Math.sign(cx - x)), y]);
      while (y < cy) path.push([x, ++y]);
      let px = parent.pos[0] + 1;
      let py = parent.pos[1];
      for (const [nx, ny] of path) {
        if (nx >= 0 && nx < w && ny >= 0 && ny < h && px >= 0 && px < w && py >= 0 && py < h) link(px, py, nx, ny);
        px = nx;
        py = ny;
      }
    }
  }
  return mask;
}

/**
 * The node to move to from node `from` in direction (dx, dy): among nodes lying that way, prerequisites
 * (moving up) or dependents (moving down) first, then the nearest on screen (rows counted `ROW_ASPECT` times a
 * column; distance along + twice the distance across).
 * Returns `from` when there is none.
 */
export function nearestNode(tree: Tree, from: number, dx: number, dy: number): number {
  const a = tree.nodes[from]!;
  let best = from;
  let bestScore = Infinity;
  for (let i = 0; i < tree.nodes.length; i++) {
    if (i === from) continue;
    const b = tree.nodes[i]!;
    const ox = b.pos[0] - a.pos[0];
    const oy = (b.pos[1] - a.pos[1]) * ROW_ASPECT;
    const along = ox * dx + oy * dy;
    if (along <= 0) continue;
    const across = Math.abs(dx !== 0 ? oy : ox);
    const linked = (dy > 0 && b.requires.includes(a.id)) || (dy < 0 && a.requires.includes(b.id));
    const score = (linked ? 0 : 1e6) + along + 2 * across;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

export function metaTreeScreen(c: Core): Omit<Screen, 'id'> {
  const strings = localized(c, () => ({
    hint: codes(t(c, 'tree.hint'), 76),
    none: codes(t(c, 'tree.none'), 70),
    legend: [t(c, 'tree.legend_owned'), t(c, 'tree.legend_afford'), t(c, 'tree.legend_costly'), t(c, 'tree.legend_locked')].map((s) => codes(s, 20)),
  }));
  const legendFg = [GOOD_FG, AFFORD_FG, COSTLY_FG, DIM_FG];
  let tree: Tree | undefined;
  let slot: SlotSave | null = null;
  let title: number[] = [];
  let currency: number[] = [];
  let cw = 0;
  let ch = 0;
  let mask: Uint8Array = new Uint8Array(0);
  let glyphs = new Uint32Array(0);
  let colors = new Uint32Array(0);
  let cursor = 0;
  let panel: number[][] = [];
  let panelFg: number[] = [];

  /** Node `n`'s `name` or `desc` in the player's language. */
  const nodeText = (n: Tree['nodes'][number], field: 'name' | 'desc'): string => contentText(c, 'trees', nodeKey(tree!, n.id), field, n[field]);

  const statusFg = (id: string): number => {
    const check = canBuy(tree!, slot!, id);
    if (check.ok) return AFFORD_FG;
    if (check.reason === 'owned') return GOOD_FG;
    return check.reason === 'cost' ? COSTLY_FG : DIM_FG;
  };

  /** Renders lines, nodes and labels into the canvas buffers (on enter and after each purchase). */
  const render = (): void => {
    const tr = tree!;
    glyphs.fill(SPACE);
    colors.fill(LINE_FG);
    for (let i = 0; i < mask.length; i++) if (mask[i] !== 0) glyphs[i] = LINE_GLYPH[mask[i]!]!.codePointAt(0)!;
    const occupied = (x: number, y: number): boolean => x >= cw || glyphs[y * cw + x] !== SPACE;
    for (const n of tr.nodes) {
      const [x, y] = n.pos;
      const fg = statusFg(n.id);
      const check = canBuy(tr, slot!, n.id);
      const mark = !check.ok && check.reason === 'owned' ? '◆' : !check.ok && check.reason === 'requires' ? '·' : '◇';
      const cells = ['[', mark, ']'];
      for (let k = 0; k < NODE_W; k++) {
        glyphs[y * cw + x + k] = cells[k]!.codePointAt(0)!;
        colors[y * cw + x + k] = fg;
      }
    }
    for (const n of tr.nodes) {
      const [x, y] = n.pos;
      const lx = x + NODE_W + LABEL_GAP;
      // Free cells after the box, keeping one blank before whatever comes next.
      let room = 0;
      while (room <= LABEL_MAX && !occupied(lx + room, y)) room++;
      const label = codes(nodeText(n, 'name'), Math.min(LABEL_MAX, room - 1));
      const fg = owns(tr, slot!, n.id) ? GOOD_FG : TEXT_FG;
      for (let k = 0; k < label.length; k++) {
        glyphs[y * cw + lx + k] = label[k]!;
        colors[y * cw + lx + k] = fg;
      }
    }
    currency = codes(` ✦ ${slot!.metaCurrency} `, 20);
  };

  const describe = (): void => {
    const tr = tree!;
    const n = tr.nodes[cursor]!;
    const lines: [string, number][] = [[nodeText(n, 'name'), ACCENT_FG], ['', 0]];
    for (const l of wrap(nodeText(n, 'desc'), PANEL_W - 4)) lines.push([l, TEXT_FG]);
    lines.push(['', 0], [t(c, 'tree.cost', { n: n.cost }), LABEL_FG], ['', 0]);
    const check = canBuy(tr, slot!, n.id);
    if (check.ok) lines.push([t(c, 'tree.buy'), AFFORD_FG]);
    else if (check.reason === 'owned') lines.push([t(c, 'tree.owned'), GOOD_FG]);
    else if (check.reason === 'cost') lines.push([t(c, 'tree.cost_short'), BAD_FG]);
    else {
      const names = missingRequires(tr, slot!, n.id).map((m) => nodeText(m, 'name')).join(', ');
      for (const l of wrap(`${t(c, 'tree.requires')} ${names}`, PANEL_W - 4)) lines.push([l, BAD_FG]);
    }
    panel = lines.map(([l]) => codes(l, PANEL_W - 4));
    panelFg = lines.map(([, fg]) => fg);
  };

  return {
    enter() {
      slot = c.api.account.activeSlot();
      const cls = slot === null ? undefined : c.api.registries.get<ClassDef>('classes', slot.classId);
      tree = cls === undefined ? undefined : treeOf(c.api.world.registries, cls.tree);
      const who =
        slot === null ? '' : cls === undefined ? slot.name : t(c, 'tree.who', { name: slot.name, class: contentText(c, 'classes', slot.classId, 'name', cls.name) });
      title = codes(` ${t(c, 'tree.title')} · ${who} `, 60);
      if (tree === undefined || slot === null) return;
      ({ w: cw, h: ch } = canvasSize(tree));
      mask = connectorMask(tree, cw, ch);
      glyphs = new Uint32Array(cw * ch);
      colors = new Uint32Array(cw * ch);
      const firstAffordable = tree.nodes.findIndex((n) => canBuy(tree!, slot!, n.id).ok);
      cursor = firstAffordable >= 0 ? firstAffordable : 0;
      render();
      describe();
    },
    update(ctx) {
      const input = ctx.input;
      input.consumeText();
      if (input.pressed('back')) {
        ctx.stack.pop();
        return;
      }
      if (tree === undefined || slot === null) return;
      const before = cursor;
      if (input.pressed('up')) cursor = nearestNode(tree, cursor, 0, -1);
      else if (input.pressed('down')) cursor = nearestNode(tree, cursor, 0, 1);
      else if (input.pressed('left')) cursor = nearestNode(tree, cursor, -1, 0);
      else if (input.pressed('right')) cursor = nearestNode(tree, cursor, 1, 0);
      else if (input.pressed('confirm') && canBuy(tree, slot, tree.nodes[cursor]!.id).ok) {
        buyNode(tree, slot, tree.nodes[cursor]!.id);
        c.api.account.requestSave();
        render();
        describe();
      }
      if (cursor !== before) describe();
    },
    draw(_ctx, g) {
      const { hint, none, legend } = strings();
      drawFrame(g, title, hint);
      if (tree === undefined || slot === null) {
        put(g, CANVAS_X, CANVAS_Y, none, TEXT_FG);
        return;
      }
      put(g, g.cols - 3 - currency.length, 0, currency, ACCENT_FG);
      for (let y = 0; y < ch; y++)
        for (let x = 0; x < cw; x++) g.set(CANVAS_X + x, CANVAS_Y + y, glyphs[y * cw + x]!, colors[y * cw + x]!);
      const node = tree.nodes[cursor]!;
      highlight(g, CANVAS_X + node.pos[0], CANVAS_Y + node.pos[1], NODE_W, CURSOR_BG);
      g.set(CANVAS_X + node.pos[0], CANVAS_Y + node.pos[1], '['.codePointAt(0)!, 0xffffff, CURSOR_BG);
      g.set(CANVAS_X + node.pos[0] + 2, CANVAS_Y + node.pos[1], ']'.codePointAt(0)!, 0xffffff, CURSOR_BG);
      let lx = CANVAS_X;
      const ly = g.rows - 4;
      for (let i = 0; i < legend.length; i++) {
        put(g, lx, ly, legend[i]!, legendFg[i]!);
        lx += legend[i]!.length + 3;
      }
      box(g, PANEL_X, PANEL_Y, PANEL_W, PANEL_H, undefined, FRAME_FG);
      for (let i = 0; i < panel.length && i < PANEL_H - 2; i++) put(g, PANEL_X + 2, PANEL_Y + 1 + i, panel[i]!, panelFg[i]!);
    },
  };
}
