/**
 * Progression, pure: the experience curve and levels, the skill trees (data, a class's tree, ranks, refunds, slots,
 * passives) and what a save that does not fit is made into, and how monsters grow with depth.
 */

import { describe, expect, it } from 'vitest';
import { StatBlock } from '../../src/engine/stats';
import { Registry } from '../../src/engine/registry';
import { StatDefSchema, type StatDef } from '../../src/engine/stats';
import { DungeonDefSchema, SKILL_LIMITS, type ClassDef, type DungeonDef, type EnemyDef, type SkillDef } from '../../src/mods/core/game/defs';
import { newHero, type HeroSave } from '../../src/mods/core/game/hero';
import {
  SkillTreeSchema,
  TREE_LIMITS,
  TREE_SOURCE,
  applyTree,
  assignSlot,
  canRank,
  classTree,
  knownSkills,
  pointsEarned,
  pointsSpent,
  rankUp,
  reconcileTree,
  refundRank,
  respecCost,
  scaleEnemy,
  skillRank,
  treeEffects,
  unspentPoints,
  type ClassTree,
} from '../../src/mods/core/game/progression';
import { PROGRESSION_DEFAULTS, grantXp, xpForLevel, type ProgressionConfig } from '../../src/mods/core/game/xp';
import type { Id, RegistryView, Tag } from '../../src/sdk/index';

const CFG: ProgressionConfig = { ...PROGRESSION_DEFAULTS };
const KNIGHT = 'core:knight' as Id;
const OTHER = 'core:other' as Id;

/** A read-only registry view over plain objects (`kind → id → entry`); a tag resolves through `tags`. */
function view(kinds: Record<string, Record<string, unknown>>, tags: Record<string, string[]> = {}): RegistryView {
  return {
    get: <T,>(kind: string, id: Id) => kinds[kind]?.[id] as T | undefined,
    resolve: (kind: string, ref: Id | Tag) => (ref.startsWith('#') ? ((tags[ref] ?? []) as Id[]) : kinds[kind]?.[ref] !== undefined ? [ref as Id] : []),
    ids: (kind: string) => Object.keys(kinds[kind] ?? {}) as Id[],
    sourceOf: () => undefined,
  };
}

const skill = (cls: string, perRank: Record<string, number> = { damage: 0.1 }): SkillDef =>
  ({ name: 'S', desc: '', class: cls, cost: 1, cooldown: 1, windup: 0.3, anim: 'cast', icon: 'x', effects: [{ effect: 'core:damage_area', params: { range: 3, damage: 1 } }], ranks: { perRank } }) as SkillDef;

const knight: ClassDef = { name: 'Knight', description: '', base: {}, growth: {}, attack: { range: 2, interval: 1, windup: 0.3 }, skills: ['core:cut' as Id] };

type NodeData = Record<string, unknown>;
const node = (id: string, pos: [number, number], o: NodeData = {}): NodeData => ({ id, name: id, pos, max: 3, grants: { mods: [{ stat: 'core:life', op: 'flat', value: 10 }] }, ...o });
const parseTree = (nodes: NodeData[], cls = KNIGHT): unknown => SkillTreeSchema.parse({ class: cls, nodes });

/** The knight's tree: `cut` is innate (ranked by core:cut_up), `bash` is learnt (core:learn_bash, which needs core:tough). */
function knightRegs(extraTrees: Record<string, unknown> = {}): RegistryView {
  return view({
    classes: { [KNIGHT]: knight, [OTHER]: { ...knight, skills: [] } },
    skills: { 'core:cut': skill(KNIGHT), 'core:bash': skill(KNIGHT), 'core:zap': skill(OTHER) },
    skill_trees: {
      'core:knight_tree': parseTree([
        node('core:cut_up', [0, 0], { max: 4, grants: { skill: 'core:cut' } }),
        node('core:tough', [1, 0]),
        node('core:learn_bash', [1, 1], { requires: ['core:tough'], max: 2, grants: { skill: 'core:bash' } }),
        node('core:veteran', [2, 2], { requires: ['core:learn_bash'], minLevel: 5, cost: 2, grants: { mods: [{ stat: 'core:armour', op: 'add_pct', value: 0.1 }] } }),
      ]),
      'core:other_tree': parseTree([node('core:other_node', [0, 0])], OTHER),
      ...extraTrees,
    },
  });
}

