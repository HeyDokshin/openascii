import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Id, Tag } from '../../src/sdk/index';
import { Registry } from '../../src/engine/registry';
import { Rng } from '../../src/engine/rng';
import { BiomeDefSchema, SegmentDefSchema, type BiomeDef, type SegmentDef } from '../../src/mods/core/run/defs';
import { planSegments } from '../../src/mods/core/run/segments';
import { coreOf, runEntity } from '../../src/mods/core/run/context';
import { arena, WANDERER } from './arena';
import { bootCore } from './boot';

afterEach(() => vi.restoreAllMocks());

const TAG = '#t:segs' as Tag;

function biome(over: Partial<Record<keyof BiomeDef, unknown>> = {}): BiomeDef {
  return BiomeDefSchema.parse({
    name: 'Test',
    scrollSpeed: 6,
    length: 300,
    segments: TAG,
    boss: 't:boss',
    palette: {},
    difficulty: [0, 1],
    ...over,
  });
}

function segments(defs: Record<string, { length: number; weight?: number; minDifficulty?: number }>): Registry<SegmentDef> {
  const reg = new Registry<SegmentDef>('segments', SegmentDefSchema);
  for (const [name, d] of Object.entries(defs)) reg.add(`t:${name}` as Id, { weight: 1, minDifficulty: 0, spawns: [], ...d }, 't');
  reg.tag(TAG, Object.keys(defs).map((n) => `t:${n}` as Id), 't');
  return reg;
}

describe('planSegments', () => {
  const reg = segments({ a: { length: 40 }, b: { length: 25, weight: 3 }, c: { length: 60, minDifficulty: 0.5 } });

  it('is deterministic per seed and differs between seeds', () => {
    const one = planSegments(biome(), reg, new Rng(1));
    expect(planSegments(biome(), reg, new Rng(1))).toEqual(one);
    expect(planSegments(biome(), reg, new Rng(2))).not.toEqual(one);
  });

  it('covers [0, length) without gaps', () => {
    for (let seed = 0; seed < 20; seed++) {
      const plan = planSegments(biome(), reg, new Rng(seed));
      expect(plan[0]!.startX).toBe(0);
      for (let i = 1; i < plan.length; i++) expect(plan[i]!.startX).toBe(plan[i - 1]!.startX + reg.get(plan[i - 1]!.id)!.length);
      const last = plan[plan.length - 1]!;
      expect(last.startX).toBeLessThan(300);
      expect(last.startX + reg.get(last.id)!.length).toBeGreaterThanOrEqual(300);
    }
  });

  it('only picks a segment once the difficulty ramp reaches its minDifficulty', () => {
    for (let seed = 0; seed < 20; seed++)
      for (const p of planSegments(biome(), reg, new Rng(seed)))
        if (p.id === 't:c') expect(p.startX / 300).toBeGreaterThanOrEqual(0.5);
  });

  it('never repeats a segment twice in a row when two or more qualify', () => {
    for (let seed = 0; seed < 20; seed++) {
      const plan = planSegments(biome(), reg, new Rng(seed));
      for (let i = 1; i < plan.length; i++) expect(plan[i]!.id, `seed ${seed} @${i}`).not.toBe(plan[i - 1]!.id);
    }
  });

  it('repeats the only qualifying segment rather than leaving a gap', () => {
    const plan = planSegments(biome({ length: 100, difficulty: [0, 0] }), reg, new Rng(3));
    expect(plan.length).toBeGreaterThan(1);
    expect(plan.every((p) => p.id === 't:a' || p.id === 't:b')).toBe(true);
  });

  it('falls back to the easiest segments when none qualify yet', () => {
    const hard = segments({ x: { length: 50, minDifficulty: 0.8 }, y: { length: 50, minDifficulty: 0.9 } });
    const plan = planSegments(biome({ length: 100, difficulty: [0, 0] }), hard, new Rng(1));
    expect(plan.map((p) => p.id)).toEqual(['t:x', 't:x']);
  });

  it('returns [] (not a hang) when the tag resolves to no segments', () => {
    expect(planSegments(biome({ segments: '#t:nothing' }), reg, new Rng(1))).toEqual([]);
  });
});

