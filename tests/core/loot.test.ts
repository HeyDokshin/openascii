import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/engine/rng';
import { LOOT_LIMITS, LootTableDefSchema, rollLoot, type Drop, type LootCtx } from '../../src/mods/core/game/loot';
import type { ItemRegs } from '../../src/mods/core/game/items';
import type { Id, Tag } from '../../src/sdk/index';
import { fakeRegs } from './itemFixtures';

const BASES = {
  't:blade': { name: 'Blade', slot: 'weapon', icon: '/', weapon: { damage: [4, 8], type: 'core:physical', interval: 0.9, range: 2 } },
  't:cap': { name: 'Cap', slot: 'helm', icon: '^' },
};
const AFFIXES = {
  't:stout': { name: 'Stout', kind: 'prefix', slots: ['helm', 'weapon'], mods: [{ stat: 'core:life', op: 'flat', range: [5, 15] }] },
  't:of_ash': { name: 'of Ash', kind: 'suffix', slots: ['helm', 'weapon'], mods: [{ stat: 'core:resist_fire', op: 'flat', range: [0.05, 0.15] }] },
  't:grim': { name: 'Grim', kind: 'prefix', slots: ['helm', 'weapon'], mods: [{ stat: 'core:crit_chance', op: 'flat', range: [0.02, 0.05] }] },
  't:of_wards': { name: 'of Wards', kind: 'suffix', slots: ['helm', 'weapon'], mods: [{ stat: 'core:armour', op: 'flat', range: [3, 9] }] },
};

/** Item regs plus `loot_tables` entries (parsed) and tags of tables. */
function regsWith(tables: Record<string, unknown>, tableTags: Record<string, string[]> = {}): ItemRegs {
  const items = fakeRegs({ items: BASES, affixes: AFFIXES }, { 'items #t:gear': Object.keys(BASES) });
  const parsed = new Map(Object.entries(tables).map(([id, v]) => [id, LootTableDefSchema.parse(v)]));
  return {
    get: <T>(kind: string, id: Id) => (kind === 'loot_tables' ? (parsed.get(id) as T | undefined) : items.get<T>(kind, id)),
    resolve: (kind, ref) => (kind === 'loot_tables' ? ((ref.startsWith('#') ? (tableTags[ref] ?? []) : parsed.has(ref) ? [ref] : []) as Id[]) : items.resolve(kind, ref)),
    ids: (kind) => (kind === 'loot_tables' ? ([...parsed.keys()] as Id[]) : items.ids(kind)),
  };
}

const ctxOf = (regs: ItemRegs, o: Partial<LootCtx> = {}): LootCtx => ({
  regs,
  depth: 1,
  ilvlPerDepth: 2,
  goldPerDepth: 0.5,
  findGold: 0,
  findItems: 0,
  rarityWeights: { common: 10, magic: 5, rare: 2, unique: 0 },
  ...o,
});

const roll = (regs: ItemRegs, table: string, seed: number, o: Partial<LootCtx> = {}): Drop[] => {
  const out: Drop[] = [];
  rollLoot(table as Id, ctxOf(regs, o), new Rng(seed), out);
  return out;
};

const FOE = {
  chance: 1,
  rolls: [1, 2],
  entries: [
    { type: 'gold', weight: 4, amount: [3, 9] },
    { type: 'material', weight: 2, material: 't:dust', amount: [1, 2] },
    { type: 'item', weight: 3, items: '#t:gear' },
    { type: 'nothing', weight: 1 },
  ],
};

