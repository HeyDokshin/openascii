/**
 * The balance bot (`bot.ts`) itself: it plays real delves to an end, the same way for the same seed, and its hub
 * routine wears, sells, buys and ranks as documented. Small on purpose: the 40-seed balance targets are slow and run
 * on GitHub (`tests/ci/balance.test.ts`); `node scripts/playtest.mjs` prints the full tables.
 */

import { describe, expect, it } from 'vitest';
import { CASUAL_REACTION, CLASSES, CRYPT, POLICIES, campaign, freshRun, gearIlvl, hubVisit, median, playDelve, summarize, type DelveReport } from './bot';
import { newHero, type HeroSave, type ItemInstance } from '../../src/mods/core/game/hero';
import type { Id } from '../../src/sdk/index';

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

  it('median', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNaN();
  });
});
