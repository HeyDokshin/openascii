import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Id, Rng } from '@openascii/sdk';
import { createRng } from '../../src/sdk/index';
import { coreMod } from '../../src/mods/core/index';
import { bootCore } from './boot';
import {
  DungeonDefSchema,
  FLOOR_ROOMS_LIMITS,
  ROOM_KINDS,
  RoomDefSchema,
  fallbackRoom,
  fallbackRoomId,
  type DungeonDef,
  type RoomDef,
  type RoomKind,
} from '../../src/mods/core/game/defs';
import { FORK_DOORS, generateFloor, type FloorPlan } from '../../src/mods/core/game/generate';

type Pool = [Id, RoomDef][];

const dungeon = (extra: Record<string, unknown> = {}): DungeonDef =>
  DungeonDefSchema.parse({ name: 'Test', rooms: '#t:rooms', backdrop: 't:walls', ...extra });
const room = (kind: RoomKind, extra: Record<string, unknown> = {}): RoomDef => RoomDefSchema.parse({ kind, width: 100, ...extra });

/** Two templates of every kind but `skip`: a pool where every rule can be met. */
function fullPool(skip: RoomKind[] = []): Pool {
  const out: Pool = [];
  for (const kind of ROOM_KINDS) {
    if (skip.includes(kind)) continue;
    out.push([`t:${kind}_a` as Id, room(kind)], [`t:${kind}_b` as Id, room(kind)]);
  }
  return out;
}

const kindsOf = (plan: FloorPlan): RoomKind[] => plan.rooms.map((r) => r.kind);
const count = (plan: FloorPlan, kind: RoomKind): number => kindsOf(plan).filter((k) => k === kind).length;
const rng = (seed: number): Rng => createRng(seed);

/** Every structural rule of a floor; returns what is wrong (empty = fine). */
function violations(plan: FloorPlan, d: DungeonDef, depth: number, pool: Pool, distinct = true): string[] {
  const bad: string[] = [];
  const bossFloor = d.bossEvery > 0 && depth % d.bossEvery === 0;
  const { rooms } = plan;
  if (plan.depth !== depth) bad.push('depth');
  if (plan.start !== 0 || rooms.length === 0) return [...bad, 'start'];
  const sinks = rooms.map((r, i) => (r.doors.length === 0 ? i : -1)).filter((i) => i >= 0);
  if (sinks.length !== 1 || rooms[sinks[0]!]!.kind !== 'stairs') bad.push(`sinks ${sinks.join(',')}`);
  if (bossFloor) {
    const bossAt = rooms.findIndex((r) => r.kind === 'boss');
    if (count(plan, 'boss') !== 1 || rooms[bossAt]!.doors.length !== 1 || rooms[rooms[bossAt]!.doors[0]!.room]!.kind !== 'stairs') bad.push('boss then stairs');
  } else if (count(plan, 'boss') !== 0) bad.push('boss on a normal floor');
  if (count(plan, 'stairs') !== 1) bad.push('one stairs room');
  if (count(plan, 'rest') > 1 || count(plan, 'treasure') > 1) bad.push('rest/treasure');
  const seen = new Set<number>([0]);
  const levels = new Array<number>(rooms.length).fill(0);
  rooms.forEach((r, i) => {
    for (const door of r.doors) {
      if (!(door.room > i && door.room < rooms.length)) bad.push(`door ${i}->${door.room} not forward`);
      else {
        seen.add(door.room);
        levels[door.room] = Math.max(levels[door.room]!, levels[i]! + 1);
        if (door.label !== rooms[door.room]!.kind) bad.push(`label ${door.label} != ${rooms[door.room]!.kind}`);
      }
    }
    const intoTerminal = r.doors.length > 0 && (rooms[r.doors[0]!.room]!.kind === 'stairs' || rooms[r.doors[0]!.room]!.kind === 'boss');
    if (r.doors.length > 0) {
      if (intoTerminal) {
        if (r.doors.length !== 1) bad.push(`room ${i}: ${r.doors.length} doors into the end`);
      } else if (r.doors.length < FORK_DOORS.min || r.doors.length > FORK_DOORS.max || (distinct && new Set(r.doors.map((x) => x.label)).size !== r.doors.length)) {
        bad.push(`room ${i}: doors ${r.doors.map((x) => x.label).join(',')}`);
      }
    }
    const def = pool.find(([id]) => id === r.def);
    if (def !== undefined && (def[1].minDepth ?? 0) > depth) bad.push(`minDepth of ${r.def}`);
    if (def !== undefined && def[1].kind !== r.kind) bad.push(`kind of ${r.def}`);
    if (!Number.isInteger(r.seed) || r.seed < 0 || r.seed >= 2 ** 32) bad.push(`seed of ${i}`);
  });
  if (seen.size !== rooms.length) bad.push('unreachable rooms');
  const [lo, hi] = d.floorRooms;
  const longest = Math.max(...levels) + 1;
  if (longest < Math.min(lo, hi) || longest > Math.max(lo, hi) + (bossFloor ? 1 : 0)) bad.push(`length ${longest} not in ${lo}..${hi}`);
  return bad;
}

