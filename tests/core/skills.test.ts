/**
 * The player's part in a fight: active skills on keys 1–3 (mana, cooldowns, wind-up, effects), the potion, and how
 * they resolve against everything else the simulation does on a tick.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { FIGHTER, POS, SKILLS, UNIT, DELVE, type DelveState, type Fighter, type HeroSkills, type Pos, type Unit } from '../../src/mods/core/delve/components';
import { delveContext } from '../../src/mods/core/delve/context';
import { slotNameRoom } from '../../src/mods/core/delve/hud';
import { coreMod } from '../../src/mods/core/index';
import { SKILL_LIMITS, SkillDefSchema, type ClassDef, type SkillDef } from '../../src/mods/core/game/defs';
import { HeroSaveDef, newHero, type HeroSave } from '../../src/mods/core/game/hero';
import { AUTO_USE_DEFAULTS, allAuto, noAuto } from '../../src/mods/core/game/autoUse';
import { ownsAll, ownsNone } from '../../src/mods/core/game/conveniences';
import { scaleEffects, skillsOfClass, slotClassSkills } from '../../src/mods/core/game/skills';
import { classTree, skillRank } from '../../src/mods/core/game/progression';
import { STATS } from '../../src/mods/core/game/stats';
import { MOD_FAILED_EVENT, TICK_HZ, addEffect, type Id, type SpriteEffectDef, type LoadedMod, type ModApi } from '../../src/sdk/index';
import { bootCore, type CoreBoot } from './boot';

const WARDEN = 'core:warden' as Id;
const HEXWRIGHT = 'core:hexwright' as Id;

afterEach(() => vi.restoreAllMocks());

type Data = Record<string, unknown>;

/** A melee enemy that hardly hurts and hardly dies. */
const grunt = (o: Data = {}): Data => ({
  id: 'grunt',
  tags: ['#arena:foes'],
  name: 'Grunt',
  sprite: 'core:skeleton',
  life: 100000,
  ai: 'core:melee',
  attack: { damage: 1, type: 'core:physical', interval: 1, range: 1, windup: 0.3 },
  speed: 8,
  xp: 3,
  ...o,
});

/** A skill of the test mod: fire damage around the hero (the warden's own damage is physical, so fire hits are the skill's). */
const zap = (o: Data = {}): Data => ({
  id: 'zap',
  name: 'Zap',
  icon: 'z',
  cost: 10,
  cooldown: 2,
  windup: 0.25,
  anim: 'cast',
  effects: [{ effect: 'core:damage_area', params: { range: 4, damage: 1, type: 'core:fire' } }],
  ...o,
});

interface Pack {
  enemies: string;
  count: [number, number];
  at: [number, number];
}

const one = (at = 0.5, n = 1): Pack[] => [{ enemies: '#arena:foes', count: [n, n], at: [at, at] }];

/**
 * A mod with one dungeon `arena:hall` (a fight room, then the stairs), `skills` and an optional script. Its skills
 * (the first three) are the ones both core classes start with, so a hero knows them and may slot them.
 */
