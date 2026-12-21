/**
 * Mods' sprite models (`sprites/<name>.sprite`) and the registry kinds of the sprite engine: `sprites`,
 * `palettes`, `emitters`, `sprite_effects` and `tweens`. Sprite files are untrusted text: parsing never throws,
 * problems are reported per file with their line, and a model that cannot be read is registered as the
 * fallback block so whatever uses it still draws something.
 *
 * Ids: `sprites/<name>.sprite` of mod `m` is `m:<name>`; `sprites/<other>/<name>.sprite` replaces mod `<other>`'s
 * model `<other>:<name>` (a reskin) until the replacing mod is unloaded. The problems of each file are kept per
 * sprite id and mod, so the ones shown for an id are those of the file it is drawn from now.
 */

import { z } from 'zod';
import { parseId, type Id } from '../ids';
import type { Registries, Registry } from '../registry';
import type { SpriteEffectDef } from '../sprites/effects';
import { fallbackModel, isSpriteModel, type SpriteModel, type SpriteProblem } from '../sprites/model';
import { PaletteDefSchema } from '../sprites/palette';
import { parseSprite } from '../sprites/parse';
import { EmitterDefSchema } from '../sprites/particles';
import { TweenPresetSchema } from '../sprites/tween';
import type { DataError } from './data';

/** Registry kind names of the sprite engine. */
export const SPRITE_KINDS = Object.freeze({
  sprites: 'sprites',
  palettes: 'palettes',
  emitters: 'emitters',
  effects: 'sprite_effects',
  tweens: 'tweens',
});

/** A `.sprite` file of a mod, by its path inside the mod. */
export interface SpriteFile {
  path: string;
  text: string;
}

/** `sprites/<name>.sprite`, or `sprites/<mod>/<name>.sprite` (replacing mod `<mod>`'s model). */
const SPRITE_PATH = /^sprites\/(?:([^/]+)\/)?([^/]+)\.sprite$/;

/** Whether `path` (inside a mod) is where a sprite file goes. */
export const isSpritePath = (path: string): boolean => SPRITE_PATH.test(path);

/** Why a file under `sprites/` that is not a sprite file is skipped. */
export const NOT_A_SPRITE_PATH = "sprite files go in sprites/<name>.sprite (or sprites/<mod>/<name>.sprite to replace another mod's); the file is skipped";

export const SpriteModelSchema = z.custom<SpriteModel>(isSpriteModel, 'models come from sprites/<name>.sprite files, not from data files or scripts');

export const SpriteEffectSchema = z.custom<SpriteEffectDef>((v) => {
  if (typeof v !== 'object' || v === null) return false;
  const d = v as Partial<SpriteEffectDef>;
  return typeof d.apply === 'function' && (d.glyph === undefined || typeof d.glyph === 'function') && Number.isInteger(d.ticks) && d.ticks! >= 0;
}, 'a sprite effect needs apply(code, fg, cell, t, param, role), an optional glyph(code, cell, t, param) and whole ticks >= 0');

/** Defines the sprite engine's registry kinds if absent. Idempotent. */
export function defineSpriteRegistries(regs: Registries): void {
  const define = (kind: string, schema: z.ZodType): void => {
    if (!regs.has(kind)) regs.define(kind, schema);
  };
  define(SPRITE_KINDS.sprites, SpriteModelSchema);
  define(SPRITE_KINDS.palettes, PaletteDefSchema);
  define(SPRITE_KINDS.emitters, EmitterDefSchema);
  define(SPRITE_KINDS.effects, SpriteEffectSchema);
  define(SPRITE_KINDS.tweens, TweenPresetSchema);
}

interface Library {
  /** Sprite id → mod → the problems of that mod's file for it. */
  problems: Map<Id, Map<string, SpriteProblem[]>>;
  /** Changes whenever a sprite is added, replaced or removed. */
  revision: number;
}

const libraries = new WeakMap<Registries, Library>();

function library(regs: Registries): Library {
  let lib = libraries.get(regs);
  if (lib === undefined) libraries.set(regs, (lib = { problems: new Map(), revision: 0 }));
  return lib;
}

/** Where a sprite file's model goes: its id, or why it cannot have one. */
function spriteTarget(modId: string, path: string): { id: Id; ns: string; name: string } | { error: string } {
  const m = SPRITE_PATH.exec(path);
  if (m === null) return { error: NOT_A_SPRITE_PATH };
  const ns = m[1] ?? modId;
  const name = m[2]!;
  const id = `${ns}:${name}` as Id;
  if (parseId(id) === null)
    return { error: `"${m[1] !== undefined ? `${m[1]}/${name}` : name}" cannot name a sprite: use lowercase letters, digits and _ (the file name is its id)` };
  return { id, ns, name };
}

