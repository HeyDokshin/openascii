/**
 * Growing a hero: skill trees, ranks, skill points, refunds, the skill slots, passives, and how monsters grow with
 * depth. Pure: no world access (registries come in as a read-only view).
 *
 * **Trees are data.** A `skill_trees` entry belongs to a class (`class`, an id or a tag of classes) and holds nodes on
 * a canvas of `TREE_LIMITS.cols` × `rows` cells. A node has a cost (points per rank), a highest rank, requirements
 * (other nodes taken at rank 1 or more), the hero level it opens at, and what it grants per rank, composed from
 * existing pieces: a skill (`skill`: rank 1 teaches it, each further rank ranks it up — a skill the class starts with,
 * one of its `skills`, is known from the start and its node only ranks it up), stat modifiers (`mods`: `flat` or
 * `add_pct`, times the rank, on one removable source `TREE_SOURCE`), and effects run through the SDK's `effects`
 * registry on every blow (`onHit`, on whoever is struck) or every kill (`onKill`, on the hero), their params grown by
 * `perRank` per rank above 1. A class's tree is every entry of that class together (`classTree`), so a mod adds a
 * page of nodes with an entry of its own, or appends nodes to core's with a patch.
 *
 * Mod data is untrusted: an entry is refused when it is out of the limits, when a node requires itself, when its
 * requirements make a cycle, or when two nodes share an id or a cell. Across entries `classTree` drops (and reports)
 * what cannot be: an unknown requirement, a cycle between entries (one requirement of it), a node id taken twice, a
 * skill node whose skill is not loaded, is not the class's, or is already a node's; a node on a taken cell moves to the
 * first free one. A node's id is in the namespace of the mod that supplies its entry (so its ranks are set aside, not
 * refunded, when that mod is not loaded); one that is not is reported and kept.
 * A requirement that is no node of the tree keeps its node locked (`missing`), never open.
 *
 * **Points** are never stored: a hero has `pointsEarned(level)` and has spent what its tree holds (rank × cost per
 * node). **A saved tree is untrusted** too (hand-edited or imported saves): `reconcileTree` makes it fit by one rule,
 * see there.
 *
 * **Refunds (respec).** At the Mentor one rank at a time comes back for `respecCost` gold (`refundGoldPerLevel` ×
 * the hero's level); not the last rank of a node a taken node requires. A learnt skill that is forgotten leaves its
 * slot.
 */

import { EffectSpecSchema, IdSchema, RefSchema, z, type EffectSpec, type Id, type Modifier, type RegistryView, type StatBlock } from '@openascii/sdk';
import { depthScale } from './damage';
import { SKILL_LIMITS, type ClassDef, type DungeonDef, type EnemyDef, type SkillDef } from './defs';
import { SKILL_SLOTS, type HeroSave } from './hero';
import { itemLevel } from './items';
import { hasNumericParam } from './skillParams';
import { scaleSpecs } from './skills';
import { XP_LIMITS, pointsEarned, xpForLevel, type ProgressionConfig } from './xp';

export { pointsEarned };

/**
 * Bounds of tree data. Ranks stay below the skills' own limit (`SKILL_LIMITS.maxRank`) even for a skill the class
 * starts with (its node's ranks come on top of rank 1). A stat modifier's value is per rank: `flat` at most `maxFlat`,
 * `add_pct` at most `maxPct` (1 = +100%) either way; `mul` is refused (ranks would compound it).
 */
export const TREE_LIMITS = Object.freeze({
  maxNodes: 30,
  cols: 6,
  rows: 5,
  maxRank: 10,
  maxCost: 5,
  maxRequires: 4,
  maxMods: 4,
  maxFlat: 1000,
  maxPct: 1,
  maxEffects: 4,
  /** Nodes of one class, all entries together; more are dropped (reported). */
  maxClassNodes: 120,
});
const T = TREE_LIMITS;

/** The namespace of an id. */
const nsOf = (id: string): string => id.slice(0, id.indexOf(':'));

/** The stat source of a hero's passives. */
export const TREE_SOURCE = 'core:tree';

