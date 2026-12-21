import { describe, expect, it } from 'vitest';
import { bankCheckpoint, newFound, reachDepth, settleDelve, type Found } from '../../src/mods/core/game/checkpoint';
import { PURSE_MAX, newHero } from '../../src/mods/core/game/hero';
import type { Id } from '../../src/sdk/index';

const CRYPT = 'core:crypt' as Id;
const DUST = 'core:bone_dust' as Id;
const IRON = 'core:iron' as Id;

const found = (gold: number, xp = 0, materials: Record<Id, number> = {}, items = 0): Found => ({ gold, xp, materials: { ...materials }, items });

describe('bankCheckpoint (a stairs room reached)', () => {
  it('adds what was found since the last checkpoint to the hero and records the checkpoint (experience is already the hero\'s)', () => {
    const hero = { ...newHero(), gold: 10, xp: 5 };
    bankCheckpoint(hero, CRYPT, 1, found(30, 40, { [DUST]: 2 }, 1));
    expect(hero.gold).toBe(40);
    expect(hero.xp).toBe(5);
    expect(hero.materials).toEqual({ [DUST]: 2 });
    expect(hero.checkpoint).toEqual({ dungeon: CRYPT, depth: 1, banked: found(30, 40, { [DUST]: 2 }, 1) });
    // The next stairs: only what is new is added.
    bankCheckpoint(hero, CRYPT, 2, found(50, 60, { [DUST]: 3, [IRON]: 1 }, 1));
    expect(hero.gold).toBe(60);
    expect(hero.xp).toBe(5);
    expect(hero.materials).toEqual({ [DUST]: 3, [IRON]: 1 });
    expect(hero.checkpoint).toEqual({ dungeon: CRYPT, depth: 2, banked: found(50, 60, { [DUST]: 3, [IRON]: 1 }, 1) });
  });

  it('keeps its own copy of what was banked (later finds do not change it)', () => {
    const hero = newHero();
    const f = found(5, 0, { [DUST]: 1 });
    bankCheckpoint(hero, CRYPT, 1, f);
    f.gold = 99;
    f.materials[DUST] = 7;
    expect(hero.checkpoint!.banked).toEqual(found(5, 0, { [DUST]: 1 }));
  });

  it('does not unlock anything: a depth unlocks when the hero arrives on it', () => {
    const hero = newHero();
    bankCheckpoint(hero, CRYPT, 1, newFound());
    expect(hero.unlocked).toEqual({});
  });
});

describe('reachDepth (the hero arrives on a depth)', () => {
  it('records the deepest depth reached per dungeon, never lowering it; says whether it changed', () => {
    const hero = newHero();
    expect(reachDepth(hero, CRYPT, 1)).toBe(true);
    expect(hero.unlocked).toEqual({ [CRYPT]: 1 });
    expect(reachDepth(hero, CRYPT, 1)).toBe(false);
    expect(reachDepth(hero, CRYPT, 3)).toBe(true);
    expect(reachDepth(hero, CRYPT, 2)).toBe(false);
    expect(hero.unlocked).toEqual({ [CRYPT]: 3 });
  });
});