describe('rollLoot', () => {
  it('is deterministic for a seed', () => {
    const regs = regsWith({ 't:foe': FOE });
    const many = (seed: number) => Array.from({ length: 30 }, (_, i) => roll(regs, 't:foe', seed + i));
    expect(many(1)).toEqual(many(1));
    expect(many(1)).not.toEqual(many(2));
    const kinds = new Set(many(1).flat().map((d) => d.kind));
    expect([...kinds].sort()).toEqual(['gold', 'item', 'material']);
  });

  it('draws `rolls` entries when the `chance` succeeds, nothing otherwise, and nothing for a table that is not loaded', () => {
    const regs = regsWith({
      't:twice': { rolls: [2, 2], entries: [{ type: 'gold', weight: 1, amount: [1, 1] }] },
      't:never': { chance: 0, entries: [{ type: 'gold', weight: 1, amount: [1, 1] }] },
    });
    expect(roll(regs, 't:twice', 1)).toEqual([
      { kind: 'gold', amount: 1 },
      { kind: 'gold', amount: 1 },
    ]);
    expect(roll(regs, 't:never', 1)).toEqual([]);
    expect(roll(regs, 'gone:table', 1)).toEqual([]);
  });

  it('gold grows with depth and with find_gold', () => {
    const regs = regsWith({ 't:gold': { entries: [{ type: 'gold', weight: 1, amount: [10, 10] }] } });
    expect(roll(regs, 't:gold', 1)).toEqual([{ kind: 'gold', amount: 10 }]);
    expect(roll(regs, 't:gold', 1, { depth: 3 })).toEqual([{ kind: 'gold', amount: 20 }]);
    expect(roll(regs, 't:gold', 1, { depth: 3, findGold: 0.5 })).toEqual([{ kind: 'gold', amount: 30 }]);
  });

  it('items get their level from the depth (plus the entry bonus) and honour a minimum rarity', () => {
    const regs = regsWith({ 't:gear': { rolls: [3, 3], entries: [{ type: 'item', weight: 1, items: '#t:gear', ilvlBonus: 2, minRarity: 'magic' }] } });
    const out = roll(regs, 't:gear', 5, { depth: 4 });
    expect(out).toHaveLength(3);
    for (const d of out) {
      expect(d.kind).toBe('item');
      if (d.kind !== 'item') continue;
      expect(d.item.ilvl).toBe(1 + 3 * 2 + 2);
      expect(d.item.rarity).not.toBe('common');
    }
  });

  it('a table that names itself, or tables naming each other, ends: nesting stops at maxDepth and drops at maxDrops', () => {
    const regs = regsWith({
      't:loop': { rolls: [LOOT_LIMITS.maxRolls, LOOT_LIMITS.maxRolls], entries: [{ type: 'table', weight: 1, table: 't:loop' }, { type: 'gold', weight: 1, amount: [1, 1] }] },
      't:ping': { entries: [{ type: 'table', weight: 1, table: 't:pong' }] },
      't:pong': { entries: [{ type: 'table', weight: 1, table: 't:ping' }] },
    });
    for (let seed = 0; seed < 20; seed++) {
      expect(roll(regs, 't:loop', seed).length).toBeLessThanOrEqual(LOOT_LIMITS.maxDrops);
      expect(roll(regs, 't:ping', seed)).toEqual([]);
    }
    expect(Math.max(...Array.from({ length: 20 }, (_, s) => roll(regs, 't:loop', s).length))).toBe(LOOT_LIMITS.maxDrops);
  });

  it('a tag of tables that each draw the tag ends within the draw budget (maxDraws per roll) and says it was cut short', () => {
    const T = 10;
    const ids = Array.from({ length: T }, (_, i) => `t:fan${i}`);
    const regs = regsWith(
      Object.fromEntries(ids.map((id) => [id, { rolls: [LOOT_LIMITS.maxRolls, LOOT_LIMITS.maxRolls], entries: [{ type: 'table', weight: 1, table: '#t:fan' }] }])),
      { '#t:fan': ids },
    );
    class Counting extends Rng {
      calls = 0;
      override next(): number {
        this.calls++;
        return super.next();
      }
    }
    const rng = new Counting(1);
    const out: Drop[] = [];
    const complete = rollLoot('#t:fan' as Tag, ctxOf(regs), rng, out);
    expect(complete).toBe(false);
    expect(out).toEqual([]);
    // Each table visited draws its chance and its count once, each draw one entry.
    expect(rng.calls).toBeLessThanOrEqual(3 * LOOT_LIMITS.maxDraws);
    // An ordinary table is not cut short.
    expect(rollLoot('t:foe' as Id, ctxOf(regsWith({ 't:foe': FOE })), new Rng(1), [])).toBe(true);
  });

  it('a tag of tables rolls each table it names, in order', () => {
    const regs = regsWith(
      { 't:a': { entries: [{ type: 'gold', weight: 1, amount: [1, 1] }] }, 't:b': { entries: [{ type: 'gold', weight: 1, amount: [2, 2] }] } },
      { '#t:both': ['t:a', 't:b'] },
    );
    const out: Drop[] = [];
    rollLoot('#t:both' as Tag, ctxOf(regs), new Rng(1), out);
    expect(out).toEqual([
      { kind: 'gold', amount: 1 },
      { kind: 'gold', amount: 2 },
    ]);
  });

  it('an item entry whose bases are not loaded drops nothing', () => {
    const regs = regsWith({ 't:none': { entries: [{ type: 'item', weight: 1, items: '#t:nothing' }] } });
    expect(roll(regs, 't:none', 1)).toEqual([]);
  });
});

