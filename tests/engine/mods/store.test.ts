import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openKV, type KV } from '../../../src/engine/save/idb';
import { MOD_KEY_PREFIX, StoredModDef, openModStore } from '../../../src/engine/mods/store';
import { ModZipError } from '../../../src/engine/mods/zip';
import { encode } from '../../../src/engine/save/codec';
import { FIXTURES, json, manifest, zip } from '../../fixtures/mods/index';

let dbs = 0;
const freshKV = (): Promise<KV> => openKV(`task17-store-${dbs++}`);

afterEach(() => vi.restoreAllMocks());

describe('ModStore', () => {
  it('put validates and stores the zip under its id; list returns manifests; get returns the same bytes', async () => {
    const kv = await freshKV();
    const store = openModStore(kv);
    const bytes = FIXTURES['valid-data']();
    const m = await store.put(bytes);
    expect(m.id).toBe('valid_data');
    expect((await store.list()).map((x) => [x.id, x.version])).toEqual([['valid_data', '1.2.0']]);
    expect([...((await store.get('valid_data')) ?? [])]).toEqual([...bytes]);
    expect(await kv.keys(MOD_KEY_PREFIX)).toEqual(['mod.valid_data']);
  });

  it('put twice with the same id keeps one entry, at the newer version', async () => {
    const store = openModStore(await freshKV());
    await store.put(zip({ 'mod.json': json(manifest('twice', { version: '1.0.0' })) }));
    const newer = zip({ 'mod.json': json(manifest('twice', { version: '1.1.0' })) });
    await store.put(newer);
    const list = await store.list();
    expect(list.map((x) => [x.id, x.version])).toEqual([['twice', '1.1.0']]);
    expect([...((await store.get('twice')) ?? [])]).toEqual([...newer]);
  });

  it('remove deletes the bytes and the listing', async () => {
    const kv = await freshKV();
    const store = openModStore(kv);
    await store.put(FIXTURES['valid-script']());
    await store.remove('valid_script');
    expect(await store.get('valid_script')).toBeUndefined();
    expect(await store.list()).toEqual([]);
    expect(await kv.keys('')).toEqual([]);
  });

  it.each(['not-a-zip', 'traversal', 'bad-manifest'] as const)('a %s zip is refused with a ModZipError and nothing is stored', async (name) => {
    const kv = await freshKV();
    const store = openModStore(kv);
    await expect(store.put(FIXTURES[name]())).rejects.toBeInstanceOf(ModZipError);
    expect(await kv.keys('')).toEqual([]);
  });

  it('list skips (and warns about) a stored record it cannot read, and lists mods sorted by id', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const kv = await freshKV();
    const store = openModStore(kv);
    await store.put(zip({ 'mod.json': json(manifest('zeta')) }));
    await store.put(zip({ 'mod.json': json(manifest('alpha')) }));
    await kv.set('mod.broken', { v: 1, data: { manifest: { id: 'broken' }, bytes: 'nope' } });
    expect((await store.list()).map((m) => m.id)).toEqual(['alpha', 'zeta']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('mod.broken'));
    expect(await store.get('broken')).toBeUndefined();
  });

  it('records are stored versioned (StoredModDef)', async () => {
    const kv = await freshKV();
    const store = openModStore(kv);
    const bytes = zip({ 'mod.json': json(manifest('ver')) });
    await store.put(bytes);
    const raw = (await kv.get('mod.ver')) as { v: number };
    expect(raw.v).toBe(StoredModDef.version);
    expect(raw).toEqual(encode(StoredModDef, { manifest: { ...manifest('ver') } as never, bytes }));
  });
});
