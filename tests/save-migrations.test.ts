// Every persisted shape's migration chain is tested here. When a save version is bumped,
// add a test that a payload of the previous version decodes to the new shape.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decode, encode, type Versioned } from '../src/engine/save/codec';
import { AccountSaveDef, newAccount } from '../src/engine/save/schema';

describe('migration chain (synthetic def)', () => {
  const def: Versioned<{ name: string; hp: number; tags: string[] }> = {
    version: 3,
    schema: z.object({ name: z.string(), hp: z.number(), tags: z.array(z.string()) }),
    migrate: {
      1: (o: { n: string }) => ({ name: o.n, hp: 10 }),
      2: (o: { name: string; hp: number }) => ({ ...o, tags: [] }),
    },
  };

  it('upgrades v1 → v3 through every step', () => {
    expect(decode(def, { v: 1, data: { n: 'a' } })).toEqual({ name: 'a', hp: 10, tags: [] });
  });

  it('upgrades v2 → v3', () => {
    expect(decode(def, { v: 2, data: { name: 'a', hp: 4 } })).toEqual({ name: 'a', hp: 4, tags: [] });
  });

  it('current version round-trips', () => {
    const x = { name: 'a', hp: 1, tags: ['t'] };
    expect(decode(def, encode(def, x))).toEqual(x);
  });
});

describe('AccountSaveDef', () => {
  it('round-trips newAccount() at its current version', () => {
    const a = newAccount();
    const enc = encode(AccountSaveDef, a);
    expect(enc.v).toBe(AccountSaveDef.version);
    expect(decode(AccountSaveDef, enc)).toEqual(a);
  });
});
