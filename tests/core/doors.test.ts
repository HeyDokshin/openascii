/** The best door of a fork and the best option of an offer (`game/doors.ts`), and the settings they read. */

import { describe, expect, it } from 'vitest';
import { CoreConfigSchema } from '../../src/mods/core/config';
import features from '../../src/mods/core/data/room_features/core.json';
import { DOOR_DEFAULTS, bestDoor, bestOffer, needsRest, type DoorConfig, type DoorHero } from '../../src/mods/core/game/doors';
import { RoomFeatureDefSchema } from '../../src/mods/core/game/features';

const well: DoorHero = { lifeShare: 1, manaShare: 1 };
const hurt: DoorHero = { lifeShare: 0.5, manaShare: 1 };
const drained: DoorHero = { lifeShare: 1, manaShare: 0.5 };
const kinds = (...k: string[]): { kind: string }[] => k.map((kind) => ({ kind }));
const best = (h: DoorHero, ...k: string[]): number => bestDoor(kinds(...k), h, DOOR_DEFAULTS);

describe('the best door', () => {
  it('takes the first kind of the order', () => {
    expect(best(well, 'fight', 'shrine', 'treasure')).toBe(2);
    expect(best(well, 'elite', 'stairs')).toBe(1);
    expect(best(well, 'fight', 'elite')).toBe(1);
    expect(best(well, 'fight')).toBe(0);
  });

  it('rest is taken only when needed', () => {
    expect(best(well, 'rest', 'fight')).toBe(1);
    expect(needsRest({ lifeShare: 0.51, manaShare: 0.51 }, DOOR_DEFAULTS)).toBe(false);
    expect(best({ lifeShare: 0.51, manaShare: 0.51 }, 'rest', 'fight')).toBe(1);
  });

  it('with half its life or half its mana left, the hero rests whatever else is offered', () => {
    for (const h of [hurt, drained, { lifeShare: 0.2, manaShare: 0.1 }]) {
      expect(needsRest(h, DOOR_DEFAULTS)).toBe(true);
      expect(best(h, 'fight', 'rest')).toBe(1);
      expect(best(h, 'shrine', 'treasure', 'rest')).toBe(2);
      expect(best(h, 'rest', 'stairs')).toBe(0);
      expect(best(h, 'mod:maze', 'rest')).toBe(1);
    }
    // Rest left out of the order is still taken when it is needed.
    expect(bestDoor(kinds('fight', 'rest'), hurt, { ...DOOR_DEFAULTS, doorOrder: ['fight'] })).toBe(1);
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

  it('asked to use one thing: the marked one, else Pass by', () => {
    expect(bestOffer([{}, { auto: true }], true)).toBe(1);
    expect(bestOffer([{}], true)).toBe(1);
    expect(bestOffer([defs.get('core:treasure_chest')!], true)).toBe(0);
    expect(bestOffer([defs.get('core:cursed_chest')!], true)).toBe(1);
  });

  it('choosing between several: the marked one, else the first', () => {
    expect(bestOffer([{}, { auto: true }], false)).toBe(1);
    expect(bestOffer([{}, {}], false)).toBe(0);
    const offered = defs.get('core:blessing_shrine')!.offer!;
    expect(offered[bestOffer(offered.map((id) => defs.get(id)!), false)]).toBe('core:shrine_might');
  });

  it('a blessing the hero holds is not taken again while another is not held', () => {
    const might = { auto: true, left: 0 };
    const ward = { left: 0 };
    const fortune = { left: 0 };
    expect(bestOffer([{ ...might, left: 900 }, ward, fortune], false)).toBe(1);
    expect(bestOffer([{ ...might, left: 900 }, { ...ward, left: 300 }, fortune], false)).toBe(2);
    // Might has run out: it is the best again.
    expect(bestOffer([might, { ...ward, left: 300 }, { ...fortune, left: Infinity }], false)).toBe(0);
  });

  it('holding them all, the one that runs out soonest is renewed; of equals the marked one', () => {
    expect(bestOffer([{ auto: true, left: 900 }, { left: 300 }, { left: Infinity }], false)).toBe(1);
    expect(bestOffer([{ left: 300 }, { auto: true, left: 300 }, { left: Infinity }], false)).toBe(1);
    expect(bestOffer([{ left: Infinity }, { auto: true, left: Infinity }], false)).toBe(1);
    expect(bestOffer([{ left: Infinity }, { left: Infinity }], false)).toBe(0);
  });
});

describe('config', () => {
  it('counts three seconds at a fork and orders the doors, by default', () => {
    const cfg = CoreConfigSchema.parse({});
    expect(cfg.fork.seconds).toBe(3);
    expect({ doorOrder: cfg.doorOrder, rest: cfg.rest }).toEqual(DOOR_DEFAULTS);
    expect(cfg.rest).toEqual({ lifeAtMost: 0.5, manaAtMost: 0.5 });
    expect(() => CoreConfigSchema.parse({ fork: { seconds: -1 } })).toThrow();
  });
});