describe('core content: the mire', () => {
  it('has a length, segment tag, boss id, palette and difficulty ramp', () => {
    const b = bootCore(1);
    const mire = b.world.registries.get<BiomeDef>('biomes', 'core:mire' as Id)!;
    expect(mire).toMatchObject({ name: 'The Mire', scrollSpeed: 6, segments: '#core:mire_segments', boss: 'core:bogmaw', difficulty: [0, 1] });
    expect(mire.length).toBeGreaterThan(0);
    expect(b.world.registries.get('bosses', mire.boss)).toBeDefined();
  });

  it('ships at least 6 mire segments with rising minDifficulty whose spawn refs all resolve', () => {
    const b = bootCore(1);
    const r = b.world.registries;
    const ids = r.resolve('segments', '#core:mire_segments' as Tag);
    expect(ids.length).toBeGreaterThanOrEqual(6);
    const diffs = ids.map((id) => r.get<SegmentDef>('segments', id)!.minDifficulty);
    expect(new Set(diffs).size).toBeGreaterThan(2);
    const kinds = { enemy: 'enemies', hazard: 'hazards', pickup: 'pickups' } as const;
    for (const id of ids)
      for (const s of r.get<SegmentDef>('segments', id)!.spawns)
        expect(r.resolve(kinds[s.kind], s.ref).length, `${id} → ${s.ref}`).toBeGreaterThan(0);
  });

  it('ships an enemy for every behaviour, a tougher variant and two weapons', () => {
    const b = bootCore(1);
    const r = b.world.registries;
    const enemies = r.resolve('enemies', '#core:enemies' as Tag).map((id) => r.get<{ behavior: Id; hp: number }>('enemies', id)!);
    for (const beh of ['core:march', 'core:lane_chaser', 'core:shooter'])
      expect(enemies.some((e) => e.behavior === beh), beh).toBe(true);
    expect(enemies.length).toBeGreaterThanOrEqual(4);
    expect(r.resolve('weapons', '#core:weapons' as Tag).length).toBeGreaterThanOrEqual(2);
  });
});

