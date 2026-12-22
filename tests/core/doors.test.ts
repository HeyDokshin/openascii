/** The best door of a fork and the best option of an offer (`game/doors.ts`), and the settings they read. */

import { describe, expect, it } from 'vitest';
import { CoreConfigSchema } from '../../src/mods/core/config';
import features from '../../src/mods/core/data/room_features/core.json';
import { DOOR_DEFAULTS, bestDoor, bestOffer, needsRest, type DoorConfig, type DoorHero } from '../../src/mods/core/game/doors';
import { RoomFeatureDefSchema } from '../../src/mods/core/game/features';

const well: DoorHero = { lifeShare: 1, charges: 2 };
const hurt: DoorHero = { lifeShare: 0.59, charges: 2 };
const kinds = (...k: string[]): { kind: string }[] => k.map((kind) => ({ kind }));
const best = (h: DoorHero, ...k: string[]): number => bestDoor(kinds(...k), h, DOOR_DEFAULTS);

describe('the best door', () => {
  it('takes the first kind of the order', () => {
    expect(best(well, 'fight', 'shrine', 'treasure')).toBe(2);
    expect(best(well, 'elite', 'stairs')).toBe(1);
    expect(best(well, 'fight', 'elite')).toBe(1);
    expect(best(well, 'fight')).toBe(0);
  });

  it('rest is best only when needed', () => {
    expect(best(well, 'rest', 'fight')).toBe(1);
    expect(best(hurt, 'rest', 'fight')).toBe(0);
    expect(best({ lifeShare: 1, charges: 0 }, 'fight', 'rest')).toBe(1);
    expect(needsRest({ lifeShare: 0.6, charges: 1 }, DOOR_DEFAULTS)).toBe(false);
    expect(best({ lifeShare: 0.6, charges: 1 }, 'rest', 'fight')).toBe(1);
    // A shrine still precedes it.
    expect(best(hurt, 'rest', 'shrine')).toBe(1);
  });

  it('a hurt hero is not sent to the elites', () => {
    expect(best(hurt, 'elite', 'fight')).toBe(1);
  });

  it("unlisted kinds are last, in the fork's order", () => {
    expect(best(well, 'cursed', 'rest')).toBe(1);
    expect(best(well, 'mod:maze', 'cursed')).toBe(0);
  });

  it("a tie keeps the fork's order", () => {
    expect(best(well, 'fight', 'fight')).toBe(0);
  });

  it('an edited order', () => {
    const cfg = (doorOrder: string[]): DoorConfig => ({ ...DOOR_DEFAULTS, doorOrder });
    expect(bestDoor(kinds('treasure', 'fight'), well, cfg(['fight', 'rest']))).toBe(1);
    expect(bestDoor(kinds('treasure', 'fight'), well, cfg([]))).toBe(0);
    // Rest not needed, with no fight in the order: it follows every listed kind, but precedes an unlisted one.
    expect(bestDoor(kinds('rest', 'shrine'), well, cfg(['rest', 'shrine']))).toBe(1);
    expect(bestDoor(kinds('cursed', 'rest'), well, cfg(['rest', 'shrine']))).toBe(1);
  });
});

describe('the best option of an offer', () => {
  const defs = new Map(features.map((f) => [`core:${f.id}`, RoomFeatureDefSchema.parse(f)]));

  it('is the marked one, else Pass by, else the first', () => {
    expect(bestOffer([{}, { auto: true }], true)).toBe(1);
    expect(bestOffer([{}], true)).toBe(1);
    expect(bestOffer([{}, {}], false)).toBe(0);
  });

  it("core's data: the shrine's first blessing, a chest opened, a cursed chest passed by", () => {
    const offered = defs.get('core:blessing_shrine')!.offer!;
    expect(offered[bestOffer(offered.map((id) => defs.get(id)!), false)]).toBe('core:shrine_might');
    expect(bestOffer([defs.get('core:treasure_chest')!], true)).toBe(0);
    expect(bestOffer([defs.get('core:cursed_chest')!], true)).toBe(1);
  });
});

describe('config', () => {
  it('counts three seconds at a fork and orders the doors, by default', () => {
    const cfg = CoreConfigSchema.parse({});
    expect(cfg.fork.seconds).toBe(3);
    expect({ doorOrder: cfg.doorOrder, rest: cfg.rest }).toEqual(DOOR_DEFAULTS);
    expect(() => CoreConfigSchema.parse({ fork: { seconds: -1 } })).toThrow();
  });
});
