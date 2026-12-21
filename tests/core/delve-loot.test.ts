import { afterEach, describe, expect, it, vi } from 'vitest';
import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount } from '../../src/engine/save/schema';
import { DELVE, FIGHTER, UNIT, type DelveState, type Fighter, type Unit } from '../../src/mods/core/delve/components';
import { delveContext } from '../../src/mods/core/delve/context';
import { endDelve } from '../../src/mods/core/delve/flow';
import { applyGear } from '../../src/mods/core/delve/gear';
import { eliteLoot } from '../../src/mods/core/delve/elites';
import { dropLoot, MARK_LOOT } from '../../src/mods/core/delve/loot';
import { createRng } from '../../src/sdk/index';
import { BAG_SIZE, HeroSaveDef, newHero, type HeroSave, type ItemInstance } from '../../src/mods/core/game/hero';
import type { Id, LoadedMod } from '../../src/sdk/index';
import { bootCore, keysOnly, type CoreBoot } from './boot';

afterEach(() => vi.restoreAllMocks());

/** A weak enemy (one blow kills it, its blows do nothing) whose loot is `loot`. */
const dummy = (loot: string, o: Record<string, unknown> = {}) => ({
  id: 'dummy',
  tags: ['#vault:foes'],
  name: 'Dummy',
  sprite: 'core:skeleton',
  life: 1,
  attack: { damage: 0, type: 'core:physical', interval: 2, range: 1, windup: 0.3 },
  speed: 6,
  xp: 1,
  loot,
  ...o,
});

const TABLES = [
  { id: 'gold', tags: ['#vault:drops'], entries: [{ type: 'gold', weight: 1, amount: [5, 5] }] },
  { id: 'dust', tags: ['#vault:drops'], entries: [{ type: 'material', weight: 1, material: 'core:bone_dust', amount: [2, 2] }] },
  { id: 'blade', tags: ['#vault:drops'], entries: [{ type: 'item', weight: 1, items: 'core:barrow_blade' }] },
  { id: 'two_blades', rolls: [2, 2], entries: [{ type: 'item', weight: 1, items: 'core:barrow_blade' }] },
];