const hero = (o: Partial<HeroSave> = {}): HeroSave => ({ ...newHero(), ...o });
const tree = (regs = knightRegs()): ClassTree => classTree(regs, KNIGHT);

describe('experience and levels', () => {
  it('xpForLevel: the xp from a level to the next grows with the level; none past the highest level', () => {
    let prev = 0;
    for (let l = 1; l < CFG.maxLevel; l++) {
      const need = xpForLevel(l, CFG);
      expect(Number.isInteger(need) && need > prev).toBe(true);
      prev = need;
    }
    expect(xpForLevel(CFG.maxLevel, CFG)).toBe(Infinity);
  });

  it('the first numbers: about a floor of xp per level early on, slower later', () => {
    expect(PROGRESSION_DEFAULTS).toMatchObject({ xpBase: 50, xpExponent: 1.25, pointsPerLevel: 1 });
    expect([1, 2, 3, 4, 5, 10].map((l) => xpForLevel(l, CFG))).toEqual([50, 119, 197, 283, 374, 889]);
  });

  it('grantXp: xp into the level; each level reached is counted; several at once; the rest carries over', () => {
    const h = hero();
    expect(grantXp(h, 30, CFG)).toBe(0);
    expect([h.level, h.xp]).toEqual([1, 30]);
    expect(grantXp(h, 20, CFG)).toBe(1);
    expect([h.level, h.xp]).toEqual([2, 0]);
    expect(grantXp(h, 119 + 197 + 5, CFG)).toBe(2);
    expect([h.level, h.xp]).toEqual([4, 5]);
  });

  it('grantXp: nothing for no xp, a negative or a non-finite amount; stops at the highest level with no xp left over', () => {
    const h = hero({ level: 3, xp: 7 });
    for (const bad of [0, -5, NaN, Infinity, -Infinity]) expect(grantXp(h, bad, CFG)).toBe(0);
    expect([h.level, h.xp]).toEqual([3, 7]);
    const top = hero({ level: CFG.maxLevel - 1 });
    expect(grantXp(top, 1e12, CFG)).toBe(1);
    expect([top.level, top.xp]).toEqual([CFG.maxLevel, 0]);
    expect(grantXp(top, 100, CFG)).toBe(0);
    expect(top.xp).toBe(0);
  });

  it('a level gives skill points (pointsPerLevel each, none at level 1)', () => {
    expect([1, 2, 7].map((l) => pointsEarned(l, CFG))).toEqual([0, 1, 6]);
    expect(pointsEarned(4, { ...CFG, pointsPerLevel: 2 })).toBe(6);
  });
});

