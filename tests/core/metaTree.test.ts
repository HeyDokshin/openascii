import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { Id, SlotSave } from '../../src/sdk/index';
import { createSlot } from '../../src/engine/save/schema';
import { loadAccount, openKV, saveAccount } from '../../src/engine/save/idb';
import { coreOf, runEntity } from '../../src/mods/core/run/context';
import type { ClassDef } from '../../src/mods/core/run/defs';
import { buyNode, canBuy, missingRequires, nodeKey, treeOf, type Tree } from '../../src/mods/core/meta/tree';
import { bootCore, type CoreBoot } from './boot';

const WANDERER = 'core:wanderer' as Id;
const MAX_HP = 'core:max_hp' as Id;

function slotWith(currency: number, owned: string[] = []): SlotSave {
  return { name: 'Ada', classId: WANDERER, metaCurrency: currency, treeNodes: owned as Id[], parkedNodes: [], stats: { runs: 0, wins: 0, bestDistance: 0, kills: 0 } };
}

const tree: Tree = {
  id: 'test:t' as Id,
  name: 'T',
  nodes: [
    { id: 'root', name: 'Root', desc: '', cost: 10, requires: [], effects: [], pos: [0, 0] },
    { id: 'left', name: 'Left', desc: '', cost: 20, requires: ['root'], effects: [], pos: [0, 4] },
    { id: 'both', name: 'Both', desc: '', cost: 5, requires: ['root', 'left'], effects: [], pos: [4, 8] },
  ],
};

describe('canBuy / buyNode', () => {
  it('a node is stored as <treeId>/<nodeId>, a valid id', () => {
    expect(nodeKey(tree, 'root')).toBe('test:t/root');
  });

  it('reasons: owned, requires (with the missing nodes), cost; ok otherwise', () => {
    expect(canBuy(tree, slotWith(100), 'root')).toEqual({ ok: true });
    expect(canBuy(tree, slotWith(100, ['test:t/root']), 'root')).toEqual({ ok: false, reason: 'owned' });
    expect(canBuy(tree, slotWith(100), 'left')).toEqual({ ok: false, reason: 'requires' });
    expect(canBuy(tree, slotWith(5), 'root')).toEqual({ ok: false, reason: 'cost' });
    expect(canBuy(tree, slotWith(100, ['test:t/root']), 'both')).toEqual({ ok: false, reason: 'requires' });
    expect(missingRequires(tree, slotWith(100, ['test:t/root']), 'both').map((n) => n.name)).toEqual(['Left']);
    expect(() => canBuy(tree, slotWith(100), 'nope')).toThrow(/unknown node/);
  });

  it('buyNode deducts the cost and records the node; throws when it cannot be bought', () => {
    const slot = slotWith(25);
    buyNode(tree, slot, 'root');
    expect(slot).toMatchObject({ metaCurrency: 15, treeNodes: ['test:t/root'] });
    expect(() => buyNode(tree, slot, 'root')).toThrow(/owned/);
    expect(() => buyNode(tree, slot, 'left')).toThrow(/cost/);
    expect(slot.metaCurrency).toBe(15);
  });

  it('a purchase persists through saveAccount → loadAccount', async () => {
    const b = bootCore(1);
    createSlot(b.account, 0, 'Ada', WANDERER);
    b.account.slots[0]!.metaCurrency = 50;
    const t = treeOf(b.world.registries, WANDERER)!;
    const first = t.nodes.find((n) => n.requires.length === 0)!;
    buyNode(t, b.account.slots[0]!, first.id);
    const kv = await openKV('task16-tree');
    await saveAccount(kv, b.account, b.host.mods);
    const loaded = await loadAccount(kv);
    expect(loaded.slots[0]).toMatchObject({ metaCurrency: 50 - first.cost, treeNodes: [`core:wanderer/${first.id}`] });
  });
});