const StatModSchema = z
  .object({ stat: IdSchema, op: z.enum(['flat', 'add_pct']), value: z.number().finite() })
  .refine((m) => Math.abs(m.value) <= (m.op === 'flat' ? T.maxFlat : T.maxPct), `a "flat" value is at most ${T.maxFlat} either way, an "add_pct" one ${T.maxPct}`);

const GrantsSchema = z
  .object({
    skill: IdSchema.optional(),
    /** The `companions` entry the node swears to the hero (the first rank; see `game/companion.ts`). Permanent: the node is never refunded. */
    companion: IdSchema.optional(),
    mods: z.array(StatModSchema).max(T.maxMods).optional(),
    onHit: z.array(EffectSpecSchema).max(T.maxEffects).optional(),
    onKill: z.array(EffectSpecSchema).max(T.maxEffects).optional(),
    /** Added to the named numeric params of `onHit` and `onKill` per rank above 1. */
    perRank: z.record(z.string(), z.number().finite().min(-SKILL_LIMITS.maxBuff).max(SKILL_LIMITS.maxBuff)).optional(),
  })
  .superRefine((g, ctx) => {
    if (g.skill === undefined && g.companion === undefined && (g.mods?.length ?? 0) === 0 && (g.onHit?.length ?? 0) === 0 && (g.onKill?.length ?? 0) === 0)
      ctx.addIssue({ code: 'custom', message: 'grants nothing (a skill, a companion, mods, onHit or onKill)' });
    const effects = [...(g.onHit ?? []), ...(g.onKill ?? [])];
    for (const key of Object.keys(g.perRank ?? {}))
      if (!hasNumericParam(effects, key)) ctx.addIssue({ code: 'custom', path: ['perRank', key], message: 'names no numeric param of its onHit or onKill effects' });
  });

const whole = (lo: number, hi: number) => z.number().int().min(lo).max(hi);

export const SkillNodeSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  desc: z.string().default(''),
  /** Its cell on the tree canvas, `[column, row]`. */
  pos: z.tuple([whole(0, T.cols - 1), whole(0, T.rows - 1)]),
  /** Highest rank. */
  max: whole(1, T.maxRank),
  /** Points per rank. */
  cost: whole(1, T.maxCost).default(1),
  /** Nodes that must be taken (rank 1 or more) first. */
  requires: z.array(IdSchema).max(T.maxRequires).default([]),
  /** The hero level it opens at. */
  minLevel: whole(1, XP_LIMITS.maxLevel).default(1),
  grants: GrantsSchema,
});
export type SkillNode = z.infer<typeof SkillNodeSchema>;

/** The requirements of `nodes` among themselves that close a cycle (each as `from → to`), found without recursion. */
function cycleEdges(nodes: readonly { id: Id; requires: readonly Id[] }[]): [Id, Id][] {
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const state = new Uint8Array(nodes.length); // 0 new, 1 on the path, 2 done
  const found: [Id, Id][] = [];
  for (let root = 0; root < nodes.length; root++) {
    if (state[root] !== 0) continue;
    const stack: [number, number][] = [[root, 0]];
    state[root] = 1;
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const reqs = nodes[top[0]]!.requires;
      if (top[1] >= reqs.length) {
        state[top[0]] = 2;
        stack.pop();
        continue;
      }
      const to = index.get(reqs[top[1]++]!);
      if (to === undefined) continue;
      if (state[to] === 1) found.push([nodes[top[0]]!.id, nodes[to]!.id]);
      else if (state[to] === 0) {
        state[to] = 1;
        stack.push([to, 0]);
      }
    }
  }
  return found;
}

