// Every persisted shape's migration chain is tested here. When a save version is bumped,
// add a test that a payload of the previous version decodes to the new shape.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SaveError, decode, encode, type Versioned } from '../src/engine/save/codec';
import { AccountSaveDef, SlotExportDef, createSlot, newAccount } from '../src/engine/save/schema';
import { DEFAULT_BINDINGS, InputMap } from '../src/engine/input';
import { Simulation } from '../src/engine/sim';
import { StoredModDef } from '../src/engine/mods/store';
import { DisplaySettingsDef, InputSettingsDef, applySavedBindings, createModApi, createModHost } from '../src/sdk/index';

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

  it('a migrate step that throws becomes SaveError(schema) with the original message', () => {
    const bad: Versioned<{ a: number }> = {
      version: 2,
      schema: z.object({ a: z.number() }),
      migrate: { 1: (o: { x: { y: number } }) => ({ a: o.x.y }) },
    };
    let err: unknown;
    try {
      decode(bad, { v: 1, data: {} });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(SaveError);
    expect((err as SaveError).code).toBe('schema');
    expect((err as SaveError).message).toContain('undefined');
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

describe('AccountSaveDef v1 → v2 (content of missing mods is set aside)', () => {
  it('adds parkedUnlocks to the account and parkedNodes to every character; everything else is kept', () => {
    const slot = { name: 'Ada', classId: 'core:wanderer', metaCurrency: 9, treeNodes: ['core:wanderer/vigor'], stats: { runs: 1, wins: 0, bestDistance: 50, kills: 3 } };
    const v1 = {
      slots: [slot, null, null, null, null, null],
      activeSlot: 0,
      unlocks: ['core:wanderer'],
      settings: { core: { lanes: 5 } },
      mods: { order: ['x'], disabled: [] },
      writtenWith: { core: '0.1.2', x: '1.0.0' },
      modData: { x: { v: 1, data: { medals: 3 } } },
    };
    expect(decode(AccountSaveDef, { v: 1, data: v1 })).toEqual({
      ...v1,
      parkedUnlocks: [],
      slots: [{ ...slot, parkedNodes: [] }, null, null, null, null, null],
    });
  });
});

describe('AccountSaveDef v1 with a non-object payload', () => {
  it.each([null, 'x', 5, []])('%j is a SaveError(schema), not a TypeError', (data) => {
    let err: unknown;
    try {
      decode(AccountSaveDef, { v: 1, data });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(SaveError);
    expect((err as SaveError).code).toBe('schema');
  });
});

describe('SlotExportDef (exported character files)', () => {
  it('round-trips at version 1 (no migrations yet)', () => {
    expect(SlotExportDef.version).toBe(1);
    expect(SlotExportDef.migrate).toEqual({});
    const a = newAccount();
    createSlot(a, 0, 'Ada', 'core:wanderer' as never);
    const x = { slot: a.slots[0]!, writtenWith: { core: '0.1.3' } };
    expect(decode(SlotExportDef, encode(SlotExportDef, x))).toEqual(x);
  });
});

describe('app settings in account.settings ($display, $input)', () => {
  const setup = (settings: Record<string, unknown>) => {
    const account = newAccount();
    Object.assign(account.settings, settings);
    const host = createModHost(account, new InputMap(DEFAULT_BINDINGS));
    const warnings: unknown[][] = [];
    host.log = (_id, level, args) => {
      if (level === 'warn') warnings.push(args);
    };
    const api = createModApi(new Simulation({ seed: 1 }), host, 'm');
    return { account, host, warnings, api };
  };

  it('DisplaySettingsDef round-trips at version 2', () => {
    expect(DisplaySettingsDef.version).toBe(2);
    const x = { backend: 'webgl2' as const, reducedMotion: true, language: 'ru' };
    expect(decode(DisplaySettingsDef, encode(DisplaySettingsDef, x))).toEqual(x);
  });

  it('DisplaySettingsDef v1 → v2 adds language "en" and keeps the rest', () => {
    expect(decode(DisplaySettingsDef, { v: 1, data: { backend: 'webgl2', reducedMotion: true } })).toEqual({
      backend: 'webgl2',
      reducedMotion: true,
      language: 'en',
    });
  });

  it('a stored v1 $display is read through the migration (language "en")', () => {
    const { api } = setup({ $display: { v: 1, data: { backend: 'webgpu', reducedMotion: true } } });
    expect(api.settings.get('$display')).toEqual({ backend: 'webgpu', reducedMotion: true, language: 'en' });
  });

  it('InputSettingsDef round-trips at version 1', () => {
    expect(InputSettingsDef.version).toBe(1);
    const x = { up: ['KeyI'], confirm: ['Enter', 'Space'] };
    expect(decode(InputSettingsDef, encode(InputSettingsDef, x))).toEqual(x);
  });

  it('api.settings stores $display as { v, data } and reads it back', () => {
    const { account, api } = setup({});
    api.settings.set('$display', { backend: 'webgpu', reducedMotion: false });
    expect(account.settings.$display).toEqual(encode(DisplaySettingsDef, { backend: 'webgpu', reducedMotion: false, language: 'en' }));
    expect(api.settings.get('$display')).toEqual({ backend: 'webgpu', reducedMotion: false, language: 'en' });
  });

  it('an unreadable $display falls back to defaults with one warning and is left as stored until changed', () => {
    const bad = { backend: 'webgpu', reducedMotion: true }; // unversioned
    const { account, api, warnings } = setup({ $display: bad });
    expect(api.settings.get('$display')).toEqual({ backend: 'auto', reducedMotion: false, language: 'en' });
    expect(api.settings.get('$display')).toEqual({ backend: 'auto', reducedMotion: false, language: 'en' });
    expect(warnings).toHaveLength(1);
    expect(account.settings.$display).toBe(bad);
    api.settings.set('$display', { backend: 'webgl2', reducedMotion: false });
    expect(account.settings.$display).toEqual({ v: 2, data: { backend: 'webgl2', reducedMotion: false, language: 'en' } });
  });

  it('an unreadable $input keeps the default bindings with one warning and is left as stored until a rebind', () => {
    const bad = { v: 1, data: { up: [] } };
    const { account, host, api, warnings } = setup({ $input: bad });
    applySavedBindings(host);
    expect(host.input.bindings()).toEqual(DEFAULT_BINDINGS);
    expect(warnings).toHaveLength(1);
    expect(account.settings.$input).toBe(bad);
    api.settings.rebind('up', ['KeyI']);
    expect(decode(InputSettingsDef, account.settings.$input)).toEqual({ ...DEFAULT_BINDINGS, up: ['KeyI'] });
  });

  it('a $input from a newer version is not applied', () => {
    const { host, warnings } = setup({ $input: { v: 2, data: { up: ['KeyI'] } } });
    applySavedBindings(host);
    expect(host.input.bindings().up).toEqual(['ArrowUp', 'KeyW']);
    expect(warnings).toHaveLength(1);
  });
});

describe('StoredModDef (installed mod records, key mod.<id>)', () => {
  const manifest = { id: 'm', name: 'M', version: '1.0.0', sdk: '^0.1.0' };

  it('round-trips at version 1 (no migrations yet)', () => {
    expect(StoredModDef.version).toBe(1);
    expect(StoredModDef.migrate).toEqual({});
    const x = { manifest, bytes: new Uint8Array([80, 75, 5, 6]) };
    expect(decode(StoredModDef, encode(StoredModDef, x))).toEqual(x);
  });

  it('rejects a record with an invalid manifest or no bytes', () => {
    expect(() => decode(StoredModDef, { v: 1, data: { manifest: { ...manifest, id: 'Bad' }, bytes: new Uint8Array() } })).toThrow();
    expect(() => decode(StoredModDef, { v: 1, data: { manifest } })).toThrow();
  });
});
