/**
 * The hub: the Portal's dungeons and depths (pure, `game/portal.ts`), and the hub's screens — the town scene and its
 * posts, the shop (the Smith and the Alchemist), the Smith's item services in the bag screen, the Stash, the Portal and
 * the summary of a delve — driven by keys, in English and Russian, within 80×30.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { newHero } from '../../src/mods/core/game/hero';
import { DungeonDefSchema } from '../../src/mods/core/game/defs';
import { portalDungeons, startDepths } from '../../src/mods/core/game/portal';
import type { Id } from '../../src/sdk/index';
import { bootCore } from './boot';

afterEach(() => vi.restoreAllMocks());

const CRYPT = 'core:crypt' as Id;
const MINE = 'core:sunken_mine' as Id;

describe('the portal (pure)', () => {
  it('lists the loaded dungeons in registry order; one with an unlock is open once its requirement is reached (the Sunken Mine at Ashen Crypt depth 5)', () => {
    const regs = bootCore(1).world.registries;
    const at = (crypt: number, mine?: number) => portalDungeons(regs, { ...newHero(), unlocked: { [CRYPT]: crypt, ...(mine === undefined ? {} : { [MINE]: mine }) } });
    expect(at(4).map((d) => [d.id, d.open])).toEqual([[CRYPT, true], [MINE, false]]);
    expect(at(4)[1]!.unlock).toEqual({ dungeon: CRYPT, depth: 5 });
    expect(at(5).map((d) => d.open)).toEqual([true, true]);
    // A hero that has been in a dungeon keeps it open whatever its requirement says now.
    expect(at(1, 3).map((d) => d.open)).toEqual([true, true]);
  });

  it('offers every depth from 1 to the deepest reached; a dungeon never entered offers depth 1', () => {
    const h = { ...newHero(), unlocked: { [CRYPT]: 7 } };
    expect(startDepths(h, CRYPT)).toBe(7);
    expect(startDepths(h, MINE)).toBe(1);
  });

  it("a dungeon whose mod is not loaded is not listed; a hero whose deepest depths are there still has the others", () => {
    const regs = bootCore(1).world.registries;
    const h = { ...newHero(), unlocked: { ['gone:catacomb' as Id]: 12 } };
    expect(portalDungeons(regs, h).map((d) => d.id)).toEqual([CRYPT, MINE]);
    expect(portalDungeons(regs, h)[0]!.open).toBe(true);
  });

  it('an unlock is data: a dungeon may name one, as a dungeon and a depth from 1', () => {
    const base = { name: 'X', rooms: '#core:crypt_rooms', backdrop: 'core:crypt_walls' };
    expect(DungeonDefSchema.safeParse({ ...base, unlock: { dungeon: 'core:crypt', depth: 0 } }).success).toBe(false);
    expect(DungeonDefSchema.parse({ ...base, unlock: { dungeon: 'core:crypt', depth: 3 } }).unlock).toEqual({ dungeon: 'core:crypt', depth: 3 });
  });
});
