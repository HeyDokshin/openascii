import { describe, expect, it } from 'vitest';
import damageStats from '../../src/mods/core/data/stats/damage.json';
import coreStats from '../../src/mods/core/data/stats/core.json';
import { DEPTH_SCALE_MAX, HIT_LIMITS, depthScale, newHitResult, resolveHit, type DamagePart, type DefenceInput, type HitInput } from '../../src/mods/core/game/damage';
import { DEFENCE_CAPS } from '../../src/mods/core/game/stats';
import type { Id, Rng } from '../../src/sdk/index';

const PHYSICAL = 'core:physical' as Id;
const FIRE = 'core:fire' as Id;
const COLD = 'core:cold' as Id;

/** An Rng giving `rolls` in order (then 0.5), counting how many numbers were drawn. */
function scripted(...rolls: number[]): Rng & { drawn: number } {
  const r = {
    drawn: 0,
    next() {
      r.drawn++;
      return rolls.length > 0 ? rolls.shift()! : 0.5;
    },
  };
  return r as unknown as Rng & { drawn: number };
}

/** No block (first roll high), no crit (second roll high). */
const plain = (): Rng & { drawn: number } => scripted(0.99, 0.99);

const hit = (parts: DamagePart[], critChance = 0, critMult = 1.5): HitInput => ({ parts, critChance, critMult });
const defence = (o: { armour?: number; block?: number; resist?: Partial<Record<Id, number>> } = {}): DefenceInput => ({
  armour: o.armour ?? 0,
  block: o.block ?? 0,
  armourScale: 100,
  resist: (type) => o.resist?.[type] ?? 0,
});