/** Dungeon `vault:hall`: a fight room with one dummy at `at` of its width, then the stairs; two floors' worth of the same. */
function vault(loot = '#vault:drops', at = 0.4): LoadedMod {
  return {
    manifest: { id: 'vault', name: 'Vault', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
    data: {
      'data/dungeons/hall.json': [{ id: 'hall', name: 'Hall', rooms: '#vault:rooms', backdrop: 'core:crypt_walls', floorRooms: [2, 2], bossEvery: 0 }],
      'data/rooms/hall.json': [
        { id: 'pit', tags: ['#vault:rooms'], kind: 'fight', width: 120, packs: [{ enemies: '#vault:foes', count: [1, 1], at: [at, at] }] },
        { id: 'down', tags: ['#vault:rooms'], kind: 'stairs', width: 100 },
      ],
      'data/enemies/foes.json': [dummy(loot)],
      'data/loot_tables/vault.json': TABLES,
    },
    builtIn: false,
  };
}

const junk = (): ItemInstance => ({ base: 'core:pot_helm' as Id, ilvl: 1, rarity: 'common', affixes: [], upgrade: 0 });

interface Delve extends CoreBoot {
  events: [string, any, number][];
  ofType(type: string): any[];
  state(): DelveState;
  hero(): HeroSave;
  heroFighter(): Fighter;
  saved(): HeroSave;
  until(done: () => boolean, max?: number): void;
}

function delve(mod: LoadedMod, hero: HeroSave = newHero()): Delve {
  const acc = newAccount();
  createSlot(acc, 0, 'Ada', 'core:warden' as Id);
  acc.slots[0]!.hero = encode(HeroSaveDef, keysOnly(hero));
  const b = bootCore(1, [mod], 'core:title' as Id, {}, {}, acc);
  const events: [string, any, number][] = [];
  for (const type of ['core:loot_dropped', 'core:loot_picked', 'core:killed', 'core:delve_end', 'core:hero_died', 'host:notice', 'core:room_entered'])
    b.sim.events.on(type, (p) => events.push([type, structuredClone(p), b.sim.tickCount]), 'tests');
  b.stack.push('core:hub' as Id);
  b.sim.events.emit('core:start_delve', { dungeon: 'vault:hall', depth: 1, seed: 3 });
  expect(b.stack.top()).toBe('core:delve');
  const ent = b.world.entities;
  const delves = ent.component<DelveState>(DELVE);
  const dq = ent.defineQuery(DELVE);
  const fq = ent.defineQuery(FIGHTER, UNIT);
  const ctx = delveContext(b.core);
  const d: Delve = {
    ...b,
    events,
    ofType: (type) => events.filter(([t]) => t === type).map(([, p]) => p),
    state: () => delves.get(dq.ids[0]!)!,
    hero: () => ctx.heroSave!,
    heroFighter: () => ent.component<Fighter>(FIGHTER).get(fq.ids.find((e) => ent.component<Unit>(UNIT).get(e)!.team === 0)!)!,
    saved: () => decode(HeroSaveDef, acc.slots[0]!.hero),
    until(done, max = 60 * 60) {
      for (let i = 0; i < max; i++) {
        if (done()) return;
        b.step();
      }
      throw new Error('never happened');
    },
  };
  const h = d.heroFighter();
  h.life = h.maxLife = 1e9;
  return d;
}

const drops = (d: Delve) => delveContext(d.core).loot.drops.filter((x) => x.active);

describe('drops in a delve', () => {
  it("a slain enemy's gold, material and item lie where it fell, and the hero picks them up as it walks over them", () => {
    const d = delve(vault());
    d.until(() => d.ofType('core:killed').length === 1);
    const at = d.ofType('core:killed')[0].x as number;
    const dropped = d.ofType('core:loot_dropped');
    expect(dropped.map((p) => p.kind)).toEqual(['gold', 'material', 'item']);
    expect(dropped.map((p) => p.x)).toEqual([at, at + 1, at + 2]);
    expect(drops(d)).toHaveLength(3);
    d.until(() => d.ofType('core:loot_picked').length === 3);
    expect(drops(d)).toHaveLength(0);
    const s = d.state();
    expect(s.found.gold).toBe(5);
    expect(s.found.materials).toEqual({ 'core:bone_dust': 2 });
    expect(s.found.items).toBe(1);
    const blade = d.hero().bag.find((x) => x !== null)!;
    expect(blade.base).toBe('core:barrow_blade');
    expect(s.foundItems).toEqual([blade]);
    // Out by the stairs: everything is kept.
    d.until(() => s.phase === 'stairs');
    d.frame();
    d.press('right');
    d.frame();
    d.press('confirm');
    d.frame();
    expect(d.ofType('core:delve_end')[0]).toMatchObject({ reason: 'left', kept: { gold: 5, items: 1, materials: { 'core:bone_dust': 2 } } });
    const saved = d.saved();
    expect(saved.gold).toBe(5);
    expect(saved.materials).toEqual({ 'core:bone_dust': 2 });
    expect(saved.bag.filter((x) => x !== null)).toEqual([blade]);
  });

  it('a loot tag that draws itself without end is cut short at the draw budget, with one warning, and the delve goes on', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mod = vault('#vault:fan');
    const fan = Array.from({ length: 10 }, (_, i) => ({ id: `fan${i}`, tags: ['#vault:fan'], rolls: [6, 6], entries: [{ type: 'table', weight: 1, table: '#vault:fan' }] }));
    mod.data['data/loot_tables/vault.json'] = [...TABLES, ...fan];
    (mod.data['data/rooms/hall.json'] as Record<string, unknown>[])[0]!.packs = [{ enemies: '#vault:foes', count: [3, 3], at: [0.3, 0.5] }];
    const d = delve(mod);
    d.until(() => d.ofType('core:killed').length === 3);
    expect(warn.mock.calls.filter((c) => c.join(' ').includes('#vault:fan'))).toHaveLength(1);
    d.until(() => d.state().phase === 'stairs');
  });

  it('what storage holds never shares the live hero: an item picked up after the last checkpoint is not stored until the next', () => {
    const d = delve(vault('vault:blade'));
    d.until(() => d.ofType('core:loot_picked').length === 1);
    expect(d.hero().bag.some((x) => x !== null)).toBe(true);
    // A save now (asked for by anything) writes what the slot holds: the hero as at its last write.
    expect(d.saved().bag.every((x) => x === null)).toBe(true);
    d.until(() => d.state().phase === 'stairs');
    expect(d.saved().bag.filter((x) => x !== null)).toHaveLength(1);
  });

  it('a full bag leaves the item on the floor with one notice; a cell freed while in the room picks it up', () => {
    const hero = newHero();
    hero.bag = Array.from({ length: BAG_SIZE }, junk);
    const d = delve(vault('vault:blade'), hero);
    d.until(() => d.ofType('core:loot_dropped').length === 1);
    d.step(240);
    expect(drops(d)).toHaveLength(1);
    expect(d.ofType('core:loot_picked')).toEqual([]);
    const notices = d.ofType('host:notice').map((p) => p.text as string);
    expect(notices.filter((t) => t.includes('Barrow Blade'))).toHaveLength(1);
    expect(notices.find((t) => t.includes('Barrow Blade'))).toMatch(/bag full/i);
    d.hero().bag[4] = null;
    d.step();
    expect(d.ofType('core:loot_picked')).toHaveLength(1);
    expect(d.hero().bag[4]!.base).toBe('core:barrow_blade');
  });

  it('an item left on the floor of a room is gone once the hero walks into the next room', () => {
    const hero = newHero();
    hero.bag = Array.from({ length: BAG_SIZE }, junk);
    const d = delve(vault('vault:blade'), hero);
    d.until(() => d.ofType('core:room_entered').length === 2);
    expect(drops(d)).toHaveLength(0);
    expect(d.ofType('core:loot_picked')).toEqual([]);
  });

  it('two items and one free cell on the same tick: the one dropped first goes in, the other stays (with its notice)', () => {
    const hero = newHero();
    hero.bag = Array.from({ length: BAG_SIZE }, junk);
    const d = delve(vault('vault:two_blades'), hero);
    d.until(() => d.ofType('core:loot_dropped').length === 2);
    d.step(240);
    const [first, second] = delveContext(d.core).loot.drops.filter((x) => x.active);
    const firstItem = first!.item!;
    const secondItem = second!.item!;
    d.hero().bag[0] = null;
    d.step();
    expect(d.hero().bag[0]).toBe(firstItem);
    expect(drops(d).map((x) => x.item)).toEqual([secondItem]);
  });

  it('a hero who falls on the tick an item could be picked up picks nothing; what it picked before is kept', () => {
    const d = delve(vault('vault:two_blades'));
    d.hero().bag = d.hero().bag.map((_, i) => (i === 0 ? null : junk()));
    d.until(() => d.ofType('core:loot_picked').length === 1);
    const picked = d.hero().bag[0]!;
    d.until(() => drops(d).length === 1 && drops(d)[0]!.x <= delveContext(d.core).pos.get(delveContext(d.core).hero)!.x);
    // On one tick: a cell is free for the second item, and the hero falls.
    d.hero().bag[5] = null;
    d.heroFighter().life = 0;
    d.step();
    expect(d.state().phase).toBe('dying');
    expect(d.hero().bag[5]).toBeNull();
    expect(d.ofType('core:loot_picked')).toHaveLength(1);
    d.until(() => d.ofType('core:delve_end').length === 1);
    expect(d.ofType('core:delve_end')[0]).toMatchObject({ reason: 'died', kept: { items: 1 }, lost: { items: 0 } });
    expect(d.saved().bag).toContainEqual(picked);
  });

  it('an item lying where the hero stops at the stairs is picked up on that very tick, and kept when it leaves', () => {
    const d = delve(vault('vault:gold'));
    d.until(() => d.state().floor.rooms[d.state().room]!.kind === 'stairs');
    const s = d.state();
    const blade: ItemInstance = { base: 'core:barrow_blade' as Id, ilvl: 1, rarity: 'common', affixes: [], upgrade: 0 };
    dropLoot(d.core, [{ kind: 'item', item: blade }], s.stopAt);
    let stairsAt = -1;
    d.until(() => {
      if (s.phase === 'stairs' && stairsAt < 0) stairsAt = d.sim.tickCount;
      return s.phase === 'stairs';
    });
    const picked = d.events.filter(([t, p]) => t === 'core:loot_picked' && p.kind === 'item');
    expect(picked).toHaveLength(1);
    expect(picked[0]![2]).toBe(d.sim.tickCount - 1);
    expect(d.hero().bag).toContain(blade);
    endDelve(d.core, 'left');
    expect(d.saved().bag).toContainEqual(blade);
  });

  it('abandoning keeps the items banked at the last stairs and loses those found since, wherever they are now', () => {
    const d = delve(vault('vault:blade'));
    d.until(() => d.ofType('core:loot_picked').length === 1);
    const first = d.state().foundItems[0]!;
    d.until(() => d.state().phase === 'stairs');
    d.frame();
    d.press('confirm'); // descend
    d.frame();
    d.until(() => d.ofType('core:loot_picked').length === 2);
    const second = d.state().foundItems[1]!;
    // The second one is worn by now: it goes all the same.
    const cell = d.hero().bag.indexOf(second);
    d.hero().bag[cell] = null;
    d.hero().equipped.weapon = second;
    endDelve(d.core, 'closed');
    expect(d.ofType('core:delve_end')[0]).toMatchObject({ reason: 'closed', kept: { items: 1 }, lost: { items: 1 } });
    const saved = d.saved();
    expect(saved.bag).toContainEqual(first);
    expect(saved.equipped.weapon).toBeUndefined();
    expect(saved.bag.filter((x) => x !== null)).toHaveLength(1);
  });
});

