/** The built-in `core` mod, assembled from its own files the same way an installed mod is from a zip. */

import type { LoadedMod, ModManifest } from '@openascii/sdk';
import main from './main';

const manifest = import.meta.glob<ModManifest>('./mod.json', { eager: true, import: 'default' })['./mod.json']!;
const files = import.meta.glob('./data/**/*.json', { eager: true, import: 'default' });

/** Data files keyed as inside a mod zip: `data/<kind>/<file>.json`. */
const data: Record<string, unknown> = {};
for (const [path, content] of Object.entries(files)) data[path.slice('./'.length)] = content;

export type { LoadedMod };

export const coreMod: LoadedMod = { manifest, data, entry: main, builtIn: true };
