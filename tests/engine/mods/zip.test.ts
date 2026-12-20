import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { ModZipError, ZIP_LIMITS, describePackage, readModZip, type ModZipErrorCode } from '../../../src/engine/mods/zip';
import { Registries } from '../../../src/engine/registry';
import { z } from 'zod';
import { FIXTURES, json, manifest, zip } from '../../fixtures/mods/index';

function codeOf(fn: () => unknown): ModZipErrorCode | 'no error' {
  try {
    fn();
  } catch (err) {
    if (err instanceof ModZipError) return err.code;
    throw err;
  }
  return 'no error';
}

const minimal = (extra: Record<string, Uint8Array> = {}): Uint8Array => zip({ 'mod.json': json(manifest('m')), ...extra });

/** A zip whose central directory declares `declared` uncompressed bytes for its (stored) `name` entry. */
function lyingSize(name: string, declared: number): Uint8Array {
  const bytes = zipSync({ 'mod.json': [json(manifest('m')), { level: 0 }], [name]: [strToU8('{}'), { level: 0 }] });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nameBytes = strToU8(name);
  for (let o = 0; o + 46 < bytes.length; o++) {
    if (view.getUint32(o, true) !== 0x02014b50) continue;
    const len = view.getUint16(o + 28, true);
    const entryName = bytes.subarray(o + 46, o + 46 + len);
    if (len === nameBytes.length && entryName.every((b, i) => b === nameBytes[i])) {
      view.setUint32(o + 24, declared, true);
      return bytes;
    }
  }
  throw new Error('central directory entry not found');
}

describe('readModZip: fixtures', () => {
  it('valid-data reads its manifest, data files under data/<kind>/<file>.json, and lang; no script', () => {
    const p = readModZip(FIXTURES['valid-data']());
    expect(p.manifest.id).toBe('valid_data');
    expect(p.manifest.version).toBe('1.2.0');
    expect(Object.keys(p.data).sort()).toEqual(['data/enemies/mudling.json', 'data/segments/mud.json']);
    expect((p.data['data/enemies/mudling.json'] as { id: string }[])[0]!.id).toBe('mudling');
    expect(p.lang).toEqual({ en: { 'enemies.mudling.name': 'Mudling' } });
    expect(p.hasScript).toBe(false);
    expect(p.script).toBeUndefined();
  });

  it('valid-script and throws-on-load read fine and carry their main.js source', () => {
    for (const name of ['valid-script', 'throws-on-load'] as const) {
      const p = readModZip(FIXTURES[name]());
      expect(p.hasScript).toBe(true);
      expect(p.script).toContain('export default');
    }
  });

  it.each([
    ['bad-manifest', 'bad_manifest'],
    ['traversal', 'unsafe_path'],
    ['not-a-zip', 'not_zip'],
  ] as const)('%s → %s', (name, code) => {
    expect(codeOf(() => readModZip(FIXTURES[name]()))).toBe(code);
  });

  it('errors carry a readable message naming the problem', () => {
    try {
      readModZip(FIXTURES['bad-manifest']());
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ModZipError);
      expect((err as Error).message).toMatch(/mod\.json/);
      expect((err as ModZipError).detail).toMatch(/id/);
    }
  });
});