describe('RoomDefSchema / DungeonDefSchema', () => {
  it('fills the dungeon defaults and accepts the documented room fields', () => {
    const d = dungeon();
    expect(d.bossEvery).toBe(5);
    expect(d.bosses).toEqual([]);
    expect(d.floorRooms[0]).toBeLessThanOrEqual(d.floorRooms[1]);
    expect(Object.keys(d.scaling).sort()).toEqual(['damage', 'ilvlPerDepth', 'life', 'xp']);
    expect(d.palette).toBeUndefined();
    const r = RoomDefSchema.parse({ kind: 'fight', width: 120, packs: [{ enemies: '#t:undead', count: [2, 4], at: [0.2, 0.9] }], feature: 't:altar', minDepth: 2 });
    expect(r.weight).toBe(1);
  });

  it('rejects what the generator cannot use', () => {
    expect(RoomDefSchema.safeParse({ kind: 'lair', width: 100 }).success).toBe(false);
    expect(RoomDefSchema.safeParse({ kind: 'fight', width: 59 }).success).toBe(false);
    expect(RoomDefSchema.safeParse({ kind: 'fight', width: 241 }).success).toBe(false);
    expect(RoomDefSchema.safeParse({ kind: 'fight', width: 100, weight: -1 }).success).toBe(false);
    expect(RoomDefSchema.safeParse({ kind: 'fight', width: 100, packs: [{ enemies: 'x', count: [1, 2], at: [0, 1] }] }).success).toBe(false);
    expect(RoomDefSchema.safeParse({ kind: 'fight', width: 100, packs: [{ enemies: '#t:a', count: [3, 2], at: [0, 1] }] }).success).toBe(false);
    expect(RoomDefSchema.safeParse({ kind: 'fight', width: 100, packs: [{ enemies: '#t:a', count: [1, 2], at: [0.8, 0.2] }] }).success).toBe(false);
    expect(DungeonDefSchema.safeParse({ name: 'X', rooms: 'not a tag', backdrop: 't:w' }).success).toBe(false);
    expect(DungeonDefSchema.safeParse({ name: 'X', rooms: '#t:r', backdrop: 't:w', floorRooms: [6, 3] }).success).toBe(false);
    expect(DungeonDefSchema.safeParse({ name: 'X', rooms: '#t:r', backdrop: 't:w', floorRooms: [0, 3] }).success).toBe(false);
    expect(DungeonDefSchema.safeParse({ name: 'X', rooms: '#t:r', backdrop: 't:w', floorRooms: [2, FLOOR_ROOMS_LIMITS.max + 1] }).success).toBe(false);
  });

  it('has a plain fallback room of every kind that is itself a valid room', () => {
    for (const kind of ROOM_KINDS) {
      expect(RoomDefSchema.safeParse(fallbackRoom(kind)).success).toBe(true);
      expect(fallbackRoom(kind).kind).toBe(kind);
      expect(fallbackRoomId(kind)).toBe(`core:fallback_${kind}`);
    }
  });
});