/** A class's skill tree entry (`skill_trees`). */
export const SkillTreeSchema = z
  .object({
    class: RefSchema,
    nodes: z.array(SkillNodeSchema).min(1).max(T.maxNodes),
  })
  .superRefine((tree, ctx) => {
    const ids = new Set<Id>();
    const cells = new Set<number>();
    tree.nodes.forEach((n, i) => {
      if (ids.has(n.id)) ctx.addIssue({ code: 'custom', path: ['nodes', i, 'id'], message: `node ${n.id} is there twice` });
      ids.add(n.id);
      const cell = n.pos[1] * T.cols + n.pos[0];
      if (cells.has(cell)) ctx.addIssue({ code: 'custom', path: ['nodes', i, 'pos'], message: `another node is on cell ${n.pos.join(',')}` });
      cells.add(cell);
      if (n.requires.includes(n.id)) ctx.addIssue({ code: 'custom', path: ['nodes', i, 'requires'], message: `node ${n.id} requires itself` });
    });
    for (const [from, to] of cycleEdges(tree.nodes.map((n) => ({ id: n.id, requires: n.requires.filter((r) => r !== n.id) }))))
      ctx.addIssue({ code: 'custom', path: ['nodes'], message: `the requirements make a cycle (${from} requires ${to}, which leads back to it)` });
  });
export type SkillTreeDef = z.infer<typeof SkillTreeSchema>;

/** A node of a class's tree, as `classTree` placed it. */
export interface TreeNode extends SkillNode {
  /** The `skill_trees` entry it comes from. */
  tree: Id;
}

/** A class's tree: every node of its entries, prerequisites before their dependents. */
export interface ClassTree {
  cls: Id;
  nodes: readonly TreeNode[];
  byId: ReadonlyMap<Id, TreeNode>;
  /** Each node's requirements as they count (unknown ones, see `missing`, and those closing a cycle left out). */
  requires: ReadonlyMap<Id, readonly Id[]>;
  /** Each node's requirements that are no node of the tree (only nodes that have some): the node stays locked. */
  missing: ReadonlyMap<Id, readonly Id[]>;
  /** The nodes that require each node. */
  dependents: ReadonlyMap<Id, readonly Id[]>;
  /** The skills the class starts with (known without a node). */
  innate: ReadonlySet<Id>;
  /** Skill id → the node that teaches or ranks it. */
  skillNode: ReadonlyMap<Id, TreeNode>;
  /** What was dropped or changed, to report once. */
  problems: readonly string[];
}