function arena(enemies: Data[], packs: Pack[], skills: Data[] = [zap()], extra: Partial<LoadedMod> = {}): LoadedMod {
  const own = skills.slice(0, 3).map((sk) => `arena:${String(sk.id)}`);
  return {
    manifest: { id: 'arena', name: 'Arena', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
    data: {
      'data/dungeons/hall.json': [{ id: 'hall', name: 'Hall', rooms: '#arena:rooms', backdrop: 'core:crypt_walls', floorRooms: [2, 2], bossEvery: 0 }],
      'data/rooms/hall.json': [
        { id: 'pit', tags: ['#arena:rooms'], kind: 'fight', width: 220, packs },
        { id: 'down', tags: ['#arena:rooms'], kind: 'stairs', width: 100 },
      ],
      'data/enemies/foes.json': enemies,
      'data/skills/test.json': skills,
      'data/classes/patch.json': [
        { patch: 'core:warden', set: { skills: own } },
        { patch: 'core:hexwright', set: { skills: own } },
      ],
    },
    builtIn: false,
    ...extra,
  };
}

interface Fight extends CoreBoot {
  events: [string, unknown, number][];
  state(): DelveState | undefined;
  hero(): number;
  heroFighter(): Fighter;
  skills(): HeroSkills;
  enemies(): number[];
  allies(): number[];
  fighter(e: number): Fighter;
  pos(e: number): Pos;
  saved(): HeroSave;
  until(done: () => boolean, max?: number): void;
  ofType(type: string): unknown[];
  /** Hits on enemies of damage type `type`. */
  hitsOf(type: string): { src: number; dst: number; amount: number }[];
  /** Presses `action` and runs one tick. */
  tap(action: string): void;
  /** Steps until an enemy stands within the hero's reach. */
  engage(): void;
}

function fight(mod: LoadedMod, opts: { cls?: Id; seed?: number; hero?: Partial<HeroSave>; immortal?: boolean; extra?: LoadedMod[] } = {}): Fight {
  const acc: AccountSave = newAccount();
  createSlot(acc, 0, 'Ada', opts.cls ?? WARDEN);
  // Auto-use off unless a test turns it on: these fights are played by keys.
  const hero: HeroSave = { ...newHero(), skillSlots: ['arena:zap' as Id, null, null], skillsSlotted: true, auto: noAuto(), conveniences: ownsAll(), ...opts.hero };
  acc.slots[0]!.hero = encode(HeroSaveDef, hero);
  const b = bootCore(1, [mod, ...(opts.extra ?? [])], 'core:title' as Id, {}, {}, acc);
  const events: [string, unknown, number][] = [];
  for (const type of ['core:room_entered', 'core:room_cleared', 'core:hit', 'core:killed', 'core:hero_died', 'core:delve_end', 'core:skill_cast', 'core:potion', 'core:auto_toggled', MOD_FAILED_EVENT])
    b.sim.events.on(type, (p) => events.push([type, structuredClone(p), b.sim.tickCount]), 'tests');
  b.stack.push('core:hub' as Id);
  b.sim.events.emit('core:start_delve', { dungeon: 'arena:hall', depth: 1, seed: opts.seed ?? 11 });
  expect(b.stack.top()).toBe('core:delve');
  const ent = b.world.entities;
  const delves = ent.component<DelveState>(DELVE);
  const delveQuery = ent.defineQuery(DELVE);
  const fighters = ent.component<Fighter>(FIGHTER);
  const units = ent.component<Unit>(UNIT);
  const posOf = ent.component<Pos>(POS);
  const skillsOf = ent.component<HeroSkills>(SKILLS);
  const fighterQuery = ent.defineQuery(FIGHTER, UNIT, POS);
  const unitQuery = ent.defineQuery(UNIT, POS);
  const f: Fight = {
    ...b,
    events,
    state: () => {
      const e = delveQuery.ids[0];
      return e === undefined ? undefined : delves.get(e);
    },
    hero: () => fighterQuery.ids.find((e) => units.get(e)!.team === 0)!,
    heroFighter: () => fighters.get(f.hero())!,
    skills: () => skillsOf.get(f.hero())!,
    enemies: () => fighterQuery.ids.filter((e) => units.get(e)!.team === 1).sort((a, c) => posOf.get(a)!.x - posOf.get(c)!.x),
    allies: () => unitQuery.ids.filter((e) => units.get(e)!.team === 0 && fighters.get(e) === undefined),
    fighter: (e) => fighters.get(e)!,
    pos: (e) => posOf.get(e)!,
    saved: () => decode(HeroSaveDef, acc.slots[0]!.hero),
    until(done, max = 60 * 60) {
      for (let i = 0; i < max; i++) {
        if (done()) return;
        b.step();
      }
      throw new Error('never happened');
    },
    ofType: (type) => events.filter(([t]) => t === type).map(([, p]) => p),
    hitsOf: (type) => (f.ofType('core:hit') as { src: number; dst: number; amount: number; type: string }[]).filter((p) => p.type === type && p.dst !== f.hero()),
    tap(action) {
      b.press(action);
      b.step();
    },
    engage() {
      f.until(() => f.enemies().some((e) => f.pos(e).x - (f.pos(e).w >> 1) - (f.pos(f.hero()).x - (f.pos(f.hero()).w >> 1) + f.pos(f.hero()).w) <= 1));
    },
  };
  if (opts.immortal !== false) {
    const h = f.heroFighter();
    h.life = h.maxLife = 1e9;
  }
  return f;
}

const leftOf = (p: Pos): number => p.x - (p.w >> 1);
/** Columns from the hero to the nearest enemy (Infinity: none). */
const gap = (f: Fight): number => {
  const e = f.enemies()[0];
  return e === undefined ? Infinity : leftOf(f.pos(e)) - (leftOf(f.pos(f.hero())) + f.pos(f.hero()).w);
};

const cfg = (f: CoreBoot) => f.core.api.settings.get('core') as { potionCooldown: number };
const secs = (s: number): number => Math.round(s * TICK_HZ);

describe('skill data', () => {
  it('each class has six skills of its own, every one loads, and a new hero slots its class defaults', () => {
    const b = bootCore(1);
    for (const cls of [WARDEN, HEXWRIGHT]) {
      const own = skillsOfClass(b.world.registries, cls);
      expect(own, cls).toHaveLength(6);
      const def = b.world.registries.get<ClassDef>('classes', cls)!;
      expect(def.skills).toHaveLength(3);
      for (const id of def.skills) expect(own).toContain(id);
      const hero = newHero();
      expect(slotClassSkills(hero, def)).toBe(true);
      expect(hero.skillSlots).toEqual(def.skills);
      expect(hero.skillsSlotted).toBe(true);
      // Done once: a slot the player emptied stays empty.
      hero.skillSlots[1] = null;
      expect(slotClassSkills(hero, def)).toBe(false);
      expect(hero.skillSlots[1]).toBeNull();
    }
    const all = b.world.registries.ids('skills');
    const names = all.map((id) => b.world.registries.get<SkillDef>('skills', id)!.name);
    expect(new Set(names).size).toBe(12);
  });

  it('refuses untrusted numbers: too many effects, core effect params out of range, an icon of three glyphs', () => {
    const base = { name: 'X', icon: 'x', cost: 1, cooldown: 1, anim: 'cast', effects: [{ effect: 'core:heal', params: { share: 0.2 } }] };
    expect(SkillDefSchema.safeParse(base).success).toBe(true);
    expect(SkillDefSchema.safeParse({ ...base, icon: 'xyz' }).success).toBe(false);
    expect(SkillDefSchema.safeParse({ ...base, effects: Array.from({ length: SKILL_LIMITS.maxEffects + 1 }, () => base.effects[0]) }).success).toBe(false);
    const bad = [
      { effect: 'core:summon', params: { enemy: 'core:skeleton', count: SKILL_LIMITS.maxSummons + 1, seconds: 5 } },
      { effect: 'core:projectile', params: { sprite: 'core:bolt', speed: 30, damage: 1, count: SKILL_LIMITS.maxProjectiles + 1 } },
      { effect: 'core:damage_area', params: { range: SKILL_LIMITS.maxRange + 1, damage: 1 } },
      { effect: 'core:stun', params: { seconds: SKILL_LIMITS.maxSeconds + 1 } },
      { effect: 'core:heal', params: { share: 2 } },
      { effect: 'core:buff', params: { stat: 'core:armour', op: 'flat', value: 5 } },
    ];
    for (const e of bad) expect(SkillDefSchema.safeParse({ ...base, effects: [e] }).success, JSON.stringify(e)).toBe(false);
    // Another mod's effect is not checked here: its handler reads its own params.
    expect(SkillDefSchema.safeParse({ ...base, effects: [{ effect: 'other:thing', params: { anything: 1e9 } }] }).success).toBe(true);
  });

  it('ranks scale the named params of every effect; rank comes from the hero tree, at most maxRank', () => {
    const def = SkillDefSchema.parse({
      ...zap(),
      effects: [
        { effect: 'core:damage_area', params: { range: 4, damage: 1, type: 'core:fire' } },
        { effect: 'core:shield', params: { amount: 0.2, seconds: 3 } },
      ],
      ranks: { perRank: { damage: 0.5, seconds: 1 } },
    });
    expect(scaleEffects(def, 1)).toBe(def.effects);
    expect(scaleEffects(def, 3)).toEqual([
      { effect: 'core:damage_area', params: { range: 4, damage: 2, type: 'core:fire' } },
      { effect: 'core:shield', params: { amount: 0.2, seconds: 5 } },
    ]);
    // The rank: a skill the class starts with is 1 + its tree node's rank; a learnt one its node's rank.
    const tree = classTree(bootCore(1).world.registries, WARDEN);
    const hero = newHero();
    expect(skillRank(hero, tree, 'core:gate_sweep' as Id)).toBe(1);
    expect(skillRank(hero, tree, 'core:iron_lance' as Id)).toBe(0);
    hero.tree['core:warden_sweep' as Id] = 3;
    hero.tree['core:warden_lance' as Id] = 2;
    expect(skillRank(hero, tree, 'core:gate_sweep' as Id)).toBe(4);
    expect(skillRank(hero, tree, 'core:iron_lance' as Id)).toBe(2);
    hero.tree['core:warden_sweep' as Id] = 1e9;
    expect(skillRank(hero, tree, 'core:gate_sweep' as Id)).toBe(SKILL_LIMITS.maxRank);
  });
});

describe('rank scaling reaches nested params, and a key that names nothing is a data problem', () => {
  it('a perRank key also scales the numeric params of the effects a damage effect casts on hit', () => {
    const def = SkillDefSchema.parse({
      ...zap(),
      effects: [{ effect: 'core:damage_area', params: { range: 3, damage: 1, cast: [{ effect: 'core:stun', params: { seconds: 1.5 } }] } }],
      ranks: { perRank: { seconds: 0.2 } },
    });
    expect(scaleEffects(def, 4)).toEqual([
      { effect: 'core:damage_area', params: { range: 3, damage: 1, cast: [{ effect: 'core:stun', params: { seconds: 1.5 + 0.2 * 3 } }] } },
    ]);
    // The data is left as it was.
    expect(def.effects[0]!.params).toEqual({ range: 3, damage: 1, cast: [{ effect: 'core:stun', params: { seconds: 1.5 } }] });
  });

  it('a perRank key that matches no numeric param of any effect (nested ones too) is refused when the data loads', () => {
    const base = { ...zap(), effects: [{ effect: 'core:damage_area', params: { range: 3, damage: 1, type: 'core:fire', cast: [{ effect: 'core:stun', params: { seconds: 1 } }] } }] };
    expect(SkillDefSchema.safeParse({ ...base, ranks: { perRank: { damage: 0.1, seconds: 0.1 } } }).success).toBe(true);
    for (const key of ['dmg', 'type', 'cast']) {
      const r = SkillDefSchema.safeParse({ ...base, ranks: { perRank: { [key]: 0.1 } } });
      expect(r.success, key).toBe(false);
      if (!r.success) expect(r.error.issues.map((i) => i.path.join('.'))).toContain(`ranks.perRank.${key}`);
    }
  });

  it("every core skill with ranks is stronger at rank 5 than at rank 1, and none names a param that is not there", () => {
    const b = bootCore(1, [], 'core:title' as Id);
    let n = 0;
    for (const id of b.world.registries.ids('skills')) {
      const def = b.world.registries.get<SkillDef>('skills', id)!;
      if (def.ranks === undefined) continue;
      n++;
      expect(scaleEffects(def, 5), id).not.toEqual(def.effects);
    }
    expect(n).toBeGreaterThanOrEqual(12);
  });
});

describe('casting: keys, mana, cooldowns', () => {
  it('a key starts the wind-up; the effect lands when it runs out; then mana is spent and the cooldown runs', () => {
    const f = fight(arena([grunt()], one(0.3)));
    f.engage();
    const k = f.skills();
    k.mana = 30;
    f.tap('skill1');
    expect(k.casting).toBe(0);
    expect(f.hitsOf('core:fire')).toHaveLength(0);
    const windup = secs(0.25);
    f.step(windup - 2);
    expect(f.hitsOf('core:fire')).toHaveLength(0);
    f.step();
    expect(f.hitsOf('core:fire')).toHaveLength(1);
    expect(f.ofType('core:skill_cast')).toEqual([{ slot: 0, skill: 'arena:zap' }]);
    expect(k.casting).toBe(-1);
    expect(k.mana).toBeLessThan(30 - 10 + 1);
    expect(k.slots[0]!.cooldown).toBe(secs(2));
    // On cooldown: refused (the HUD blinks), nothing spent.
    const mana = k.mana;
    f.tap('skill1');
    expect(k.casting).toBe(-1);
    expect(k.slots[0]!.refusal).toBe('cooldown');
    expect(k.slots[0]!.refusedAt).toBe(f.sim.tickCount - 1);
    expect(k.mana).toBeGreaterThanOrEqual(mana);
    f.step(secs(2));
    f.tap('skill1');
    expect(k.casting).toBe(0);
  });

  it('mana exactly equal to the cost is enough; one short is refused; mana regenerates by mana_regen', () => {
    const f = fight(arena([grunt()], one(0.3)));
    f.engage();
    const k = f.skills();
    const regen = f.world.stats(f.hero()).get(STATS.manaRegen) / TICK_HZ;
    k.mana = 10 - regen; // the tick's regeneration comes first
    f.tap('skill1');
    expect(k.casting).toBe(0);
    f.until(() => k.casting === -1);
    expect(k.mana).toBeLessThan(regen * secs(0.25) + 1e-9);
    const f2 = fight(arena([grunt()], one(0.3)));
    f2.engage();
    const k2 = f2.skills();
    k2.mana = 9 - regen;
    f2.tap('skill1');
    expect(k2.casting).toBe(-1);
    expect(k2.slots[0]!.refusal).toBe('mana');
    const before = k2.mana;
    f2.step(TICK_HZ);
    expect(k2.mana).toBeCloseTo(before + regen * TICK_HZ, 6);
    k2.mana = 1e9;
    f2.step();
    expect(k2.mana).toBe(f2.world.stats(f2.hero()).get(STATS.mana));
  });

  it("a key pressed during another skill's wind-up is ignored, not queued; two keys on one tick cast the first slot only", () => {
    const f = fight(arena([grunt()], one(0.3), [zap(), zap({ id: 'zop', name: 'Zop', effects: [{ effect: 'core:damage_area', params: { range: 4, damage: 1, type: 'core:cold' } }] })]), {
      hero: { skillSlots: ['arena:zap' as Id, 'arena:zop' as Id, null] },
    });
    f.engage();
    const k = f.skills();
    k.mana = 100;
    f.tap('skill1');
    f.tap('skill2');
    expect(k.slots[1]!.refusal).toBe('busy');
    f.step(secs(1));
    expect(f.hitsOf('core:fire')).toHaveLength(1);
    expect(f.hitsOf('core:cold')).toHaveLength(0);
    expect(k.casting).toBe(-1);
    // Both keys on one tick: slot 2 is refused as busy.
    k.slots[0]!.cooldown = 0;
    f.press('skill2');
    f.press('skill1');
    f.step();
    expect(k.casting).toBe(0);
    expect(k.slots[1]!.refusal).toBe('busy');
    f.step(secs(1));
    expect(f.hitsOf('core:fire')).toHaveLength(2);
    expect(f.hitsOf('core:cold')).toHaveLength(0);
  });

  it("a cast stops the hero's own attack in its wind-up and none starts until the skill lands", () => {
    const f = fight(arena([grunt()], one(0.3)));
    f.engage();
    f.until(() => f.heroFighter().windup >= 0);
    f.skills().mana = 100;
    f.tap('skill1');
    expect(f.heroFighter().windup).toBe(-1);
    for (let i = 0; i < secs(0.25) - 1; i++) {
      expect(f.heroFighter().windup).toBe(-1);
      f.step();
    }
    expect(f.hitsOf('core:fire')).toHaveLength(1);
  });

  it('a key does nothing while paused or at a fork, and is not kept for later', () => {
    const f = fight(arena([grunt({ life: 1 })], one(0.3)));
    f.skills().mana = 100;
    f.press('pause');
    f.frame();
    expect(f.stack.top()).toBe('core:pause');
    f.press('skill1');
    f.frame(); // the app ends the tick channel of a frame that runs no tick
    f.press('back');
    f.frame();
    expect(f.stack.top()).toBe('core:delve');
    f.step();
    expect(f.skills().casting).toBe(-1);
    // At the stairs the delve is held; even a tick run there casts nothing.
    f.until(() => f.state()!.phase === 'stairs', 60 * 120);
    f.press('skill1');
    f.step();
    expect(f.skills().casting).toBe(-1);
    expect(f.ofType('core:skill_cast')).toHaveLength(0);
  });

  it("a skill or potion key pressed while the hero's death plays does nothing", () => {
    const f = fight(arena([grunt({ attack: { damage: 1e6, type: 'core:physical', interval: 1, range: 1, windup: 0.3 } })], one(0.3)), { immortal: false });
    f.until(() => f.state()?.phase === 'dying', 60 * 30);
    const k = f.skills();
    k.mana = 100;
    const potions = k.potions;
    const before = f.ofType('core:skill_cast').length;
    f.heroFighter().life = 1;
    f.press('skill1');
    f.press('potion');
    f.step();
    expect(k.casting).toBe(-1);
    expect(k.mana).toBe(100);
    expect(k.potions).toBe(potions);
    expect(f.ofType('core:skill_cast')).toHaveLength(before);
    expect(f.ofType('core:potion')).toHaveLength(0);
    f.until(() => f.state() === undefined, 60 * 5);
    expect(f.ofType('core:delve_end')).toEqual([expect.objectContaining({ reason: 'died' })]);
  });

  it('an empty slot, or one whose skill is not loaded, does nothing; the choice is kept in the save', () => {
    const f = fight(arena([grunt()], one(0.3)), { hero: { skillSlots: ['gone:skill' as Id, null, 'arena:zap' as Id] } });
    f.engage();
    f.skills().mana = 100;
    f.tap('skill1');
    f.tap('skill2');
    expect(f.skills().casting).toBe(-1);
    expect(f.skills().slots[0]!.refusal).toBe('empty');
    f.tap('skill3');
    expect(f.skills().casting).toBe(2);
    expect(f.saved().skillSlots).toEqual(['gone:skill', null, 'arena:zap']);
  });

  it('the same presses on the same ticks give the same fight, drawn every tick or never', () => {
    const run = (draw: boolean): string => {
      const f = fight(arena([grunt({ life: 400 })], one(0.3, 3), [zap({ cooldown: 0.5 })]), { immortal: false });
      for (let t = 0; t < 60 * 12 && f.state() !== undefined; t++) {
        if (t % 40 === 0) {
          f.skills().mana = 50;
          f.press('skill1');
        }
        if (t % 90 === 0) f.press('potion');
        f.step();
        if (draw) f.screen();
      }
      return JSON.stringify(f.events);
    };
    expect(run(true)).toBe(run(false));
  });
});

describe("core's skill effects", () => {
  const cast = (effects: Data[], o: { enemies?: Data[]; packs?: Pack[]; cls?: Id; skill?: Data } = {}): Fight => {
    const f = fight(arena(o.enemies ?? [grunt()], o.packs ?? one(0.3, 2), [zap({ effects, ...o.skill })]), { cls: o.cls });
    f.engage();
    f.skills().mana = 1000;
    f.tap('skill1');
    f.step(secs(0.25));
    return f;
  };

  it('core:damage_area strikes every foe within range of the caster, and no other', () => {
    const near = cast([{ effect: 'core:damage_area', params: { range: 3, damage: 1, type: 'core:fire' } }]);
    expect(near.hitsOf('core:fire').map((h) => h.dst)).toEqual([near.enemies()[0]]);
    const wide = cast([{ effect: 'core:damage_area', params: { range: 12, damage: 1, type: 'core:fire' } }]);
    expect(wide.hitsOf('core:fire').map((h) => h.dst)).toEqual(wide.enemies());
  });

  it('core:damage_area leaves out a foe already at no life this tick', () => {
    const f = fight(arena([grunt()], one(0.3, 2), [zap({ effects: [{ effect: 'core:damage_area', params: { range: 12, damage: 1, type: 'core:fire' } }] })]));
    f.engage();
    f.skills().mana = 1000;
    f.tap('skill1');
    const [near, far] = f.enemies();
    f.fighter(near!).life = 0;
    f.step(secs(0.25));
    expect(f.hitsOf('core:fire').map((h) => h.dst)).toEqual([far]);
  });

  it("core:damage_target strikes the nearest foe within range; its damage is a multiple of the caster's blow", () => {
    const f = cast([{ effect: 'core:damage_target', params: { range: 12, damage: 3, type: 'core:fire' } }], { enemies: [grunt({ resist: { 'core:resist_fire': 0 } })] });
    const hits = f.hitsOf('core:fire');
    expect(hits.map((h) => h.dst)).toEqual([f.enemies()[0]]);
    const blow = f.world.stats(f.hero()).get('core:damage_physical' as Id) * 3;
    expect(hits[0]!.amount === Math.round(blow) || hits[0]!.amount > blow).toBe(true);
  });

  it('core:projectile looses count projectiles that fly to the foes and hit', () => {
    const f = cast([{ effect: 'core:projectile', params: { sprite: 'core:bolt', palette: 'ember', speed: 40, damage: 1, type: 'core:fire', count: 3 } }]);
    const ctx = delveContext(f.core);
    expect(ctx.arena.projectiles.filter((p) => p.active && p.team === 0 && p.hit.parts[0]?.type === 'core:fire').length).toBeGreaterThan(0);
    f.step(secs(1));
    expect(f.hitsOf('core:fire')).toHaveLength(3);
  });

  it('core:shield absorbs damage before life, breaks when used up, and ends after its seconds', () => {
    const f = cast([{ effect: 'core:shield', params: { amount: 0.5, seconds: 2 } }], { enemies: [grunt({ attack: { damage: 1e6, type: 'core:physical', interval: 1, range: 1, windup: 0.3 } })] });
    const h = f.heroFighter();
    // amount is a share of max life (1e9 here).
    expect(h.shield).toBe(0.5e9);
    f.until(() => f.ofType('core:hit').some((p) => (p as { dst: number }).dst === f.hero()));
    expect(h.life).toBe(h.maxLife);
    expect(h.shield).toBeLessThan(0.5e9);
    f.step(secs(2));
    expect(h.shield).toBe(0);
    expect(h.shieldTicks).toBe(0);
  });

  it('core:heal heals a share of max life, never past the maximum', () => {
    const f = fight(arena([grunt()], one(0.3), [zap({ effects: [{ effect: 'core:heal', params: { share: 0.3 } }] })]), { immortal: false });
    const h = f.heroFighter();
    h.life = h.maxLife * 0.5;
    f.skills().mana = 100;
    f.tap('skill1');
    f.step(secs(0.25));
    expect(h.life).toBeCloseTo(h.maxLife * 0.8, 6);
    f.skills().slots[0]!.cooldown = 0;
    f.skills().mana = 100;
    f.tap('skill1');
    f.step(secs(0.25));
    expect(h.life).toBe(h.maxLife);
  });

  it('core:buff changes a stat for its seconds, then the stat is back', () => {
    const f = cast([{ effect: 'core:buff', params: { stat: 'core:armour', op: 'flat', value: 50, seconds: 2 } }]);
    const stats = f.world.stats(f.hero());
    const base = 20; // the warden's
    expect(stats.get(STATS.armour)).toBe(base + 50);
    f.step(secs(2));
    expect(stats.get(STATS.armour)).toBe(base);
  });

  it('core:summon calls allies that fight the foes from behind the hero and leave after their seconds; never more than the pool holds', () => {
    const f = cast([{ effect: 'core:summon', params: { enemy: 'core:skeleton_archer', count: 2, seconds: 3 } }]);
    expect(f.allies()).toHaveLength(2);
    for (const a of f.allies()) expect(f.pos(a).x).toBeLessThan(f.pos(f.hero()).x);
    f.until(() => (f.ofType('core:hit') as { src: number }[]).some((p) => f.allies().includes(p.src)), secs(3));
    f.step(secs(3));
    expect(f.allies()).toHaveLength(0);
  });

  it('core:stun (on a blow) stops a foe: no step, no attack, its wind-up cancelled, for its seconds', () => {
    const f = cast([{ effect: 'core:damage_area', params: { range: 3, damage: 0.1, type: 'core:fire', cast: [{ effect: 'core:stun', params: { seconds: 2 } }] } }]);
    const e = f.enemies()[0]!;
    const g = f.fighter(e);
    expect(g.stunTicks).toBeGreaterThan(secs(2) - secs(0.25) - 2);
    expect(g.windup).toBe(-1);
    const x = f.pos(e).x;
    const hits = f.ofType('core:hit').filter((p) => (p as { src: number }).src === e).length;
    f.step(g.stunTicks - 1);
    expect(f.pos(e).x).toBe(x);
    expect(f.ofType('core:hit').filter((p) => (p as { src: number }).src === e)).toHaveLength(hits);
    f.step(secs(2));
    expect(f.ofType('core:hit').filter((p) => (p as { src: number }).src === e).length).toBeGreaterThan(hits);
  });
});

describe('the potion', () => {
  it("heals the hero's potion share of max life, has the hero's charges per delve, and is refused when out", () => {
    const f = fight(arena([grunt()], one(0.3)), { immortal: false, hero: { potion: { heal: 0.4, charges: 2 } } });
    const h = f.heroFighter();
    expect(f.skills().potions).toBe(2);
    h.life = h.maxLife * 0.1;
    f.tap('potion');
    expect(h.life).toBeCloseTo(h.maxLife * 0.5, 6);
    expect(f.skills().potions).toBe(1);
    // Too soon after the last one.
    h.life = h.maxLife * 0.1;
    f.tap('potion');
    expect(f.skills().potions).toBe(1);
    expect(f.skills().potionRefusal).toBe('cooldown');
    f.step(secs(cfg(f).potionCooldown));
    f.tap('potion');
    expect(f.skills().potions).toBe(0);
    f.step(secs(cfg(f).potionCooldown));
    const life = h.life;
    f.tap('potion');
    expect(h.life).toBe(life);
    expect(f.skills().potionRefusal).toBe('empty');
    expect(f.ofType('core:potion')).toHaveLength(2);
    // Charges are per delve: the save still has two.
    expect(f.saved().potion.charges).toBe(2);
  });

  it('at full life it is refused and keeps its charge', () => {
    const f = fight(arena([grunt()], one(0.3)), { immortal: false });
    f.tap('potion');
    expect(f.skills().potions).toBe(newHero().potion.charges);
    expect(f.skills().potionRefusal).toBe('full');
  });
});

describe('what lands on the same tick', () => {
  it('a potion drunk on the tick of a lethal blow is drunk first: a blow it outlives does not kill', () => {
    const f = fight(arena([grunt({ attack: { damage: 40, type: 'core:physical', interval: 1, range: 1, windup: 0.3 } })], one(0.3)), {
      immortal: false,
      hero: { potion: { heal: 0.5, charges: 2 } },
    });
    const h = f.heroFighter();
    const e = f.enemies()[0];
    f.until(() => e !== undefined && f.fighter(e).windup === 1);
    h.maxLife = 100;
    h.life = 30;
    f.world.stats(f.hero()).setBase(STATS.armour, 0);
    f.world.stats(f.hero()).setBase(STATS.block, 0);
    f.tap('potion');
    expect(f.ofType('core:hit').some((p) => (p as { dst: number }).dst === f.hero())).toBe(true);
    expect(h.life).toBeGreaterThan(0);
    expect(f.ofType('core:hero_died')).toHaveLength(0);
  });

  it('a skill that kills the last enemy on the tick the hero dies: both die, the delve is lost once, the room is not cleared', () => {
    const f = fight(arena([grunt({ attack: { damage: 1e6, type: 'core:physical', interval: 1, range: 1, windup: 0.3 } })], one(0.3)), { immortal: false });
    const e = f.enemies()[0]!;
    // Pressed now, the skill lands on the tick the enemy's blow does.
    f.until(() => f.fighter(e).windup === secs(0.25));
    f.heroFighter().cooldown = 1e9; // only the skill kills
    f.fighter(e).life = 5;
    f.skills().mana = 100;
    f.tap('skill1');
    f.until(() => f.ofType('core:hero_died').length > 0, 60);
    expect(f.ofType('core:killed')).toHaveLength(1);
    expect(f.events.find(([t]) => t === 'core:killed')![2]).toBe(f.events.find(([t]) => t === 'core:hero_died')![2]);
    expect(f.ofType('core:room_cleared')).toHaveLength(0);
    f.until(() => f.state() === undefined, 60 * 5);
    expect(f.ofType('core:delve_end')).toEqual([expect.objectContaining({ reason: 'died' })]);
  });

  it('a skill cast on the tick the room ends lands on nobody, and its mana and cooldown are spent', () => {
    const f = fight(arena([grunt({ life: 1 })], one(0.3)));
    f.engage();
    f.skills().mana = 100;
    f.fighter(f.enemies()[0]!).life = 0;
    f.tap('skill1');
    expect(f.ofType('core:killed')).toHaveLength(1);
    expect(f.ofType('core:room_cleared')).toHaveLength(1);
    expect(f.skills().casting).toBe(0);
    f.step(secs(0.25));
    expect(f.hitsOf('core:fire')).toHaveLength(0);
    expect(f.ofType('core:skill_cast')).toHaveLength(1);
    expect(f.skills().slots[0]!.cooldown).toBeGreaterThan(0);
  });
});

describe("other mods' effects", () => {
  it('an unknown effect warns once and is skipped; the rest of the skill lands', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fight(arena([grunt()], one(0.3), [zap({ cooldown: 0, effects: [{ effect: 'nobody:nothing' }, { effect: 'core:damage_area', params: { range: 4, damage: 1, type: 'core:fire' } }] })]));
    f.engage();
    for (let i = 0; i < 3; i++) {
      f.skills().mana = 100;
      f.tap('skill1');
      f.step(secs(0.25));
    }
    expect(f.hitsOf('core:fire')).toHaveLength(3);
    expect(warn.mock.calls.filter((c) => String(c.join(' ')).includes('nobody:nothing'))).toHaveLength(1);
  });

  it("a mod's effect that throws: its mod is reported failed once, the cast fails, but what already landed stays, so the cooldown is spent (the mana is not)", () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bad: LoadedMod = {
      manifest: { id: 'bad', name: 'Bad', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
      data: {},
      builtIn: false,
      entry: (api: ModApi) => {
        api.effects.register('boom', () => {
          throw new Error('kaboom');
        });
      },
    };
    const f = fight(arena([grunt()], one(0.3), [zap({ effects: [{ effect: 'core:damage_area', params: { range: 4, damage: 1, type: 'core:fire' } }, { effect: 'bad:boom' }] })]), { extra: [bad] });
    f.engage();
    const k = f.skills();
    k.mana = 20;
    f.tap('skill1');
    f.step(secs(0.25));
    expect(k.casting).toBe(-1);
    expect(f.hitsOf('core:fire')).toHaveLength(1);
    expect(k.slots[0]!.cooldown).toBeGreaterThan(0);
    expect(k.mana).toBeGreaterThanOrEqual(20);
    expect(f.ofType('core:skill_cast')).toHaveLength(0);
    // Pressed again at once: refused on the cooldown, not a second free partial cast.
    f.tap('skill1');
    expect(k.casting).toBe(-1);
    expect(k.slots[0]!.refusal).toBe('cooldown');
    expect(f.hitsOf('core:fire')).toHaveLength(1);
    expect(f.ofType(MOD_FAILED_EVENT)).toEqual([expect.objectContaining({ mod: 'bad' })]);
    expect(f.state()).toBeDefined();
  });
});