describe('core trees and classes', () => {
  it('every class names a tree of at least 12 nodes with branching prerequisites and two kinds of effect', () => {
    const b = bootCore(1);
    const classes = b.world.registries.ids('classes');
    expect(classes.length).toBeGreaterThanOrEqual(2);
    for (const id of classes) {
      const cls = b.world.registries.get<ClassDef>('classes', id)!;
      expect(cls.description.length).toBeGreaterThan(0);
      const t = treeOf(b.world.registries, cls.tree)!;
      expect(t, `tree of ${id}`).toBeDefined();
      expect(t.nodes.length).toBeGreaterThanOrEqual(12);
      expect(t.nodes.some((n) => n.requires.length >= 2)).toBe(true);
      const effects = new Set(t.nodes.flatMap((n) => n.effects.map((e) => e.effect)));
      expect(effects.has('core:stat_mod' as Id)).toBe(true);
      expect(effects.size).toBeGreaterThanOrEqual(2);
    }
  });

  it('the two classes differ in base stats and starting weapon', () => {
    const b = bootCore(1);
    const [a, c] = b.world.registries.ids('classes').map((id) => b.world.registries.get<ClassDef>('classes', id)!);
    expect(a!.baseStats).not.toEqual(c!.baseStats);
    expect(a!.startingWeapons).not.toEqual(c!.startingWeapons);
  });

  it('a tree whose node requires an unknown node is refused as a data error', () => {
    const b = bootCore(1);
    const reg = b.sim.registries.get('trees');
    expect(() =>
      reg.add('core:bad' as Id, { name: 'Bad', nodes: [{ id: 'a', name: 'A', desc: '', cost: 1, requires: ['ghost'], effects: [], pos: [0, 0] }] }, 'tests'),
    ).toThrow(/ghost/);
  });
});

describe('startRun and the slot', () => {
  const start = (b: CoreBoot, slot?: number): number => {
    b.sim.events.emit('core:start_run', { classId: WANDERER, seed: 1, ...(slot === undefined ? {} : { slot }) });
    return coreOf(b.world).heroes.ids[0]!;
  };

  it('a hero started from a slot owning a +10 core:max_hp node has 10 more max hp (and full hp)', () => {
    const plain = bootCore(1);
    const base = plain.world.stats(start(plain)).get(MAX_HP);
    const b = bootCore(1);
    createSlot(b.account, 1, 'Ada', WANDERER);
    const t = treeOf(b.world.registries, WANDERER)!;
    const vigor = t.nodes.find((n) => n.id === 'vigor')!;
    expect(vigor.effects).toEqual([{ effect: 'core:stat_mod', params: { stat: 'core:max_hp', op: 'flat', value: 10 } }]);
    b.account.slots[1]!.treeNodes.push('core:wanderer/vigor' as Id);
    const hero = start(b, 1);
    expect(b.world.stats(hero).get(MAX_HP)).toBe(base + 10);
    expect(coreOf(b.world).health.get(hero)!.hp).toBe(base + 10);
    const c = coreOf(b.world);
    expect(c.run.get(runEntity(c))!.slot).toBe(1);
  });

  it('a granted-weapon node arms the hero at the start', () => {
    const b = bootCore(1);
    createSlot(b.account, 0, 'Ada', WANDERER);
    const t = treeOf(b.world.registries, WANDERER)!;
    const grant = t.nodes.find((n) => n.effects.some((e) => e.effect === 'core:grant_weapon'))!;
    b.account.slots[0]!.treeNodes.push(nodeKey(t, grant.id));
    const hero = start(b, 0);
    const weapon = (grant.effects.find((e) => e.effect === 'core:grant_weapon')!.params as { id: Id }).id;
    expect(coreOf(b.world).arsenal.get(hero)!.slots.map((s) => s.id)).toContain(weapon);
  });

  it('without a slot no nodes apply and run.slot is -1', () => {
    const b = bootCore(1);
    createSlot(b.account, 0, 'Ada', WANDERER);
    b.account.slots[0]!.treeNodes.push('core:wanderer/vigor' as Id);
    const plain = bootCore(1);
    const hero = start(b);
    expect(b.world.stats(hero).get(MAX_HP)).toBe(plain.world.stats(start(plain)).get(MAX_HP));
    const c = coreOf(b.world);
    expect(c.run.get(runEntity(c))!.slot).toBe(-1);
  });
});
