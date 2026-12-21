import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readModZip } from '../../src/engine/mods/zip';
import { packMod } from '../../scripts/pack-mod.mjs';

const SCRIPT = fileURLToPath(new URL('../../scripts/pack-mod.mjs', import.meta.url));

let dir: string;

/** Writes `files` (path → text) under `dir`, creating folders. */
function put(files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, text);
  }
}

const MANIFEST = JSON.stringify({ id: 'packed', name: 'Packed', version: '1.2.3', sdk: '^0.1.0' });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pack-mod-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('packMod', () => {
  it('zips a mod folder into a zip the game reads, without hidden files or archive clutter', () => {
    put({
      'mod.json': MANIFEST,
      'main.js': 'export default function main() {}',
      'data/enemies/a.json': '[{"id":"a"}]',
      'lang/en.json': '{"k":"v"}',
      'assets/pic.txt': 'bytes',
      '.DS_Store': 'x',
      '.git/config': 'x',
      'data/.hidden.json': '{}',
      '__MACOSX/data/._a.json': 'x',
      'Thumbs.db': 'x',
    });
    const { bytes, manifest, files } = packMod(dir);
    expect(manifest.id).toBe('packed');
    expect(files).toEqual(['assets/pic.txt', 'data/enemies/a.json', 'lang/en.json', 'main.js', 'mod.json']);
    const pkg = readModZip(bytes);
    expect(pkg.manifest).toMatchObject({ id: 'packed', version: '1.2.3' });
    expect(pkg.data).toEqual({ 'data/enemies/a.json': [{ id: 'a' }] });
    expect(pkg.lang).toEqual({ en: { k: 'v' } });
    expect(pkg.hasScript).toBe(true);
    expect(Object.keys(pkg.assets)).toEqual(['assets/pic.txt']);
  });

  it('gives the same bytes for the same folder', () => {
    put({ 'mod.json': MANIFEST, 'data/enemies/a.json': '[]' });
    expect(packMod(dir).bytes).toEqual(packMod(dir).bytes);
  });

  it('skips symbolic links', () => {
    put({ 'mod.json': MANIFEST });
    symlinkSync(join(dir, 'mod.json'), join(dir, 'link.json'));
    expect(packMod(dir).files).toEqual(['mod.json']);
  });

  it('refuses a folder without mod.json', () => {
    put({ 'data/enemies/a.json': '[]' });
    expect(() => packMod(dir)).toThrow(/mod\.json/);
  });

  it('refuses a JSON file that does not parse, naming it', () => {
    put({ 'mod.json': MANIFEST, 'data/enemies/broken.json': '{ nope' });
    expect(() => packMod(dir)).toThrow(/data\/enemies\/broken\.json/);
  });

  it('refuses a manifest without a string id', () => {
    put({ 'mod.json': '{"name":"x"}' });
    expect(() => packMod(dir)).toThrow(/"id"/);
  });

  it('refuses a text file that is not UTF-8', () => {
    put({ 'mod.json': MANIFEST });
    writeFileSync(join(dir, 'main.js'), Uint8Array.of(0xff, 0xfe, 0x00));
    expect(() => packMod(dir)).toThrow(/main\.js.*UTF-8/);
  });

  it('refuses a .sprite file that is not UTF-8 (the game would refuse the zip), and packs a good one', () => {
    put({ 'mod.json': MANIFEST, 'sprites/imp.sprite': 'sprite imp\naction idle\n--- art\no\n' });
    expect(packMod(dir).files).toEqual(['mod.json', 'sprites/imp.sprite']);
    writeFileSync(join(dir, 'sprites/bad.sprite'), Uint8Array.of(0xff, 0xfe, 0x00));
    expect(() => packMod(dir)).toThrow(/sprites\/bad\.sprite.*UTF-8/);
  });
});

describe('node scripts/pack-mod.mjs', () => {
  it('writes the zip to the path given', () => {
    put({ 'mod.json': MANIFEST });
    const out = join(dir, 'out', 'packed.zip');
    mkdirSync(join(dir, 'out'));
    const r = spawnSync(process.execPath, [SCRIPT, dir, out], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('packed 1.2.3');
    expect(readModZip(new Uint8Array(readFileSync(out))).manifest.id).toBe('packed');
  });

  it('exits with a message and status 1 on a bad folder', () => {
    const r = spawnSync(process.execPath, [SCRIPT, dir, join(dir, 'x.zip')], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/mod\.json/);
  });
});