const SLOT_LABEL = 23;
/** The ten cells right of slot `label` on the screen (its cooldown bar, or "no mana"). */
const barOf = (text: string, label: string): string => {
  const line = text.split('\n').find((l) => l.includes(label))!;
  const col = line.indexOf(label) + SLOT_LABEL + 1;
  return line.slice(col, col + 10);
};

describe('status pictures and numbers', () => {
  const tintOf = (f: Fight, e: number): number | undefined => {
    const sprite = delveContext(f.core).units.get(e)!.sprite!;
    const def = f.world.registries.get<SpriteEffectDef>('sprite_effects', 'core:tint' as Id)!;
    for (let i = 0; i < sprite.effectCount; i++) if (sprite.effects[i]!.def === def) return sprite.effects[i]!.param;
    return undefined;
  };
  const addTint = (f: Fight, e: number, colour: number): void => {
    const sprite = delveContext(f.core).units.get(e)!.sprite!;
    addEffect(sprite, f.world.registries.get<SpriteEffectDef>('sprite_effects', 'core:tint' as Id)!, colour);
  };

  it("an enemy's tint that is not the daze stays while it is not stunned; the daze's own goes when the stun ends", () => {
    const f = fight(arena([grunt()], one(0.3, 2), [zap({ effects: [{ effect: 'core:damage_area', params: { range: 2, damage: 0.1, type: 'core:fire', cast: [{ effect: 'core:stun', params: { seconds: 0.5 } }] } }] })]));
    f.engage();
    const [near, far] = f.enemies();
    addTint(f, far!, 0x336699);
    f.skills().mana = 1000;
    f.tap('skill1');
    f.step(secs(0.25));
    expect(f.fighter(near!).stunTicks).toBeGreaterThan(0);
    expect(tintOf(f, near!)).toBeDefined();
    f.step(secs(0.5));
    expect(f.fighter(near!).stunTicks).toBe(0);
    expect(tintOf(f, near!)).toBeUndefined();
    expect(tintOf(f, far!)).toBe(0x336699);
  });

  it("the hero's shield tint goes with the shield, but a tint put there by something else is left", () => {
    const ward = fight(arena([grunt()], one(0.3), [zap({ effects: [{ effect: 'core:shield', params: { amount: 0.3, seconds: 0.5 } }] })]));
    ward.engage();
    ward.skills().mana = 100;
    ward.tap('skill1');
    ward.step(secs(0.25));
    expect(tintOf(ward, ward.hero())).toBeDefined();
    addTint(ward, ward.hero(), 0x123456);
    ward.step(secs(0.6));
    expect(ward.heroFighter().shield).toBe(0);
    expect(tintOf(ward, ward.hero())).toBe(0x123456);
  });

  it('poison that a shield absorbs shows the life it took and the ward number, like a blow', () => {
    const f = fight(arena([grunt()], one(0.3)), { immortal: false });
    const h = f.heroFighter();
    h.maxLife = h.life = 1000;
    h.shield = 4;
    h.shieldTicks = 600;
    h.poisonDps = 20;
    h.poisonTicks = 31;
    const spy = vi.spyOn(delveContext(f.core).scene.particles, 'text');
    f.step(2);
    const texts = spy.mock.calls.map((c) => c[0]);
    // A pulse of 10 (before resistance): 4 held by the ward, the rest through.
    expect(h.shield).toBe(0);
    const lost = 1000 - h.life;
    expect(lost).toBeGreaterThan(0);
    expect(lost).toBeLessThan(10);
    expect(texts).toContain('4');
    expect(texts).toContain(String(lost));
    expect(texts).not.toContain('10');
  });
});