describe('a full bag, and every way out of a room', () => {
  const blade = (): ItemInstance => ({ base: 'core:barrow_blade' as Id, ilvl: 1, rarity: 'common', affixes: [], upgrade: 0 });
  const fullHero = (): HeroSave => {
    const hero = newHero();
    hero.bag = Array.from({ length: BAG_SIZE }, junk);
    return hero;
  };
  /** At the stairs with a full bag and `it` left on the floor of the stairs room (told once). */
  const atStairsWithItemLeft = (it: ItemInstance): Delve => {
    const d = delve(vault('vault:gold'), fullHero());
    d.until(() => d.state().floor.rooms[d.state().room]!.kind === 'stairs');
    dropLoot(d.core, [{ kind: 'item', item: it }], d.state().stopAt - 4);
    d.until(() => d.state().phase === 'stairs');
    d.frame();
    expect(d.stack.top()).toBe('core:fork');
    expect(drops(d).map((x) => x.item)).toEqual([it]);
    const told = d.ofType('host:notice').map((p) => p.text as string).filter((t) => t.includes('Barrow Blade'));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/floor of this room/);
    return d;
  };
  /** Opens the bag from the screen on top, throws away the first bag cell (X twice) and closes it. */
  const freeFirstCellInBag = (d: Delve): void => {
    d.press('bag');
    d.frame();
    expect(d.stack.top()).toBe('core:bag');
    for (let i = 0; i < 7; i++) {
      d.press('down');
      d.frame();
    }
    d.press('delete');
    d.frame();
    d.press('delete');
    d.frame();
    d.press('bag');
    d.frame();
  };

  it('stairs, descend: a cell freed in the bag opened at the stairs picks the item up, and it goes down with the hero', () => {
    const it0 = blade();
    const d = atStairsWithItemLeft(it0);
    freeFirstCellInBag(d);
    expect(d.stack.top()).toBe('core:fork');
    expect(d.hero().bag[0]).toBe(it0);
    expect(drops(d)).toHaveLength(0);
    d.press('confirm'); // descend
    d.frame();
    expect(d.state().depth).toBe(2);
    expect(d.hero().bag[0]).toBe(it0);
    expect(d.state().foundItems).toContain(it0);
  });

  it('stairs, descend: a cell freed any other way before descending picks the item up first', () => {
    const it0 = blade();
    const d = atStairsWithItemLeft(it0);
    d.hero().bag[3] = null;
    d.press('confirm'); // descend
    d.frame();
    expect(d.state().depth).toBe(2);
    expect(d.hero().bag[3]).toBe(it0);
  });

  it('stairs, return to the hub: a cell freed at the stairs keeps the item, written with the hero', () => {
    const it0 = blade();
    const d = atStairsWithItemLeft(it0);
    d.hero().bag[3] = null;
    d.press('right');
    d.frame();
    d.press('confirm'); // return to hub
    d.frame();
    expect(d.ofType('core:delve_end')[0]).toMatchObject({ reason: 'left', kept: { items: 1 } });
    expect(d.saved().bag[3]).toEqual(it0);
  });

  it('a fork: a cell freed in the bag opened there picks the item up before a door is chosen', () => {
    const mod = vault('vault:gold');
    (mod.data['data/dungeons/hall.json'] as Record<string, unknown>[])[0]!.floorRooms = [3, 3];
    const d = delve(mod, fullHero());
    d.until(() => d.state().phase === 'fork');
    d.frame();
    expect(d.stack.top()).toBe('core:fork');
    const it0 = blade();
    const ctx = delveContext(d.core);
    dropLoot(d.core, [{ kind: 'item', item: it0 }], ctx.pos.get(ctx.hero)!.x - 3);
    freeFirstCellInBag(d);
    expect(d.hero().bag[0]).toBe(it0);
    d.press('confirm'); // the first door
    d.frame();
    d.until(() => d.ofType('core:room_entered').length === 2);
    expect(d.hero().bag[0]).toBe(it0);
  });

  it('a feature choice (offer): a cell freed in the bag opened there picks up what the hero left behind', () => {
    const mod = vault('vault:gold');
    const rooms = mod.data['data/rooms/hall.json'] as Record<string, unknown>[];
    rooms[0] = { id: 'pit', tags: ['#vault:rooms'], kind: 'fight', width: 120, feature: 'core:cursed_chest' };
    const d = delve(mod, fullHero());
    d.until(() => d.state().phase === 'offer');
    d.frame();
    expect(d.stack.top()).toBe('core:fork');
    const it0 = blade();
    const ctx = delveContext(d.core);
    dropLoot(d.core, [{ kind: 'item', item: it0 }], ctx.pos.get(ctx.hero)!.x - 3);
    // Reached but not picked up: the choice holds the simulation, so the bag is what frees it.
    freeFirstCellInBag(d);
    expect(d.hero().bag[0]).toBe(it0);
    expect(d.state().phase).toBe('offer');
  });

  it("a chest's spoils with a full bag stay on the floor with the notice; a cell freed while walking on picks them up", () => {
    const mod = vault('vault:gold');
    (mod.data['data/rooms/hall.json'] as Record<string, unknown>[])[0] = { id: 'pit', tags: ['#vault:rooms'], kind: 'fight', width: 160, feature: 'vault:box' };
    mod.data['data/room_features/vault.json'] = [
      { id: 'box', name: 'Box', sprite: 'core:chest', actions: { use: 'open', after: 'opened' }, use: { handler: 'core:chest', params: { loot: 'vault:blade', rolls: 1 } } },
    ];
    const d = delve(mod, fullHero());
    d.until(() => d.ofType('host:notice').some((p) => (p.text as string).includes('Barrow Blade')));
    expect(d.state().phase).toBe('walk');
    expect(drops(d)).toHaveLength(1);
    // The bag, opened now, holds the simulation; a freed cell picks the spoils up when it closes.
    d.frame();
    freeFirstCellInBag(d);
    expect(d.hero().bag[0]!.base).toBe('core:barrow_blade');
    expect(drops(d)).toHaveLength(0);
  });
});

