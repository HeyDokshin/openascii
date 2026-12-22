/**
 * The balance bot (`bot.ts`) itself: it plays real delves to an end, the same way for the same seed, and its hub
 * routine wears, sells, buys and ranks as documented. Small on purpose: the 40-seed balance targets are slow and run
 * on GitHub (`tests/ci/balance.test.ts`); `node scripts/playtest.mjs` prints the full tables.
 */

import { describe, expect, it } from 'vitest';
import { CASUAL_REACTION, CLASSES, CRYPT, DUNGEON_CHAIN, POLICIES, bootHero, campaign, chainCampaign, firstDelve, freshRun, gearIlvl, hubVisit, median, ownedAfter, playDelve, summarize, survival, unattendedRun, type CampaignReport, type DelveReport } from './bot';
import type { BossDef } from '../../src/mods/core/game/bosses';
import { OATH_MARK } from '../../src/mods/core/game/companion';
import type { EnemyDef } from '../../src/mods/core/game/defs';
import { CONVENIENCE_DEFAULTS, ownsAll, ownsNone } from '../../src/mods/core/game/conveniences';
import { DOOR_DEFAULTS, bestDoor } from '../../src/mods/core/game/doors';
import { newHero, type HeroSave, type ItemInstance } from '../../src/mods/core/game/hero';
import type { Id } from '../../src/sdk/index';

/**
 * Thornwood's bosses raise only its light beasts (`docs/balance.md`, "What was tuned in the second pass"): raising
 * its mossbacks (124 life, armour 35) buried a slow-killing hero. A summoned enemy has at most this share of the
 * dungeon's mean life and no armour, and at most `THORN_SUMMON_MAX` rise at a time.
 */
const THORN_SUMMON_LIFE_SHARE = 0.6;
const THORN_SUMMON_MAX = 2;

const item = (base: string, ilvl: number, rarity: ItemInstance['rarity'] = 'common'): ItemInstance => ({ base: base as Id, ilvl, rarity, affixes: [], upgrade: 0 });

