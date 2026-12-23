import { afterEach, describe, expect, it, vi } from 'vitest';
import { MOD_FAILED_EVENT, createRng, type Id, type LoadedMod, type ModApi } from '../../src/sdk/index';
import { encode } from '../../src/engine/save/codec';
import { createSlot, newAccount } from '../../src/engine/save/schema';
import { DELVE, FIGHTER, POS, SKILLS, UNIT, type DelveState, type Fighter, type HeroSkills, type Pos, type Unit } from '../../src/mods/core/delve/components';
import { delveContext } from '../../src/mods/core/delve/context';
import { descend, endDelve } from '../../src/mods/core/delve/flow';
import { doorLabelRow } from '../../src/mods/core/delve/hud';
import { POISON_PULSE_TICKS } from '../../src/mods/core/delve/status';
import { HeroSaveDef, newHero, type HeroSave } from '../../src/mods/core/game/hero';
import { ELITE_LIMITS, EnemyModifierDefSchema, eliteNumbers, newEliteNumbers, pickModifiers, type EnemyModifierDef } from '../../src/mods/core/game/elites';
import { FEATURE_LIMITS, RoomFeatureDefSchema } from '../../src/mods/core/game/features';
import { RoomDefSchema, fallbackRoom, type RoomDef } from '../../src/mods/core/game/defs';
import type { RoomFeatureDef } from '../../src/mods/core/game/features';
import { bootCore, keysOnly, type CoreBoot } from './boot';

afterEach(() => vi.restoreAllMocks());

const modifier = (o: Record<string, unknown> = {}): EnemyModifierDef =>
  EnemyModifierDefSchema.parse({ name: 'Test', nameAffix: 'Tester', aura: 'core:aura_elite', ...o });

describe('elite modifiers (pure)', () => {
  it('compose: life, damage and speed multiply, ward and leech add up, each within ELITE_LIMITS', () => {
    const a = modifier({ life: 2, damage: 1.5, speed: 1.2, ward: 0.3, leech: 0.2 });
    const b = modifier({ life: 1.5, damage: 2, speed: 1.5, ward: 0.4, leech: 0.3 });
    const n = eliteNumbers([a, b], newEliteNumbers());
    expect(n.life).toBeCloseTo(3);
    expect(n.damage).toBeCloseTo(3);
    expect(n.speed).toBeCloseTo(1.8);
    expect(n.ward).toBeCloseTo(0.7);
    expect(n.leech).toBeCloseTo(0.5);
    const none = eliteNumbers([], newEliteNumbers());
    expect(none).toEqual({ life: 1, damage: 1, speed: 1, ward: 0, leech: 0 });
  });

  it('the strongest modifiers data may give, stacked to the limit, stay finite and capped', () => {
    const max = modifier({ life: ELITE_LIMITS.maxMul, damage: ELITE_LIMITS.maxMul, speed: ELITE_LIMITS.maxSpeedMul, ward: ELITE_LIMITS.maxWard, leech: 1 });
    const n = eliteNumbers(Array(ELITE_LIMITS.maxModifiers + 5).fill(max), newEliteNumbers());
    expect(n.life).toBe(ELITE_LIMITS.maxMul);
    expect(n.damage).toBe(ELITE_LIMITS.maxMul);
    expect(n.speed).toBe(ELITE_LIMITS.maxSpeedMul);
    expect(n.ward).toBe(ELITE_LIMITS.maxWard);
    expect(n.leech).toBe(1);
  });

  it('refuses untrusted modifier data: huge or NaN multipliers, too many stat mods or effects, a "mul" of 0', () => {
    const bad = (o: Record<string, unknown>) => EnemyModifierDefSchema.safeParse({ name: 'X', nameAffix: 'X', aura: 'core:aura_elite', ...o }).success;
    expect(bad({})).toBe(true);
    expect(bad({ life: ELITE_LIMITS.maxMul + 1 })).toBe(false);
    expect(bad({ damage: Number.NaN })).toBe(false);
    expect(bad({ speed: Infinity })).toBe(false);
    expect(bad({ leech: 1.5 })).toBe(false);
    expect(bad({ mods: Array(ELITE_LIMITS.maxStatMods + 1).fill({ stat: 'core:armour', op: 'flat', value: 1 }) })).toBe(false);
    expect(bad({ mods: [{ stat: 'core:armour', op: 'mul', value: 0 }] })).toBe(false);
    expect(bad({ onHit: Array(ELITE_LIMITS.maxEffects + 1).fill({ effect: 'core:chill' }) })).toBe(false);
    expect(bad({ nameAffix: 'x'.repeat(ELITE_LIMITS.maxAffix + 1) })).toBe(false);
  });

  it('picks distinct modifiers by weight, the same for the same seed, never more than asked, maxModifiers or there are', () => {
    const ids = ['m:a', 'm:b', 'm:c', 'm:d'] as Id[];
    const w = (id: Id) => (id === 'm:d' ? 0 : 1);
    const out: Id[] = [];
    const n = pickModifiers(ids, w, 3, createRng(5), out);
    expect(n).toBe(3);
    expect(new Set(out.slice(0, n)).size).toBe(3);
    expect(out.slice(0, n)).not.toContain('m:d');
    const again: Id[] = [];
    pickModifiers(ids, w, 3, createRng(5), again);
    expect(again).toEqual(out);
    expect(pickModifiers(ids, w, 99, createRng(1), out)).toBe(Math.min(3, ELITE_LIMITS.maxModifiers));
    expect(pickModifiers(ids, w, Number.NaN, createRng(1), out)).toBe(0);
    expect(pickModifiers([], w, 2, createRng(1), out)).toBe(0);
  });
});