describe('readModZip: paths', () => {
  it.each(['../x.json', 'data/../../x.json', 'data/enemies/../../../x.json', '/etc/x.json', '\\abs\\x.json', 'C:/x.json', 'c:\\x.json', '..\\x.json'])(
    'an entry named %j → unsafe_path',
    (name) => {
      expect(codeOf(() => readModZip(minimal({ [name]: json({}) })))).toBe('unsafe_path');
    },
  );

  it('backslashes, a leading ./ and a single wrapping folder are normalised to data/<kind>/<file>.json', () => {
    const enemy = json({ id: 'a', glyph: 'a' });
    const cases: Record<string, Uint8Array>[] = [
      { 'mod.json': json(manifest('m')), 'data\\enemies\\a.json': enemy },
      { './mod.json': json(manifest('m')), './data/enemies/a.json': enemy },
      { 'my-mod/mod.json': json(manifest('m')), 'my-mod/data/enemies/a.json': enemy },
      { 'my-mod\\mod.json': json(manifest('m')), 'my-mod\\data\\enemies\\a.json': enemy },
      { './my-mod/mod.json': json(manifest('m')), './my-mod/data/enemies/a.json': enemy, '__MACOSX/my-mod/._mod.json': strToU8('x') },
    ];
    for (const files of cases) {
      const p = readModZip(zip(files));
      expect(p.manifest.id).toBe('m');
      expect(Object.keys(p.data)).toEqual(['data/enemies/a.json']);
    }
  });

  it('two top-level folders are not unwrapped: no mod.json at the root → no_manifest', () => {
    expect(codeOf(() => readModZip(zip({ 'a/mod.json': json(manifest('m')), 'b/x.json': json({}) })))).toBe('no_manifest');
    expect(codeOf(() => readModZip(zip({ 'data/enemies/a.json': json({}) })))).toBe('no_manifest');
  });
});

describe('readModZip: limits', () => {
  it('limits are the plan defaults', () => {
    expect(ZIP_LIMITS).toEqual({ maxBytes: 50 * 1024 * 1024, maxEntries: 2000, maxUnpackedBytes: 200 * 1024 * 1024 });
  });

  it('bytes over maxBytes → too_large, before looking inside (these bytes are not even a zip)', () => {
    expect(codeOf(() => readModZip(new Uint8Array(ZIP_LIMITS.maxBytes + 1)))).toBe('too_large');
  });

  it('a declared uncompressed size over maxUnpackedBytes → too_large, checked before inflating', () => {
    expect(codeOf(() => readModZip(lyingSize('data/enemies/a.json', ZIP_LIMITS.maxUnpackedBytes + 1)))).toBe('too_large');
    const big = strToU8('x'.repeat(2048));
    expect(codeOf(() => readModZip(minimal({ 'assets/big.txt': big }), { ...ZIP_LIMITS, maxUnpackedBytes: 1024 }))).toBe('too_large');
  });

  it('more than maxEntries entries → too_many_entries', () => {
    const files: Record<string, Uint8Array> = { 'mod.json': json(manifest('m')) };
    for (let i = 0; i < ZIP_LIMITS.maxEntries; i++) files[`assets/${i}.txt`] = new Uint8Array(0);
    expect(codeOf(() => readModZip(zip(files)))).toBe('too_many_entries');
  });
});

describe('readModZip: contents', () => {
  it('a data file that is not valid UTF-8 → bad_encoding; mod.json too', () => {
    const invalid = new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d]);
    expect(codeOf(() => readModZip(minimal({ 'data/enemies/a.json': invalid })))).toBe('bad_encoding');
    expect(codeOf(() => readModZip(zip({ 'mod.json': invalid })))).toBe('bad_encoding');
    expect(codeOf(() => readModZip(minimal({ 'main.js': invalid })))).toBe('bad_encoding');
  });

  it('a data or lang file that is not JSON → bad_json; mod.json that is not JSON → bad_manifest', () => {
    expect(codeOf(() => readModZip(minimal({ 'data/enemies/a.json': strToU8('{ nope') })))).toBe('bad_json');
    expect(codeOf(() => readModZip(minimal({ 'lang/en.json': json({ a: 1 }) })))).toBe('bad_json');
    expect(codeOf(() => readModZip(zip({ 'mod.json': strToU8('{ nope') })))).toBe('bad_manifest');
  });

  it('a UTF-8 byte order mark is accepted', () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...json(manifest('m'))]);
    expect(readModZip(zip({ 'mod.json': bom })).manifest.id).toBe('m');
  });

  it('manifest "entry" names the script; a missing entry file → bad_manifest; assets are kept as bytes', () => {
    const p = readModZip(zip({ 'mod.json': json(manifest('m', { entry: 'src/start.js' })), 'src/start.js': strToU8('export default () => {}'), 'assets/p.bin': new Uint8Array([1, 2]) }));
    expect(p.hasScript).toBe(true);
    expect(p.script).toBe('export default () => {}');
    expect([...p.assets['assets/p.bin']!]).toEqual([1, 2]);
    expect(codeOf(() => readModZip(zip({ 'mod.json': json(manifest('m', { entry: 'start.js' })) })))).toBe('bad_manifest');
  });
});