const lineMessage = (p: SpriteProblem): string => (p.line > 0 ? `line ${p.line}: ${p.message}` : p.message);
const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Parses and registers one file; returns the parser's problems, and every problem as a data error. */
function applyOne(reg: Registry<SpriteModel>, lib: Library, modId: string, file: SpriteFile, errors: DataError[]): SpriteProblem[] {
  const target = spriteTarget(modId, file.path);
  if ('error' in target) {
    errors.push({ file: file.path, message: target.error });
    return [];
  }
  const { model, problems } = parseSprite(file.text, file.path);
  for (const p of problems) errors.push({ file: file.path, message: lineMessage(p) });
  if (model === null) errors.push({ file: file.path, message: 'the model could not be read; it is drawn as a block of "?"' });
  const value = model ?? fallbackModel(target.name);
  try {
    if (target.ns !== modId && !reg.has(target.id)) throw new Error(`cannot replace unknown sprite "${target.id}"`);
    if (reg.has(target.id)) reg.replace(target.id, value, modId);
    else reg.add(target.id, value, modId);
  } catch (e) {
    errors.push({ file: file.path, message: errMessage(e) });
    return problems;
  }
  let byMod = lib.problems.get(target.id);
  if (byMod === undefined) lib.problems.set(target.id, (byMod = new Map()));
  if (problems.length > 0) byMod.set(modId, problems);
  else byMod.delete(modId);
  return problems;
}

/** Parses `files` (in path order) and registers their models as `modId`'s. Never throws. */
export function applySprites(regs: Registries, modId: string, files: readonly SpriteFile[]): DataError[] {
  defineSpriteRegistries(regs);
  const reg = regs.get<SpriteModel>(SPRITE_KINDS.sprites);
  const lib = library(regs);
  const errors: DataError[] = [];
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) applyOne(reg, lib, modId, f, errors);
  lib.revision++;
  return errors;
}

/** Re-reads one of `modId`'s sprite files (live editing): replaces its model in place. Returns the parser's problems. */
export function updateSprite(regs: Registries, modId: string, file: SpriteFile): SpriteProblem[] {
  defineSpriteRegistries(regs);
  const lib = library(regs);
  const errors: DataError[] = [];
  const problems = applyOne(regs.get<SpriteModel>(SPRITE_KINDS.sprites), lib, modId, file, errors);
  lib.revision++;
  if (problems.length === 0 && errors.length > 0) throw new Error(errors.map((e) => e.message).join('; '));
  return problems;
}

/** Forgets the problems of `modId`'s sprite files (its models leave with `Registries.removeSource`). */
export function removeSprites(regs: Registries, modId: string): void {
  const lib = library(regs);
  for (const [id, byMod] of lib.problems) if (byMod.delete(modId) && byMod.size === 0) lib.problems.delete(id);
  lib.revision++;
}

/** The problems of the file sprite `id` is drawn from now (empty when none or the id is unknown). */
export function spriteProblemsOf(regs: Registries, id: Id): readonly SpriteProblem[] {
  if (!regs.has(SPRITE_KINDS.sprites)) return [];
  const sources = regs.get(SPRITE_KINDS.sprites).sourcesOf(id);
  const current = sources[sources.length - 1];
  return (current !== undefined ? library(regs).problems.get(id)?.get(current) : undefined) ?? [];
}

/** The problems of every sprite file of the loaded mods. */
export function spriteProblems(regs: Registries): SpriteProblem[] {
  const out: SpriteProblem[] = [];
  for (const byMod of library(regs).problems.values()) for (const list of byMod.values()) out.push(...list);
  return out;
}

/** Changes whenever sprites are loaded, updated or removed. */
export const spriteRevision = (regs: Registries): number => library(regs).revision;

/** A zip's sprite files as the install dialog lists them: problems `<path>:<line>: <message>`. */
export function describeSprites(files: readonly SpriteFile[], modId: string, regs: Registries): string[] {
  const out: string[] = [];
  const known = regs.has(SPRITE_KINDS.sprites) ? regs.get(SPRITE_KINDS.sprites) : undefined;
  for (const f of files) {
    const target = spriteTarget(modId, f.path);
    if ('error' in target) {
      out.push(`${f.path}: ${target.error}`);
      continue;
    }
    if (target.ns !== modId && known !== undefined && !known.has(target.id)) out.push(`${f.path}: replaces unknown sprite "${target.id}"`);
    for (const p of parseSprite(f.text, f.path).problems) out.push(p.line > 0 ? `${f.path}:${p.line}: ${p.message}` : `${f.path}: ${p.message}`);
  }
  return out;
}
