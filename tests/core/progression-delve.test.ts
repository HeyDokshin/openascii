/**
 * Progression in play: experience earned in a delve and its level-ups, what a level changes at once, the tree's
 * passives, effects and learnt skills in a fight, and a saved hero made to fit when it is loaded.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { DELVE, FIGHTER, POS, SKILLS, UNIT, type DelveState, type Fighter, type HeroSkills, type Unit } from '../../src/mods/core/delve/components';
import { delveContext } from '../../src/mods/core/delve/context';
import { endDelve, heroDied } from '../../src/mods/core/delve/flow';
import { gainXp } from '../../src/mods/core/delve/progress';
import type { ClassDef } from '../../src/mods/core/game/defs';
import { HeroSaveDef, newHero, type HeroSave } from '../../src/mods/core/game/hero';
import { classTree, pointsSpent, unspentPoints } from '../../src/mods/core/game/progression';
import { PROGRESSION_DEFAULTS, xpForLevel } from '../../src/mods/core/game/xp';
import { STATS } from '../../src/mods/core/game/stats';
import type { Id, LoadedMod } from '../../src/sdk/index';
import { bootCore, type CoreBoot } from './boot';

const WARDEN = 'core:warden' as Id;
const HEXWRIGHT = 'core:hexwright' as Id;
const CFG = PROGRESSION_DEFAULTS;

afterEach(() => vi.restoreAllMocks());

type Data = Record<string, unknown>;

/** A melee enemy that dies at a touch and gives `xp`. */
const frail = (xp: number, o: Data = {}): Data => ({
  id: 'frail',
  tags: ['#arena:foes'],
  name: 'Frail',
  sprite: 'core:skeleton',
  life: 1,
  ai: 'core:melee',
  attack: { damage: 1, type: 'core:physical', interval: 1, range: 1, windup: 0.3 },
  speed: 8,
  xp,
  ...o,
});

