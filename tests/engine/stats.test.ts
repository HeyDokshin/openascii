import { describe, expect, it, vi } from 'vitest';
import { Registry } from '../../src/engine/registry';
import { StatBlock, StatDefSchema } from '../../src/engine/stats';
import type { StatDef } from '../../src/engine/stats';
import type { Id } from '../../src/engine/ids';

const HP = 'core:hp' as Id;
const SPD = 'core:speed' as Id;

function mk() {
  const defs = new Registry<StatDef>('stat', StatDefSchema);
  defs.add(HP, { base: 10, max: 100 }, 'core');
  defs.add(SPD, { base: 5, min: 1 }, 'core');
  return { defs, block: new StatBlock(defs) };
}

describe('StatBlock', () => {
  it('applies (base + flat) * (1 + sum add_pct) * prod mul', () => {
    const { block } = mk();
    block.add({ stat: HP, op: 'flat', value: 5, source: 'a' });
    block.add({ stat: HP, op: 'add_pct', value: 0.5, source: 'b' });
    block.add({ stat: HP, op: 'add_pct', value: 0.5, source: 'c' });
    block.add({ stat: HP, op: 'mul', value: 2, source: 'd' });
    expect(block.get(HP)).toBe(60);
  });

  it('clamps to max and min', () => {
    const { block } = mk();
    block.add({ stat: HP, op: 'flat', value: 500, source: 'a' });
    expect(block.get(HP)).toBe(100);
    block.add({ stat: SPD, op: 'flat', value: -50, source: 'a' });
    expect(block.get(SPD)).toBe(1);
  });

  it('removeSource restores the previous value, including several mods from one source', () => {
    const { block } = mk();
    block.add({ stat: HP, op: 'flat', value: 5, source: 'a' });
    block.add({ stat: HP, op: 'mul', value: 2, source: 'a' });
    block.add({ stat: HP, op: 'flat', value: 1, source: 'b' });
    expect(block.get(HP)).toBe(32);
    block.removeSource('a');
    expect(block.get(HP)).toBe(11);
  });

  it('unknown stat is 0', () => {
    const { block } = mk();
    expect(block.get('core:nope' as Id)).toBe(0);
  });

  it('get twice without change does not touch the registry', () => {
    const { defs, block } = mk();
    block.add({ stat: HP, op: 'flat', value: 5, source: 'a' });
    const spy = vi.spyOn(defs, 'get');
    block.get(HP);
    block.get(HP);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('cache is invalidated by add and removeSource of that stat only', () => {
    const { defs, block } = mk();
    block.get(HP);
    block.get(SPD);
    const spy = vi.spyOn(defs, 'get');
    block.add({ stat: HP, op: 'flat', value: 1, source: 'a' });
    expect(block.get(HP)).toBe(11);
    expect(block.get(SPD)).toBe(5);
    expect(spy).toHaveBeenCalledTimes(1);
    block.removeSource('a');
    expect(block.get(HP)).toBe(10);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('ignores non-finite modifier values', () => {
    const { block } = mk();
    block.add({ stat: HP, op: 'flat', value: Number.NaN, source: 'a' });
    block.add({ stat: HP, op: 'mul', value: Infinity, source: 'a' });
    expect(block.get(HP)).toBe(10);
  });

  it('setBase overrides the registry base and invalidates', () => {
    const { block } = mk();
    expect(block.get(HP)).toBe(10);
    block.add({ stat: HP, op: 'flat', value: 5, source: 'a' });
    block.setBase(HP, 20);
    expect(block.get(HP)).toBe(25);
    block.setBase('core:nope' as Id, 7);
    expect(block.get('core:nope' as Id)).toBe(0);
  });

  it('StatDefSchema rejects non-finite numbers', () => {
    expect(StatDefSchema.safeParse({ base: Infinity }).success).toBe(false);
    expect(StatDefSchema.safeParse({ base: 1, max: Number.NaN }).success).toBe(false);
    expect(StatDefSchema.safeParse({ base: 1, min: 0, max: 2 }).success).toBe(true);
  });
});
