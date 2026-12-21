/**
 * Reads a mod zip in memory (fflate) into a `ModPackage`, refusing malformed or hostile archives
 * with a `ModZipError`. Pure: no DOM, no storage.
 *
 * Layout (after normalising paths): `mod.json`, `data/**.json`, `lang/<locale>.json`, `sprites/<name>.sprite`
 * (and `sprites/<mod>/<name>.sprite`), `assets/**`, and the script — the manifest's `entry`, else `main.js` if
 * present. Other files are ignored; a `lang/` file whose name is not a locale (`LOCALE_PATTERN`), and a file
 * under `sprites/` that is not a sprite file or is over `SPRITE_LIMITS.maxBytes`, are skipped and listed in
 * `skipped`. A sprite file is text and never runs anything: a zip with data and sprites only has no script.
 */

import { unzipSync } from 'fflate';
import { LOCALE_PATTERN } from '../i18n';
import { parseId, qualify, type Id } from '../ids';
import type { Registries } from '../registry';
import { SPRITE_LIMITS } from '../sprites/model';
import { NO_KIND_FOLDER } from './data';
import { ManifestError, parseManifest, type ModManifest } from './manifest';
import { NOT_A_SPRITE_PATH, SPRITE_KINDS, describeSprites, isSpritePath, type SpriteFile } from './sprites';

export const ZIP_LIMITS = { maxBytes: 50 * 1024 * 1024, maxEntries: 2000, maxUnpackedBytes: 200 * 1024 * 1024 };
export type ZipLimits = typeof ZIP_LIMITS;

export type ModZipErrorCode =
  | 'not_zip'
  | 'too_large'
  | 'too_many_entries'
  | 'unsafe_path'
  | 'no_manifest'
  | 'bad_manifest'
  | 'bad_json'
  | 'bad_encoding';

const SUMMARY: Record<ModZipErrorCode, string> = {
  not_zip: 'this is not a zip file',
  too_large: 'the zip is too large',
  too_many_entries: 'the zip has too many files',
  unsafe_path: 'the zip contains an unsafe file path',
  no_manifest: 'the zip has no mod.json',
  bad_manifest: 'mod.json is invalid',
  bad_json: 'a file is not valid JSON',
  bad_encoding: 'a text file is not UTF-8',
};

export class ModZipError extends Error {
  constructor(
    readonly code: ModZipErrorCode,
    readonly detail: string,
  ) {
    super(`${SUMMARY[code]}: ${detail}`);
    this.name = 'ModZipError';
  }
}

export interface ModPackage {
  manifest: ModManifest;
  /** `data/<kind>/<file>.json` → parsed JSON. */
  data: Record<string, unknown>;
  /** locale → key → string. */
  lang: Record<string, Record<string, string>>;
  /** `assets/**` → bytes. */
  assets: Record<string, Uint8Array>;
  /** `sprites/**.sprite` files as text, sorted by path. */
  sprites: SpriteFile[];
  script?: string;
  hasScript: boolean;
  /** Files that were left out, each as `<path>: <why>`, sorted (shown as problems by `describePackage`). */
  skipped: string[];
}

const MANIFEST = 'mod.json';
const DEFAULT_SCRIPT = 'main.js';
/** Archive clutter added by macOS and Windows; skipped entirely. */
const JUNK = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$)/;

/**
 * An archive entry name as a safe relative path (`/` separators, no `.` segments), or null for a
 * directory entry. Throws `unsafe_path` for absolute paths, drive letters, `..` segments and NUL.
 */
export function normalisePath(raw: string): string | null {
  const name = raw.replace(/\\/g, '/');
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\0')) throw new ModZipError('unsafe_path', JSON.stringify(raw));
  const parts: string[] = [];
  for (const part of name.split('/')) {
    if (part === '..') throw new ModZipError('unsafe_path', JSON.stringify(raw));
    if (part !== '' && part !== '.') parts.push(part);
  }
  if (parts.length === 0 || name.endsWith('/')) return null;
  return parts.join('/');
}

function decodeText(path: string, bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ModZipError('bad_encoding', path);
  }
}