describe('gear in a delve', () => {
  /** The vault with a dummy that takes many blows. */
  const sturdy = (): LoadedMod => {
    const mod = vault('vault:gold', 0.6);
    (mod.data['data/enemies/foes.json'] as Record<string, unknown>[])[0]!.life = 5000;
    return mod;
  };
  const blightcrown = (): ItemInstance => ({ base: 'core:shroud_cowl' as Id, ilvl: 10, rarity: 'unique', unique: 'core:blightcrown' as Id, affixes: [], upgrade: 0 });
  const blade = (): ItemInstance => ({ base: 'core:barrow_blade' as Id, ilvl: 1, rarity: 'common', affixes: [], upgrade: 0 });

  it("a worn unique's on-hit effect lands with the hero's blow, through the effects registry", () => {
    const hero = newHero();
    hero.equipped.helm = blightcrown();
    const d = delve(sturdy(), hero);
    const ctx = delveContext(d.core);
    expect(ctx.heroOnHit?.map((s) => s.effect)).toEqual(['core:poison']);
    const ent = d.world.entities;
    const enemy = () => {
      const q = ent.defineQuery(FIGHTER, UNIT);
      const e = q.ids.find((x) => ent.component<Unit>(UNIT).get(x)!.team === 1);
      return e === undefined ? undefined : ent.component<Fighter>(FIGHTER).get(e);
    };
    d.until(() => (enemy()?.poisonTicks ?? 0) > 0);
  });

  it("a worn weapon's blows roll within its damage range", () => {
    const hero = newHero();
    hero.equipped.weapon = blade();
    const d = delve(sturdy(), hero);
    const hits: { amount: number; crit: boolean }[] = [];
    const ctx = delveContext(d.core);
    d.sim.events.on('core:hit', (p) => {
      const h = p as { src: number; amount: number; crit: boolean; blocked: boolean; type: string };
      if (h.src === ctx.hero && !h.crit && !h.blocked && h.type === 'core:physical') hits.push({ amount: h.amount, crit: h.crit });
    }, 'tests');
    d.until(() => hits.length >= 12);
    const amounts = hits.map((h) => h.amount);
    expect(new Set(amounts.map((a) => Math.round(a * 100))).size).toBeGreaterThan(1);
    // The blade rolls 4..8 on top of the class's own physical damage: a spread of at most 4.
    expect(Math.max(...amounts) - Math.min(...amounts)).toBeLessThanOrEqual(4 + 1e-9);
  });

  it("a worn weapon's spread is its own: doubling the damage stat doubles the middle of the blow, not the ±2 around it", () => {
    const hero = newHero();
    hero.equipped.weapon = blade();
    const d = delve(sturdy(), hero);
    const ctx = delveContext(d.core);
    const stats = d.world.stats(ctx.hero);
    const before = stats.get('core:damage_physical' as Id);
    stats.add({ stat: 'core:damage_physical' as Id, op: 'add_pct', value: 1, source: 'tests' });
    const doubled = stats.get('core:damage_physical' as Id);
    expect(doubled).toBeCloseTo(2 * before);
    const amounts: number[] = [];
    d.sim.events.on('core:hit', (p) => {
      const h = p as { src: number; amount: number; crit: boolean; blocked: boolean; type: string };
      if (h.src === ctx.hero && !h.crit && !h.blocked && h.type === 'core:physical') amounts.push(h.amount);
    }, 'tests');
    d.until(() => amounts.length >= 12);
    expect(Math.max(...amounts) - Math.min(...amounts)).toBeLessThanOrEqual(4 + 1e-9);
    for (const a of amounts) expect(Math.abs(a - doubled)).toBeLessThanOrEqual(2 + 1e-9);
  });

  it('wearing and taking off leaves no trace in the stats', () => {
    const d = delve(sturdy());
    const ctx = delveContext(d.core);
    const stats = d.world.stats(ctx.hero);
    const ids = d.world.registries.ids('stats');
    const before = ids.map((s) => stats.get(s));
    ctx.heroSave!.equipped.helm = blightcrown();
    ctx.heroSave!.equipped.weapon = blade();
    applyGear(d.core, ctx);
    expect(ids.map((s) => stats.get(s))).not.toEqual(before);
    delete ctx.heroSave!.equipped.helm;
    delete ctx.heroSave!.equipped.weapon;
    applyGear(d.core, ctx);
    expect(ids.map((s) => stats.get(s))).toEqual(before);
    expect(ctx.heroOnHit).toBeNull();
    expect(ctx.heroWeapon).toBeNull();
    expect(ctx.gear).toEqual([]);
  });
});