describe('the balance bot', () => {
  it.each(CLASSES)('plays a fresh %s through a whole delve to its end: depth 1 cleared, floors timed, every room measured', (cls) => {
    const r = freshRun(cls, 1, 2);
    expect(['died', 'left']).toContain(r.end.reason);
    expect(r.floors[0]?.depth).toBe(1);
    for (const f of r.floors) expect(f.ticks).toBeGreaterThan(0);
    expect(r.rooms.length).toBe(r.roomIdle.length);
    expect(r.rooms.length).toBeGreaterThan(r.floors.length);
    // Pushing on: it ends at the stairs of `stopAfter` (left, at depth 2) or by falling, never by choice before.
    expect(r.end.reason === 'died' || (r.end.reason === 'left' && r.deepest === 2)).toBe(true);
    expect(r.ticks).toBeGreaterThan(0);
  });

  it('plays the same delve the same way for the same seed', () => {
    const a = playDelve({ cls: 'core:warden' as Id, hero: newHero(), seed: 3, policy: { stopAfter: 1 } });
    const b = playDelve({ cls: 'core:warden' as Id, hero: newHero(), seed: 3, policy: { stopAfter: 1 } });
    const strip = (d: DelveReport) => ({ ...d, hero: undefined });
    expect(strip(a)).toEqual(strip(b));
    expect(a.hero).toEqual(b.hero);
  });

  it('auto_doors takes the best door at every fork of a delve; first_door always takes the first', () => {
    const delve = (policy: typeof POLICIES.casual) => playDelve({ cls: 'core:warden' as Id, hero: { ...newHero(), level: 12 }, seed: 2, policy: { ...policy, stopAfter: 2 } });
    const auto = delve(POLICIES.auto_doors);
    expect(auto.forks.length).toBeGreaterThan(0);
    for (const f of auto.forks) {
      expect(f.choice).toBe(bestDoor(f.doors.map((kind) => ({ kind })), f, DOOR_DEFAULTS));
      // The door chosen is the one walked through.
      expect(f.entered).toBe(f.doors[f.choice]);
    }
    expect(auto.forks.some((f) => f.choice !== 0)).toBe(true);
    const first = delve(POLICIES.first_door);
    expect(first.forks.length).toBeGreaterThan(0);
    expect(first.forks.every((f) => f.choice === 0 && f.entered === f.doors[0])).toBe(true);
  });

  it('leaves at the stairs when it says to', () => {
    // An immortal-enough hero: level 12 at depth 1 lives to the stairs on this seed.
    const r = playDelve({ cls: 'core:warden' as Id, hero: { ...newHero(), level: 12 }, seed: 2, policy: { stopAfter: 1 } });
    expect(r.end.reason).toBe('left');
    expect(r.floors.map((f) => f.depth)).toEqual([1]);
    expect(POLICIES.sharp.doors[0]).toBe('treasure');
  });

  it('policies: hands_off presses nothing but choices; casual waits 0.5–1 s before a key; sharp presses at once', () => {
    const off = playDelve({ cls: 'core:warden' as Id, hero: { ...newHero(), level: 12 }, seed: 2, policy: { ...POLICIES.hands_off, stopAfter: 1 } });
    expect(off.presses).toBe(0);
    expect(off.reactions).toEqual([]);
    const casual = playDelve({ cls: 'core:warden' as Id, hero: { ...newHero(), level: 12 }, seed: 2, policy: { ...POLICIES.casual, stopAfter: 1 } });
    expect(casual.presses).toBeGreaterThan(0);
    expect(casual.reactions.length).toBe(casual.presses);
    for (const t of casual.reactions) {
      expect(t).toBeGreaterThanOrEqual(CASUAL_REACTION.min * 60);
      expect(t).toBeLessThanOrEqual(CASUAL_REACTION.max * 60);
    }
    const sharp = playDelve({ cls: 'core:warden' as Id, hero: { ...newHero(), level: 12 }, seed: 2, policy: { ...POLICIES.sharp, stopAfter: 1 } });
    expect(sharp.presses).toBeGreaterThan(0);
    expect(new Set(sharp.reactions)).toEqual(new Set([0]));
  });

  it('auto-use: hands_off turns every auto flag on and presses nothing, yet its skills cast; casual and sharp turn them all off', () => {
    expect(POLICIES.hands_off.auto).toBe(true);
    expect(POLICIES.casual.auto).toBe(false);
    expect(POLICIES.sharp.auto).toBe(false);
    const off = playDelve({ cls: 'core:warden' as Id, hero: { ...newHero(), level: 12 }, seed: 2, policy: { ...POLICIES.hands_off, stopAfter: 1 } });
    expect(off.presses).toBe(0);
    expect(off.casts).toBeGreaterThan(0);
    expect(off.hero.auto.skills.every((f) => f)).toBe(true);
    expect(off.hero.auto.potion).toBe(true);
    const casual = playDelve({ cls: 'core:warden' as Id, hero: { ...newHero(), level: 12 }, seed: 2, policy: { ...POLICIES.casual, stopAfter: 1 } });
    expect(casual.hero.auto.skills.some((f) => f)).toBe(false);
    expect(casual.hero.auto.potion).toBe(false);
    // Every cast of a key-pressing player is one of its presses.
    expect(casual.casts).toBeLessThanOrEqual(casual.presses);
  });

  it('in the hub: buys companion ranks with Oath Marks, the cheapest affordable line first, one rank per line a visit', () => {
    const hero: HeroSave = newHero();
    hero.companion.id = 'core:lantern_archer' as Id;
    hero.materials[OATH_MARK] = 10;
    const r = hubVisit('core:warden' as Id, hero);
    // Vigour and arms both cost 3 (ties: vigour first); the ability's first rank costs 5, more than the 4 left.
    expect(hero.companion).toEqual({ id: 'core:lantern_archer', vigour: 1, arms: 1, ability: 0 });
    expect(hero.materials[OATH_MARK]).toBe(4);
    expect(r.companionRanks).toBe(2);
  });

  it("in the hub: buys the Mentor's conveniences first, 2× before auto-use before 3×, each when the gold is there", () => {
    const { speed2, speed3, autoUse } = CONVENIENCE_DEFAULTS;
    const visit = (gold: number) => {
      const hero: HeroSave = { ...newHero(), gold };
      return { hero, r: hubVisit('core:warden' as Id, hero) };
    };
    const poor = visit(speed2 - 1);
    expect(poor.r.learned).toEqual([]);
    expect(poor.hero.conveniences).toEqual(ownsNone());
    const some = visit(speed2 + autoUse);
    expect(some.r.learned).toEqual(['speed2', 'autoUse']);
    // The conveniences take the gold before the smith's wares and the potion see any of it.
    expect(some.r).toMatchObject({ spent: speed2 + autoUse, bought: 0, potions: 0 });
    expect(some.hero.gold).toBe(0);
    const all = visit(speed2 + autoUse + speed3);
    expect(all.r.learned).toEqual(['speed2', 'autoUse', 'speed3']);
    expect(all.hero.conveniences).toEqual(ownsAll());
    // Nothing is bought twice.
    all.hero.gold = 1000;
    expect(hubVisit('core:warden' as Id, all.hero).learned).toEqual([]);
  });

  it('ownedAfter: the delve whose hub visit bought the first, auto-use and the last of them; none when the run never did', () => {
    const own = (conveniences: HeroSave['conveniences']): HeroSave => ({ ...newHero(), conveniences });
    const run = { heroes: [own(ownsNone()), own({ ...ownsNone(), speed2: true }), own({ ...ownsAll(), speed3: false })], afterBoss: null } as unknown as CampaignReport;
    expect(ownedAfter(run)).toEqual({ first: 2, autoUse: 3, all: null });
    // The hub visit after the boss counts as well.
    expect(ownedAfter({ ...run, afterBoss: own(ownsAll()) }).all).toBe(4);
  });

  it("survival: the share of delves that reached a depth's stairs, and the mean deepest depth", () => {
    const d = (deepest: number, cleared: number): DelveReport => ({ deepest, floors: Array.from({ length: cleared }, (_, i) => ({ depth: i + 1 })) }) as unknown as DelveReport;
    expect(survival([d(5, 5), d(5, 4), d(2, 1), d(4, 3)], 5)).toEqual({ share: 0.25, meanDeepest: 4 });
  });

  it('unattended and first_delve: nothing is pressed but choices, the best door and the best offer (a cursed chest is passed by); the first delve has no auto-use', () => {
    // The first seed whose third floor offers a cursed chest to one who asks for it at every fork.
    const strong = (): HeroSave => ({ ...newHero(), level: 25 });
    const seeking = { ...POLICIES.casual, pushOn: true, stopAfter: 3, doors: ['cursed'] as const };
    const seed = Array.from({ length: 40 }, (_, i) => i + 1).find((s) => playDelve({ cls: 'core:warden' as Id, hero: strong(), depth: 3, seed: s, policy: seeking }).openedCursed)!;
    expect(seed).toBeDefined();
    const shy = playDelve({ cls: 'core:warden' as Id, hero: strong(), depth: 3, seed, policy: { ...seeking, offers: 'best' } });
    expect(shy.rooms).toContain('cursed');
    expect(shy.openedCursed).toBe(false);
    expect([POLICIES.unattended.offers, POLICIES.unattended.forks, POLICIES.unattended.pushOn, POLICIES.unattended.auto]).toEqual(['best', 'best', true, true]);
    const first = firstDelve('core:warden' as Id, 1);
    expect([first.presses, first.casts]).toEqual([0, 0]);
    expect(first.deepest).toBe(1);
  });

  it('unattendedRun: every delve starts at depth 1, in the dungeon the game sends the fallen hero to', () => {
    const near: HeroSave = { ...newHero(), level: 3, unlocked: { [CRYPT]: 4, 'core:sunken_mine': 1 } };
    const run = unattendedRun('core:warden' as Id, 1, 2, false, near);
    expect(run.map((d) => d.dungeon)).toEqual([CRYPT, 'core:sunken_mine']);
    expect(run.every((d) => d.reason === 'died')).toBe(true);
    expect(run[1]!.level).toBeGreaterThanOrEqual(run[0]!.level);
  });

  it('in the hub: a hero who has taken the sworn node is sworn before ranks are bought', () => {
    const hero: HeroSave = newHero();
    hero.tree['core:warden_whetstone' as Id] = 1;
    hero.tree['core:warden_sworn' as Id] = 1;
    hero.materials[OATH_MARK] = 3;
    hubVisit('core:warden' as Id, hero);
    expect(hero.companion.id).toBe('core:lantern_archer');
    expect(hero.companion.vigour).toBe(1);
  });

  it('a chained campaign: one entry per dungeon reached, in chain order, its fields consistent', () => {
    const c = chainCampaign('core:warden' as Id, 1, 2, 5);
    expect(c.cls).toBe('core:warden');
    expect(c.seed).toBe(1);
    expect(c.perDungeon.length).toBeGreaterThan(0);
    c.perDungeon.forEach((d, i) => {
      expect(d.dungeon).toBe(DUNGEON_CHAIN[i]);
      expect(d.delves.length).toBeGreaterThan(0);
      expect(d.delves.length).toBeLessThanOrEqual(2);
      expect(d.delves.every((x) => x.end.dungeon === d.dungeon)).toBe(true);
      expect(d.entryCleared).toBe(d.delves[0]!.floors.some((f) => f.depth === 1));
      if (d.bossDelve === null) {
        expect(d.marksAtFirstBoss).toBe(0);
        // The chain goes on only past a boss that fell.
        expect(i).toBe(c.perDungeon.length - 1);
      } else {
        expect(d.bossDelve).toBe(d.delves.length);
        expect(d.marksAtFirstBoss).toBe(d.delves[d.bossDelve - 1]!.hero.materials[OATH_MARK] ?? 0);
      }
    });
    // The crypt part is the campaign's.
    const solo = campaign('core:warden' as Id, 1, 2, 5);
    expect(c.perDungeon[0]!.delves.map((d) => d.ticks)).toEqual(solo.delves.map((d) => d.ticks));
  });

  it('in the hub: wears the highest item level per slot, sells the rest, ranks the tree round-robin', () => {
    const hero: HeroSave = newHero();
    hero.level = 3;
    hero.equipped.helm = item('core:pot_helm', 2);
    hero.bag[0] = item('core:pot_helm', 5);
    hero.bag[1] = item('core:pot_helm', 1);
    hero.bag[2] = item('core:yew_bow', 9);
    hero.bag[3] = item('core:iron_ring', 3);
    hero.bag[4] = item('core:iron_ring', 4);
    const r = hubVisit('core:warden' as Id, hero);
    expect(hero.equipped.helm?.ilvl).toBe(5);
    // Both rings worn; the bow is not (it would change how a warden fights) and goes to the smith with the rest.
    expect([hero.equipped.ring1?.ilvl, hero.equipped.ring2?.ilvl].sort()).toEqual([3, 4]);
    expect(hero.equipped.weapon).toBeUndefined();
    expect(hero.bag.every((c) => c === null)).toBe(true);
    expect(r.sold).toBe(3);
    expect(r.earned).toBeGreaterThan(0);
    // Level 3: two points, on two different nodes.
    expect(r.ranks).toBe(2);
    expect(Object.values(hero.tree)).toEqual([1, 1]);
    expect(gearIlvl(hero)).toBeCloseTo((5 + 3 + 4) / 3);
  });

  it('a short campaign: delves from the deepest depth unlocked, a hub visit between them, a summary of it all', () => {
    const c = campaign('core:hexwright' as Id, 1, 2, 5);
    expect(c.delves.length).toBeGreaterThan(0);
    expect(c.delves[0]!.startDepth).toBe(1);
    if (c.delves.length > 1) expect(c.delves[1]!.startDepth).toBe(Math.min(5, c.delves[0]!.hero.unlocked[CRYPT] ?? 1));
    expect(c.hubs.length).toBe(c.bossDelve === null ? c.delves.length : c.delves.length - 1);
    // Boss fights are counted by the boss entering, and the level at a kill is the hero's level when it fell.
    for (const d of c.delves) {
      expect(d.bossFights).toBe(d.rooms.includes('boss') ? 1 : 0);
      for (const k of d.bossKills) expect(k.level).toBeLessThanOrEqual(d.hero.level);
    }
    const s = summarize([freshRun('core:hexwright' as Id, 1, 1)], [c], 5);
    expect(s.fresh.n).toBe(1);
    expect(s.campaign.n).toBe(1);
    expect(s.byDepth[0]!.depth).toBe(1);
    expect(s.idleMean).toBeGreaterThan(0);
    expect(s.campaign.marksPerDelve).toBeGreaterThanOrEqual(0);
    expect(s.campaign.firstRankAffordableAtFirstBoss).toBe(c.bossDelve !== null && c.firstRankAtBoss ? 1 : 0);
  });

  it('the hub never sells what it has just bought, and buys only what it can wear', () => {
    const hero: HeroSave = newHero();
    hero.gold = 100_000;
    const r = hubVisit('core:warden' as Id, hero);
    expect(r.bought).toBeGreaterThan(0);
    expect(r.soldBought).toBe(0);
    expect(hero.bag.every((c) => c === null)).toBe(true);
  });

  it('seed sets: a run of seed s plays the same delve whatever set it is part of', () => {
    const a = freshRun('core:warden' as Id, 41, 1);
    const b = freshRun('core:warden' as Id, 41, 1);
    expect(a.ticks).toBe(b.ticks);
  });

  it("Thornwood's bosses summon only light beasts, two at a time", () => {
    const regs = bootHero('core:warden' as Id, newHero()).core.api.world.registries;
    const own = regs.resolve('enemies', '#core:thornwood' as Id).map((id) => regs.get<EnemyDef>('enemies', id)!);
    const meanLife = own.reduce((t, e) => t + e.life, 0) / own.length;
    for (const boss of ['core:thorn_regent', 'core:barrow_mother']) {
      const def = regs.get<BossDef>('bosses', boss as Id)!;
      const summons = def.phases.flatMap((p) => (p.summon === undefined ? [] : [p.summon]));
      expect(summons.length, boss).toBeGreaterThan(0);
      for (const sm of summons) {
        expect(sm.count, boss).toBeLessThanOrEqual(THORN_SUMMON_MAX);
        const raised = regs.resolve('enemies', sm.enemies);
        expect(raised.length, `${boss} ${sm.enemies}`).toBeGreaterThan(0);
        for (const id of raised) {
          const e = regs.get<EnemyDef>('enemies', id)!;
          expect(e.life, `${boss} raises ${id}`).toBeLessThanOrEqual(meanLife * THORN_SUMMON_LIFE_SHARE);
          expect(e.armour ?? 0, `${boss} raises ${id}`).toBe(0);
        }
      }
    }
  });

  it('median', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNaN();
  });
});