describe('room feature data', () => {
  const feature = (o: Record<string, unknown>) => RoomFeatureDefSchema.safeParse({ name: 'F', sprite: 'core:shrine', ...o });

  it('refuses more options than maxOptions, both an offer and a use, and core handler params out of bounds', () => {
    expect(feature({ use: { handler: 'core:rest', params: { life: 0.5 } } }).success).toBe(true);
    expect(feature({ offer: Array(FEATURE_LIMITS.maxOptions + 1).fill('core:shrine_might') }).success).toBe(false);
    expect(feature({ offer: ['core:shrine_might'], use: { handler: 'core:rest' } }).success).toBe(false);
    expect(feature({ use: { handler: 'core:rest', params: { life: 2 } } }).success).toBe(false);
    expect(feature({ use: { handler: 'core:bless', params: { seconds: FEATURE_LIMITS.maxBlessingSeconds + 1 } } }).success).toBe(false);
    expect(feature({ use: { handler: 'core:bless', params: { potions: FEATURE_LIMITS.maxPotions + 1 } } }).success).toBe(false);
    expect(feature({ use: { handler: 'core:chest', params: { loot: 'core:gear', rolls: FEATURE_LIMITS.maxLootRolls + 1 } } }).success).toBe(false);
    expect(feature({ use: { handler: 'core:cursed_chest', params: { loot: 'core:gear', modifiers: [1, ELITE_LIMITS.maxModifiers + 1] } } }).success).toBe(false);
    // A mod's own handler: its params are its own business.
    expect(feature({ use: { handler: 'mod:anything', params: { whatever: [1, 2] } } }).success).toBe(true);
  });

  it('a room may hold guardians, and a pack may be elite with 1..maxModifiers modifiers', () => {
    const room = (o: Record<string, unknown>) => RoomDefSchema.safeParse({ kind: 'cursed', width: 100, ...o }).success;
    expect(room({ guardians: [{ enemies: '#core:undead', count: [1, 2], at: [0, 0.2], elite: [1, 2] }] })).toBe(true);
    expect(room({ packs: [{ enemies: '#core:undead', count: [1, 2], at: [0, 1], elite: [0, 1] }] })).toBe(false);
    expect(room({ packs: [{ enemies: '#core:undead', count: [1, 2], at: [0, 1], elite: [1, ELITE_LIMITS.maxModifiers + 1] }] })).toBe(false);
  });

  it("every plain stand-in room tells the truth of its door: features for feature kinds, elites for an elite pack", () => {
    expect(fallbackRoom('shrine').feature).toBe('core:blessing_shrine');
    expect(fallbackRoom('treasure').feature).toBe('core:treasure_chest');
    expect(fallbackRoom('cursed').feature).toBe('core:cursed_chest');
    expect(fallbackRoom('rest').feature).toBe('core:campfire');
    expect(fallbackRoom('stairs').feature).toBe('core:stairs_down');
    expect(fallbackRoom('elite').packs!.every((p) => p.elite !== undefined)).toBe(true);
  });

  it("core's data: every feature a room names is loaded, three blessings, a chest, a cursed chest, a rest spot, six modifiers", () => {
    const b = bootCore(1);
    const regs = b.world.registries;
    for (const id of regs.ids('rooms')) {
      const room = regs.get<RoomDef>('rooms', id)!;
      if (room.feature !== undefined) expect(regs.resolve('room_features', room.feature), `${id} names ${room.feature}`).toHaveLength(1);
      if (room.kind === 'elite') expect(room.packs!.every((p) => p.elite !== undefined), `${id}: an elite room's packs are elite`).toBe(true);
      if (room.kind === 'cursed') expect(room.packs ?? [], `${id}: its door says a cursed chest, not a fight`).toEqual([]);
    }
    const shrine = regs.get<RoomFeatureDef>('room_features', 'core:blessing_shrine' as Id)!;
    expect(shrine.offer).toEqual(['core:shrine_might', 'core:shrine_ward', 'core:shrine_fortune']);
    for (const id of ['core:shrine_might', 'core:shrine_ward', 'core:shrine_fortune', 'core:treasure_chest', 'core:cursed_chest', 'core:campfire', 'core:stairs_down'])
      expect(regs.get('room_features', id as Id), id).toBeDefined();
    for (const id of regs.ids('room_features')) {
      const f = regs.get<RoomFeatureDef>('room_features', id)!;
      expect(regs.get('sprites', f.sprite), `${id}: its model`).toBeDefined();
      if (f.use !== undefined) expect(regs.get('feature_handlers', f.use.handler), `${id}: its handler`).toBeDefined();
    }
    expect(regs.ids('enemy_modifiers')).toHaveLength(6);
    for (const id of regs.ids('enemy_modifiers')) {
      const m = regs.get<EnemyModifierDef>('enemy_modifiers', id)!;
      expect(regs.get('sprites', m.aura), `${id}: its aura`).toBeDefined();
      if (m.palette !== undefined) expect(regs.get('palettes', m.palette), `${id}: its palette`).toBeDefined();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// In a delve

type Data = Record<string, unknown>;

/** The six core modifiers made never to be picked, so a test's own (or one named core one) is. */
const onlyModifiers = (keep: string[] = []): Data[] =>
  ['swift', 'warded', 'volatile', 'bloodthirsty', 'frostbound', 'plaguebearer'].filter((m) => !keep.includes(m)).map((m) => ({ patch: `core:${m}`, set: { weight: 0 } }));

/**
 * Dungeon `vault:hall`: a first room (`room`, kind fight, no packs unless given) with one door into a stairs room;
 * two floors' worth. `data` adds data files; `entry` a script.
 */
function vaultMod(room: Data, data: Record<string, unknown> = {}, entry?: (api: ModApi) => void): LoadedMod {
  return {
    manifest: { id: 'vault', name: 'Vault', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
    data: {
      'data/dungeons/hall.json': [{ id: 'hall', name: 'Hall', rooms: '#vault:rooms', backdrop: 'core:crypt_walls', floorRooms: [2, 2], bossEvery: 0 }],
      'data/rooms/hall.json': [
        { id: 'first', tags: ['#vault:rooms'], kind: 'fight', width: 120, ...room },
        { id: 'down', tags: ['#vault:rooms'], kind: 'stairs', width: 100, feature: 'core:stairs_down' },
      ],
      'data/enemies/foes.json': [
        { id: 'dummy', tags: ['#vault:foes'], name: 'Dummy', sprite: 'core:skeleton', life: 1, attack: { damage: 0, type: 'core:physical', interval: 2, range: 1, windup: 0.3 }, speed: 6, xp: 1 },
        { id: 'brute', tags: ['#vault:brutes'], name: 'Brute', sprite: 'core:skeleton', life: 50, attack: { damage: 4, type: 'core:physical', interval: 1, range: 1, windup: 0.2 }, speed: 6, xp: 1, loot: 'vault:five' },
      ],
      'data/loot_tables/vault.json': [
        { id: 'five', entries: [{ type: 'gold', weight: 1, amount: [5, 5] }] },
        { id: 'blade', entries: [{ type: 'item', weight: 1, items: 'core:barrow_blade' }] },
      ],
      ...data,
    },
    builtIn: false,
    ...(entry !== undefined ? { entry } : {}),
  };
}

interface Delve extends CoreBoot {
  events: [string, any, number][];
  ofType(type: string): any[];
  state(): DelveState | undefined;
  heroE(): number;
  heroF(): Fighter;
  skills(): HeroSkills;
  stat(id: string): number;
  stats(): Record<string, number>;
  until(done: () => boolean, max?: number): void;
  /** Steps until the hero stands at the room's feature (its choice open, or using it). */
  toFeature(): void;
}

function delve(mod: LoadedMod, o: { hero?: HeroSave; life?: number; extra?: LoadedMod[]; language?: string; countdown?: number } = {}): Delve {
  const acc = newAccount();
  createSlot(acc, 0, 'Ada', 'core:warden' as Id);
  acc.slots[0]!.hero = encode(HeroSaveDef, keysOnly(o.hero ?? newHero()));
  const settings: Record<string, unknown> = o.countdown === undefined ? {} : { core: { fork: { seconds: o.countdown } } };
  if (o.language !== undefined) settings.$display = { v: 2, data: { backend: 'auto', reducedMotion: false, language: o.language } };
  const b = bootCore(1, [mod, ...(o.extra ?? [])], 'core:title' as Id, settings, {}, acc);
  const events: [string, any, number][] = [];
  for (const type of ['core:feature_used', 'core:room_entered', 'core:room_cleared', 'core:delve_end', 'core:hero_died', 'core:killed', 'core:loot_dropped', 'core:loot_picked', 'core:hit', MOD_FAILED_EVENT])
    b.sim.events.on(type, (p) => events.push([type, structuredClone(p), b.sim.tickCount]), 'tests');
  b.stack.push('core:hub' as Id);
  b.sim.events.emit('core:start_delve', { dungeon: 'vault:hall', depth: 1, seed: 3 });
  const ent = b.world.entities;
  const delves = ent.component<DelveState>(DELVE);
  const dq = ent.defineQuery(DELVE);
  const fq = ent.defineQuery(FIGHTER, UNIT);
  const heroE = () => fq.ids.find((e) => ent.component<Unit>(UNIT).get(e)!.team === 0)!;
  const d: Delve = {
    ...b,
    events,
    ofType: (type) => events.filter(([t]) => t === type).map(([, p]) => p),
    state: () => (dq.ids[0] === undefined ? undefined : delves.get(dq.ids[0]!)),
    heroE,
    heroF: () => ent.component<Fighter>(FIGHTER).get(heroE())!,
    skills: () => ent.component<HeroSkills>(SKILLS).get(heroE())!,
    stat: (id) => b.world.stats(heroE()).get(id as Id),
    stats: () => Object.fromEntries(b.world.registries.ids('stats').map((id) => [id, b.world.stats(heroE()).get(id)])),
    until(done, max = 60 * 60) {
      for (let i = 0; i < max; i++) {
        if (done()) return;
        b.step();
        if (b.stack.top() !== 'core:delve' && b.stack.top() !== 'core:fork') b.frame();
      }
      throw new Error('never happened');
    },
    toFeature() {
      d.until(() => d.state()?.phase === 'offer' || d.state()?.phase === 'use' || d.state()?.featureStep === 'done');
    },
  };
  if (o.life !== undefined) {
    const h = d.heroF();
    h.life = h.maxLife = o.life;
  }
  return d;
}

const SHRINE = { feature: 'core:blessing_shrine' };

/** The monsters in play. */
const monsters = (d: Delve): number[] => {
  const ctx = delveContext(d.core);
  return ctx.fighterQuery.ids.filter((e) => ctx.units.get(e)!.team === 1);
};

/** Poison on the hero that pulses `amount` damage on the next tick. */
function poisonNextTick(d: Delve, amount: number): void {
  const h = d.heroF();
  h.poisonTicks = POISON_PULSE_TICKS + 1;
  h.poisonDps = (amount * 60) / POISON_PULSE_TICKS;
  d.world.stats(d.heroE()).setBase('core:resist_poison' as Id, 0);
}

describe('a shrine', () => {
  it('stops the hero before it and offers its three blessings; Might strengthens it for its seconds and gives a potion back, then the stats are exactly as before', () => {
    const d = delve(vaultMod(SHRINE), { life: 1e9 });
    const before = d.stats();
    d.skills().potions = 0;
    d.toFeature();
    const s = d.state()!;
    expect(s.phase).toBe('offer');
    expect(d.stack.top()).toBe('core:fork');
    expect(d.host.speed).toBe(0);
    expect(d.world.entities.component<Pos>(POS).get(d.heroE())!.x).toBeLessThan(s.featureX);
    const text = d.screen();
    for (const word of ['Shrine of Three Lights', '1 Might', '2 Ward', '3 Fortune', 'Blows 30% harder']) expect(text).toContain(word);
    d.press('confirm');
    d.frame();
    expect(d.ofType('core:feature_used')).toEqual([{ feature: 'core:shrine_might', x: s.featureX }]);
    expect(s.phase).toBe('use');
    expect(d.stat('core:damage_physical')).toBeCloseTo(before['core:damage_physical']! * 1.3);
    expect(d.stat('core:attack_speed')).toBeCloseTo(before['core:attack_speed']! * 1.15);
    expect(d.skills().potions).toBe(1);
    expect(delveContext(d.core).featureProp!.anim.action).toBe('use');
    expect(d.screen()).toMatch(/Might \d+s/);
    d.step(60 * 90 + 2);
    expect(d.stats()).toEqual(before);
    expect(delveContext(d.core).blessings.some((b) => b.active)).toBe(false);
  });

  it('a blessing gives back at most the potion charges the hero carries into a delve', () => {
    const d = delve(vaultMod(SHRINE), { life: 1e9 });
    const full = d.skills().potions;
    d.toFeature();
    d.press('confirm');
    d.frame();
    expect(d.skills().potions).toBe(full);
  });

  it.each(['left', 'died', 'closed'] as const)('Fortune lasts the rest of the delve, across floors; after the delve ends (%s) the next one starts with the stats class and gear give', (how) => {
    const d = delve(vaultMod(SHRINE), { life: 1e9 });
    const fresh = d.stats();
    d.toFeature();
    d.press('right');
    d.frame();
    d.press('right');
    d.frame();
    d.press('confirm');
    d.frame();
    expect(d.stat('core:find_gold')).toBeCloseTo(fresh['core:find_gold']! + 0.5);
    d.until(() => d.state()?.phase === 'stairs');
    descend(d.core);
    expect(d.state()!.depth).toBe(2);
    d.step(30);
    expect(d.state()!.phase).toBe('walk');
    expect(d.stat('core:find_gold')).toBeCloseTo(fresh['core:find_gold']! + 0.5);
    if (how === 'died') {
      d.heroF().life = 0;
      d.heroF().maxLife = 10;
      d.until(() => d.state() === undefined);
    } else endDelve(d.core, how);
    expect(d.ofType('core:delve_end')).toHaveLength(1);
    expect(delveContext(d.core).blessings.some((b) => b.active)).toBe(false);
    d.frame(2);
    d.sim.events.emit('core:start_delve', { dungeon: 'vault:hall', depth: 1, seed: 3 });
    expect(d.stats()).toEqual(fresh);
  });

  it('the choice screen that goes away without a choice is opened again by the delve screen', () => {
    const d = delve(vaultMod(SHRINE), { life: 1e9 });
    d.toFeature();
    expect(d.stack.top()).toBe('core:fork');
    d.stack.pop();
    expect(d.stack.top()).toBe('core:delve');
    d.frame();
    expect(d.stack.top()).toBe('core:fork');
    expect(d.state()!.phase).toBe('offer');
    expect(d.ofType('core:feature_used')).toEqual([]);
  });

  it('abandoning while its choice is open ends the delve once, as closed; nothing of it is used and no blessing stays', () => {
    const d = delve(vaultMod(SHRINE), { life: 1e9 });
    d.toFeature();
    d.press('pause');
    d.frame();
    expect(d.stack.top()).toBe('core:pause');
    d.press('down');
    d.frame();
    d.press('confirm');
    d.frame(3);
    expect(d.stack.top()).toBe('core:summary'); // The delve's summary, over the town.
    expect(d.ofType('core:delve_end').map((e) => e.reason)).toEqual(['closed']);
    expect(d.ofType('core:feature_used')).toEqual([]);
    expect(delveContext(d.core).blessings.some((b) => b.active)).toBe(false);
  });

  it('the hero who falls on the tick it reaches the shrine uses nothing: no choice opens, the delve is lost once', () => {
    const d = delve(vaultMod(SHRINE), { life: 100 });
    const s = d.state()!;
    const pos = d.world.entities.component<Pos>(POS).get(d.heroE())!;
    const step = delveContext(d.core).config().walkSpeed / 60;
    d.until(() => s.featureStep === 'ahead' && pos.x + step >= s.stopAt);
    expect(s.phase).toBe('walk');
    const potions = d.skills().potions;
    poisonNextTick(d, 1e6);
    d.step();
    expect(s.phase).toBe('dying');
    expect(pos.x).toBeGreaterThanOrEqual(s.stopAt);
    expect(d.ofType('core:feature_used')).toEqual([]);
    expect(d.skills().potions).toBe(potions);
    d.frame();
    expect(d.stack.top()).not.toBe('core:fork');
    d.until(() => d.state() === undefined);
    expect(d.ofType('core:delve_end').map((e) => e.reason)).toEqual(['died']);
  });
});

describe('blessings', () => {
  /** Calls core's `core:bless` handler as a use of feature `feature` would, with one armour change of `armour`. */
  const bless = (d: Delve, feature: string, armour: number): void => {
    const handler = d.world.registries.get<(w: unknown, u: unknown) => void>('feature_handlers', 'core:bless' as Id)!;
    handler(d.world, { feature, params: { mods: [{ stat: 'core:armour', op: 'flat', value: armour }], seconds: 60 }, hero: d.heroE(), x: 0, depth: 1, room: 0, rng: createRng(1) });
  };
  const active = (d: Delve) => delveContext(d.core).blessings.filter((b) => b.active);

  it('renewing the blessing of the same feature replaces it: its stat changes do not stack and it takes one slot', () => {
    const d = delve(vaultMod({}), { life: 1e9 });
    const base = d.stat('core:armour');
    bless(d, 'vault:altar', 10);
    bless(d, 'vault:altar', 10);
    expect(d.stat('core:armour')).toBe(base + 10);
    expect(active(d)).toHaveLength(1);
    bless(d, 'vault:altar', 25);
    expect(d.stat('core:armour'), 'the renewal brings its own numbers').toBe(base + 25);
    expect(active(d)).toHaveLength(1);
    bless(d, 'vault:other', 5);
    expect(d.stat('core:armour'), 'another feature stacks').toBe(base + 30);
    expect(active(d)).toHaveLength(2);
  });

  it('with every blessing slot taken the newest is dropped with one warning, and nothing is changed for it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = delve(vaultMod({}), { life: 1e9 });
    const base = d.stat('core:armour');
    const slots = delveContext(d.core).blessings.length;
    for (let i = 0; i < slots; i++) bless(d, `vault:b${i}`, 1);
    expect(active(d)).toHaveLength(slots);
    expect(warn).not.toHaveBeenCalled();
    bless(d, 'vault:extra', 100);
    bless(d, 'vault:extra2', 100);
    expect(active(d)).toHaveLength(slots);
    expect(d.stat('core:armour')).toBe(base + slots);
    expect(warn.mock.calls.filter((c) => c.join(' ').includes('blessings and curses at once'))).toHaveLength(1);
    bless(d, 'vault:b0', 7);
    expect(d.stat('core:armour'), 'a renewal still works when the pool is full').toBe(base + slots + 6);
  });
});

describe('chests', () => {
  const chest = (use: Data, o: Data = {}) => ({
    'data/room_features/vault.json': [{ id: 'box', name: 'Box', sprite: 'core:chest', actions: { use: 'open', after: 'opened' }, use, ...o }],
  });

  it('a treasure chest spills its table where it stands; the hero picks it up walking on', () => {
    const d = delve(vaultMod({ feature: 'vault:box' }, chest({ handler: 'core:chest', params: { loot: 'vault:five', rolls: 2 } })), { life: 1e9 });
    d.toFeature();
    const s = d.state()!;
    expect(s.phase).toBe('use');
    expect(delveContext(d.core).featureProp!.anim.action).toBe('open');
    const dropped = d.ofType('core:loot_dropped');
    expect(dropped.map((p) => [p.kind, p.amount])).toEqual([
      ['gold', 5],
      ['gold', 5],
    ]);
    for (const p of dropped) expect(p.x).toBeGreaterThan(s.featureX);
    d.until(() => d.ofType('core:loot_picked').length === 2);
    expect(s.found.gold).toBe(10);
  });

  it("core's treasure chest gives loot through core's tables", () => {
    const d = delve(vaultMod({ feature: 'core:treasure_chest' }), { life: 1e9 });
    d.toFeature();
    expect(d.ofType('core:loot_dropped').length).toBeGreaterThanOrEqual(2);
  });

  it('a cursed chest asks first, the cursor on Pass by, and says its guardians are elites; a reflexive Enter leaves it shut and the hero walks on to the stairs', () => {
    const d = delve(vaultMod({ feature: 'core:cursed_chest', guardians: [{ enemies: '#vault:foes', count: [2, 2], at: [0, 0.1] }] }), { life: 1e9 });
    d.toFeature();
    expect(d.state()!.phase).toBe('offer');
    const text = d.screen();
    expect(text).toContain('Cursed chest');
    expect(text).toContain('1 Open it');
    expect(text).toContain('> 2 Pass by');
    expect(text, 'the warning shows with the cursor on Pass by, too').toContain('elite guardians');
    d.press('confirm');
    d.frame();
    expect(d.ofType('core:feature_used')).toEqual([]);
    d.until(() => d.state()?.phase === 'stairs');
    expect(d.ofType('core:loot_dropped')).toEqual([]);
    expect(d.ofType('core:killed')).toEqual([]);
  });

  it('left alone, a shrine gives its first blessing after its countdown', () => {
    const d = delve(vaultMod(SHRINE), { life: 1e9, countdown: 3 });
    d.toFeature();
    for (let i = 0; i < 179; i++) d.frame();
    expect(d.stack.top()).toBe('core:fork');
    d.frame();
    expect(d.stack.top()).toBe('core:delve');
    d.until(() => d.ofType('core:feature_used').length > 0);
    expect(d.ofType('core:feature_used').map((p) => p.feature)).toEqual(['core:shrine_might']);
  });

  it('left alone by a hero who holds Might already, a shrine gives Ward; holding both, Fortune', () => {
    for (const [held, taken] of [[['core:shrine_might'], 'core:shrine_ward'], [['core:shrine_might', 'core:shrine_ward'], 'core:shrine_fortune']] as const) {
      const d = delve(vaultMod(SHRINE), { life: 1e9, countdown: 3 });
      const ctx = delveContext(d.core);
      held.forEach((id, i) => Object.assign(ctx.blessings[i]!, { active: true, feature: id, curse: false, ticks: 6000, count: 0 }));
      d.toFeature();
      d.frame();
      expect(ctx.choiceCursor).toBe(held.length);
      for (let i = 0; i < 180; i++) d.frame();
      d.until(() => d.ofType('core:feature_used').length > 0);
      expect(d.ofType('core:feature_used').map((p) => p.feature)).toEqual([taken]);
    }
  });

  it('left alone, a cursed chest is passed by: it stays shut and no guardian wakes', () => {
    const d = delve(vaultMod({ feature: 'core:cursed_chest', guardians: [{ enemies: '#vault:foes', count: [2, 2], at: [0, 0.1] }] }), { life: 1e9, countdown: 3 });
    d.toFeature();
    for (let i = 0; i < 180; i++) d.frame();
    expect(d.stack.top()).toBe('core:delve');
    expect(d.state()!.featureStep).toBe('done');
    d.until(() => d.state()!.phase === 'stairs');
    expect(d.ofType('core:feature_used')).toEqual([]);
    expect(d.ofType('core:killed')).toEqual([]);
    expect(monsters(d)).toEqual([]);
  });

  it('in Russian the cursed chest offer says too that its guardians are elites', () => {
    const d = delve(vaultMod({ feature: 'core:cursed_chest', guardians: [{ enemies: '#vault:foes', count: [2, 2], at: [0, 0.1] }] }), { life: 1e9, language: 'ru' });
    d.toFeature();
    expect(d.screen()).toContain('элитные стражи');
    expect(d.screen()).toContain('> 2 Пройти мимо');
  });

  it("opened, a cursed chest spills its spoils, curses the hero and lets loose the room's guardians as elites; the hero stays until they are dead", () => {
    const d = delve(vaultMod({ feature: 'core:cursed_chest', guardians: [{ enemies: '#vault:foes', count: [2, 2], at: [0, 0.1] }] }), { life: 1e9 });
    const armour = d.stat('core:resist_fire');
    d.toFeature();
    d.press('left');
    d.frame();
    d.press('confirm');
    d.frame();
    const used = d.ofType('core:feature_used')[0];
    expect(used.feature).toBe('core:cursed_chest');
    const s = d.state()!;
    expect(s.phase).toBe('fight');
    const ctx = delveContext(d.core);
    const guards = monsters(d);
    expect(guards).toHaveLength(2);
    for (const e of guards) {
      expect(ctx.elites.get(e)!.count).toBeGreaterThanOrEqual(1);
      expect(ctx.elites.get(e)!.aura).not.toBeNull();
    }
    expect(d.stat('core:resist_fire')).toBeCloseTo(armour - 0.1);
    expect(ctx.blessings.filter((b) => b.active && b.curse)).toHaveLength(1);
    expect(d.ofType('core:loot_dropped').length).toBeGreaterThan(0);
    const entered = d.ofType('core:room_entered').length;
    d.until(() => d.ofType('core:killed').length === 2);
    expect(d.ofType('core:room_entered').length).toBe(entered);
    d.until(() => d.state()?.phase === 'stairs');
  });

  it('a room is cleared once: a cursed chest left shut, or opened, sends core:room_cleared once, after its guardians are dead', () => {
    const room = { feature: 'core:cursed_chest', guardians: [{ enemies: '#vault:foes', count: [2, 2], at: [0, 0.1] }] };
    const shut = delve(vaultMod(room), { life: 1e9 });
    shut.toFeature();
    expect(shut.ofType('core:room_cleared'), 'a room with a chest that may wake guardians is not clear yet').toEqual([]);
    shut.press('confirm');
    shut.frame();
    shut.until(() => shut.state()?.phase === 'stairs');
    expect(shut.ofType('core:room_entered')).toHaveLength(2);
    expect(shut.ofType('core:room_cleared')).toHaveLength(2);

    const opened = delve(vaultMod(room), { life: 1e9 });
    opened.toFeature();
    opened.press('left');
    opened.frame();
    opened.press('confirm');
    opened.frame();
    opened.until(() => opened.ofType('core:killed').length === 2);
    opened.until(() => opened.state()?.phase === 'stairs');
    expect(opened.ofType('core:room_entered')).toHaveLength(2);
    const cleared = opened.events.filter(([t]) => t === 'core:room_cleared');
    expect(cleared).toHaveLength(2);
    const lastKill = opened.events.filter(([t]) => t === 'core:killed').at(-1)![2];
    expect(cleared[0]![2]).toBeGreaterThanOrEqual(lastKill);
  });

  it('guardians let loose as the hero reaches the end of the room keep it there: the chest comes first, the door after the fight', () => {
    const d = delve(vaultMod({ feature: 'vault:box', width: 60, guardians: [{ enemies: '#vault:foes', count: [1, 1], at: [0, 0] }] }, chest({ handler: 'core:cursed_chest', params: { loot: 'vault:five' } }, { at: 1 })), {
      life: 1e9,
    });
    const s = d.state()!;
    const pos = d.world.entities.component<Pos>(POS).get(d.heroE())!;
    d.toFeature();
    expect(s.phase).toBe('fight');
    expect(pos.x).toBeLessThan(s.doorX);
    const at = d.ofType('core:feature_used')[0];
    expect(at.x).toBeLessThan(s.doorX);
    const entered = d.events.filter(([t]) => t === 'core:room_entered');
    d.until(() => d.ofType('core:room_entered').length > entered.length);
    const killed = d.events.find(([t]) => t === 'core:killed')!;
    const next = d.events.filter(([t]) => t === 'core:room_entered').at(-1)!;
    expect(killed[2]).toBeLessThanOrEqual(next[2]);
  });

  it("a room's guardians are at most FEATURE_LIMITS.maxGuardians, whatever the data asks", () => {
    const many = Array.from({ length: 6 }, () => ({ enemies: '#vault:foes', count: [12, 12], at: [0, 1] }));
    const d = delve(vaultMod({ feature: 'core:cursed_chest', width: 240, guardians: many }), { life: 1e9 });
    d.toFeature();
    d.press('left');
    d.frame();
    d.press('confirm');
    d.frame();
    expect(monsters(d).length + delveContext(d.core).arena.waitingLeft).toBe(FEATURE_LIMITS.maxGuardians);
  });
});

describe('labels over the scene', () => {
  /** A hall lit by a torch every 3 columns: every label has a torch beside it. */
  const lit = (room: Data) =>
    vaultMod(room, {
      'data/backdrops/lit.json': [{ id: 'lit', torchEvery: 3 }],
      'data/dungeons/hall.json': [{ id: 'hall', name: 'Hall', rooms: '#vault:rooms', backdrop: 'vault:lit', floorRooms: [2, 2], bossEvery: 0 }],
    });

  it.each([
    ['en', 'Campfire'],
    ['ru', 'Костёр'],
  ])("a feature's name over its prop has a blank cell on each side, a torch beside it or not (%s)", (language, name) => {
    const d = delve(lit({ feature: 'core:campfire' }), { life: 1e9, language });
    d.until(() => d.screen().split('\n')[doorLabelRow(0)]!.includes(name));
    const line = d.screen().split('\n')[doorLabelRow(0)]!;
    const at = line.indexOf(name);
    expect(line[at - 1], `before "${name}": ${line}`).toBe(' ');
    expect(line[at + name.length], `after "${name}": ${line}`).toBe(' ');
  });
});

describe('a rest spot', () => {
  it('gives back life and mana over its seconds while the hero sits by it, then the hero walks on', () => {
    const d = delve(vaultMod({ feature: 'core:campfire' }), { life: 1000 });
    d.heroF().life = 100;
    d.skills().mana = 0;
    d.toFeature();
    const s = d.state()!;
    expect(s.phase).toBe('use');
    const ticks = s.useTicks;
    expect(ticks).toBe(Math.round(2.5 * 60));
    d.step(Math.floor(ticks / 2));
    expect(d.heroF().life).toBeGreaterThan(150);
    expect(d.heroF().life).toBeLessThan(600);
    d.until(() => s.phase === 'walk');
    expect(d.heroF().life).toBeCloseTo(600);
    // Half its mana, and what it regenerates meanwhile.
    expect(d.skills().mana).toBeGreaterThanOrEqual(d.stat('core:mana') * 0.5);
  });

  it('a lethal poison pulse on a tick of the rest: the hero falls, nothing is healed on that tick, the delve is lost once', () => {
    const d = delve(vaultMod({ feature: 'core:campfire' }), { life: 1000 });
    d.heroF().life = 100;
    d.toFeature();
    d.step(10);
    const s = d.state()!;
    expect(s.phase).toBe('use');
    const life = d.heroF().life;
    poisonNextTick(d, life + 1);
    d.step();
    expect(s.phase).toBe('dying');
    expect(d.heroF().life).toBeLessThanOrEqual(0);
    d.until(() => d.state() === undefined);
    expect(d.ofType('core:hero_died')).toHaveLength(1);
    expect(d.ofType('core:delve_end').map((e) => e.reason)).toEqual(['died']);
  });
});

describe('features from mods', () => {
  it.each([
    ['en', '1 Use'],
    ['ru', '1 Использовать'],
  ])("an asking feature of a mod without a verb is offered with the language's own word (%s)", (language, option) => {
    const mod = vaultMod({ feature: 'vault:altar' }, { 'data/room_features/vault.json': [{ id: 'altar', name: 'Altar', sprite: 'core:shrine', ask: true, use: { handler: 'core:bless', params: {} } }] });
    const d = delve(mod, { life: 1e9, language });
    d.toFeature();
    expect(d.state()!.phase).toBe('offer');
    expect(d.screen()).toContain(option);
  });

  it("a third-party handler that throws: its mod is reported failed once, the room goes on to the stairs", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const trap: LoadedMod = {
      manifest: { id: 'trap', name: 'Trap', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
      data: { 'data/room_features/trap.json': [{ id: 'altar', name: 'Altar', sprite: 'core:shrine', use: { handler: 'trap:boom' } }] },
      builtIn: false,
      entry: (api: ModApi) => {
        api.registries.add('feature_handlers', 'boom', () => {
          throw new Error('kaboom');
        });
      },
    };
    const d = delve(vaultMod({ feature: 'trap:altar' }), { life: 1e9, extra: [trap] });
    d.until(() => d.state()?.phase === 'stairs');
    const failed = d.ofType(MOD_FAILED_EVENT) as { mod: string; reason: string }[];
    expect(failed).toHaveLength(1);
    expect(failed[0]!.mod).toBe('trap');
    expect(failed[0]!.reason).toMatch(/trap:boom/);
    expect(warn).toHaveBeenCalled();
  });

  it("a room naming a feature that is not loaded is crossed as if it had none, with one warning", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = delve(vaultMod({ feature: 'gone:altar' }), { life: 1e9 });
    d.until(() => d.state()?.phase === 'stairs');
    expect(d.ofType('core:feature_used')).toEqual([]);
    expect(warn.mock.calls.filter((c) => c.join(' ').includes('gone:altar'))).toHaveLength(1);
  });

  it('a feature whose options are not loaded is not a choice; the hero walks past it', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = delve(vaultMod({ feature: 'vault:odd' }, { 'data/room_features/odd.json': [{ id: 'odd', name: 'Odd', sprite: 'core:shrine', offer: ['gone:a', 'gone:b'] }] }), { life: 1e9 });
    d.until(() => d.state()?.phase === 'stairs');
    expect(d.ofType('core:feature_used')).toEqual([]);
  });
});

describe('elites', () => {
  /** A first room with one elite pack of `enemies`, only `keep` of core's modifiers (and `mods`) to pick from. */
  const elites = (keep: string[], o: { enemies?: string; count?: number; mods?: Data[]; data?: Record<string, unknown>; elite?: [number, number] } = {}) =>
    vaultMod(
      { packs: [{ enemies: o.enemies ?? '#vault:brutes', count: [o.count ?? 1, o.count ?? 1], at: [0.5, 0.5], elite: o.elite ?? [1, 1] }] },
      { 'data/enemy_modifiers/patch.json': [...onlyModifiers(keep), ...(o.mods ?? [])], ...o.data },
    );
  const firstMonster = (d: Delve): number => {
    d.until(() => monsters(d).length > 0);
    return monsters(d)[0]!;
  };

  it("an elite has its pack's modifiers, its aura pinned behind it, its palette, and life, damage and xp grown on top of depth", () => {
    const d = delve(elites(['frostbound']), { life: 1e9 });
    const e = firstMonster(d);
    const ctx = delveContext(d.core);
    const el = ctx.elites.get(e)!;
    expect(el.mods.slice(0, el.count)).toEqual(['core:frostbound']);
    const f = ctx.fighters.get(e)!;
    const cfg = ctx.config().elite;
    expect(f.maxLife).toBe(Math.round(50 * cfg.life));
    expect(f.damage).toBeCloseTo(4 * cfg.damage);
    expect(f.xp).toBeCloseTo(1 * cfg.xp);
    const sprite = ctx.units.get(e)!.sprite!;
    expect(el.aura!.parent).toBe(sprite);
    expect(sprite.attachments.slice(0, sprite.attachmentCount).find((a) => a.inst === el.aura)!.behind).toBe(true);
    expect(el.aura!.model.name).toBe('aura_elite');
    expect(sprite.palette).toEqual(d.core.api.sprites.palette(sprite.model, 'core:frost'));
    expect(d.world.stats(e).get('core:resist_cold' as Id)).toBeCloseTo(0.4);
  });

  it('a pack draws its modifiers once: every enemy of it has the same ones', () => {
    const d = delve(elites(['swift', 'warded', 'volatile', 'bloodthirsty', 'frostbound', 'plaguebearer'], { count: 3, elite: [2, 2] }), { life: 1e9 });
    d.until(() => monsters(d).length === 3);
    const ctx = delveContext(d.core);
    const sets = monsters(d).map((e) => ctx.elites.get(e)!.mods.slice(0, ctx.elites.get(e)!.count).join());
    expect(new Set(sets).size).toBe(1);
    expect(sets[0]!.split(',')).toHaveLength(2);
  });

  it("a frostbound elite's blows chill; a plaguebearer's poison", () => {
    const cold = delve(elites(['frostbound']), { life: 1e9 });
    cold.until(() => cold.heroF().chillTicks > 0);
    const rot = delve(elites(['plaguebearer']), { life: 1e9 });
    rot.until(() => rot.heroF().poisonTicks > 0);
  });

  it('a bloodthirsty elite regains half the life its blows take', () => {
    const d = delve(elites(['bloodthirsty']), { life: 1e9 });
    const e = firstMonster(d);
    const f = delveContext(d.core).fighters.get(e)!;
    f.life = 10;
    // The hero stands helpless, so only the elite's blows change its life.
    d.heroF().stunTicks = 1e6;
    d.until(() => d.ofType('core:hit').some((h) => h.src === e && h.amount > 0));
    const hit = d.ofType('core:hit').find((h) => h.src === e)!;
    expect(f.life).toBeCloseTo(Math.min(f.maxLife, 10 + hit.amount * 0.5));
  });

  it("a warded elite's ward takes blows before its life", () => {
    const d = delve(elites(['warded']), { life: 1e9 });
    const e = firstMonster(d);
    const f = delveContext(d.core).fighters.get(e)!;
    expect(f.shield).toBeCloseTo(0.6 * f.maxLife);
    d.until(() => d.ofType('core:hit').some((h) => h.dst === e));
    expect(f.life).toBe(f.maxLife);
    expect(f.shield).toBeLessThan(0.6 * f.maxLife);
  });

  it('a volatile elite bursts as it dies and strikes the hero beside it, on the same tick', () => {
    const d = delve(elites(['volatile']), { life: 1e9 });
    const e = firstMonster(d);
    delveContext(d.core).fighters.get(e)!.life = 1;
    d.until(() => d.ofType('core:killed').length > 0);
    const killed = d.events.find(([t]) => t === 'core:killed')!;
    const burst = d.events.find(([t, p]) => t === 'core:hit' && p.src === e && p.type === 'core:fire');
    expect(burst).toBeDefined();
    expect(burst![2]).toBe(killed[2]);
    expect(burst![1].dst).toBe(d.heroE());
  });

  it("a slain elite drops every elite's loot after its own, and its modifiers' loot", () => {
    const d = delve(
      elites(['plaguebearer'], {
        data: {
          'data/loot_tables/patch.json': [
            { patch: 'core:elite', set: { entries: [{ type: 'gold', weight: 1, amount: [7, 7] }] } },
            { patch: 'core:plague_hoard', set: { chance: 1, entries: [{ type: 'gold', weight: 1, amount: [9, 9] }] } },
          ],
        },
      }),
      { life: 1e9 },
    );
    const e = firstMonster(d);
    delveContext(d.core).fighters.get(e)!.life = 1;
    d.until(() => d.ofType('core:killed').length > 0);
    expect(d.ofType('core:loot_dropped').map((p) => p.amount)).toEqual([5, 7, 9]);
  });

  it('reads `Name «Epithet»` over the nearest elite, in English and in Russian', () => {
    const one = (language?: string) => {
      const d = delve(elites(['frostbound'], { enemies: 'core:skeleton' }), { life: 1e9, ...(language !== undefined ? { language } : {}) });
      firstMonster(d);
      d.until(() => d.screen().includes('«'));
      return d.screen();
    };
    expect(one()).toContain('Barrow Skeleton «Rimeclaw»');
    expect(one('ru')).toContain('Курганный скелет «Стужа»');
  });

  it.each([
    ['en', /Rimebound Skeleton «(Plaguebearer|Bloodleech)» «(Plaguebearer|Bloodleech)»/],
    ['ru', /Инеевый скелет «(Чумоносец|Кровопийца)» «(Чумоносец|Кровопийца)»/],
  ])('an elite of the longest base name with two of the longest epithets is named in full, not cut (%s)', (language, name) => {
    const d = delve(elites(['plaguebearer', 'bloodthirsty'], { enemies: 'core:rimebound_skeleton', elite: [2, 2] }), { life: 1e9, language });
    firstMonster(d);
    d.until(() => d.screen().includes('«'));
    const text = d.screen();
    expect(text).toMatch(name);
    const row = text.split('\n').findIndex((l) => name.test(l));
    expect(text.split('\n')[row]).not.toContain('…');
    expect(row, "above the door labels' rows and the torches").toBeLessThan(doorLabelRow(1) - 1);
  });

  it("a mod's on-death effect that throws: its mod is reported failed once, the elite dies all the same and the room goes on", () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const hex: LoadedMod = {
      manifest: { id: 'hex', name: 'Hex', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
      data: {},
      builtIn: false,
      entry: (api: ModApi) => {
        api.effects.register('curse', () => {
          throw new Error('kaboom');
        });
      },
    };
    const d = delve(elites([], { count: 2, mods: [{ id: 'cursed', name: 'Cursed', nameAffix: 'Hexed', aura: 'core:aura_elite', onDeath: [{ effect: 'hex:curse' }] }] }), { life: 1e9, extra: [hex] });
    d.until(() => d.state()?.phase === 'stairs');
    expect(d.ofType('core:killed')).toHaveLength(2);
    const failed = d.ofType(MOD_FAILED_EVENT) as { mod: string }[];
    expect(failed.map((f) => f.mod)).toEqual(['hex']);
  });

  it("a third-party modifier whose onDeath params make a core effect throw: skipped with one warning, not reported against anyone, the elite dies all the same", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bad = { id: 'cursed', name: 'Cursed', nameAffix: 'Hexed', aura: 'core:aura_elite', onDeath: [{ effect: 'core:damage_area', params: { range: 'wide' } }] };
    const d = delve(elites([], { count: 2, mods: [bad] }), { life: 1e9 });
    d.until(() => d.state()?.phase === 'stairs');
    expect(d.ofType('core:killed')).toHaveLength(2);
    expect(d.ofType(MOD_FAILED_EVENT)).toEqual([]);
    expect(warn.mock.calls.filter((c) => c.join(' ').includes('core:damage_area'))).toHaveLength(1);
  });

  it('an elite with the most modifiers data may give has finite numbers', () => {
    const d = delve(elites(['swift', 'warded', 'volatile', 'bloodthirsty', 'frostbound', 'plaguebearer'], { elite: [ELITE_LIMITS.maxModifiers, ELITE_LIMITS.maxModifiers] }), { life: 1e9 });
    const e = firstMonster(d);
    const f = delveContext(d.core).fighters.get(e)!;
    for (const v of [f.life, f.maxLife, f.damage, f.speed, f.xp, f.shield]) expect(Number.isFinite(v)).toBe(true);
    expect(delveContext(d.core).elites.get(e)!.count).toBe(ELITE_LIMITS.maxModifiers);
  });
});