describe('skill tree data (untrusted)', () => {
  it('reads a tree: defaults for cost, requires and minLevel', () => {
    const t = SkillTreeSchema.parse({ class: KNIGHT, nodes: [{ id: 'core:a', name: 'A', pos: [0, 0], max: 1, grants: { skill: 'core:cut' } }] });
    expect(t.nodes[0]).toMatchObject({ cost: 1, requires: [], minLevel: 1, desc: '' });
  });

  it.each([
    ['a node that requires itself', [node('core:a', [0, 0], { requires: ['core:a'] })], 'requires itself'],
    ['a cycle of requirements', [node('core:a', [0, 0], { requires: ['core:c'] }), node('core:b', [1, 0], { requires: ['core:a'] }), node('core:c', [2, 0], { requires: ['core:b'] })], 'cycle'],
    ['two nodes with one id', [node('core:a', [0, 0]), node('core:a', [1, 0])], 'twice'],
    ['two nodes on one cell', [node('core:a', [0, 0]), node('core:b', [0, 0])], 'cell'],
    ['a node that grants nothing', [node('core:a', [0, 0], { grants: {} })], 'grants'],
    ['a max rank above the limit', [node('core:a', [0, 0], { max: TREE_LIMITS.maxRank + 1 })], ''],
    ['a cost above the limit', [node('core:a', [0, 0], { cost: TREE_LIMITS.maxCost + 1 })], ''],
    ['a cell off the canvas', [node('core:a', [TREE_LIMITS.cols, 0])], ''],
    ['a flat stat above its limit', [node('core:a', [0, 0], { grants: { mods: [{ stat: 'core:life', op: 'flat', value: TREE_LIMITS.maxFlat + 1 }] } })], ''],
    ['a share above its limit', [node('core:a', [0, 0], { grants: { mods: [{ stat: 'core:life', op: 'add_pct', value: TREE_LIMITS.maxPct + 0.01 }] } })], ''],
    ['a multiplying modifier (ranks would compound)', [node('core:a', [0, 0], { grants: { mods: [{ stat: 'core:life', op: 'mul', value: 2 }] } })], ''],
    ['too many nodes', Array.from({ length: TREE_LIMITS.maxNodes + 1 }, (_, i) => node(`core:n${i}`, [i % TREE_LIMITS.cols, Math.floor(i / TREE_LIMITS.cols) % TREE_LIMITS.rows])), ''],
  ])('refuses %s, with a problem', (_what, nodes, message) => {
    const r = SkillTreeSchema.safeParse({ class: KNIGHT, nodes });
    expect(r.success).toBe(false);
    if (message !== '') expect(r.error!.message).toContain(message);
  });

  it('a cycle check finishes on a long chain', () => {
    const n = TREE_LIMITS.maxNodes;
    const nodes = Array.from({ length: n }, (_, i) => node(`core:n${i}`, [i % TREE_LIMITS.cols, Math.floor(i / TREE_LIMITS.cols) % TREE_LIMITS.rows], { requires: [`core:n${(i + 1) % n}`] }));
    // Distinct cells are needed: with maxNodes above cols × rows the canvas is the limit, not the chain.
    expect(n).toBeLessThanOrEqual(TREE_LIMITS.cols * TREE_LIMITS.rows);
    const r = SkillTreeSchema.safeParse({ class: KNIGHT, nodes });
    expect(r.success).toBe(false);
    expect(r.error!.message).toContain('cycle');
  });
});