describe('generateFloor: the rules', () => {
  const pool = fullPool();
  const d = dungeon({ floorRooms: [4, 7] });

  it('holds every structural rule over 500 seeds × depths 1..12 (boss every 5th)', () => {
    for (let depth = 1; depth <= 12; depth++) {
      for (let seed = 1; seed <= 500; seed++) {
        const plan = generateFloor(d, depth, pool, rng(seed));
        const bad = violations(plan, d, depth, pool);
        if (bad.length > 0) expect.fail(`seed ${seed} depth ${depth}: ${bad.join('; ')}`);
        expect(plan.problems).toEqual([]);
      }
    }
  });

  it('puts the boss and then the stairs on floors that are a multiple of bossEvery, and a custom bossEvery', () => {
    for (const [bossEvery, bossDepths] of [[5, [5, 10]], [3, [3, 6, 9, 12]], [0, []]] as const) {
      const dd = dungeon({ bossEvery });
      const found: number[] = [];
      for (let depth = 1; depth <= 12; depth++) if (count(generateFloor(dd, depth, pool, rng(7)), 'boss') === 1) found.push(depth);
      expect(found).toEqual(bossDepths);
    }
  });

  it('is deterministic, does not consume the caller\'s rng, and differs by seed and by depth', () => {
    const r = rng(42);
    const before = r.next();
    const a = generateFloor(d, 3, pool, rng(42));
    expect(generateFloor(d, 3, pool, rng(42))).toEqual(a);
    const used = rng(42);
    generateFloor(d, 3, pool, used);
    expect(used.next()).toBe(before);
    const variety = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) variety.add(JSON.stringify(generateFloor(d, 3, pool, rng(seed))));
    expect(variety.size).toBeGreaterThan(20);
    expect(JSON.stringify(generateFloor(d, 4, pool, rng(42)))).not.toBe(JSON.stringify(a));
  });

  it('does not depend on the order of the pool being preserved in a way that breaks rules (reversed pool is still valid)', () => {
    const reversed = [...pool].reverse();
    for (let seed = 1; seed <= 50; seed++) expect(violations(generateFloor(d, 6, reversed, rng(seed)), d, 6, reversed)).toEqual([]);
  });

  it('respects minDepth, and only offers a kind once its templates are allowed', () => {
    const gated: Pool = fullPool().map(([id, def]) => [id, def.kind === 'elite' || def.kind === 'cursed' ? { ...def, minDepth: 4 } : def]);
    for (let seed = 1; seed <= 200; seed++) {
      for (const depth of [1, 3]) {
        const plan = generateFloor(d, depth, gated, rng(seed));
        expect(count(plan, 'elite') + count(plan, 'cursed')).toBe(0);
        expect(plan.problems).toEqual([]);
      }
    }
    let seen = 0;
    for (let seed = 1; seed <= 100; seed++) seen += count(generateFloor(d, 4, gated, rng(seed)), 'elite');
    expect(seen).toBeGreaterThan(0);
  });

  it('chooses by weight: a template of weight 0 is never used, a heavy one dominates', () => {
    const p: Pool = [...fullPool().filter(([id]) => id !== ('t:fight_a' as Id) && id !== ('t:fight_b' as Id)), ['t:never' as Id, room('fight', { weight: 0 })], ['t:light' as Id, room('fight', { weight: 1 })], ['t:heavy' as Id, room('fight', { weight: 50 })]];
    const uses = new Map<string, number>();
    for (let seed = 1; seed <= 200; seed++) for (const r of generateFloor(d, 2, p, rng(seed)).rooms) uses.set(r.def, (uses.get(r.def) ?? 0) + 1);
    expect(uses.get('t:never')).toBeUndefined();
    expect(uses.get('t:heavy')!).toBeGreaterThan((uses.get('t:light') ?? 0) * 5);
  });

  it('starts in a fight room', () => {
    for (let seed = 1; seed <= 100; seed++) expect(generateFloor(d, 2, pool, rng(seed)).rooms[0]!.kind).toBe('fight');
  });
});

