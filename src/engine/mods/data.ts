/**
 * Mod data files → registries, and the effects pipeline that runs data-declared effects.
 *
 * Mod data is untrusted: every problem is reported per entry and never throws.
 */

import { z } from 'zod';
import { isTag, parseId, qualify, type Id, type Tag } from '../ids';
import { UNSAFE_KEYS, type PatchOps, type Registries, type Registry } from '../registry';
import type { EffectHandler, World } from '../../sdk/index';

/** Why a `.json` file directly under `data/` is not applied. */
export const NO_KIND_FOLDER = 'is not in a content kind folder; data files go in data/<kind>/ (e.g. data/enemies/)';

export interface DataError {
  file: string;
  message: string;
}

const IdString = z.string().refine((s) => parseId(s) !== null, 'must be a qualified id like "namespace:name"');

export const EffectSpecSchema = z.object({
  effect: IdString.transform((s) => s as Id),
  params: z.unknown().optional(),
});
export type EffectSpec = z.infer<typeof EffectSpecSchema>;

const PatchOpsSchema = z.strictObject({
  patch: z.string(),
  set: z.record(z.string(), z.unknown()).optional(),
  append: z.record(z.string(), z.array(z.unknown())).optional(),
  remove: z.record(z.string(), z.array(z.unknown())).optional(),
});

const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function unsafeKey(o: Record<string, unknown>): string | undefined {
  return Object.keys(o).find((k) => UNSAFE_KEYS.has(k));
}

function opsUnsafeKey(o: Record<string, unknown>): string | undefined {
  for (const part of ['set', 'append', 'remove']) {
    const v = o[part];
    if (isPlainObject(v)) {
      const k = unsafeKey(v);
      if (k !== undefined) return k;
    }
  }
  return unsafeKey(o);
}

function applyEntry(reg: Registry<unknown>, kind: string, modId: string, entry: unknown): void {
  if (!isPlainObject(entry)) throw new Error(`a ${kind} entry must be an object`);
  const hasId = 'id' in entry;
  const hasPatch = 'patch' in entry;
  if (hasId === hasPatch) throw new Error(`a ${kind} entry needs exactly one of "id" or "patch"`);
  const bad = opsUnsafeKey(entry);
  if (bad !== undefined) throw new Error(`forbidden key "${bad}"`);

  if (hasPatch) {
    const parsed = PatchOpsSchema.safeParse(entry);
    if (!parsed.success) throw new Error(`invalid patch: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`);
    const { patch, ...ops } = parsed.data;
    const target = qualify(modId, patch);
    if (!parseId(target)) throw new Error(`invalid patch target "${patch}"`);
    if (!reg.has(target)) throw new Error(`cannot patch unknown ${kind} "${target}"`);
    reg.patch(target, ops as PatchOps, modId);
    return;
  }

  const { id: rawId, ...fields } = entry;
  if (typeof rawId !== 'string') throw new Error('"id" must be a string');
  const tags = entryTags(entry);
  const id = qualify(modId, rawId);
  const parsed = parseId(id);
  if (!parsed) throw new Error(`invalid id "${rawId}"`);
  if (parsed.ns !== modId) throw new Error(`mod "${modId}" cannot add "${id}" outside its own namespace`);
  reg.add(id, fields, modId);
  for (const tag of tags) reg.tag(tag, [id], modId);
}

/** The entry's top-level `tags` (tag strings the entry joins), validated; absent → none. */
function entryTags(entry: Record<string, unknown>): Tag[] {
  const raw = entry.tags;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('"tags" must be an array of tags like "#namespace:name"');
  for (const t of raw) if (typeof t !== 'string' || !isTag(t)) throw new Error(`invalid tag ${JSON.stringify(t)}; use "#namespace:name"`);
  return raw as Tag[];
}