describe('a heal-only skill', () => {
  const mend = (o: Data = {}): Data => zap({ id: 'mend', name: 'Mend', cooldown: 5, effects: [{ effect: 'core:heal', params: { share: 0.3 } }], ...o });

  it('is refused at full life, costing no mana and no cooldown; at less than full it casts', () => {
    const f = fight(arena([grunt()], one(0.3), [mend()]), { immortal: false, hero: { skillSlots: ['arena:mend' as Id, null, null] } });
    const k = f.skills();
    k.mana = 25;
    f.tap('skill1');
    expect(k.casting).toBe(-1);
    expect(k.slots[0]!.refusal).toBe('full');
    expect(k.slots[0]!.cooldown).toBe(0);
    f.step(secs(0.5));
    expect(k.mana).toBeGreaterThanOrEqual(25);
    expect(f.ofType('core:skill_cast')).toHaveLength(0);
    const h = f.heroFighter();
    h.life = h.maxLife * 0.5;
    f.tap('skill1');
    expect(k.casting).toBe(0);
    f.step(secs(0.25));
    expect(f.ofType('core:skill_cast')).toHaveLength(1);
  });

  it('a skill with anything besides the heal casts at full life; the HUD says why a refused one did nothing', () => {
    const f = fight(arena([grunt()], one(0.3), [mend({ effects: [{ effect: 'core:heal', params: { share: 0.3 } }, { effect: 'core:shield', params: { amount: 0.2, seconds: 2 } }] })]), {
      immortal: false,
      hero: { skillSlots: ['arena:mend' as Id, null, null] },
    });
    f.skills().mana = 50;
    f.tap('skill1');
    expect(f.skills().casting).toBe(0);
    const g = fight(arena([grunt()], one(0.3), [mend()]), { immortal: false, hero: { skillSlots: ['arena:mend' as Id, null, null] } });
    g.skills().mana = 50;
    g.tap('skill1');
    expect(barOf(g.screen(), '1 z Mend')).toContain('full life');
  });
});