/** The tree of class `clsId`: its `skill_trees` entries' nodes, checked against each other (see the module notes). */
export function classTree(regs: RegistryView, clsId: Id): ClassTree {
  const cls = regs.get<ClassDef>('classes', clsId);
  const innate = new Set<Id>(cls?.skills ?? []);
  const problems: string[] = [];
  const byId = new Map<Id, TreeNode>();
  const skillNode = new Map<Id, TreeNode>();
  const taken = new Set<number>();
  const placed: TreeNode[] = [];
  const ofClass = (ref: SkillDef['class']): boolean => ref !== undefined && regs.resolve('classes', ref).includes(clsId);

  for (const treeId of regs.ids('skill_trees')) {
    const def = regs.get<SkillTreeDef>('skill_trees', treeId);
    if (def === undefined || !regs.resolve('classes', def.class).includes(clsId)) continue;
    for (const n of def.nodes) {
      const drop = (why: string): void => void problems.push(`${treeId}: node ${n.id} ${why}; it is left out`);
      if (byId.has(n.id)) {
        drop(`has the id of a node of ${byId.get(n.id)!.tree}`);
        continue;
      }
      if (placed.length >= T.maxClassNodes) {
        drop(`is past the ${T.maxClassNodes} nodes a class's tree may have`);
        continue;
      }
      const supplier = regs.sourceOf('skill_trees', treeId);
      if (supplier !== undefined && nsOf(n.id) !== supplier)
        problems.push(`${treeId}: node ${n.id} is not in the namespace of ${supplier}, the mod that supplies the entry; its ranks are refunded, not set aside, when ${nsOf(n.id)} is not loaded`);
      const sk = n.grants.skill;
      if (sk !== undefined) {
        const sdef = regs.get<SkillDef>('skills', sk);
        if (sdef === undefined) {
          drop(`teaches ${sk}, which is not loaded`);
          continue;
        }
        if (!ofClass(sdef.class)) {
          drop(`teaches ${sk}, which is not a skill of ${clsId}`);
          continue;
        }
        if (skillNode.has(sk)) {
          drop(`teaches ${sk}, which ${skillNode.get(sk)!.id} teaches already`);
          continue;
        }
      }
      let cell = n.pos[1] * T.cols + n.pos[0];
      if (taken.has(cell)) {
        let free = 0;
        while (free < T.cols * T.rows && taken.has(free)) free++;
        if (free >= T.cols * T.rows) {
          drop('has no free cell');
          continue;
        }
        problems.push(`${treeId}: node ${n.id} is on a cell another node has; it moves to ${free % T.cols},${Math.floor(free / T.cols)}`);
        cell = free;
      }
      taken.add(cell);
      const tn: TreeNode = { ...n, pos: [cell % T.cols, Math.floor(cell / T.cols)], tree: treeId };
      byId.set(n.id, tn);
      if (sk !== undefined) skillNode.set(sk, tn);
      placed.push(tn);
    }
  }

  // Requirements that count: known nodes, then one requirement of each cycle left out.
  const requires = new Map<Id, Id[]>();
  const missing = new Map<Id, Id[]>();
  for (const n of placed)
    requires.set(
      n.id,
      n.requires.filter((r) => {
        if (byId.has(r) && r !== n.id) return true;
        problems.push(`${n.tree}: node ${n.id} requires ${r}, which is not a node of ${clsId}'s tree; the node stays locked`);
        missing.set(n.id, [...(missing.get(n.id) ?? []), r]);
        return false;
      }),
    );
  for (const [from, to] of cycleEdges(placed.map((n) => ({ id: n.id, requires: requires.get(n.id)! })))) {
    const list = requires.get(from)!;
    list.splice(list.indexOf(to), 1);
    problems.push(`${byId.get(from)!.tree}: node ${from} requires ${to}, which makes a cycle; the requirement is left out`);
  }

  // Prerequisites before dependents, otherwise in data order.
  const nodes: TreeNode[] = [];
  const done = new Set<Id>();
  while (nodes.length < placed.length) {
    const next = placed.find((n) => !done.has(n.id) && requires.get(n.id)!.every((r) => done.has(r)))!;
    nodes.push(next);
    done.add(next.id);
  }
  const dependents = new Map<Id, Id[]>(nodes.map((n) => [n.id, []]));
  for (const n of nodes) for (const r of requires.get(n.id)!) dependents.get(r)!.push(n.id);
  return { cls: clsId, nodes, byId, requires, missing, dependents, innate, skillNode, problems };
}

/** The ids of every node of every loaded tree, whatever its class. */
export function allTreeNodes(regs: RegistryView): Set<Id> {
  const out = new Set<Id>();
  for (const id of regs.ids('skill_trees')) for (const n of regs.get<SkillTreeDef>('skill_trees', id)?.nodes ?? []) out.add(n.id);
  return out;
}

/** The rank `h` holds in entry `id` of its tree: a whole number from 0. */
export function rankOf(h: HeroSave, id: Id): number {
  const v = h.tree[id];
  return typeof v === 'number' && v > 0 && Number.isFinite(v) ? Math.floor(v) : 0;
}

/** Points the hero's tree holds: rank × cost of each node, one a rank of an entry that is not a node (set aside). */
export function pointsSpent(h: HeroSave, tree: ClassTree): number {
  let spent = 0;
  for (const id of Object.keys(h.tree) as Id[]) spent += rankOf(h, id) * (tree.byId.get(id)?.cost ?? 1);
  return spent;
}

/** Points the hero may still spend. */
export const unspentPoints = (h: HeroSave, tree: ClassTree, cfg: ProgressionConfig): number => Math.max(0, pointsEarned(h.level, cfg) - pointsSpent(h, tree));

/** Whether the nodes that node `id` needs are all taken (rank 1 or more); never while one of them is no node of the tree. */
export const prerequisitesTaken = (h: HeroSave, tree: ClassTree, id: Id): boolean => !tree.missing.has(id) && tree.requires.get(id)!.every((r) => rankOf(h, r) > 0);

