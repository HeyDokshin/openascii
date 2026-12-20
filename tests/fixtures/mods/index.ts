/**
 * Mod zip fixtures, built in memory with fflate: `valid-data`, `valid-script`, `bad-manifest`,
 * `traversal`, `throws-on-load`, `not-a-zip`. Plus helpers to build other zips in tests.
 */

import { strToU8, zipSync, type Zippable } from 'fflate';
import type { ModEntry } from '../../../src/sdk/index';

export const json = (v: unknown): Uint8Array => strToU8(JSON.stringify(v));

export function manifest(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, name: `Mod ${id}`, version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '^0.1.0' }, ...extra };
}

export const zip = (files: Zippable): Uint8Array => zipSync(files);

/** A damage type (acid) with its damage and resistance stats, its name in English, and a tag on its stats. */
const validData = (): Uint8Array =>
  zip({
    'mod.json': json(manifest('valid_data', { version: '1.2.0', author: 'Tester', description: 'Adds acid damage.' })),
    'data/damage_types/acid.json': json([{ id: 'acid', name: 'Acid', color: '#9ab040' }]),
    'data/stats/acid.json': json([
      { id: 'damage_acid', base: 0, min: 0, tags: ['#valid_data:acid'] },
      { id: 'resist_acid', base: 0, tags: ['#valid_data:acid'] },
    ]),
    'lang/en.json': json({ 'damage_types.acid.name': 'Acid' }),
  });

export const FIXTURES = {
  'valid-data': validData,
  'valid-script': (): Uint8Array =>
    zip({
      'mod.json': json(manifest('valid_script')),
      'main.js': strToU8('export default function main(api) { api.effects.register("idle", () => {}); }'),
    }),
  'bad-manifest': (): Uint8Array => zip({ 'mod.json': json({ id: 'Not A Valid Id', name: '', version: 'one' }) }),
  traversal: (): Uint8Array => zip({ 'mod.json': json(manifest('traversal')), '../evil.json': json({}) }),
  'throws-on-load': (): Uint8Array =>
    zip({
      'mod.json': json(manifest('throws_on_load')),
      'main.js': strToU8('export default function main() { throw new Error("boom at load"); }'),
    }),
  'not-a-zip': (): Uint8Array => strToU8('this is plain text, not a zip archive'),
} as const;

/** Imports a mod script the way the app does, but from a data: URL (Node has no Blob URL imports). */
export async function importForTests(source: string): Promise<ModEntry> {
  const m = (await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`)) as { default?: unknown };
  if (typeof m.default !== 'function') throw new Error('the script has no default export function');
  return m.default as ModEntry;
}