function applyTags(reg: Registry<unknown>, modId: string, content: unknown, errors: DataError[], file: string): void {
  if (!isPlainObject(content)) {
    errors.push({ file, message: 'a tags file must be an object of tag → [ids]' });
    return;
  }
  for (const [rawTag, rawIds] of Object.entries(content)) {
    try {
      if (UNSAFE_KEYS.has(rawTag)) throw new Error(`forbidden key "${rawTag}"`);
      if (!rawTag.startsWith('#')) throw new Error(`tag "${rawTag}" must start with "#"`);
      const tag = `#${qualify(modId, rawTag.slice(1))}` as Tag;
      if (!isTag(tag)) throw new Error(`invalid tag "${rawTag}"`);
      if (!Array.isArray(rawIds) || rawIds.some((x) => typeof x !== 'string')) throw new Error(`tag "${rawTag}" must list id strings`);
      const ids = (rawIds as string[]).map((s) => qualify(modId, s));
      const badId = ids.find((id) => !parseId(id));
      if (badId !== undefined) throw new Error(`tag "${rawTag}" lists invalid id "${badId}"`);
      reg.tag(tag, ids, modId);
    } catch (e) {
      errors.push({ file, message: errMessage(e) });
    }
  }
}

/**
 * `data/<kind>/**.json` holds one entry or an array of entries (`{id,…}` adds, `{patch,…}` patches);
 * `data/tags/<kind>.json` maps tags to ids. Entry files apply first, in sorted path order, then tag files.
 * A `.json` file directly under `data/` is an error; anything else in `files` is ignored.
 */
export function applyData(regs: Registries, modId: string, files: Record<string, unknown>): { errors: DataError[] } {
  const errors: DataError[] = [];
  const entryFiles: { file: string; kind: string }[] = [];
  const tagFiles: { file: string; kind: string }[] = [];
  for (const file of Object.keys(files).sort()) {
    if (!file.startsWith('data/') || !file.endsWith('.json')) continue;
    const parts = file.slice('data/'.length).split('/');
    const kind = parts[0]!;
    if (parts.length < 2) errors.push({ file, message: NO_KIND_FOLDER });
    else if (kind === 'tags') {
      if (parts.length === 2) tagFiles.push({ file, kind: parts[1]!.slice(0, -'.json'.length) });
    } else entryFiles.push({ file, kind });
  }

  const registryFor = (file: string, kind: string): Registry<unknown> | undefined => {
    if (regs.has(kind)) return regs.get(kind);
    errors.push({ file, message: `unknown content kind "${kind}"` });
    return undefined;
  };

  for (const { file, kind } of entryFiles) {
    const reg = registryFor(file, kind);
    if (!reg) continue;
    const content = files[file];
    const entries = Array.isArray(content) ? content : [content];
    for (const entry of entries) {
      try {
        applyEntry(reg, kind, modId, entry);
      } catch (e) {
        errors.push({ file, message: errMessage(e) });
      }
    }
  }
  for (const { file, kind } of tagFiles) {
    const reg = registryFor(file, kind);
    if (reg) applyTags(reg, modId, files[file], errors, file);
  }
  return { errors };
}

const reported = new WeakMap<Registry<EffectHandler>, Set<string>>();

function reportOnce(handlers: Registry<EffectHandler>, key: string, message: string): void {
  let seen = reported.get(handlers);
  if (seen === undefined) reported.set(handlers, (seen = new Set()));
  if (seen.has(key)) return;
  seen.add(key);
  console.warn(message);
}

/** Runs `specs` in order against `target`. Unknown effect ids and throwing handlers are logged once per id and skipped. */
export function applyEffects(
  w: World,
  target: number,
  specs: readonly EffectSpec[],
  stacks: number,
  handlers: Registry<EffectHandler>,
): void {
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i]!;
    const handler = handlers.get(spec.effect);
    if (handler === undefined) {
      reportOnce(handlers, `unknown:${spec.effect}`, `unknown effect "${spec.effect}" skipped`);
      continue;
    }
    try {
      handler(w, target, spec.params, stacks);
    } catch (e) {
      reportOnce(handlers, `throw:${spec.effect}`, `effect "${spec.effect}" threw: ${errMessage(e)}`);
    }
  }
}