describe('auto-use', () => {
  const shield = (o: Data = {}): Data => zap({ id: 'ward', name: 'Ward', cooldown: 0.5, effects: [{ effect: 'core:shield', params: { amount: 0.2, seconds: 3 } }], ...o });
  const mend = (o: Data = {}): Data => zap({ id: 'mend', name: 'Mend', effects: [{ effect: 'core:heal', params: { share: 0.2 } }], ...o });

  it('auto flags do nothing until Trained hands is owned; the auto key says so and leaves them', () => {
    const hero = { auto: allAuto(), conveniences: ownsNone(), potion: { heal: 0.4, charges: 2 } };
    const f = fight(arena([grunt()], one(0.3)), { hero });
    const notices: string[] = [];
    f.sim.events.on('host:notice', (p) => notices.push((p as { text: string }).text), 'tests');
    f.engage();
    const h = f.heroFighter();
    for (let i = 0; i < 600; i++) {
      f.skills().mana = 100;
      h.life = h.maxLife * 0.1;
      f.step();
    }
    expect(f.ofType('core:skill_cast')).toEqual([]);
    expect(f.ofType('core:potion')).toEqual([]);
    expect(f.screen()).not.toContain('•');
    f.tap('auto');
    expect(notices).toEqual(['The Mentor teaches hands to act on their own']);
    expect(f.ofType('core:auto_toggled')).toEqual([]);
    expect(delveContext(f.core).heroSave!.auto).toEqual(allAuto());
  });

  it('with Trained hands owned, the same flags cast', () => {
    const f = fight(arena([grunt()], one(0.3)), { hero: { auto: allAuto(), conveniences: { ...ownsNone(), autoUse: true } } });
    f.engage();
    f.until(() => f.ofType('core:skill_cast').length > 0, 600);
  });

  it('with no key pressed, an attack skill starts on the first tick an enemy is within its reach, and not before', () => {
    const f = fight(arena([grunt()], one(0.6)), { hero: { auto: allAuto() } });
    const k = f.skills();
    const reach = 4;
    let seen = 0;
    for (let i = 0; i < 60 * 60 && k.casting < 0; i++) {
      k.mana = 100;
      f.step();
      if (k.casting < 0) {
        expect(gap(f), `tick ${f.sim.tickCount}`).toBeGreaterThan(reach);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(10);
    expect(k.casting).toBe(0);
    expect(gap(f)).toBeLessThanOrEqual(reach);
    expect(k.slots[0]!.refusedAt).toBe(-Infinity);
  });

  it('a heal-only slot starts only below healBelow', () => {
    const f = fight(arena([grunt()], one(0.3), [mend()]), { hero: { skillSlots: ['arena:mend' as Id, null, null], auto: allAuto() } });
    f.engage();
    const k = f.skills();
    const h = f.heroFighter();
    for (let i = 0; i < 120; i++) {
      k.mana = 100;
      h.life = h.maxLife * (AUTO_USE_DEFAULTS.healBelow + 0.01);
      f.step();
    }
    expect(k.casting).toBe(-1);
    expect(f.ofType('core:skill_cast')).toHaveLength(0);
    h.life = h.maxLife * (AUTO_USE_DEFAULTS.healBelow - 0.01);
    f.step();
    expect(k.casting).toBe(0);
    expect(k.slots[0]!.refusedAt).toBe(-Infinity);
  });

  it('a shield starts once an enemy is within supportReach, never before, and not again while its effect holds', () => {
    const f = fight(arena([grunt()], one(0.6), [shield()]), { hero: { skillSlots: ['arena:ward' as Id, null, null], auto: allAuto() } });
    const k = f.skills();
    const casts: number[] = [];
    for (let i = 0; i < 60 * 30; i++) {
      k.mana = 100;
      const before = k.casting;
      f.step();
      if (before < 0 && k.casting === 0) {
        if (casts.length === 0) expect(gap(f)).toBeLessThanOrEqual(AUTO_USE_DEFAULTS.supportReach);
        casts.push(f.sim.tickCount);
      } else if (casts.length === 0) expect(gap(f), `tick ${f.sim.tickCount}`).toBeGreaterThan(AUTO_USE_DEFAULTS.supportReach);
    }
    expect(casts.length).toBeGreaterThan(2);
    const hold = secs(3);
    // Each later cast starts on the tick its last one's hold runs out: it landed on the last tick of its wind-up.
    for (let i = 1; i < casts.length; i++) expect(casts[i]! - casts[i - 1]!).toBe(secs(0.25) - 1 + hold);
  });

  it('the potion is drunk once below potionBelow, and not again within its cooldown', () => {
    const f = fight(arena([grunt()], one(0.3)), { immortal: false, hero: { potion: { heal: 0.1, charges: 3 }, auto: allAuto() } });
    const h = f.heroFighter();
    h.maxLife = 1e6;
    h.life = h.maxLife * (AUTO_USE_DEFAULTS.potionBelow + 0.01);
    f.step(30);
    expect(f.ofType('core:potion')).toHaveLength(0);
    const drunk: number[] = [];
    f.sim.events.on('core:potion', () => drunk.push(f.sim.tickCount), 'tests');
    for (let i = 0; i < secs(cfg(f).potionCooldown) * 2 + 5; i++) {
      h.life = h.maxLife * (AUTO_USE_DEFAULTS.potionBelow - 0.1);
      f.step();
    }
    expect(drunk).toHaveLength(3);
    expect(drunk[1]! - drunk[0]!).toBe(secs(cfg(f).potionCooldown));
    expect(f.skills().potions).toBe(0);
    expect(f.skills().potionRefusedAt).toBe(-Infinity);
  });

  it('a potion that drinks itself counts for a heal slot on the same tick: no heal past healBelow', () => {
    const f = fight(arena([grunt()], one(0.3), [mend()]), { hero: { skillSlots: ['arena:mend' as Id, null, null], potion: { heal: 0.4, charges: 2 }, auto: allAuto() } });
    f.engage();
    const k = f.skills();
    const h = f.heroFighter();
    k.mana = 100;
    h.life = h.maxLife * 0.3;
    f.step();
    expect(f.ofType('core:potion')).toHaveLength(1);
    expect(k.casting).toBe(-1);
  });

  it('with every flag off nothing starts by itself', () => {
    const f = fight(arena([grunt()], one(0.3), [zap(), mend()]), { immortal: false, hero: { skillSlots: ['arena:zap' as Id, 'arena:mend' as Id, null] } });
    f.engage();
    const h = f.heroFighter();
    h.maxLife = 1e6;
    for (let i = 0; i < 600; i++) {
      f.skills().mana = 100;
      h.life = h.maxLife * 0.1;
      f.step();
    }
    expect(f.ofType('core:skill_cast')).toHaveLength(0);
    expect(f.ofType('core:potion')).toHaveLength(0);
  });

  it('the auto key turns every flag off, then every flag on, and says which', () => {
    const f = fight(arena([grunt()], one(0.6)), { hero: { auto: { skills: [true, false, false], potion: false } } });
    const hero = delveContext(f.core).heroSave!;
    f.tap('auto');
    expect(hero.auto).toEqual(noAuto());
    f.tap('auto');
    expect(hero.auto).toEqual(allAuto());
    expect(f.ofType('core:auto_toggled')).toEqual([{ on: false }, { on: true }]);
  });

  it('a key pressed on the tick auto starts a lower slot: the lower slot casts, the key is refused as busy once, nothing else is refused', () => {
    const zop = zap({ id: 'zop', name: 'Zop', effects: [{ effect: 'core:damage_area', params: { range: 4, damage: 1, type: 'core:cold' } }] });
    const f = fight(arena([grunt()], one(0.3), [zap(), zop]), { hero: { skillSlots: ['arena:zap' as Id, 'arena:zop' as Id, null], auto: allAuto() } });
    const k = f.skills();
    // Short of mana until an enemy is in reach, so auto has not cast yet.
    f.until(() => {
      k.mana = 0;
      return gap(f) <= 4;
    });
    k.mana = 100;
    f.press('skill2');
    f.step();
    const tick = f.sim.tickCount - 1;
    expect(k.casting).toBe(0);
    expect(k.slots[1]!.refusal).toBe('busy');
    expect(k.slots[1]!.refusedAt).toBe(tick);
    expect(k.slots[0]!.refusedAt).toBe(-Infinity);
    expect(k.slots[2]!.refusedAt).toBe(-Infinity);
    expect(k.potionRefusedAt).toBe(-Infinity);
    f.step(secs(0.25) + 2);
    expect(k.slots[1]!.refusedAt).toBe(tick);
    expect(f.ofType('core:skill_cast')[0]).toEqual({ slot: 0, skill: 'arena:zap' });
  });

  it('a slot whose skill is not loaded, or whose only effect is unknown, never starts and never blinks', () => {
    const odd = zap({ id: 'odd', name: 'Odd', effects: [{ effect: 'other:thing', params: {} }] });
    const f = fight(arena([grunt()], one(0.3), [zap(), odd]), { hero: { skillSlots: ['gone:skill' as Id, 'arena:odd' as Id, null], auto: allAuto() } });
    f.engage();
    const k = f.skills();
    for (let i = 0; i < 600; i++) {
      k.mana = 100;
      f.step();
      expect(k.casting).toBe(-1);
    }
    for (const slot of k.slots) expect(slot.refusedAt).toBe(-Infinity);
    expect(f.ofType('core:skill_cast')).toHaveLength(0);
  });

  it('the HUD marks auto slots and the potion after their keys; the hint names the auto key', () => {
    const f = fight(arena([grunt()], one(0.6)), { hero: { auto: { skills: [true, false, false], potion: true } } });
    let text = f.screen();
    expect(text).toContain('1•z Zap');
    expect(text).toContain('Q•Potion ×2');
    expect(text).toContain('T auto');
    f.tap('auto');
    text = f.screen();
    expect(text).toContain('1 z Zap');
    expect(text).toContain('Q Potion ×2');
  });
});

describe('the HUD and the keys', () => {
  it('fits the name of every core skill, in both languages, in its slot', () => {
    const b = bootCore(1, [], 'core:title' as Id);
    for (const locale of ['en', 'ru'] as const) {
      for (const id of b.world.registries.ids('skills')) {
        const def = b.world.registries.get<SkillDef>('skills', id)!;
        const key = `skills.${id.slice(id.indexOf(':') + 1)}.name`;
        const name = locale === 'en' ? def.name : coreMod.lang!.ru![key]!;
        expect(name, `${locale} ${id}`).toBeTruthy();
        expect([...name].length, `${locale} ${id}: ${name}`).toBeLessThanOrEqual(slotNameRoom(def.icon));
      }
    }
  });

  it('cuts a mod skill name that does not fit with a visible ellipsis', () => {
    const f = fight(arena([grunt()], one(0.3), [zap({ name: 'An Extraordinarily Long Skill Name' })]));
    f.engage();
    const text = f.screen();
    const room = slotNameRoom('z');
    expect(text).toContain(`1 z ${'An Extraordinarily Long Skill Name'.slice(0, room - 1)}…`);
    expect(text).not.toContain('An Extraordinarily Long Skill Name');
  });

  it('shows the slotted skills, their cooldown and a short-of-mana state, and the potion charges', () => {
    const f = fight(arena([grunt()], one(0.3)));
    f.engage();
    let text = f.screen();
    expect(text).toContain('1 z Zap');
    expect(barOf(text, '1 z Zap')).not.toContain('░');
    expect(text).toContain('Q Potion ×2');
    f.skills().mana = 0;
    f.step();
    text = f.screen();
    expect(barOf(text, '1 z Zap')).toContain('no mana');
    f.skills().mana = 100;
    f.tap('skill1');
    f.step(secs(0.25));
    text = f.screen();
    expect(barOf(text, '1 z Zap')).toContain('░');
  });

  it('skill and potion keys are listed in Settings → Controls with keys that collide with nothing', async () => {
    const { DEFAULT_BINDINGS } = await import('../../src/engine/input');
    expect(DEFAULT_BINDINGS.skill1).toEqual(['Digit1']);
    expect(DEFAULT_BINDINGS.skill2).toEqual(['Digit2']);
    expect(DEFAULT_BINDINGS.skill3).toEqual(['Digit3']);
    expect(DEFAULT_BINDINGS.potion).toEqual(['KeyQ']);
    const codes = Object.values(DEFAULT_BINDINGS).flat();
    for (const a of ['skill1', 'skill2', 'skill3', 'potion']) expect(codes.filter((c) => c === DEFAULT_BINDINGS[a]![0])).toHaveLength(1);
    const b = bootCore(1, [], 'core:settings' as Id);
    const text = b.screen();
    expect(text).toContain('Skill 1');
    expect(text).toContain('Potion');
  });
});

describe('a hero from before skills', () => {
  it('starts its first delve with its class defaults slotted, written back to its slot', () => {
    const acc: AccountSave = newAccount();
    createSlot(acc, 0, 'Ada', WARDEN);
    const { skillsSlotted: _, ...v2 } = newHero();
    acc.slots[0]!.hero = { v: 2, data: v2 };
    const b = bootCore(1, [], 'core:title' as Id, {}, {}, acc);
    b.stack.push('core:hub' as Id);
    b.sim.events.emit('core:start_delve', { dungeon: 'core:crypt', depth: 1, seed: 3 });
    const def = b.world.registries.get<ClassDef>('classes', WARDEN)!;
    expect(decode(HeroSaveDef, acc.slots[0]!.hero).skillSlots).toEqual(def.skills);
  });
});