function parseJson(path: string, bytes: Uint8Array, code: 'bad_json' | 'bad_manifest'): unknown {
  const text = decodeText(path, bytes);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new ModZipError(code, `${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

interface Listing {
  /** Archive name → normalised path, for the entries kept. */
  paths: Map<string, string>;
}

/** Validates the central directory (entry count, paths, declared sizes) without inflating anything. */
function list(bytes: Uint8Array, limits: ZipLimits): Listing {
  const raw: string[] = [];
  let entries = 0;
  let unpacked = 0;
  try {
    unzipSync(bytes, {
      filter(f) {
        if (++entries > limits.maxEntries) throw new ModZipError('too_many_entries', `more than ${limits.maxEntries} entries`);
        unpacked += f.originalSize;
        if (unpacked > limits.maxUnpackedBytes)
          throw new ModZipError('too_large', `more than ${limits.maxUnpackedBytes} bytes once unpacked`);
        raw.push(f.name);
        return false;
      },
    });
  } catch (err) {
    if (err instanceof ModZipError) throw err;
    throw new ModZipError('not_zip', err instanceof Error ? err.message : String(err));
  }
  const paths = new Map<string, string>();
  for (const name of raw) {
    const path = normalisePath(name);
    if (path !== null && !JUNK.test(path)) paths.set(name, path);
  }
  // A single top-level folder wrapping everything (as zipping a folder makes) is stripped.
  const all = [...paths.values()];
  if (!all.includes(MANIFEST) && all.length > 0) {
    const first = all[0]!.split('/')[0]!;
    if (all.every((p) => p.startsWith(`${first}/`)))
      for (const [name, p] of paths) paths.set(name, p.slice(first.length + 1));
  }
  return { paths };
}

/** Unpacks and validates a mod zip. Throws `ModZipError` with a readable message; never anything else. */
export function readModZip(bytes: Uint8Array, limits: ZipLimits = ZIP_LIMITS): ModPackage {
  if (bytes.length > limits.maxBytes) throw new ModZipError('too_large', `${bytes.length} bytes; the limit is ${limits.maxBytes}`);
  const { paths } = list(bytes, limits);
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: (f) => paths.has(f.name) });
  } catch (err) {
    throw new ModZipError('not_zip', err instanceof Error ? err.message : String(err));
  }
  const byPath = new Map<string, Uint8Array>();
  for (const [name, content] of Object.entries(files)) byPath.set(paths.get(name)!, content);

  const manifestBytes = byPath.get(MANIFEST);
  if (manifestBytes === undefined) throw new ModZipError('no_manifest', 'mod.json must be at the top of the zip (or of its only folder)');
  let manifest: ModManifest;
  try {
    manifest = parseManifest(parseJson(MANIFEST, manifestBytes, 'bad_manifest'));
  } catch (err) {
    if (err instanceof ManifestError) throw new ModZipError('bad_manifest', err.message);
    throw err;
  }

  let scriptPath: string | null = null;
  if (manifest.entry !== undefined) {
    scriptPath = normalisePath(manifest.entry);
    if (scriptPath === null || !byPath.has(scriptPath)) throw new ModZipError('bad_manifest', `entry "${manifest.entry}" is not in the zip`);
  } else if (byPath.has(DEFAULT_SCRIPT)) scriptPath = DEFAULT_SCRIPT;

  const pkg: ModPackage = { manifest, data: {}, lang: {}, assets: {}, sprites: [], hasScript: scriptPath !== null, skipped: [] };
  for (const [path, content] of byPath) {
    if (path === scriptPath) pkg.script = decodeText(path, content);
    else if (path.startsWith('data/') && path.endsWith('.json')) pkg.data[path] = parseJson(path, content, 'bad_json');
    else if (path.startsWith('assets/')) pkg.assets[path] = content;
    else if (path.startsWith('sprites/')) {
      if (!isSpritePath(path)) pkg.skipped.push(`${path}: ${NOT_A_SPRITE_PATH}`);
      else if (content.length > SPRITE_LIMITS.maxBytes)
        pkg.skipped.push(`${path}: larger than ${SPRITE_LIMITS.maxBytes / 1024} KB, the limit for a sprite file; the file is skipped`);
      else pkg.sprites.push({ path, text: decodeText(path, content) });
    }
    else if (/^lang\/[^/]+\.json$/.test(path)) {
      const locale = path.slice('lang/'.length, -'.json'.length);
      if (!LOCALE_PATTERN.test(locale)) {
        pkg.skipped.push(`${path}: "${locale}" is not a language code (such as en or pt-BR); the file is skipped`);
        continue;
      }
      const strings = parseJson(path, content, 'bad_json');
      if (typeof strings !== 'object' || strings === null || Array.isArray(strings) || Object.values(strings).some((s) => typeof s !== 'string'))
        throw new ModZipError('bad_json', `${path}: a lang file must map keys to strings`);
      pkg.lang[locale] = strings as Record<string, string>;
    }
  }
  pkg.skipped.sort();
  pkg.sprites.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return pkg;
}

export interface PackageSummary {
  /** Content kind → number of entries the mod adds. */
  adds: Record<string, number>;
  /** Entries of other mods it patches, in file order. */
  patches: Id[];
  hasScript: boolean;
  /**
   * Files the zip reader skipped, then problems found against the registries as they are now (unknown kinds, unknown
   * patch targets, malformed entries), then problems in its sprite files (`<path>:<line>: <message>`).
   */
  problems: string[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What installing `p` would do, for the install dialog. Tag files are not counted; each sprite file counts as one `sprites`. */
export function describePackage(p: ModPackage, regs: Registries): PackageSummary {
  const out: PackageSummary = { adds: {}, patches: [], hasScript: p.hasScript, problems: [...p.skipped] };
  const modId = p.manifest.id;
  for (const file of Object.keys(p.data).sort()) {
    const parts = file.slice('data/'.length).split('/');
    const kind = parts[0]!;
    if (parts.length < 2) {
      out.problems.push(`${file}: ${NO_KIND_FOLDER}`);
      continue;
    }
    if (kind === 'tags') continue;
    const known = regs.has(kind);
    if (!known) out.problems.push(`${file}: unknown content kind "${kind}"`);
    const content = p.data[file];
    for (const entry of Array.isArray(content) ? content : [content]) {
      if (isObject(entry) && typeof entry.id === 'string') out.adds[kind] = (out.adds[kind] ?? 0) + 1;
      else if (isObject(entry) && typeof entry.patch === 'string') {
        const target = qualify(modId, entry.patch);
        out.patches.push(target);
        const ns = parseId(target)?.ns;
        if (known && ns !== undefined && ns !== modId && !regs.get(kind).has(target)) out.problems.push(`${file}: patches unknown ${kind} "${target}"`);
      } else out.problems.push(`${file}: an entry needs "id" or "patch"`);
    }
  }
  if (p.sprites.length > 0) out.adds[SPRITE_KINDS.sprites] = (out.adds[SPRITE_KINDS.sprites] ?? 0) + p.sprites.length;
  out.problems.push(...describeSprites(p.sprites, modId, regs));
  return out;
}