/** Why a rank cannot be taken. */
export type RankRefusal = 'unknown' | 'maxed' | 'level' | 'requires' | 'points';

/** Whether node `id` can take one more rank now; null when it can. */
export function canRank(h: HeroSave, tree: ClassTree, id: Id, cfg: ProgressionConfig): RankRefusal | null {
  const n = tree.byId.get(id);
  if (n === undefined) return 'unknown';
  if (rankOf(h, id) >= n.max) return 'maxed';
  if (h.level < n.minLevel) return 'level';
  if (!prerequisitesTaken(h, tree, id)) return 'requires';
  if (unspentPoints(h, tree, cfg) < n.cost) return 'points';
  return null;
}

/** Takes one more rank of node `id` when it can; the refusal otherwise (and nothing changes). */
export function rankUp(h: HeroSave, tree: ClassTree, id: Id, cfg: ProgressionConfig): RankRefusal | null {
  const why = canRank(h, tree, id, cfg);
  if (why === null) h.tree[id] = rankOf(h, id) + 1;
  return why;
}

/** Gold one refunded rank costs now. */
export const respecCost = (h: HeroSave, cfg: ProgressionConfig): number => Math.max(0, Math.round(cfg.refundGoldPerLevel * h.level));

/** Why a rank cannot be refunded: no such node, no rank, a taken node requires it, too little gold, or it is the sworn node (permanent). */
export type RefundRefusal = 'unknown' | 'none' | 'required' | 'gold' | 'sworn';

/** Lowers node `id` by one rank, its rank cleared at 0; a learnt skill forgotten leaves its slots. */
function lower(h: HeroSave, tree: ClassTree, id: Id): void {
  const r = rankOf(h, id) - 1;
  if (r > 0) {
    h.tree[id] = r;
    return;
  }
  delete h.tree[id];
  const sk = tree.byId.get(id)?.grants.skill;
  if (sk !== undefined && !tree.innate.has(sk)) for (let i = 0; i < h.skillSlots.length; i++) if (h.skillSlots[i] === sk) h.skillSlots[i] = null;
}

/** Gives back one rank of node `id` for `respecCost` gold, when it can; the refusal otherwise (nothing changes). */
export function refundRank(h: HeroSave, tree: ClassTree, id: Id, cfg: ProgressionConfig): RefundRefusal | null {
  if (!tree.byId.has(id)) return 'unknown';
  const r = rankOf(h, id);
  if (r === 0) return 'none';
  if (tree.byId.get(id)!.grants.companion !== undefined) return 'sworn';
  if (r === 1 && tree.dependents.get(id)!.some((d) => rankOf(h, d) > 0)) return 'required';
  const cost = respecCost(h, cfg);
  if (h.gold < cost) return 'gold';
  h.gold -= cost;
  lower(h, tree, id);
  return null;
}

/** The skills the hero knows: the class's own, then those its taken nodes teach, in tree order. */
export function knownSkills(h: HeroSave, tree: ClassTree): Id[] {
  const out = [...tree.innate];
  for (const n of tree.nodes) {
    const sk = n.grants.skill;
    if (sk !== undefined && !tree.innate.has(sk) && rankOf(h, n.id) > 0) out.push(sk);
  }
  return out;
}

/** The hero's rank in `skill`: 0 when it does not know it; a skill the class starts with is 1 + its node's rank. */
export function skillRank(h: HeroSave, tree: ClassTree, skill: Id): number {
  const n = tree.skillNode.get(skill);
  const r = (n === undefined ? 0 : rankOf(h, n.id)) + (tree.innate.has(skill) ? 1 : 0);
  return Math.min(SKILL_LIMITS.maxRank, r);
}

/** Why a skill cannot go into a slot. */
export type SlotRefusal = 'slot' | 'unknown';

/**
 * Puts `skill` into slot `slot` (0-based, keys 1–3): only a skill the hero knows. Already in another slot, it moves
 * there and the two slots swap; already in this slot, the slot is emptied. null empties the slot.
 */