describe('generateFloor: untrusted data', () => {
  /** A floor that is valid in shape even when the data was not. */
  const sane = (plan: FloorPlan): void => {
    expect(plan.rooms.length).toBeGreaterThan(0);
    expect(plan.rooms.length).toBeLessThanOrEqual(1 + 3 * FLOOR_ROOMS_LIMITS.max + 2);
    expect(plan.start).toBe(0);
    const sinks = plan.rooms.filter((r) => r.doors.length === 0);
    expect(sinks.length).toBe(1);
    expect(sinks[0]!.kind).toBe('stairs');
    plan.rooms.forEach((r, i) => r.doors.forEach((x) => expect(x.room).toBeGreaterThan(i)));
  };

  it('an empty pool gives a plain floor of fallback rooms and says so', () => {
    for (let depth = 1; depth <= 10; depth++) {
      const plan = generateFloor(dungeon(), depth, [], rng(depth));
      sane(plan);
      expect(plan.rooms.every((r) => r.def === fallbackRoomId(r.kind))).toBe(true);
      expect(plan.problems.length).toBeGreaterThan(0);
      expect(violations(plan, dungeon(), depth, [], false)).toEqual([]);
    }
  });

  it('a pool where every weight is zero, or every template is gated beyond the depth, is as good as empty', () => {
    const zero: Pool = fullPool().map(([id, def]) => [id, { ...def, weight: 0 }]);
    const gated: Pool = fullPool().map(([id, def]) => [id, { ...def, minDepth: 99 }]);
    for (const p of [zero, gated]) {
      const plan = generateFloor(dungeon(), 2, p, rng(1));
      sane(plan);
      expect(plan.rooms.every((r) => r.def === fallbackRoomId(r.kind))).toBe(true);
      expect(plan.problems.length).toBeGreaterThan(0);
    }
  });

  it('a pool of fight rooms only still gives forks (repeating the kind, reported) and a stairs room', () => {
    const p: Pool = [['t:a' as Id, room('fight')], ['t:b' as Id, room('fight')]];
    const plan = generateFloor(dungeon({ floorRooms: [4, 4] }), 1, p, rng(3));
    sane(plan);
    expect(plan.rooms.filter((r) => r.doors.length > 1).every((r) => r.doors.length >= FORK_DOORS.min)).toBe(true);
    expect(count(plan, 'stairs')).toBe(1);
    expect(plan.problems.length).toBeGreaterThan(0);
  });

  it('a pool without stairs or boss rooms falls back to plain ones, on boss floors too', () => {
    const p = fullPool(['stairs', 'boss']);
    const plan = generateFloor(dungeon(), 5, p, rng(3));
    sane(plan);
    expect(plan.rooms.filter((r) => r.kind === 'boss' || r.kind === 'stairs').map((r) => r.def)).toEqual([fallbackRoomId('boss'), fallbackRoomId('stairs')]);
    expect(plan.problems.length).toBeGreaterThan(0);
  });

  it('skips templates with an unknown kind or a non-finite weight and reports them', () => {
    const bad = [
      ['t:x' as Id, { ...room('fight'), kind: 'lair' as RoomKind }],
      ['t:y' as Id, { ...room('fight'), weight: Number.NaN }],
    ] as Pool;
    const plan = generateFloor(dungeon(), 2, [...fullPool(), ...bad], rng(5));
    sane(plan);
    expect(plan.rooms.some((r) => r.def === 't:x' || r.def === 't:y')).toBe(false);
    expect(plan.problems.length).toBeGreaterThan(0);
  });

  it('floor lengths of 0, negative, reversed, fractional, NaN or absurd size are clamped and reported', () => {
    const cases: [number, number][] = [[0, 0], [-5, -1], [9, 3], [2.5, 3.5], [Number.NaN, Number.NaN], [1, 1e9], [1e9, 1e9], [Number.POSITIVE_INFINITY, 3]];
    for (const [lo, hi] of cases) {
      const d = { ...dungeon(), floorRooms: [lo, hi] as [number, number] };
      for (const depth of [1, 5]) {
        const plan = generateFloor(d, depth, fullPool(), rng(11));
        sane(plan);
      }
      expect(generateFloor(d, 1, fullPool(), rng(11)).problems.length).toBeGreaterThan(0);
    }
    expect(generateFloor({ ...dungeon(), floorRooms: [1, 1] }, 1, fullPool(), rng(1)).rooms.map((r) => r.kind)).toEqual(['stairs']);
  });

  it('absurd depth, bossEvery and non-numbers never throw', () => {
    for (const depth of [0, -3, 2.7, Number.NaN, Number.POSITIVE_INFINITY, 1e12]) sane(generateFloor(dungeon(), depth, fullPool(), rng(2)));
    for (const bossEvery of [-1, 0.5, Number.NaN, 1e12]) sane(generateFloor({ ...dungeon(), bossEvery }, 5, fullPool(), rng(2)));
    expect(generateFloor(dungeon(), 2.7, fullPool(), rng(2)).depth).toBe(2);
    expect(generateFloor(dungeon(), Number.NaN, fullPool(), rng(2)).depth).toBe(1);
  });

  it('a large pool is handled in one pass', () => {
    const big: Pool = [];
    for (let i = 0; i < 20000; i++) big.push([`t:r${i}` as Id, room(ROOM_KINDS[i % ROOM_KINDS.length]!)]);
    sane(generateFloor(dungeon(), 5, big, rng(1)));
  });
});