describe('chancePerDepth', () => {
  const MARK = { chance: 0.2, chancePerDepth: 0.05, entries: [{ type: 'material', weight: 1, material: 't:dust', amount: [1, 1] }] };
  const rate = (regs: ItemRegs, table: string, depth: number): number => {
    const rng = new Rng(7);
    let hits = 0;
    for (let i = 0; i < 10000; i++) {
      const out: Drop[] = [];
      rollLoot(table as Id, ctxOf(regs, { depth }), rng, out);
      if (out.length > 0) hits++;
    }
    return hits / 10000;
  };
  it('drops at `chance` at depth 1 and at chance × (1 + chancePerDepth × (d − 1)) deeper', () => {
    const regs = regsWith({ 't:mark': MARK });
    expect(Math.abs(rate(regs, 't:mark', 1) - 0.2)).toBeLessThan(0.02);
    expect(Math.abs(rate(regs, 't:mark', 21) - 0.4)).toBeLessThan(0.02);
  });
  it('caps the chance at 1', () => {
    const regs = regsWith({ 't:cap': { ...MARK, chance: 0.9, chancePerDepth: 1 } });
    expect(rate(regs, 't:cap', 5)).toBe(1);
  });
  it('is 0 by default: the depth changes nothing', () => {
    expect(LootTableDefSchema.parse({ entries: [{ type: 'nothing', weight: 1 }] }).chancePerDepth).toBe(0);
  });
});

describe('LootTableDefSchema (mod data is untrusted)', () => {
  const bad = [
    { entries: [] },
    { entries: [{ type: 'gold', weight: -1, amount: [1, 2] }] },
    { entries: [{ type: 'gold', weight: 1, amount: [5, 2] }] },
    { entries: [{ type: 'gold', weight: 1, amount: [1, LOOT_LIMITS.maxGold + 1] }] },
    { rolls: [0, LOOT_LIMITS.maxRolls + 1], entries: [{ type: 'nothing', weight: 1 }] },
    { chance: 1.5, entries: [{ type: 'nothing', weight: 1 }] },
    { chancePerDepth: -0.1, entries: [{ type: 'nothing', weight: 1 }] },
    { chancePerDepth: 1.5, entries: [{ type: 'nothing', weight: 1 }] },
    { entries: Array.from({ length: LOOT_LIMITS.maxEntries + 1 }, () => ({ type: 'nothing', weight: 1 })) },
    { entries: [{ type: 'item', weight: 1, ilvlBonus: LOOT_LIMITS.maxIlvlBonus + 1 }] },
    { entries: [{ type: 'material', weight: 1, material: 't:dust', amount: [0, LOOT_LIMITS.maxStack + 1] }] },
    { entries: [{ type: 'mystery', weight: 1 }] },
  ];
  it.each(bad.map((b, i) => [i, b] as const))('refuses bad table %i', (_i, b) => {
    expect(LootTableDefSchema.safeParse(b).success).toBe(false);
  });
});