export function assignSlot(h: HeroSave, tree: ClassTree, slot: number, skill: Id | null): SlotRefusal | null {
  if (!Number.isInteger(slot) || slot < 0 || slot >= SKILL_SLOTS) return 'slot';
  if (skill !== null && !knownSkills(h, tree).includes(skill)) return 'unknown';
  const here = h.skillSlots[slot] ?? null;
  if (skill === null || here === skill) h.skillSlots[slot] = null;
  else {
    const there = h.skillSlots.indexOf(skill);
    if (there >= 0) h.skillSlots[there] = here;
    h.skillSlots[slot] = skill;
  }
  h.skillsSlotted = true;
  return null;
}

/** Sets the hero's passives on `stats` (source `TREE_SOURCE`), replacing those set before. */
export function applyTree(stats: StatBlock, h: HeroSave, tree: ClassTree): void {
  stats.removeSource(TREE_SOURCE);
  for (const m of treeModifiers(h, tree)) stats.add(m);
}

/** The hero's passives: each taken node's `mods`, times its rank. */
export function treeModifiers(h: HeroSave, tree: ClassTree): Modifier[] {
  const out: Modifier[] = [];
  for (const n of tree.nodes) {
    const r = rankOf(h, n.id);
    if (r === 0) continue;
    for (const m of n.grants.mods ?? []) out.push({ stat: m.stat, op: m.op, value: m.value * r, source: TREE_SOURCE });
  }
  return out;
}

/** The effects the hero's taken nodes run on every blow (`onHit`) or kill (`onKill`), grown by `perRank` per rank above 1. */
export function treeEffects(h: HeroSave, tree: ClassTree, kind: 'onHit' | 'onKill'): EffectSpec[] {
  const out: EffectSpec[] = [];
  for (const n of tree.nodes) {
    const r = rankOf(h, n.id);
    const specs = n.grants[kind];
    if (r === 0 || specs === undefined) continue;
    out.push(...(n.grants.perRank === undefined || r === 1 ? specs : scaleSpecs(specs, n.grants.perRank, r - 1)));
  }
  return out;
}

/** A saved level as a whole number within 1..`maxLevel` (1 when it is not a number). */
export const clampLevel = (level: number, cfg: ProgressionConfig): number => (Number.isFinite(level) ? Math.min(cfg.maxLevel, Math.max(1, Math.floor(level))) : 1);

/** What `reconcileTree` did: entries refunded (in whole or in part), entries set aside, skills taken out of slots. */
export interface TreeReconciled {
  refunded: number;
  /** How many entries of the tree are set aside now (their mod is not loaded): `asideIds.length`. */
  setAside: number;
  /** Those entries' ids, sorted. */
  asideIds: Id[];
  slotsCleared: number;
  changed: boolean;
}

/**
 * Makes a saved hero's progression fit the content loaded now, by one rule — nothing it holds may give more than its
 * level allows, and nothing is lost that a missing mod may bring back:
 * - its level is a whole number within 1..`maxLevel`, its xp within 0 and the next level's need (xp past it is cut,
 *   never turned into levels);
 * - an entry of the tree that is a node of the class's tree keeps a whole rank up to the node's max; one whose mod is
 *   not loaded (`loadedMods`) is set aside untouched (a rank of at most `TREE_LIMITS.maxRank`, one point a rank) and
 *   counts again when the mod is back; anything else (not an id, not a positive rank, a node of another class, a
 *   loaded mod's id that is no node) is refunded;
 * - a node whose requirement is not taken, or whose level is not reached, is refunded (and what needs it in turn);
 * - while more points are spent than the level gives, ranks are refunded: set-aside ones first, then the deepest
 *   nodes (dependents before what they need);
 * - a slotted skill that is loaded (`isLoadedSkill`) but not known leaves its slot, and so does a second copy; one
 *   whose mod is not loaded stays.
 * Returns what it did; `changed` when anything did.
 */