describe('Oath Marks', () => {
  const MARK = 'core:oath_mark';
  const marks = (d: Delve) => d.ofType('core:loot_dropped').filter((p) => p.id === MARK);

  it('the three tables are named by MARK_LOOT and loaded', () => {
    const d = delve(vault());
    for (const id of Object.values(MARK_LOOT)) expect(d.world.registries.get('loot_tables', id)).toBeDefined();
  });

  it('eliteLoot rolls marks_elite at roughly 0.4 over 400 seeded rolls (marks_foe is the kill handler\'s, not eliteLoot\'s)', () => {
    const d = delve(vault());
    const ctx = delveContext(d.core);
    let hits = 0;
    for (let seed = 1; seed <= 400; seed++) {
      ctx.loot.clear();
      ctx.marksRng = createRng(seed).fork('marks');
      const before = marks(d).length;
      eliteLoot(d.core, [], 0, 10);
      if (marks(d).length > before) hits++;
    }
    expect(Math.abs(hits / 400 - 0.4)).toBeLessThan(0.07);
  });

  it('marks_foe is a rare, depth-grown roll', () => {
    const d = delve(vault());
    const def = d.world.registries.get<{ chance: number; chancePerDepth: number }>('loot_tables', MARK_LOOT.foe)!;
    expect(def).toMatchObject({ chance: 0.015, chancePerDepth: 0.05 });
  });

  it('for a fixed seed, the non-mark drops of a scripted room are the same whatever the mark tables do', () => {
    const rich = vault('vault:rich');
    rich.data['data/loot_tables/vault.json'] = [...TABLES, {
      id: 'rich',
      rolls: [1, 2],
      entries: [
        { type: 'gold', weight: 3, amount: [1, 9] },
        { type: 'material', weight: 2, material: 'core:bone_dust', amount: [1, 3] },
        { type: 'item', weight: 3, items: 'core:barrow_blade' },
        { type: 'nothing', weight: 1 },
      ],
    }];
    (rich.data['data/rooms/hall.json'] as Record<string, unknown>[])[0]!.packs = [{ enemies: '#vault:foes', count: [6, 6], at: [0.2, 0.6] }];
    const run = (chance: number) => {
      const d = delve(rich);
      for (const id of [MARK_LOOT.foe, MARK_LOOT.elite, MARK_LOOT.boss]) d.world.registries.get<{ chance: number }>('loot_tables', id)!.chance = chance;
      d.until(() => d.ofType('core:killed').length === 6);
      d.step(2);
      return d;
    };
    const quiet = run(0);
    const loud = run(1);
    expect(marks(quiet)).toEqual([]);
    expect(marks(loud).length).toBeGreaterThanOrEqual(6);
    const plain = (d: Delve) => d.ofType('core:loot_dropped').filter((p) => p.id !== MARK).map((p) => ({ kind: p.kind, id: p.id, amount: p.amount }));
    expect(plain(loud)).toEqual(plain(quiet));
    expect(plain(quiet).length).toBeGreaterThan(0);
  });

  describe('an elite killed in a delve', () => {
    const eliteVault = (): LoadedMod => {
      const m = vault('vault:rich');
      m.data['data/loot_tables/vault.json'] = [...TABLES, {
        id: 'rich',
        rolls: [1, 2],
        entries: [
          { type: 'gold', weight: 3, amount: [1, 9] },
          { type: 'material', weight: 2, material: 'core:bone_dust', amount: [1, 3] },
          { type: 'item', weight: 3, items: 'core:barrow_blade' },
          { type: 'nothing', weight: 1 },
        ],
      }];
      (m.data['data/rooms/hall.json'] as Record<string, unknown>[])[0]!.packs = [{ enemies: '#vault:foes', count: [5, 5], at: [0.2, 0.6], elite: [1, 1] }];
      return m;
    };
    /** Kills the room's five elites with the three mark tables at `chance` (marks_foe at `foe`); counts the loot Rng's draws. */
    const run = (chance: number, foe = chance) => {
      const d = delve(eliteVault());
      const reg = (id: Id) => d.world.registries.get<{ chance: number }>('loot_tables', id)!;
      reg(MARK_LOOT.foe).chance = foe;
      reg(MARK_LOOT.elite).chance = chance;
      reg(MARK_LOOT.boss).chance = chance;
      const draws = vi.spyOn(delveContext(d.core).lootRng, 'next');
      d.until(() => d.ofType('core:killed').length === 5);
      d.step(2);
      return { d, draws: draws.mock.calls.length };
    };
    const plain = (d: Delve) => d.ofType('core:loot_dropped').filter((p) => p.id !== MARK).map((p) => ({ kind: p.kind, id: p.id, amount: p.amount }));

    it('rolls marks_elite (once per elite, with marks_foe at 0) with marksRng: the loot Rng is drawn the same and the other drops are the same', () => {
      const quiet = run(0);
      const loud = run(1, 0);
      expect(marks(quiet.d)).toEqual([]);
      expect(marks(loud.d)).toHaveLength(5);
      expect(loud.draws).toBe(quiet.draws);
      expect(quiet.draws).toBeGreaterThan(0);
      expect(plain(loud.d)).toEqual(plain(quiet.d));
    });

    it('rolls marks_foe on top of marks_elite at the same column', () => {
      const { d } = run(1);
      expect(marks(d).length).toBeGreaterThanOrEqual(10);
    });
  });
});