describe('resolveHit', () => {
  it.each([
    ['armour halves physical damage at armour = armourScale', [{ type: PHYSICAL, amount: 100 }], { armour: 100 }, 50],
    ['armour does nothing to fire', [{ type: FIRE, amount: 100 }], { armour: 100 }, 100],
    ['resistance takes its share off its own type', [{ type: FIRE, amount: 100 }], { resist: { [FIRE]: 0.5 } }, 50],
    ['resistance of another type does nothing', [{ type: COLD, amount: 100 }], { resist: { [FIRE]: 0.5 } }, 100],
    ['resistance over 100% is capped: it never heals or makes immune', [{ type: FIRE, amount: 100 }], { resist: { [FIRE]: 1.5 } }, 100 * (1 - DEFENCE_CAPS.resist)],
    ['exactly 100% resistance is capped too', [{ type: FIRE, amount: 100 }], { resist: { [FIRE]: 1 } }, 100 * (1 - DEFENCE_CAPS.resist)],
    ['negative resistance adds damage', [{ type: FIRE, amount: 100 }], { resist: { [FIRE]: -0.5 } }, 150],
    ['negative resistance is floored', [{ type: FIRE, amount: 100 }], { resist: { [FIRE]: -9 } }, 100 * (1 - HIT_LIMITS.resistFloor)],
    ['armour and resistance stack on physical', [{ type: PHYSICAL, amount: 100 }], { armour: 100, resist: { [PHYSICAL]: 0.5 } }, 25],
    ['a hit always does at least 1', [{ type: PHYSICAL, amount: 1 }], { armour: 1e9 }, 1],
    ['a hit with no damage at all still does 1', [], {}, 1],
    ['each part is mitigated by its own type and the parts add up', [{ type: PHYSICAL, amount: 50 }, { type: FIRE, amount: 50 }], { armour: 100, resist: { [FIRE]: 0.5 } }, 50],
    ['bad numbers read as nothing: NaN armour, NaN resistance', [{ type: FIRE, amount: 40 }], { armour: NaN, resist: { [FIRE]: NaN } }, 40],
    ['an endless amount is capped', [{ type: FIRE, amount: Infinity }], {}, HIT_LIMITS.maxDamage],
    ['a NaN amount counts as none', [{ type: FIRE, amount: NaN }], {}, 1],
  ] as const)('%s', (_name, parts, def, amount) => {
    const r = resolveHit(hit([...parts]), defence(def as never), plain());
    expect(r.amount).toBe(Math.round(amount));
    expect(r.blocked).toBe(false);
    expect(r.crit).toBe(false);
  });

  it('a crit multiplies the damage by critMult', () => {
    const r = resolveHit(hit([{ type: PHYSICAL, amount: 40 }], 0.1, 2.5), defence(), scripted(0.99, 0.05));
    expect(r).toMatchObject({ amount: 100, crit: true, blocked: false });
  });

  it('a crit multiplier below 1 counts as 1; a crit chance is read within 0..1', () => {
    expect(resolveHit(hit([{ type: PHYSICAL, amount: 40 }], 1, 0.2), defence(), scripted(0.99, 0.5))).toMatchObject({ amount: 40, crit: true });
    expect(resolveHit(hit([{ type: PHYSICAL, amount: 40 }], NaN, 2), defence(), scripted(0.99, 0))).toMatchObject({ amount: 40, crit: false });
  });

  it('a block stops the whole hit: no damage, no crit', () => {
    const r = resolveHit(hit([{ type: PHYSICAL, amount: 40 }], 1, 2), defence({ block: 0.5 }), scripted(0.1, 0));
    expect(r).toMatchObject({ amount: 0, crit: false, blocked: true });
  });

  it('block is capped: 100% block cannot make immune', () => {
    const r = resolveHit(hit([{ type: PHYSICAL, amount: 40 }]), defence({ block: 1 }), scripted(DEFENCE_CAPS.block, 0.99));
    expect(r).toMatchObject({ amount: 40, blocked: false });
  });

  it('always draws exactly two numbers (block, then crit), whatever happens', () => {
    for (const rolls of [[0.99, 0.99], [0, 0], [0.99, 0]]) {
      const rng = scripted(...rolls);
      resolveHit(hit([{ type: PHYSICAL, amount: 10 }], 0.5, 2), defence({ block: 0.5 }), rng);
      expect(rng.drawn).toBe(2);
    }
  });

  it('names the type that did the most damage after defences (the first on a tie)', () => {
    expect(resolveHit(hit([{ type: PHYSICAL, amount: 50 }, { type: FIRE, amount: 60 }]), defence({ armour: 100, resist: { [FIRE]: 0.5 } }), plain()).type).toBe(FIRE);
    expect(resolveHit(hit([{ type: PHYSICAL, amount: 50 }, { type: FIRE, amount: 50 }]), defence({ armour: 100, resist: { [FIRE]: 0.5 } }), plain()).type).toBe(PHYSICAL);
    expect(resolveHit(hit([]), defence(), plain()).type).toBe(PHYSICAL);
  });

  it('writes into the result it is given (no allocation per hit)', () => {
    const out = newHitResult();
    expect(resolveHit(hit([{ type: FIRE, amount: 7 }]), defence(), plain(), out)).toBe(out);
    expect(out.amount).toBe(7);
  });
});

describe('the defence caps are data', () => {
  it('every resistance stat and block are capped in the stat data at the caps resolveHit uses', () => {
    const resists = damageStats.filter((s) => s.id.startsWith('resist_'));
    expect(resists.length).toBeGreaterThan(0);
    for (const s of resists) expect(s, s.id).toMatchObject({ max: DEFENCE_CAPS.resist, min: HIT_LIMITS.resistFloor });
    expect(coreStats.find((s) => s.id === 'block')).toMatchObject({ max: DEFENCE_CAPS.block });
  });
});

describe('depthScale', () => {
  it('is 1 at depth 1 and grows by the coefficient per depth below it', () => {
    expect(depthScale(0.1, 1)).toBe(1);
    expect(depthScale(0.1, 11)).toBeCloseTo(2);
    expect(depthScale(0, 50)).toBe(1);
  });

  it('never gives Infinity or NaN, nor shrinks below 1, whatever the data says', () => {
    for (const [coef, depth] of [
      [NaN, 5],
      [Infinity, 5],
      [-3, 5],
      [1e300, 1e300],
      [0.5, Infinity],
      [0.5, NaN],
      [0.5, -4],
    ]) {
      const v = depthScale(coef!, depth!);
      expect(Number.isFinite(v), `${coef} ${depth}`).toBe(true);
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(DEPTH_SCALE_MAX);
    }
  });
});
