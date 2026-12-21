import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decode, encode, SaveError, type Versioned } from '../../src/engine/save/codec';
import {
  AccountSaveDef,
  createSlot,
  deleteSlot,
  newAccount,
  SLOT_COUNT,
} from '../../src/engine/save/schema';
import { loadAccount, openKV, saveAccount } from '../../src/engine/save/idb';

let dbCounter = 0;
const freshKV = () => openKV(`test-db-${++dbCounter}`);

const simpleDef: Versioned<{ n: number }> = {
  version: 1,
  schema: z.object({ n: z.number() }),
  migrate: {},
};

describe('codec', () => {
  it('decode(encode(x)) deep-equals x', () => {
    const x = { n: 5 };
    expect(decode(simpleDef, encode(simpleDef, x))).toEqual(x);
  });

  it('encode stamps the def version', () => {
    expect(encode(simpleDef, { n: 1 })).toEqual({ v: 1, data: { n: 1 } });
  });

  it('upgrades a v1 payload through 1→2→3', () => {
    const def: Versioned<{ a: number; b: number; c: number }> = {
      version: 3,
      schema: z.object({ a: z.number(), b: z.number(), c: z.number() }),
      migrate: {
        1: (o: { a: number }) => ({ ...o, b: 2 }),
        2: (o: { a: number; b: number }) => ({ ...o, c: 3 }),
      },
    };
    expect(decode(def, { v: 1, data: { a: 1 } })).toEqual({ a: 1, b: 2, c: 3 });
    expect(decode(def, { v: 2, data: { a: 1, b: 9 } })).toEqual({ a: 1, b: 9, c: 3 });
  });

  it('throws gap when a migration step is missing', () => {
    const def: Versioned<{ n: number }> = { version: 3, schema: z.object({ n: z.number() }), migrate: { 2: (o) => o } };
    expect(() => decode(def, { v: 1, data: { n: 1 } })).toThrowError(SaveError);
    try {
      decode(def, { v: 1, data: { n: 1 } });
    } catch (e) {
      expect((e as SaveError).code).toBe('gap');
    }
  });

  it('throws future when payload is newer than the def', () => {
    try {
      decode(simpleDef, { v: 2, data: { n: 1 } });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(SaveError);
      expect((e as SaveError).code).toBe('future');
    }
  });

  it('throws schema when data does not validate', () => {
    try {
      decode(simpleDef, { v: 1, data: { n: 'x' } });
      expect.unreachable();
    } catch (e) {
      expect((e as SaveError).code).toBe('schema');
    }
  });

  it('throws malformed for non-envelope input', () => {
    for (const raw of [null, 5, 'x', {}, { v: 'a', data: 1 }, { v: 1 }]) {
      try {
        decode(simpleDef, raw);
        expect.unreachable();
      } catch (e) {
        expect((e as SaveError).code).toBe('malformed');
      }
    }
  });
});

describe('account and slots', () => {
  it('newAccount has 6 empty slots and no active slot', () => {
    const a = newAccount();
    expect(a.slots.length).toBe(SLOT_COUNT);
    expect(SLOT_COUNT).toBe(6);
    expect(a.slots.every((s) => s === null)).toBe(true);
    expect(a.activeSlot).toBeNull();
  });

  it('createSlot fills the slot and activates it', () => {
    const a = newAccount();
    createSlot(a, 2, 'Ada', 'core:warrior');
    expect(a.slots[2]).toEqual({ name: 'Ada', classId: 'core:warrior', hero: null, parked: [], counters: {}, createdAt: 0 });
    expect(a.activeSlot).toBe(2);
    createSlot(a, 3, 'Cy', 'core:warrior', 1_700_000_000_000);
    expect(a.slots[3]!.createdAt).toBe(1_700_000_000_000);
  });

  it('createSlot trims the name and rejects bad input', () => {
    const a = newAccount();
    createSlot(a, 0, '  Bob  ', 'core:warrior');
    expect(a.slots[0]!.name).toBe('Bob');
    expect(() => createSlot(a, 0, 'Again', 'core:warrior')).toThrow(); // occupied
    expect(() => createSlot(a, 6, 'X', 'core:warrior')).toThrow();
    expect(() => createSlot(a, -1, 'X', 'core:warrior')).toThrow();
    expect(() => createSlot(a, 1.5, 'X', 'core:warrior')).toThrow();
    expect(() => createSlot(a, 1, '   ', 'core:warrior')).toThrow();
    expect(() => createSlot(a, 1, 'x'.repeat(25), 'core:warrior')).toThrow();
    expect(() => createSlot(a, 1, 'x'.repeat(24), 'core:warrior')).not.toThrow();
    expect(() => createSlot(a, 2, 'Ok', 'BAD ID' as never)).toThrow();
    expect(() => createSlot(a, 2, 'Ok', 'core:warrior', -1)).toThrow(/creation time/);
    expect(() => createSlot(a, 2, 'Ok', 'core:warrior', Number.NaN)).toThrow(/creation time/);
  });

  it('deleteSlot clears the slot and activeSlot only if it pointed there', () => {
    const a = newAccount();
    createSlot(a, 0, 'A', 'core:warrior');
    createSlot(a, 1, 'B', 'core:warrior'); // active = 1
    deleteSlot(a, 0);
    expect(a.slots[0]).toBeNull();
    expect(a.activeSlot).toBe(1);
    deleteSlot(a, 1);
    expect(a.activeSlot).toBeNull();
    expect(() => deleteSlot(a, 9)).toThrow();
  });

  it('loadAccount on empty KV returns newAccount()', async () => {
    expect(await loadAccount(await freshKV())).toEqual(newAccount());
  });

  it('saveAccount then loadAccount round-trips', async () => {
    const kv = await freshKV();
    const a = newAccount();
    createSlot(a, 3, 'Zed', 'core:mage');
    a.modData['foo'] = { v: 2, data: { x: [1, 2] } };
    await saveAccount(kv, a, []);
    expect(await loadAccount(kv)).toEqual(a);
  });

  it('corrupt stored value rejects with SaveError and is not overwritten', async () => {
    const kv = await freshKV();
    await kv.set('account', { v: 1, data: { slots: 'nope' } });
    await expect(loadAccount(kv)).rejects.toBeInstanceOf(SaveError);
    expect(await kv.get('account')).toEqual({ v: 1, data: { slots: 'nope' } });
  });

  it('kv get/set/del/keys', async () => {
    const kv = await freshKV();
    await kv.set('mod:a', 1);
    await kv.set('mod:b', 2);
    await kv.set('other', 3);
    expect((await kv.keys('mod:')).sort()).toEqual(['mod:a', 'mod:b']);
    expect(await kv.get('mod:a')).toBe(1);
    await kv.del('mod:a');
    expect(await kv.get('mod:a')).toBeUndefined();
  });
});

describe('AccountSaveDef', () => {
  it('is version 3', () => expect(AccountSaveDef.version).toBe(3));
});