describe('settleDelve (the one place a delve ends)', () => {
  it('left by the stairs: everything found is kept, nothing lost, the checkpoint is gone', () => {
    const hero = { ...newHero(), gold: 100 };
    bankCheckpoint(hero, CRYPT, 1, found(20, 10));
    const r = settleDelve(hero, found(20, 10), 'left', 0.5);
    expect(r).toEqual({ kept: found(20, 10), lost: newFound() });
    expect(hero.gold).toBe(120);
    expect(hero.xp).toBe(0);
    expect(hero.checkpoint).toBeNull();
  });

  it('left with finds after the checkpoint (none expected, but nothing is dropped)', () => {
    const hero = newHero();
    const r = settleDelve(hero, found(7, 3, { [DUST]: 1 }), 'left', 0.5);
    expect(r.kept).toEqual(found(7, 3, { [DUST]: 1 }));
    expect(hero.gold).toBe(7);
    expect(hero.materials).toEqual({ [DUST]: 1 });
  });

  it('closed mid-floor (abandoned): what was banked stays, the gold and materials found since the stairs are lost, no penalty; all the experience is kept', () => {
    const hero = { ...newHero(), gold: 100, xp: 7 };
    bankCheckpoint(hero, CRYPT, 1, found(20, 10));
    const r = settleDelve(hero, found(35, 25, { [DUST]: 2 }), 'closed', 0.5);
    expect(r).toEqual({ kept: found(20, 25), lost: found(15, 0, { [DUST]: 2 }) });
    expect(hero.gold).toBe(120);
    expect(hero.xp).toBe(7);
    expect(hero.materials).toEqual({});
    expect(hero.checkpoint).toBeNull();
  });

  it('died: a share of the gold and materials found this delve is lost (rounded down), experience and items are kept', () => {
    const hero = { ...newHero(), gold: 100 };
    bankCheckpoint(hero, CRYPT, 1, found(20, 10, { [DUST]: 3 }));
    expect(hero.gold).toBe(120);
    const r = settleDelve(hero, found(41, 30, { [DUST]: 5 }, 2), 'died', 0.5);
    expect(r.lost).toEqual(found(20, 0, { [DUST]: 2 }));
    expect(r.kept).toEqual(found(21, 30, { [DUST]: 3 }, 2));
    expect(hero.gold).toBe(121);
    expect(hero.xp).toBe(0);
    expect(hero.materials).toEqual({ [DUST]: 3 });
  });

  it('Oath Marks are lost and kept as any material: dying with 7 found keeps 7 − floor(7 × 0.5), leaving by the stairs keeps all', () => {
    const MARK = 'core:oath_mark' as Id;
    const died = newHero();
    const r = settleDelve(died, found(0, 0, { [MARK]: 7 }), 'died', 0.5);
    expect(r.lost.materials).toEqual({ [MARK]: Math.floor(7 * 0.5) });
    expect(died.materials[MARK]).toBe(7 - Math.floor(7 * 0.5));
    const left = newHero();
    settleDelve(left, found(0, 0, { [MARK]: 7 }), 'left', 0.5);
    expect(left.materials[MARK]).toBe(7);
  });

  it('died after banking more than is kept: the hero gives back what was banked, never below zero', () => {
    const hero = newHero();
    bankCheckpoint(hero, CRYPT, 1, found(40, 0, { [DUST]: 4 }));
    hero.gold = 5; // spent elsewhere (cannot happen today, but the hero never goes negative)
    const r = settleDelve(hero, found(40, 0, { [DUST]: 4 }), 'died', 1);
    expect(r.kept).toEqual(found(0, 0));
    expect(hero.gold).toBe(0);
    expect(hero.materials).toEqual({});
  });

  it('reads a bad loss share as no loss below 0 and full loss above 1', () => {
    for (const [share, lost] of [[-1, 0], [NaN, 0], [2, 10]] as const) {
      const hero = newHero();
      expect(settleDelve(hero, found(10), 'died', share).lost.gold, String(share)).toBe(lost);
    }
  });

  it('experience is never banked, kept or lost by how a delve ends: it went into the hero when it was earned (left, died or abandoned alike)', () => {
    for (const reason of ['left', 'died', 'closed'] as const) {
      const hero = { ...newHero(), level: 3, xp: 12 };
      bankCheckpoint(hero, CRYPT, 1, found(0, 40));
      const r = settleDelve(hero, found(0, 90), reason, 1);
      expect([hero.level, hero.xp], reason).toEqual([3, 12]);
      expect(r.kept.xp, reason).toBe(90);
      expect(r.lost.xp, reason).toBe(0);
    }
  });
});

describe('settleDelve and the hub', () => {
  it.each(['left', 'died', 'closed'] as const)('a delve ended %s counts on the hero, and the vendors roll their stock anew (what was bought is forgotten)', (reason) => {
    const hero = { ...newHero(), delves: 4, shop: { ['core:smith' as Id]: [0, 2] } };
    settleDelve(hero, found(10), reason, 0.5);
    expect(hero.delves).toBe(5);
    expect(hero.shop).toEqual({});
  });

  it('gold and materials kept never go past PURSE_MAX', () => {
    const hero = { ...newHero(), gold: PURSE_MAX - 5, materials: { [DUST]: PURSE_MAX } };
    settleDelve(hero, found(50, 0, { [DUST]: 3 }), 'left', 0.5);
    expect(hero.gold).toBe(PURSE_MAX);
    expect(hero.materials[DUST]).toBe(PURSE_MAX);
  });

  it('what the purse could not hold is reported as lost, not as kept (the outcome is what the hero got)', () => {
    const hero = { ...newHero(), gold: PURSE_MAX - 5, materials: { [DUST]: PURSE_MAX } };
    const out = settleDelve(hero, found(50, 0, { [DUST]: 3, [IRON]: 2 }, 1), 'left', 0.5);
    expect(out.kept).toEqual(found(5, 0, { [IRON]: 2 }, 1));
    expect(out.lost).toEqual(found(45, 0, { [DUST]: 3 }, 0));
    expect(hero.gold).toBe(PURSE_MAX);
    expect(hero.materials).toEqual({ [DUST]: PURSE_MAX, [IRON]: 2 });
  });

  it('the same after a death (the share lost first), and for gold banked at a checkpoint into a full purse', () => {
    const hero = { ...newHero(), gold: PURSE_MAX - 10 };
    bankCheckpoint(hero, CRYPT, 1, found(30));
    // Only 10 fitted; that is what the checkpoint holds.
    expect(hero.gold).toBe(PURSE_MAX);
    expect(hero.checkpoint!.banked.gold).toBe(10);
    // Closed there: 10 kept, the rest found since lost; nothing is lost twice.
    const closed = { ...hero, checkpoint: structuredClone(hero.checkpoint) };
    const c = settleDelve(closed, found(30), 'closed', 0.5);
    expect(c.kept.gold).toBe(10);
    expect(c.lost.gold).toBe(20);
    // Dead after finding 40 in all: 20 would be lost by the rule, 20 kept of which none fits.
    const d = settleDelve(hero, found(40), 'died', 0.5);
    expect(d.kept.gold).toBe(10);
    expect(d.lost.gold).toBe(30);
    expect(hero.gold).toBe(PURSE_MAX);
  });
});
