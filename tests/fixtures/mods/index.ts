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

/** An enemy in `#core:mire_enemies`, and a heavy mire segment that spawns from that tag. */
const validData = (): Uint8Array =>
  zip({
    'mod.json': json(manifest('valid_data', { version: '1.2.0', author: 'Tester', description: 'Adds a mudling to the Mire.' })),
    'data/enemies/mudling.json': json([
      { id: 'mudling', glyph: 'm', hp: 9, speed: 0, contactDamage: 4, xp: 1, coin: 1, behavior: 'core:march', tags: ['#core:mire_enemies'] },
    ]),
    'data/segments/mud.json': json({
      id: 'mud_rush',
      length: 40,
      weight: 1000,
      minDifficulty: 0,
      tags: ['#core:mire_segments'],
      spawns: Array.from({ length: 10 }, (_, i) => ({ at: i * 4, lane: 'any', ref: '#core:mire_enemies', kind: 'enemy' })),
    }),
    'lang/en.json': json({ 'enemies.mudling.name': 'Mudling' }),
  });

export const FIXTURES = {
  'valid-data': validData,
  'valid-script': (): Uint8Array =>
    zip({
      'mod.json': json(manifest('valid_script')),
      'main.js': strToU8('export default function main(api) { api.registries.add("behaviors", "idle", () => {}); }'),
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