describe('core:spawn', () => {
  const one = (spawns: unknown[], length = 50) => ({
    'data/biomes/plain.json': {
      id: 'plain',
      name: 'Plain',
      scrollSpeed: 6,
      length,
      segments: '#arena:plain',
      boss: 'arena:none',
      palette: {},
      difficulty: [0, 0],
    },
    'data/segments/plain.json': { id: 'one', length, weight: 1, minDifficulty: 0, spawns },
    'data/tags/segments.json': { '#plain': ['one'] },
  });

  it('the run plans its segments at start, deterministically per seed', () => {
    const plan = (seed: number) => {
      const b = bootCore(seed);
      b.sim.events.emit('core:start_run', { classId: WANDERER, seed, slot: 0 });
      const c = coreOf(b.world);
      return c.run.get(runEntity(c))!.plan.map((p) => ({ ...p }));
    };
    expect(plan(4).length).toBeGreaterThan(0);
    expect(plan(4)).toEqual(plan(4));
    expect(plan(4)).not.toEqual(plan(5));
  });

  it('creates a spawn once its world x enters grid.cols + spawnLead, at that screen x', () => {
    const a = arena(1, one([{ at: 20, lane: 1, ref: 'arena:dummy', kind: 'enemy' }]), 'arena:plain' as Id);
    const lead = a.c.cfg().spawnLead;
    const cols = a.world.grid.cols;
    // core:spawn (150) runs before core:scroll (200): it sees the distance at the start of the tick.
    while (a.run.distance < 20 - lead) {
      a.step();
      expect(a.c.enemies.ids).toHaveLength(0);
    }
    a.step();
    expect(a.c.enemies.ids).toHaveLength(1);
    const pos = a.c.pos.get(a.c.enemies.ids[0]!)!;
    expect(pos.lane).toBe(1);
    expect(pos.x).toBeLessThanOrEqual(cols + lead);
    // Spawned within one tick's travel inside the lead, then scrolled once.
    expect(pos.x).toBeGreaterThan(cols + lead - 2 * (6 / 60) - 1e-9);
    expect(a.c.glyph.get(a.c.enemies.ids[0]!)!.ch).toBe('d'.codePointAt(0));
    expect(a.c.health.get(a.c.enemies.ids[0]!)!.hp).toBe(10);
  });

  it('plans the biome once: after its plan nothing more spawns (the boss comes instead)', () => {
    const a = arena(1, one([{ at: 0, lane: 0, ref: 'arena:wall', kind: 'enemy' }], 30), 'arena:plain' as Id);
    a.c.hero.get(a.hero)!.dashLeft = 1e9;
    a.host.log = () => {}; // 'arena:none' is no boss: one warning, the biome is simply cleared
    const seen = new Set<number>();
    for (let i = 0; i < 60 * 4; i++) {
      a.step();
      for (const e of a.c.enemies.ids) seen.add(e);
    }
    // 4 s × 6 cells/s = 24 cells of the one 30-cell segment: its single wall.
    expect(seen.size).toBe(1);
    expect(a.run.planIndex).toBe(1);
  });

  it("lane 'any' picks a lane with the run's seeded Rng", () => {
    const lanes = (seed: number) => {
      const spawns = Array.from({ length: 8 }, (_, i) => ({ at: i * 5, lane: 'any', ref: 'arena:wall', kind: 'enemy' }));
      const a = arena(seed, one(spawns), 'arena:plain' as Id);
      a.step(60 * 6);
      return a.c.enemies.ids.map((e) => a.c.pos.get(e)!.lane);
    };
    const l = lanes(3);
    expect(l).toHaveLength(8);
    expect(lanes(3)).toEqual(l);
    expect(new Set(l).size).toBeGreaterThan(1);
    for (const lane of l) expect(lane).toBeGreaterThanOrEqual(0), expect(lane).toBeLessThan(5);
  });

  it('a tag ref spawns one of its ids; pickups and hazards spawn from their registries', () => {
    const a = arena(
      2,
      {
        ...one([
          { at: 0, lane: 0, ref: '#arena:pair', kind: 'enemy' },
          { at: 1, lane: 1, ref: 'core:coin', kind: 'pickup' },
          { at: 2, lane: 3, ref: 'core:bramble', kind: 'hazard' },
        ]),
        'data/tags/enemies.json': { '#pair': ['dummy', 'wall'] },
      },
      'arena:plain' as Id,
    );
    a.step(10);
    expect(a.c.enemies.ids).toHaveLength(1);
    expect(['d', 'W'].map((s) => s.codePointAt(0))).toContain(a.c.glyph.get(a.c.enemies.ids[0]!)!.ch);
    expect(a.c.pickups.ids).toHaveLength(1);
    expect(a.c.pickup.get(a.c.pickups.ids[0]!)!.kind).toBe('coin');
    expect(a.c.hazards.ids).toHaveLength(1);
    expect(a.c.pos.get(a.c.hazards.ids[0]!)!.lane).toBe(3);
  });

  it('a ref that resolves to nothing is skipped with one warning', () => {
    const warns: unknown[][] = [];
    const a = arena(1, one([
      { at: 0, lane: 0, ref: 'arena:ghost', kind: 'enemy' },
      { at: 1, lane: 0, ref: 'arena:ghost', kind: 'enemy' },
      { at: 2, lane: 0, ref: 'arena:dummy', kind: 'enemy' },
    ]), 'arena:plain' as Id);
    a.host.log = (_mod, level, args) => level === 'warn' && warns.push(args);
    a.step(10);
    expect(a.c.enemies.ids).toHaveLength(1);
    expect(warns).toHaveLength(1);
    expect(String(warns[0])).toMatch(/arena:ghost/);
  });
});

describe('long run', () => {
  it('3600 ticks with an invulnerable hero keep the live entity count bounded', () => {
    const b = bootCore(9);
    b.sim.events.emit('core:start_run', { classId: WANDERER, seed: 9, slot: 0 });
    const c = coreOf(b.world);
    const hero = c.heroes.ids[0]!;
    c.hero.get(hero)!.dashLeft = 1e9; // stays invulnerable: core:input keeps invulnerable = dashLeft > 0
    let peak = 0;
    let damaged = 0;
    b.sim.events.on('core:hero_damaged', () => damaged++);
    const spawned = new Set<number>();
    // Level-ups open the level-up screen (pausing the run); take the first offer each time.
    let picks = 0;
    while (b.sim.tickCount < 3600) {
      if (b.stack.top() === 'core:level_up') {
        b.press('confirm');
        picks++;
      }
      b.frame();
      for (const e of c.enemies.ids) spawned.add(e);
      peak = Math.max(peak, c.positioned.ids.length);
    }
    expect(spawned.size).toBeGreaterThan(20);
    expect(picks).toBeGreaterThan(0);
    expect(damaged).toBe(0);
    expect(peak).toBeLessThan(100);
    expect(c.run.get(runEntity(c))!.ended).toBe(false);
  });
});