/** A mod with one dungeon `arena:hall`: a room of `count` of its enemies, then the stairs. */
function arena(enemies: Data[], count: number, extra: Record<string, unknown> = {}): LoadedMod {
  return {
    manifest: { id: 'arena', name: 'Arena', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
    data: {
      'data/dungeons/hall.json': [{ id: 'hall', name: 'Hall', rooms: '#arena:rooms', backdrop: 'core:crypt_walls', floorRooms: [2, 2], bossEvery: 0, scaling: { life: 0, damage: 0, xp: 0, ilvlPerDepth: 1 } }],
      'data/rooms/hall.json': [
        { id: 'pit', tags: ['#arena:rooms'], kind: 'fight', width: 220, packs: [{ enemies: '#arena:foes', count: [count, count], at: [0.3, 0.3] }] },
        { id: 'down', tags: ['#arena:rooms'], kind: 'stairs', width: 100 },
      ],
      'data/enemies/foes.json': enemies,
      ...extra,
    },
    builtIn: false,
  };
}

interface Play extends CoreBoot {
  acc: AccountSave;
  events: [string, unknown, number][];
  state(): DelveState | undefined;
  hero(): number;
  heroFighter(): Fighter;
  skills(): HeroSkills;
  live(): HeroSave;
  saved(): HeroSave;
  until(done: () => boolean, max?: number): void;
  ofType(type: string): unknown[];
}

function play(mod: LoadedMod, opts: { cls?: Id; hero?: Partial<HeroSave>; settings?: Record<string, unknown> } = {}): Play {
  const acc = newAccount();
  createSlot(acc, 0, 'Ada', opts.cls ?? WARDEN);
  acc.slots[0]!.hero = encode(HeroSaveDef, { ...newHero(), ...opts.hero });
  const b = bootCore(1, [mod], 'core:title' as Id, opts.settings ?? {}, {}, acc);
  const events: [string, unknown, number][] = [];
  for (const type of ['core:killed', 'core:level_up', 'core:hero_died', 'core:delve_end', 'core:skill_cast', 'host:notice'])
    b.sim.events.on(type, (p) => events.push([type, structuredClone(p), b.sim.tickCount]), 'tests');
  b.stack.push('core:hub' as Id);
  b.sim.events.emit('core:start_delve', { dungeon: 'arena:hall', depth: 1, seed: 11 });
  expect(b.stack.top()).toBe('core:delve');
  const ent = b.world.entities;
  const delves = ent.component<DelveState>(DELVE);
  const delveQuery = ent.defineQuery(DELVE);
  const fighters = ent.component<Fighter>(FIGHTER);
  const units = ent.component<Unit>(UNIT);
  const skills = ent.component<HeroSkills>(SKILLS);
  const fq = ent.defineQuery(FIGHTER, UNIT, POS);
  const p: Play = {
    ...b,
    acc,
    events,
    state: () => {
      const e = delveQuery.ids[0];
      return e === undefined ? undefined : delves.get(e);
    },
    hero: () => fq.ids.find((e) => units.get(e)!.team === 0)!,
    heroFighter: () => fighters.get(p.hero())!,
    skills: () => skills.get(p.hero())!,
    live: () => delveContext(b.core).heroSave!,
    saved: () => decode(HeroSaveDef, acc.slots[0]!.hero),
    until(done, max = 60 * 60) {
      for (let i = 0; i < max; i++) {
        if (done()) return;
        b.step();
      }
      throw new Error('never happened');
    },
    ofType: (type) => events.filter(([t]) => t === type).map(([, x]) => x),
  };
  return p;
}

const killed = (p: Play): number => p.ofType('core:killed').length;

describe('experience in a delve', () => {
  it('each kill’s xp goes into the hero at once; a level reached: core:level_up, stats of the new level, life and mana refilled, LEVEL UP over the hero, a notice', () => {
    const p = play(arena([frail(30)], 2));
    const cls = p.world.registries.get<ClassDef>('classes', WARDEN)!;
    const f = p.heroFighter();
    p.until(() => killed(p) === 1);
    expect(p.live()).toMatchObject({ level: 1, xp: 30 });
    expect(p.ofType('core:level_up')).toEqual([]);
    f.life = 10;
    p.skills().mana = 0;
    p.until(() => killed(p) === 2);
    expect(p.live()).toMatchObject({ level: 2, xp: 60 - xpForLevel(1, CFG) });
    expect(p.ofType('core:level_up')).toEqual([{ level: 2, levels: 1 }]);
    const stats = p.world.stats(p.hero());
    expect(stats.get(STATS.life)).toBe(cls.base['core:life']! + cls.growth['core:life']!);
    expect(f.maxLife).toBe(stats.get(STATS.life));
    expect(f.life).toBe(f.maxLife);
    expect(p.skills().mana).toBe(stats.get(STATS.mana));
    expect(p.screen()).toContain('LEVEL UP');
    expect((p.ofType('host:notice') as { text: string }[]).map((n) => n.text).join('\n')).toContain('Level 2! 1 new skill point to spend with the Mentor in town.');
    // Points are spent at the Mentor: the tree is as it was.
    expect(p.live().tree).toEqual({});
  });

  it.each([
    ['left', 'left'],
    ['abandoned', 'closed'],
  ] as const)('the xp and the levels are kept when the delve is %s', (_what, reason) => {
    const p = play(arena([frail(60)], 1));
    p.until(() => killed(p) === 1);
    endDelve(p.core, reason);
    expect(p.saved()).toMatchObject({ level: 2, xp: 10 });
    const end = p.ofType('core:delve_end')[0] as { kept: { xp: number }; lost: { xp: number } };
    expect(end.kept.xp).toBe(60);
    expect(end.lost.xp).toBe(0);
  });

  it('with no skill points a level gives, the level notice does not promise any', () => {
    const p = play(arena([frail(60)], 1), { settings: { core: { progression: { pointsPerLevel: 0 } } } });
    p.until(() => killed(p) === 1);
    const texts = (p.ofType('host:notice') as { text: string }[]).map((n) => n.text).join('\n');
    expect(texts).toContain('Level 2!');
    expect(texts).not.toMatch(/skill point/);
  });

  it('the xp and the levels are kept when the hero dies', () => {
    const p = play(arena([frail(60)], 1));
    p.until(() => killed(p) === 1);
    heroDied(p.core, 0);
    p.until(() => p.ofType('core:delve_end').length === 1);
    expect(p.saved()).toMatchObject({ level: 2, xp: 10 });
    expect((p.ofType('core:delve_end')[0] as { reason: string }).reason).toBe('died');
  });

  it('a level reached while the hero is falling does not raise it: life stays at 0, the level is kept', () => {
    const p = play(arena([frail(1)], 1));
    const f = p.heroFighter();
    f.life = 0;
    gainXp(p.core, 1000);
    expect(p.live().level).toBeGreaterThan(1);
    expect(f.life).toBe(0);
  });
});

describe('the tree in a fight', () => {
  it('passives count from the start of a delve; the warden’s on-kill node gives life back on a kill', () => {
    const base = play(arena([frail(0)], 1));
    const plain = base.heroFighter().maxLife;
    const p = play(arena([frail(0)], 1), { hero: { level: 10, tree: { ['core:warden_hide' as Id]: 5, ['core:warden_whetstone' as Id]: 1, ['core:warden_grip' as Id]: 1, ['core:warden_reaping' as Id]: 1 } } });
    expect(p.heroFighter().maxLife).toBeGreaterThan(plain * 1.25);
    const f = p.heroFighter();
    f.life = 10;
    p.until(() => killed(p) === 1);
    expect(f.life).toBeGreaterThan(10);
  });

  it('a skill learnt at the Mentor (a node’s rank 1) can be slotted and cast in a delve', () => {
    const p = play(arena([frail(0, { life: 1e5 })], 1), {
      hero: { level: 6, tree: { ['core:warden_whetstone' as Id]: 1, ['core:warden_lance' as Id]: 1 }, skillSlots: ['core:iron_lance' as Id, null, null], skillsSlotted: true },
    });
    p.skills().mana = 100;
    p.until(() => p.state()!.phase === 'fight');
    p.press('skill1');
    p.until(() => p.ofType('core:skill_cast').length > 0, 120);
    expect(p.ofType('core:skill_cast')[0]).toMatchObject({ skill: 'core:iron_lance' });
  });
});

describe('a saved hero made to fit when it is loaded (the hub)', () => {
  function hub(hero: unknown, cls = WARDEN): { b: CoreBoot; acc: AccountSave; notices: string[] } {
    const acc = newAccount();
    createSlot(acc, 0, 'Ada', cls);
    acc.slots[0]!.hero = hero;
    const b = bootCore(1, [], 'core:title' as Id, {}, {}, acc);
    const notices: string[] = [];
    b.sim.events.on('host:notice', (n) => void notices.push((n as { text: string }).text), 'tests');
    b.stack.push('core:hub' as Id);
    return { b, acc, notices };
  }

  it('a hand-edited tree: what cannot be is refunded, the player is told once, the fixed hero is written back', () => {
    const bad = encode(HeroSaveDef, { ...newHero(), level: 3, tree: { ['core:warden_lance' as Id]: 4, ['core:hexwright_letters' as Id]: 2, ['core:warden_hide' as Id]: 9 } });
    const { b, acc, notices } = hub(bad);
    const h = decode(HeroSaveDef, acc.slots[0]!.hero);
    expect(h.tree).toEqual({ 'core:warden_hide': 2 });
    expect(notices.join('\n')).toMatch(/refunded/i);
    b.stack.pop();
    notices.length = 0;
    b.stack.push('core:hub' as Id);
    expect(notices).toEqual([]);
  });

  it('ranks set aside for a mod that is not loaded are told once: not again on the hub resuming, the Mentor, or a delve starting', () => {
    const stored = encode(HeroSaveDef, { ...newHero(), level: 4, tree: { ['page:grit' as Id]: 2 } });
    const { b, acc, notices } = hub(stored);
    const aside = (): number => notices.filter((n) => /set aside/i.test(n)).length;
    expect(aside()).toBe(1);
    const go = (...actions: string[]): void => {
      for (const a of actions) {
        b.press(a);
        b.frame();
      }
    };
    // The hub resumed (back from the bag), the Mentor, a delve starting: each reads the hero again.
    go('bag', 'back');
    go('left', 'confirm', 'back');
    b.stack.pop();
    b.stack.push('core:hub' as Id);
    // The Portal, then its first dungeon.
    go('confirm', 'confirm');
    expect(b.stack.top()).toBe('core:delve');
    expect(aside()).toBe(1);
    expect(decode(HeroSaveDef, acc.slots[0]!.hero).tree).toEqual({ 'page:grit': 2 });
  });

  it('a hero saved before progression (version 4) gets its level from its xp, points by that level, and keeps its class skills in their slots', () => {
    const v4 = JSON.parse(`{ "v": 4, "data": {
      "level": 1, "xp": 400, "gold": 10, "materials": {}, "skillPoints": 0, "tree": {},
      "skillSlots": ["core:gate_sweep", "core:bulwark_oath", "core:barrow_slam"], "skillsSlotted": true,
      "equipped": {}, "bag": [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null],
      "potion": { "heal": 0.35, "charges": 2 }, "unlocked": { "core:crypt": 3 }, "checkpoint": null, "bossKills": {} } }`);
    const { b, acc } = hub(v4);
    const h = decode(HeroSaveDef, acc.slots[0]!.hero);
    expect(h.level).toBe(4);
    const t = classTree(b.world.registries, WARDEN);
    expect(pointsSpent(h, t)).toBe(0);
    expect(unspentPoints(h, t, CFG)).toBe(3);
    expect(h.skillSlots).toEqual(['core:gate_sweep', 'core:bulwark_oath', 'core:barrow_slam']);
    expect(b.screen()).toContain('level 4');
  });

  it('ranks of a mod that is not loaded are set aside and the player is told; with the mod back they count again', () => {
    const page: LoadedMod = {
      manifest: { id: 'page', name: 'Page', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
      data: { 'data/skill_trees/p.json': [{ id: 'p', class: 'core:warden', nodes: [{ id: 'page:grit', name: 'Grit', pos: [5, 4], max: 3, grants: { mods: [{ stat: 'core:life', op: 'flat', value: 5 }] } }] }] },
      builtIn: false,
    };
    const stored = encode(HeroSaveDef, { ...newHero(), level: 4, tree: { ['page:grit' as Id]: 2 } });
    const without = hub(structuredClone(stored));
    expect(decode(HeroSaveDef, without.acc.slots[0]!.hero).tree).toEqual({ 'page:grit': 2 });
    expect(without.notices.join('\n')).toMatch(/set aside/i);
    const acc = newAccount();
    createSlot(acc, 0, 'Ada', WARDEN);
    acc.slots[0]!.hero = without.acc.slots[0]!.hero;
    const b = bootCore(1, [page], 'core:title' as Id, {}, {}, acc);
    b.stack.push('core:hub' as Id);
    const h = decode(HeroSaveDef, acc.slots[0]!.hero);
    expect(h.tree).toEqual({ 'page:grit': 2 });
    expect(pointsSpent(h, classTree(b.world.registries, WARDEN))).toBe(2);
  });

  it('both classes’ trees load whole: about twenty nodes each, every one of the class’s six skills on a node, no problem', () => {
    const b = bootCore(1);
    for (const cls of [WARDEN, HEXWRIGHT]) {
      const t = classTree(b.world.registries, cls);
      expect(t.problems, cls).toEqual([]);
      expect(t.nodes.length, cls).toBeGreaterThanOrEqual(18);
      expect(t.skillNode.size, cls).toBe(6);
    }
  });
});