describe('describePackage', () => {
  const regs = (): Registries => {
    const r = new Registries();
    r.define('enemies', z.object({}).passthrough());
    r.define('segments', z.object({}).passthrough());
    r.get('enemies').add('core:bog_imp' as never, {}, 'core');
    return r;
  };

  it('counts adds per kind, lists patch targets, and reports unknown kinds and unknown patch targets as problems', () => {
    const p = readModZip(
      zip({
        'mod.json': json(manifest('m')),
        'data/enemies/a.json': json([{ id: 'one' }, { id: 'two' }, { patch: 'core:bog_imp', set: { hp: 1 } }]),
        'data/enemies/b.json': json({ id: 'three' }),
        'data/segments/s.json': json({ id: 'seg' }),
        'data/potions/p.json': json({ id: 'fizz' }),
        'data/segments/x.json': json({ patch: 'core:nowhere', set: {} }),
        'data/tags/enemies.json': json({ '#core:mire_enemies': ['one'] }),
      }),
    );
    const d = describePackage(p, regs());
    expect(d.adds).toEqual({ enemies: 3, segments: 1, potions: 1 });
    expect(d.patches).toEqual(['core:bog_imp', 'core:nowhere']);
    expect(d.hasScript).toBe(false);
    expect(d.problems).toEqual([
      'data/potions/p.json: unknown content kind "potions"',
      'data/segments/x.json: patches unknown segments "core:nowhere"',
    ]);
  });

  it('a .json file directly under data/ is a problem', () => {
    const p = readModZip(zip({ 'mod.json': json(manifest('m')), 'data/enemies.json': json([{ id: 'one' }]) }));
    const d = describePackage(p, regs());
    expect(d.adds).toEqual({});
    expect(d.problems).toEqual([expect.stringMatching(/^data\/enemies\.json: .*data\/<kind>\//)]);
  });

  it('a script mod is flagged; entries that are neither adds nor patches are problems', () => {
    const p = readModZip(zip({ 'mod.json': json(manifest('m')), 'main.js': strToU8('export default () => {}'), 'data/enemies/a.json': json([1, { name: 'x' }]) }));
    const d = describePackage(p, regs());
    expect(d.hasScript).toBe(true);
    expect(d.adds).toEqual({});
    expect(d.problems).toEqual(['data/enemies/a.json: an entry needs "id" or "patch"', 'data/enemies/a.json: an entry needs "id" or "patch"']);
  });
});

describe('lang file names', () => {
  it('a lang file whose name is not a locale is skipped and noted as a problem; valid locales are read', () => {
    const p = readModZip(
      minimal({
        'lang/en.json': json({ a: 'A' }),
        'lang/pt-BR.json': json({ a: 'Á' }),
        'lang/__proto__.json': json({ a: 'x' }),
        'lang/EN.json': json({ a: 'x' }),
        'lang/en_US.json': json({ a: 'x' }),
        'lang/not json.json': strToU8('{'),
      }),
    );
    expect(Object.keys(p.lang).sort()).toEqual(['en', 'pt-BR']);
    const d = describePackage(p, new Registries());
    expect(d.problems).toEqual([
      'lang/EN.json: "EN" is not a language code (such as en or pt-BR); the file is skipped',
      'lang/__proto__.json: "__proto__" is not a language code (such as en or pt-BR); the file is skipped',
      'lang/en_US.json: "en_US" is not a language code (such as en or pt-BR); the file is skipped',
      'lang/not json.json: "not json" is not a language code (such as en or pt-BR); the file is skipped',
    ]);
  });
});