export function reconcileTree(
  h: HeroSave,
  tree: ClassTree,
  allNodes: ReadonlySet<Id>,
  loadedMods: ReadonlySet<string>,
  cfg: ProgressionConfig,
  isLoadedSkill: (id: Id) => boolean,
): TreeReconciled {
  const r: TreeReconciled = { refunded: 0, setAside: 0, asideIds: [], slotsCleared: 0, changed: false };
  const level = clampLevel(h.level, cfg);
  const need = xpForLevel(level, cfg);
  const xp = Number.isFinite(h.xp) && h.xp > 0 ? (need === Infinity ? 0 : Math.min(h.xp, need - 1)) : 0;
  if (level !== h.level || xp !== h.xp) {
    h.level = level;
    h.xp = xp;
    r.changed = true;
  }

  const aside: Id[] = [];
  for (const key of Object.keys(h.tree)) {
    const raw = (h.tree as Record<string, unknown>)[key];
    const id = key as Id;
    const valid = IdSchema.safeParse(key).success && typeof raw === 'number' && Number.isFinite(raw) && raw >= 1;
    const node = tree.byId.get(id);
    let keep = 0;
    if (valid && node !== undefined) keep = Math.min(node.max, Math.floor(raw));
    else if (valid && !allNodes.has(id) && !loadedMods.has(nsOf(key))) {
      keep = Math.min(T.maxRank, Math.floor(raw));
      aside.push(id);
    }
    if (keep === raw) continue;
    if (keep > 0) h.tree[id] = keep;
    else delete (h.tree as Record<string, unknown>)[key];
    r.refunded++;
  }

  for (const n of tree.nodes) {
    if (rankOf(h, n.id) === 0) continue;
    if (h.level >= n.minLevel && prerequisitesTaken(h, tree, n.id)) continue;
    delete h.tree[n.id];
    r.refunded++;
  }

  const earned = pointsEarned(h.level, cfg);
  let spent = pointsSpent(h, tree);
  if (spent > earned) {
    aside.sort();
    const order: Id[] = [...aside, ...tree.nodes.map((n) => n.id).reverse()];
    for (const id of order) {
      if (spent <= earned) break;
      if (rankOf(h, id) === 0) continue;
      r.refunded++;
      while (spent > earned && rankOf(h, id) > 0) {
        spent -= tree.byId.get(id)?.cost ?? 1;
        lower(h, tree, id);
      }
    }
  }

  r.asideIds = aside.filter((id) => rankOf(h, id) > 0).sort();
  r.setAside = r.asideIds.length;

  const known = knownSkills(h, tree);
  for (let i = 0; i < h.skillSlots.length; i++) {
    const sk = h.skillSlots[i] ?? null;
    if (sk === null) continue;
    if (h.skillSlots.indexOf(sk) < i || (isLoadedSkill(sk) && !known.includes(sk))) {
      h.skillSlots[i] = null;
      r.slotsCleared++;
    }
  }
  if (r.refunded > 0 || r.slotsCleared > 0) r.changed = true;
  return r;
}

/** An enemy's numbers at a depth. */
export interface ScaledEnemy {
  life: number;
  damage: number;
  xp: number;
  /** The level of the items it drops. */
  ilvl: number;
}

/**
 * Enemy `def` on floor `depth` of `dungeon`: its data's numbers (those of depth 1) grown by the dungeon's `scaling`
 * per depth below the first (life rounded, at least 1), and the item level of its drops. A dungeon that is not
 * loaded grows nothing. Finite whatever the depth. Into `out` when given (allocates nothing then: enemies enter
 * during ticks).
 */
export function scaleEnemy(
  def: Pick<EnemyDef, 'life' | 'xp'> & { attack: Pick<EnemyDef['attack'], 'damage'> },
  dungeon: DungeonDef | undefined,
  depth: number,
  out: ScaledEnemy = { life: 0, damage: 0, xp: 0, ilvl: 0 },
): ScaledEnemy {
  const s = dungeon?.scaling;
  out.life = Math.max(1, Math.round(def.life * depthScale(s?.life ?? 0, depth)));
  out.damage = def.attack.damage * depthScale(s?.damage ?? 0, depth);
  out.xp = def.xp * depthScale(s?.xp ?? 0, depth);
  out.ilvl = itemLevel(depth, s?.ilvlPerDepth ?? 0);
  return out;
}