describe("core's item content", () => {
  it('has 18 bases, 30 affixes, 8 uniques and four materials, all well-formed against the loaded content', async () => {
    const { bootCore } = await import('./boot');
    const b = bootCore(1);
    const r = b.world.registries;
    expect(r.ids('items')).toHaveLength(18);
    expect(r.ids('affixes')).toHaveLength(30);
    expect(r.ids('uniques')).toHaveLength(8);
    expect(r.ids('materials')).toHaveLength(4);
    expect(r.get('materials', 'core:oath_mark' as Id)).toMatchObject({ name: 'Oath Mark', icon: '¤', color: 0xd8b45a });
    expect(r.resolve('items', '#core:items' as Tag)).toHaveLength(18);
    const stats = new Set(r.ids('stats'));
    const mods = [
      ...r.ids('items').flatMap((id) => r.get<{ implicit: { stat: Id }[] }>('items', id)!.implicit.map((m) => m.stat)),
      ...r.ids('affixes').flatMap((id) => r.get<{ mods: { stat: Id }[] }>('affixes', id)!.mods.map((m) => m.stat)),
      ...r.ids('uniques').flatMap((id) => r.get<{ mods: { stat: Id }[] }>('uniques', id)!.mods.map((m) => m.stat)),
    ];
    expect(mods.filter((s) => !stats.has(s))).toEqual([]);
    for (const id of r.ids('uniques')) expect(r.resolve('items', r.get<{ base: Id }>('uniques', id)!.base), id).not.toHaveLength(0);
    for (const id of r.ids('items')) {
      const sprite = r.get<{ sprite?: Id }>('items', id)!.sprite;
      if (sprite !== undefined) expect(r.get('sprites', sprite), `${id} draws ${sprite}`).toBeDefined();
    }
    // Every enemy that drops names a loaded table, and every table entry names loaded content.
    for (const id of r.ids('enemies')) {
      const loot = r.get<{ loot?: Id }>('enemies', id)!.loot;
      if (loot !== undefined) expect(r.resolve('loot_tables', loot), `${id} drops ${loot}`).not.toHaveLength(0);
    }
    for (const id of r.ids('loot_tables'))
      for (const e of r.get<{ entries: Record<string, string>[] }>('loot_tables', id)!.entries) {
        if (e.type === 'material') expect(r.get('materials', e.material as Id)).toBeDefined();
        if (e.type === 'table') expect(r.resolve('loot_tables', e.table as Id)).not.toHaveLength(0);
        if (e.type === 'item') expect(r.resolve('items', e.items as Id)).not.toHaveLength(0);
      }
  });

  it('rolls every rarity and items of every slot from core:gear', async () => {
    const { bootCore } = await import('./boot');
    const b = bootCore(1);
    const items: Drop[] = [];
    const rng2 = new Rng(5);
    for (let i = 0; i < 3000; i++) {
      const o: Drop[] = [];
      rollLoot('core:gear' as Id, ctxOf(b.world.registries, { depth: 1 + (i % 12), rarityWeights: { common: 100, magic: 30, rare: 8, unique: 1.5 } }), rng2, o);
      items.push(...o);
    }
    const rarities = new Set(items.map((d) => (d.kind === 'item' ? d.item.rarity : '')));
    expect([...rarities].sort()).toEqual(['common', 'magic', 'rare', 'unique']);
    const slots = new Set(items.map((d) => (d.kind === 'item' ? b.world.registries.get<{ slot: string }>('items', d.item.base)!.slot : '')));
    expect([...slots].sort()).toEqual(['amulet', 'armour', 'helm', 'offhand', 'ring', 'weapon']);
  });
});
