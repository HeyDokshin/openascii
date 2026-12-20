/**
 * Permanent upgrade trees (the `trees` registry) and buying their nodes with a character's ✦ meta-currency.
 * Pure: no World. A slot owns node `n` of tree `t` as the id `<t>/<n>` in `SlotSave.treeNodes`.
 */

import { EffectSpecSchema, z, type Id, type SlotSave } from '@openascii/sdk';

export const TreeNodeSchema = z.object({
  /** Unqualified; unique within its tree. */
  id: z.string().regex(/^[a-z0-9_]+$/, 'node ids are lower-case letters, digits and "_"'),
  name: z.string().min(1),
  desc: z.string(),
  cost: z.number().int().min(0),
  /** Node ids of this tree that must all be owned first. */
  requires: z.array(z.string()).default([]),
  /** Applied to the hero at the start of every run of this tree's class (`core:stat_mod` sourced `tree:<node>`). */
  effects: z.array(EffectSpecSchema),
  /** Column and row of the node on the Upgrades screen's canvas. */
  pos: z.tuple([z.number().int().min(0), z.number().int().min(0)]),
});
export type TreeNode = z.infer<typeof TreeNodeSchema>;

export const TreeDefSchema = z
  .object({ name: z.string().min(1), nodes: z.array(TreeNodeSchema).min(1) })
  .superRefine((t, ctx) => {
    const ids = new Set<string>();
    for (const n of t.nodes) {
      if (ids.has(n.id)) ctx.addIssue({ code: 'custom', message: `duplicate node "${n.id}"` });
      ids.add(n.id);
    }
    for (const n of t.nodes)
      for (const r of n.requires)
        if (r === n.id || !ids.has(r)) ctx.addIssue({ code: 'custom', message: `node "${n.id}" requires unknown node "${r}"` });
  });
export type TreeDef = z.infer<typeof TreeDefSchema>;

/** A tree with its registry id. */
export interface Tree extends TreeDef {
  readonly id: Id;
}

export type BuyCheck = { ok: true } | { ok: false; reason: 'owned' | 'cost' | 'requires' };

const OK: BuyCheck = Object.freeze({ ok: true });
const OWNED: BuyCheck = Object.freeze({ ok: false, reason: 'owned' });
const REQUIRES: BuyCheck = Object.freeze({ ok: false, reason: 'requires' });
const COST: BuyCheck = Object.freeze({ ok: false, reason: 'cost' });

/** The `trees` entry `id` with its id, or undefined. */
export function treeOf(registries: { get<T>(kind: string, id: Id): T | undefined }, id: Id): Tree | undefined {
  const def = registries.get<TreeDef>('trees', id);
  return def === undefined ? undefined : { ...def, id };
}

/** The id a slot stores for owning `nodeId`: `<treeId>/<nodeId>`. */
export const nodeKey = (tree: Tree, nodeId: string): Id => `${tree.id}/${nodeId}` as Id;

export function findNode(tree: Tree, nodeId: string): TreeNode {
  const node = tree.nodes.find((n) => n.id === nodeId);
  if (node === undefined) throw new Error(`tree "${tree.id}": unknown node "${nodeId}"`);
  return node;
}

export const owns = (tree: Tree, slot: SlotSave, nodeId: string): boolean => slot.treeNodes.includes(nodeKey(tree, nodeId));

/** The prerequisite nodes of `nodeId` the slot does not own yet. */
export function missingRequires(tree: Tree, slot: SlotSave, nodeId: string): TreeNode[] {
  return findNode(tree, nodeId)
    .requires.filter((r) => !owns(tree, slot, r))
    .map((r) => findNode(tree, r));
}

/** Whether `slot` can buy `nodeId` now; the first failing check is the reason (owned, then requires, then cost). */
export function canBuy(tree: Tree, slot: SlotSave, nodeId: string): BuyCheck {
  const node = findNode(tree, nodeId);
  if (owns(tree, slot, nodeId)) return OWNED;
  if (node.requires.some((r) => !owns(tree, slot, r))) return REQUIRES;
  if (slot.metaCurrency < node.cost) return COST;
  return OK;
}

/** Pays the node's cost and records it on the slot; throws if `canBuy` says no. Does not save. */
export function buyNode(tree: Tree, slot: SlotSave, nodeId: string): void {
  const check = canBuy(tree, slot, nodeId);
  if (!check.ok) throw new Error(`cannot buy "${nodeId}": ${check.reason}`);
  slot.metaCurrency -= findNode(tree, nodeId).cost;
  slot.treeNodes.push(nodeKey(tree, nodeId));
}