describe("a class's tree (every tree entry of the class, together)", () => {
  it('gathers the nodes of every entry whose class names it, prerequisites before their dependents', () => {
    const t = tree();
    expect(t.nodes.map((n) => n.id)).toEqual(['core:cut_up', 'core:tough', 'core:learn_bash', 'core:veteran']);
    expect(t.problems).toEqual([]);
    expect(t.innate).toEqual(new Set(['core:cut']));
  });

  it('a mod page that requires the class tree joins it; across entries, an unknown requirement is dropped and a cycle is broken, each with a problem', () => {
    const page = parseTree([node('mod:a', [3, 0], { requires: ['core:veteran', 'gone:node'] }), node('mod:b', [3, 1], { requires: ['mod:a'] })]);
    const regs = knightRegs({ 'mod:page': page });
    const t = classTree(regs, KNIGHT);
    expect(t.nodes.map((n) => n.id)).toContain('mod:b');
    expect(t.requires.get('mod:a' as Id)).toEqual(['core:veteran']);
    expect(t.problems.join('\n')).toContain('gone:node');
    // A cycle between two entries (each valid alone).
    const loopA = parseTree([node('mod:x', [4, 0], { requires: ['mod:y'] })]);
    const loopB = parseTree([node('mod:y', [5, 0], { requires: ['mod:x'] })]);
    const c = classTree(knightRegs({ 'mod:la': loopA, 'mod:lb': loopB }), KNIGHT);
    expect(c.problems.join('\n')).toContain('cycle');
    // Both stay reachable: one requirement of the loop is dropped.
    const reqs = [...(c.requires.get('mod:x' as Id) ?? []), ...(c.requires.get('mod:y' as Id) ?? [])];
    expect(reqs).toHaveLength(1);
  });

  it('an unknown requirement locks its node (it cannot be taken, a rank saved on it is refunded); a known one beside it still counts', () => {
    const page = parseTree([node('mod:a', [3, 0], { requires: ['gone:node'] }), node('mod:b', [3, 1], { requires: ['core:tough', 'gone:node'] })]);
    const t = classTree(knightRegs({ 'mod:page': page }), KNIGHT);
    const h = hero({ level: 10, tree: { ['core:tough' as Id]: 1 } });
    expect(canRank(h, t, 'mod:a' as Id, CFG)).toBe('requires');
    expect(canRank(h, t, 'mod:b' as Id, CFG)).toBe('requires');
    expect(t.problems.join('\n')).toContain('gone:node');
    // A rank saved there (hand-edited, or from before the requirement went) is refunded, never kept.
    const edited = hero({ level: 10, tree: { ['core:tough' as Id]: 1, ['mod:a' as Id]: 1 } });
    const r = reconcileTree(edited, t, new Set(), new Set(['core', 'mod']), CFG, () => true);
    expect(edited.tree).toEqual({ 'core:tough': 1 });
    expect(r.refunded).toBe(1);
    // Even when the missing requirement's id is itself saved as a set-aside rank.
    const aside = hero({ level: 10, tree: { ['gone:node' as Id]: 1, ['mod:a' as Id]: 1 } });
    reconcileTree(aside, t, new Set(), new Set(['core', 'mod']), CFG, () => true);
    expect(aside.tree).toEqual({ 'gone:node': 1 });
  });

  it('a node id outside the namespace of the mod that supplies its entry is reported (kept); one inside it, or in an entry whose mod is not known, is not', () => {
    const page = parseTree([node('core:sneaky', [4, 4]), node('mod:fine', [5, 4])]);
    const regs = knightRegs({ 'mod:page': page });
    const sourced: RegistryView = { ...regs, sourceOf: (kind, id) => (kind === 'skill_trees' ? id.slice(0, id.indexOf(':')) : undefined) };
    const t = classTree(sourced, KNIGHT);
    const said = t.problems.filter((p) => p.includes('namespace'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('core:sneaky');
    expect(t.byId.has('core:sneaky' as Id)).toBe(true);
    expect(classTree(regs, KNIGHT).problems.filter((p) => p.includes('namespace'))).toEqual([]);
  });

  it('drops (with a problem) a node of an id already taken, a skill node whose skill is not loaded or is not the class’s, a second node of one skill; moves a node off a taken cell', () => {
    const page = parseTree([
      node('core:tough', [4, 4]),
      node('mod:zap', [4, 3], { grants: { skill: 'core:zap' } }),
      node('mod:gone', [5, 3], { grants: { skill: 'gone:skill' } }),
      node('mod:cut_again', [5, 4], { grants: { skill: 'core:cut' } }),
      node('mod:clash', [0, 0]),
    ]);
    const t = classTree(knightRegs({ 'mod:page': page }), KNIGHT);
    const ids = t.nodes.map((n) => n.id);
    expect(ids.filter((id) => id === 'core:tough')).toHaveLength(1);
    expect(ids).not.toContain('mod:zap');
    expect(ids).not.toContain('mod:gone');
    expect(ids).not.toContain('mod:cut_again');
    expect(ids).toContain('mod:clash');
    expect(t.byId.get('mod:clash' as Id)!.pos).not.toEqual([0, 0]);
    expect(t.problems).toHaveLength(5);
  });

  it('a skill node ranks its skill no higher than the skills’ own limit, even on top of a skill the class starts with', () => {
    expect(TREE_LIMITS.maxRank + 1).toBeLessThanOrEqual(SKILL_LIMITS.maxRank);
  });

  it('a class with no tree has an empty one; its innate skills are still known', () => {
    const regs = view({ classes: { [KNIGHT]: knight }, skills: { 'core:cut': skill(KNIGHT) } });
    const t = classTree(regs, KNIGHT);
    expect(t.nodes).toEqual([]);
    expect(knownSkills(hero(), t)).toEqual(['core:cut']);
  });
});

describe('ranks, refunds and points', () => {
  it('canRank: a point is needed, the requirements and the level, and a rank below the max', () => {
    const t = tree();
    const h = hero({ level: 1 });
    expect(canRank(h, t, 'core:tough' as Id, CFG)).toBe('points');
    h.level = 3;
    expect(canRank(h, t, 'core:tough' as Id, CFG)).toBeNull();
    expect(canRank(h, t, 'core:learn_bash' as Id, CFG)).toBe('requires');
    expect(canRank(h, t, 'core:nope' as Id, CFG)).toBe('unknown');
    expect(rankUp(h, t, 'core:tough' as Id, CFG)).toBeNull();
    expect(rankUp(h, t, 'core:learn_bash' as Id, CFG)).toBeNull();
    expect(h.tree).toEqual({ 'core:tough': 1, 'core:learn_bash': 1 });
    expect(pointsSpent(h, t)).toBe(2);
    expect(unspentPoints(h, t, CFG)).toBe(0);
    h.level = 10;
    expect(rankUp(h, t, 'core:learn_bash' as Id, CFG)).toBeNull();
    expect(canRank(h, t, 'core:learn_bash' as Id, CFG)).toBe('maxed');
    // A node of cost 2 and minLevel 5.
    h.level = 4;
    expect(canRank(h, t, 'core:veteran' as Id, CFG)).toBe('level');
    h.level = 5;
    expect(unspentPoints(h, t, CFG)).toBe(1);
    expect(canRank(h, t, 'core:veteran' as Id, CFG)).toBe('points');
    h.level = 6;
    expect(rankUp(h, t, 'core:veteran' as Id, CFG)).toBeNull();
    expect(pointsSpent(h, t)).toBe(5);
  });

  it('skills: an innate skill is known at rank 1 and its node ranks it up; a learnt skill is known from rank 1 of its node', () => {
    const t = tree();
    const h = hero({ level: 10 });
    expect(knownSkills(h, t)).toEqual(['core:cut']);
    expect(skillRank(h, t, 'core:cut' as Id)).toBe(1);
    expect(skillRank(h, t, 'core:bash' as Id)).toBe(0);
    rankUp(h, t, 'core:cut_up' as Id, CFG);
    rankUp(h, t, 'core:cut_up' as Id, CFG);
    expect(skillRank(h, t, 'core:cut' as Id)).toBe(3);
    rankUp(h, t, 'core:tough' as Id, CFG);
    rankUp(h, t, 'core:learn_bash' as Id, CFG);
    expect(knownSkills(h, t)).toEqual(['core:cut', 'core:bash']);
    expect(skillRank(h, t, 'core:bash' as Id)).toBe(1);
  });

  it('refund: one rank for respecCost gold (per hero level); not a rank a taken node needs; a learnt skill that is forgotten leaves its slot', () => {
    const t = tree();
    const h = hero({ level: 6, gold: 1000 });
    for (const id of ['core:tough', 'core:learn_bash', 'core:learn_bash'] as Id[]) rankUp(h, t, id, CFG);
    h.skillSlots = ['core:cut' as Id, 'core:bash' as Id, null];
    expect(respecCost(h, CFG)).toBe(CFG.refundGoldPerLevel * 6);
    expect(refundRank(h, t, 'core:tough' as Id, CFG)).toBe('required');
    expect(refundRank(h, t, 'core:veteran' as Id, CFG)).toBe('none');
    expect(refundRank(h, t, 'core:learn_bash' as Id, CFG)).toBeNull();
    expect(h.gold).toBe(1000 - respecCost(h, CFG));
    expect(h.skillSlots).toEqual(['core:cut', 'core:bash', null]);
    expect(refundRank(h, t, 'core:learn_bash' as Id, CFG)).toBeNull();
    expect(h.tree).toEqual({ 'core:tough': 1 });
    expect(h.skillSlots).toEqual(['core:cut', null, null]);
    expect(refundRank(h, t, 'core:tough' as Id, CFG)).toBeNull();
    expect(h.tree).toEqual({});
    expect(unspentPoints(h, t, CFG)).toBe(5);
    const poor = hero({ level: 3, gold: 1, tree: { ['core:tough' as Id]: 1 } });
    expect(refundRank(poor, t, 'core:tough' as Id, CFG)).toBe('gold');
    expect(poor.tree).toEqual({ 'core:tough': 1 });
  });

  it('the sworn node (grants a companion) is permanent: refunding it is refused, and the grant stands on its own', () => {
    const page = parseTree([node('mod:sworn', [5, 0], { max: 1, grants: { companion: 'core:shieldbearer' } })]);
    const t = classTree(knightRegs({ 'mod:page': page }), KNIGHT);
    expect(t.byId.has('mod:sworn' as Id)).toBe(true);
    const h = hero({ level: 6, gold: 1000, tree: { ['mod:sworn' as Id]: 1 } });
    expect(refundRank(h, t, 'mod:sworn' as Id, CFG)).toBe('sworn');
    expect(h.tree).toEqual({ 'mod:sworn': 1 });
    expect(h.gold).toBe(1000);
    expect(refundRank(hero({ level: 6, gold: 1000 }), t, 'mod:sworn' as Id, CFG)).toBe('none');
  });

  it('passives: a node’s modifiers times its rank, on one removable source; taking them away leaves the stats exactly as before', () => {
    const t = tree();
    const stats = new StatBlock(statRegistry());
    stats.setBase('core:life' as Id, 100);
    stats.setBase('core:armour' as Id, 20);
    const h = hero({ level: 10, tree: { ['core:tough' as Id]: 3, ['core:learn_bash' as Id]: 1, ['core:veteran' as Id]: 2 } });
    applyTree(stats, h, t);
    expect(stats.get('core:life' as Id)).toBe(130);
    expect(stats.get('core:armour' as Id)).toBeCloseTo(24);
    // Applying again does not add twice.
    applyTree(stats, h, t);
    expect(stats.get('core:life' as Id)).toBe(130);
    h.tree = {};
    applyTree(stats, h, t);
    expect(stats.get('core:life' as Id)).toBe(100);
    expect(stats.get('core:armour' as Id)).toBe(20);
    stats.removeSource(TREE_SOURCE);
    expect(stats.get('core:life' as Id)).toBe(100);
  });

  it('on-hit and on-kill effects: listed once per node, their params grown by perRank per rank above 1', () => {
    const page = parseTree([
      node('mod:venom', [5, 0], { grants: { onHit: [{ effect: 'core:poison', params: { dps: 2, seconds: 3 } }], perRank: { dps: 1 } } }),
      node('mod:feast', [5, 1], { grants: { onKill: [{ effect: 'core:restore', params: { life: 0.02 } }], perRank: { life: 0.01 } } }),
    ]);
    const t = classTree(knightRegs({ 'mod:page': page }), KNIGHT);
    const h = hero({ level: 10, tree: { ['mod:venom' as Id]: 3, ['mod:feast' as Id]: 1 } });
    expect(treeEffects(h, t, 'onHit')).toEqual([{ effect: 'core:poison', params: { dps: 4, seconds: 3 } }]);
    expect(treeEffects(h, t, 'onKill')).toEqual([{ effect: 'core:restore', params: { life: 0.02 } }]);
    expect(treeEffects(hero(), t, 'onHit')).toEqual([]);
  });
});

describe('skill slots (keys 1–3)', () => {
  it('only a known skill of the class goes into a slot; one already slotted moves (the slots swap); the same key on it empties it', () => {
    const t = tree();
    const h = hero({ level: 10, skillSlots: [null, null, null] });
    expect(assignSlot(h, t, 0, 'core:bash' as Id)).toBe('unknown');
    expect(assignSlot(h, t, 0, 'core:zap' as Id)).toBe('unknown');
    expect(assignSlot(h, t, 3, 'core:cut' as Id)).toBe('slot');
    expect(assignSlot(h, t, 1, 'core:cut' as Id)).toBeNull();
    expect(h.skillSlots).toEqual([null, 'core:cut', null]);
    rankUp(h, t, 'core:tough' as Id, CFG);
    rankUp(h, t, 'core:learn_bash' as Id, CFG);
    expect(assignSlot(h, t, 0, 'core:bash' as Id)).toBeNull();
    expect(assignSlot(h, t, 0, 'core:cut' as Id)).toBeNull();
    expect(h.skillSlots).toEqual(['core:cut', 'core:bash', null]);
    expect(assignSlot(h, t, 0, 'core:cut' as Id)).toBeNull();
    expect(h.skillSlots).toEqual([null, 'core:bash', null]);
    expect(h.skillsSlotted).toBe(true);
  });
});

describe('a saved tree that does not fit (reconcileTree: one rule)', () => {
  const loaded = new Set(['core', 'mod']);
  const fit = (h: HeroSave, t = tree(), mods = loaded) => reconcileTree(h, t, allNodes(), mods, CFG, (id) => id.startsWith('core:') || id.startsWith('mod:'));
  const allNodes = (): ReadonlySet<Id> => new Set(['core:cut_up', 'core:tough', 'core:learn_bash', 'core:veteran', 'core:other_node'] as Id[]);

  it('a tree that fits is left as it is', () => {
    const h = hero({ level: 6, tree: { ['core:tough' as Id]: 1, ['core:learn_bash' as Id]: 2 }, skillSlots: ['core:cut' as Id, 'core:bash' as Id, null] });
    const before = structuredClone(h);
    expect(fit(h)).toEqual({ refunded: 0, setAside: 0, asideIds: [], slotsCleared: 0, changed: false });
    expect(h).toEqual(before);
  });

  it('refunds (removes) what cannot be: a key that is not an id, a rank that is not a positive number, a node of another class, a loaded mod’s id that is no node; clamps a rank to its max and cuts fractions', () => {
    const h = hero({ level: 20 });
    h.tree = { nonsense: 2, ['core:tough' as Id]: 99, ['core:learn_bash' as Id]: 1.7, ['core:other_node' as Id]: 1, ['core:gate' as Id]: 1, ['core:cut_up' as Id]: -3, ['mod:x' as Id]: NaN } as HeroSave['tree'];
    const r = fit(h);
    expect(h.tree).toEqual({ 'core:tough': 3, 'core:learn_bash': 1 });
    expect(r.refunded).toBe(7);
    expect(r.changed).toBe(true);
  });

  it('refunds a node whose requirement is not taken or whose level is not reached (and what needs it in turn)', () => {
    const h = hero({ level: 4, tree: { ['core:learn_bash' as Id]: 1, ['core:veteran' as Id]: 1 } });
    fit(h);
    expect(h.tree).toEqual({});
  });

  it('sets aside, untouched, the ranks of a mod that is not loaded: they still count as spent (one point a rank) and come back with their mod', () => {
    const h = hero({ level: 5, tree: { ['gone:node' as Id]: 2, ['core:tough' as Id]: 1 } });
    const r = fit(h);
    expect(r).toMatchObject({ setAside: 1, asideIds: ['gone:node'], refunded: 0 });
    expect(h.tree).toEqual({ 'gone:node': 2, 'core:tough': 1 });
    expect(pointsSpent(h, tree())).toBe(3);
    expect(unspentPoints(h, tree(), CFG)).toBe(1);
  });

  it('more points spent than the level gives: set-aside ranks go first, then the deepest nodes, until it fits', () => {
    const h = hero({ level: 3, tree: { ['gone:node' as Id]: 2, ['core:tough' as Id]: 3, ['core:learn_bash' as Id]: 2, ['core:cut_up' as Id]: 1 } });
    const r = fit(h);
    expect(pointsSpent(h, tree())).toBe(pointsEarned(3, CFG));
    expect(h.tree).toEqual({ 'core:tough': 1, 'core:cut_up': 1 });
    expect(r.refunded).toBeGreaterThan(0);
    // Huge set-aside ranks are clamped first, never more than the limit.
    const big = hero({ level: 60, tree: { ['gone:node' as Id]: 1e9 } });
    fit(big);
    expect(big.tree['gone:node' as Id]).toBeLessThanOrEqual(TREE_LIMITS.maxRank);
  });

  it('a level or xp out of range is pulled in (never more power: xp past the next level is cut, not turned into levels)', () => {
    for (const [level, xp, want] of [
      [0, 10, [1, 10]],
      [-4, -1, [1, 0]],
      [2.6, 1e9, [2, xpForLevel(2, CFG) - 1]],
      [1e9, 5, [CFG.maxLevel, 0]],
      [NaN, NaN, [1, 0]],
    ] as [number, number, [number, number]][]) {
      const h = hero({ level, xp });
      fit(h);
      expect([h.level, h.xp]).toEqual(want);
    }
  });

  it('slots: a loaded skill the hero does not know is taken out, a second copy too; a skill whose mod is not loaded stays', () => {
    const h = hero({ level: 5, skillSlots: ['core:bash' as Id, 'gone:skill' as Id, 'core:cut' as Id] });
    const r = fit(h);
    expect(h.skillSlots).toEqual([null, 'gone:skill', 'core:cut']);
    expect(r.slotsCleared).toBe(1);
    const twice = hero({ skillSlots: ['core:cut' as Id, 'core:cut' as Id, null] });
    fit(twice);
    expect(twice.skillSlots).toEqual(['core:cut', null, null]);
  });
});

describe('monsters and items grow with depth (scaleEnemy)', () => {
  const dungeon: DungeonDef = DungeonDefSchema.parse({ name: 'D', rooms: '#core:x', backdrop: 'core:b' });
  const enemy = { life: 50, xp: 10, attack: { damage: 8 } } as EnemyDef;

  it('depth 1 is the data; deeper grows life, damage, xp and item level by the dungeon’s scaling, never shrinking', () => {
    expect(scaleEnemy(enemy, dungeon, 1)).toEqual({ life: 50, damage: 8, xp: 10, ilvl: 1 });
    let prev = scaleEnemy(enemy, dungeon, 1);
    for (let d = 2; d <= 60; d++) {
      const s = scaleEnemy(enemy, dungeon, d);
      expect(s.life).toBeGreaterThanOrEqual(prev.life);
      expect(s.damage).toBeGreaterThan(prev.damage);
      expect(s.xp).toBeGreaterThan(prev.xp);
      expect(s.ilvl).toBeGreaterThanOrEqual(prev.ilvl);
      prev = s;
    }
    expect(scaleEnemy(enemy, dungeon, 6)).toEqual({ life: Math.round(50 * 1.6), damage: 8 * 1.4, xp: 15, ilvl: 9 });
  });

  it('writes into a given result (spawning reuses one)', () => {
    const out = { life: 0, damage: 0, xp: 0, ilvl: 0 };
    expect(scaleEnemy(enemy, dungeon, 6, out)).toBe(out);
    expect(out.life).toBe(80);
  });

  it('a dungeon that is not loaded, or a depth that is not a number, scales nothing and stays finite', () => {
    expect(scaleEnemy(enemy, undefined, 9)).toEqual({ life: 50, damage: 8, xp: 10, ilvl: 1 });
    for (const d of [NaN, -3, Infinity]) for (const v of Object.values(scaleEnemy(enemy, dungeon, d))) expect(Number.isFinite(v)).toBe(true);
  });
});

function statRegistry(): Registry<StatDef> {
  const r = new Registry<StatDef>('stats', StatDefSchema);
  r.add('core:life' as Id, { base: 1, min: 1 }, 'core');
  r.add('core:armour' as Id, { base: 0, min: 0 }, 'core');
  return r;
}
