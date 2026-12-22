/** The built-in `core` mod, assembled from its own files the same way an installed mod is from a zip. */

import { encode, type Id, type LoadedMod, type ModManifest } from '@openascii/sdk';
import { allAuto } from './game/autoUse';
import { ownsAll } from './game/conveniences';
import { HeroSaveDef, newCompanion, newHero } from './game/hero';
import main from './main';
import { spriteFiles } from './sprites';

const manifest = import.meta.glob<ModManifest>('./mod.json', { eager: true, import: 'default' })['./mod.json']!;
const files = import.meta.glob('./data/**/*.json', { eager: true, import: 'default' });
const langFiles = import.meta.glob<Record<string, string>>('./lang/*.json', { eager: true, import: 'default' });

/** Data files keyed as inside a mod zip: `data/<kind>/<file>.json`. */
const data: Record<string, unknown> = {};
for (const [path, content] of Object.entries(files)) data[path.slice('./'.length)] = content;

/** Strings by locale, as from a zip's `lang/<locale>.json`. */
const lang: Record<string, Record<string, string>> = {};
for (const [path, table] of Object.entries(langFiles)) lang[path.slice('./lang/'.length, -'.json'.length)] = table;

export type { LoadedMod };

export const coreMod: LoadedMod = { manifest, data, lang, sprites: spriteFiles.map((f) => ({ ...f })), entry: main, builtIn: true };

/**
 * A hero of `level` with `gold`, every convenience owned and auto-use on, sworn to `companion` (a `companions` id, no ranks) when given, as a character slot
 * stores it: for the dev path `?debug&delve=…&level=N&gold=N&companion=<id>` (`src/app/main.ts`), never saved. The
 * gold is made to fit the purse the way a loaded hero's is.
 */
export const devHero = (level: number, gold = 0, companion: Id | null = null) => encode(HeroSaveDef, { ...newHero(), level, gold, auto: allAuto(), conveniences: ownsAll(), companion: { ...newCompanion(), id: companion } });