describe("core's dungeons and room templates", () => {
  const b = bootCore(1);
  const reg = b.world.registries;
  const DUNGEONS = ['core:crypt', 'core:sunken_mine', 'core:thornwood_barrow', 'core:cinder_vault'] as Id[];
  const templatesOf = (d: DungeonDef): Pool => reg.resolve('rooms', d.rooms).map((id) => [id, reg.get<RoomDef>('rooms', id)!] as [Id, RoomDef]);

  it('ships four dungeons, each with 14 room templates covering every kind and bosses for depths 5 and 10', () => {
    expect([...reg.ids('dungeons')].sort()).toEqual([...DUNGEONS].sort());
    for (const id of DUNGEONS) {
      const d = reg.get<DungeonDef>('dungeons', id)!;
      const pool = templatesOf(d);
      expect(pool.length, id).toBe(14);
      expect(new Set(pool.map(([, def]) => def.kind)), id).toEqual(new Set(ROOM_KINDS));
      expect(d.bossEvery).toBe(5);
      expect(d.bosses.length).toBeGreaterThanOrEqual(2);
      expect(d.name.length).toBeGreaterThan(0);
      expect(pool.every(([, def]) => def.weight > 0)).toBe(true);
      expect(pool.some(([, def]) => (def.minDepth ?? 1) > 1)).toBe(true);
    }
  });

  /** Seeds 1..20 of a dungeon's first floor: its plan, and whom each room's packs and guardians may bring; recorded before the schemers came. */
  const FIRST_FLOORS: Record<string, string> = {
    'core:crypt': '327c7523ddf4c14b',
    'core:sunken_mine': '437c983eae5bf2de',
    'core:thornwood_barrow': '2c5597e8d95b383d',
    'core:cinder_vault': 'fc213cf2e08bde36',
  };

  it('depth 1 is unchanged: what comes deeper changes neither its rooms nor who is in them (seeds 1–20)', () => {
    for (const id of DUNGEONS) {
      const d = reg.get<DungeonDef>('dungeons', id)!;
      const pool = templatesOf(d);
      const hash = createHash('sha256');
      for (let seed = 1; seed <= 20; seed++) {
        const plan = generateFloor(d, 1, pool, rng(seed));
        const packs = plan.rooms.map((r) => {
          const def = reg.get<RoomDef>('rooms', r.def);
          return [...(def?.packs ?? []), ...(def?.guardians ?? [])].map((p) => reg.resolve('enemies', p.enemies));
        });
        hash.update(JSON.stringify([plan, packs]));
      }
      expect(hash.digest('hex').slice(0, 16), id).toBe(FIRST_FLOORS[id]);
    }
  });

  it('deeper floors meet them: at depth 3 every schemer of a dungeon is on some floor of it (seeds 1–40)', () => {
    for (const [id, tag] of [['core:crypt', '#core:crypt_schemers'], ['core:sunken_mine', '#core:mine_schemers'], ['core:thornwood_barrow', '#core:thornwood_schemers'], ['core:cinder_vault', '#core:cinder_schemers']] as const) {
      const d = reg.get<DungeonDef>('dungeons', id as Id)!;
      const pool = templatesOf(d);
      const met = new Set<Id>();
      for (let seed = 1; seed <= 40; seed++) {
        for (const r of generateFloor(d, 3, pool, rng(seed)).rooms) for (const p of reg.get<RoomDef>('rooms', r.def)?.packs ?? []) for (const e of reg.resolve('enemies', p.enemies)) met.add(e);
      }
      const schemers = reg.resolve('enemies', tag as Id);
      expect(schemers.length, id).toBe(2);
      for (const e of schemers) expect(met.has(e), `${id} ${e}`).toBe(true);
    }
  });

  it('every room template is only for one dungeon', () => {
    const all = DUNGEONS.flatMap((id) => templatesOf(reg.get<DungeonDef>('dungeons', id)!).map(([rid]) => rid));
    expect(new Set(all).size).toBe(all.length);
    expect(reg.ids('rooms').length).toBe(all.length);
  });

  it('every kind has a door label in English and Russian, and every dungeon a Russian name', () => {
    const ru = coreMod.lang!.ru!;
    const en = coreMod.lang!.en!;
    for (const kind of ROOM_KINDS) {
      expect(en[`door.${kind}`], kind).toBeTruthy();
      expect(ru[`door.${kind}`], kind).toBeTruthy();
      expect(ru[`door.${kind}`]).not.toBe(en[`door.${kind}`]);
    }
    for (const id of DUNGEONS) expect(ru[`dungeons.${id.slice('core:'.length)}.name`], id).toBeTruthy();
  });

  for (const id of DUNGEONS) {
    it(`${id}: every rule holds over 500 seeds × depths 1..12, with no problems reported`, () => {
      const d = reg.get<DungeonDef>('dungeons', id)!;
      const pool = templatesOf(d);
      for (let depth = 1; depth <= 12; depth++) {
        for (let seed = 1; seed <= 500; seed++) {
          const plan = generateFloor(d, depth, pool, rng(seed));
          const bad = violations(plan, d, depth, pool);
          if (bad.length > 0) expect.fail(`seed ${seed} depth ${depth}: ${bad.join('; ')}`);
          if (plan.problems.length > 0) expect.fail(`seed ${seed} depth ${depth}: ${plan.problems.join('; ')}`);
        }
      }
      expect(generateFloor(d, 7, pool, rng(9))).toEqual(generateFloor(d, 7, pool, rng(9)));
    });
  }
});
