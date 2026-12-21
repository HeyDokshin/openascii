#!/usr/bin/env node
/**
 * Packs a mod folder into a zip the game installs when it is dropped on the window.
 *
 *   node scripts/pack-mod.mjs <mod folder> [out.zip]      (or: npm run pack-mod -- <mod folder> [out.zip])
 *
 * Every regular file under the folder goes into the zip at its relative path, except hidden files and
 * folders (names starting with "."), `__MACOSX/`, `Thumbs.db` and symbolic links. `mod.json` must be at the
 * top of the folder and have a string `id`; every `.json` file must parse and every `.json`, `.js`, `.mjs` and `.sprite`
 * file must be UTF-8, so mistakes show here rather than in the install dialog. The game still checks everything else
 * (the manifest's fields, data against registry schemas) when the zip is installed and loaded.
 * The output defaults to `<id>-<version>.zip` in the current folder. Entries are sorted and stamped with a
 * fixed date, so the same folder always gives the same bytes.
 */

import { zipSync } from 'fflate';
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Fixed modification time of every entry (zip dates start in 1980). */
const MTIME = new Date('1980-01-01T00:00:00Z');
const SKIPPED_NAMES = new Set(['__MACOSX', 'Thumbs.db']);
const TEXT = /\.(json|js|mjs|sprite)$/;

/** Relative paths (`/`-separated) of the files to pack under `root`, sorted. */
function listFiles(root, rel = '') {
  const out = [];
  for (const name of readdirSync(join(root, rel)).sort()) {
    if (name.startsWith('.') || SKIPPED_NAMES.has(name)) continue;
    const path = rel === '' ? name : `${rel}/${name}`;
    const stat = lstatSync(join(root, path));
    if (stat.isDirectory()) out.push(...listFiles(root, path));
    else if (stat.isFile()) out.push(path);
  }
  return out;
}

function text(path, bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${path} is not UTF-8 text`);
  }
}

/**
 * Packs the mod folder `dir`. Returns the zip's bytes, the parsed `mod.json` and the packed paths (sorted).
 * Throws an Error naming the file when the folder cannot be packed.
 */
export function packMod(dir) {
  const root = resolve(dir);
  const files = listFiles(root);
  if (!files.includes('mod.json')) throw new Error(`${root} has no mod.json at its top`);
  const entries = {};
  let manifest;
  for (const path of files) {
    const bytes = new Uint8Array(readFileSync(join(root, path)));
    if (TEXT.test(path)) {
      const source = text(path, bytes);
      if (path.endsWith('.json')) {
        let value;
        try {
          value = JSON.parse(source);
        } catch (err) {
          throw new Error(`${path} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (path === 'mod.json') manifest = value;
      }
    }
    entries[path] = [bytes, { mtime: MTIME }];
  }
  if (typeof manifest !== 'object' || manifest === null || typeof manifest.id !== 'string')
    throw new Error('mod.json needs an "id" string (and "name", "version", "sdk")');
  return { bytes: zipSync(entries, { level: 9 }), manifest, files };
}

function main(argv) {
  const [dir, out] = argv;
  if (dir === undefined) {
    console.error('usage: node scripts/pack-mod.mjs <mod folder> [out.zip]');
    return 2;
  }
  try {
    const { bytes, manifest, files } = packMod(dir);
    const target = resolve(out ?? `${manifest.id}-${manifest.version}.zip`);
    writeFileSync(target, bytes);
    console.log(`packed ${manifest.id} ${manifest.version}: ${files.length} files, ${bytes.length} bytes → ${target}`);
    return 0;
  } catch (err) {
    console.error(`pack-mod: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
