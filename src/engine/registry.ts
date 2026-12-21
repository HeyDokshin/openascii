import type { z } from 'zod';
import { isTag, parseId } from './ids';
import type { Id, Tag } from './ids';

export interface PatchOps {
  set?: Record<string, unknown>;
  append?: Record<string, unknown[]>;
  remove?: Record<string, unknown[]>;
}

export class RegistryError extends Error {
  constructor(
    message: string,
    readonly id: string,
    readonly issues: readonly unknown[] = [],
  ) {
    super(message);
    this.name = 'RegistryError';
  }
}

/** Keys that can reach the prototype chain; never accepted from patch ops or mod data. */
export const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

export class Registry<T> {
  private readonly entries = new Map<Id, T>();
  private readonly sources = new Map<Id, string[]>();
  /** Entries `replace`d by later sources: each layer is the replacing source and the value it replaced. */
  private readonly replaced = new Map<Id, { source: string; prev: T }[]>();
  private readonly tags = new Map<Tag, Id[]>();
  /** tag → id → the sources that gave that id the tag. */
  private readonly tagSources = new Map<Tag, Map<Id, string[]>>();
  private readonly tagCache = new Map<Tag, readonly Id[]>();
  private idList: readonly Id[] | null = null;
  private frozen = false;

  constructor(readonly kind: string, private readonly schema: z.ZodType<T>) {}

  add(id: Id, value: unknown, source: string): void {
    this.mutable(id);
    this.checkId(id);
    if (this.entries.has(id)) throw new RegistryError(`${this.kind} "${id}" already exists (added by ${this.sources.get(id)![0]})`, id);
    this.entries.set(id, this.validate(id, value));
    this.sources.set(id, [source]);
    this.invalidate();
  }

  patch(id: Id, ops: PatchOps, source: string): void {
    this.mutable(id);
    this.checkId(id);
    const cur = this.entries.get(id);
    if (cur === undefined) throw new RegistryError(`cannot patch unknown ${this.kind} "${id}"`, id);
    for (const part of [ops.set, ops.append, ops.remove]) {
      for (const k of Object.keys(part ?? {})) {
        if (UNSAFE_KEYS.has(k)) throw new RegistryError(`patch of ${this.kind} "${id}" uses the forbidden key "${k}"`, id);
      }
    }
    // Spread defines own properties (never calls prototype setters); unsafe keys were rejected above.
    const next: Record<string, unknown> = { ...(cur as Record<string, unknown>), ...ops.set };
    for (const [k, items] of Object.entries(ops.append ?? {})) {
      const base = next[k];
      next[k] = [...(Array.isArray(base) ? base : []), ...items];
    }
    for (const [k, items] of Object.entries(ops.remove ?? {})) {
      const base = next[k];
      if (Array.isArray(base)) next[k] = base.filter((x) => !items.some((r) => deepEqual(x, r)));
    }
    this.entries.set(id, this.validate(id, next));
    this.sources.get(id)!.push(source);
  }

  /**
   * Swaps entry `id` for `value`, recorded as `source`'s. `removeSource(source)` brings back
   * the value it replaced; removing the source that added the entry removes it with every replacement. The source
   * that added the entry updates it in place (under later replacements, the value they would give back).
   */
  replace(id: Id, value: unknown, source: string): void {
    this.mutable(id);
    this.checkId(id);
    const cur = this.entries.get(id);
    if (cur === undefined) throw new RegistryError(`cannot replace unknown ${this.kind} "${id}"`, id);
    const next = this.validate(id, value);
    const srcs = this.sources.get(id)!;
    if (source === srcs[0]) {
      // The adder updates its own entry; under later replacements, the value they would hand back.
      const below = this.replaced.get(id)?.[0];
      if (below === undefined) this.entries.set(id, next);
      else below.prev = next;
      return;
    }
    let layers = this.replaced.get(id);
    if (layers === undefined) this.replaced.set(id, (layers = []));
    layers.push({ source, prev: cur });
    this.entries.set(id, next);
    srcs.push(source);
  }

  /** Gives `ids` the tag `tag`, recorded as given by `source` (so `removeSource` can take it back). */
  tag(tag: Tag, ids: Id[], source: string): void {
    this.mutable(tag);
    if (!isTag(tag)) throw new RegistryError(`invalid tag "${tag}"`, tag);
    for (const id of ids) this.checkId(id);
    const cur = this.tags.get(tag) ?? [];
    let given = this.tagSources.get(tag);
    if (given === undefined) this.tagSources.set(tag, (given = new Map()));
    for (const id of ids) {
      if (!cur.includes(id)) cur.push(id);
      const by = given.get(id);
      if (by === undefined) given.set(id, [source]);
      else if (!by.includes(source)) by.push(source);
    }
    this.tags.set(tag, cur);
    this.tagCache.delete(tag);
  }

  get(id: Id): T | undefined { return this.entries.get(id); }
  has(id: Id): boolean { return this.entries.has(id); }

  ids(): readonly Id[] {
    return (this.idList ??= [...this.entries.keys()]);
  }

  byTag(tag: Tag): readonly Id[] {
    let hit = this.tagCache.get(tag);
    if (!hit) {
      hit = (this.tags.get(tag) ?? []).filter((id) => this.entries.has(id));
      this.tagCache.set(tag, hit);
    }
    return hit;
  }

  resolve(ref: Id | Tag): readonly Id[] {
    if (isTag(ref)) return this.byTag(ref);
    return this.entries.has(ref) ? [ref] : [];
  }

  sourcesOf(id: Id): readonly string[] { return this.sources.get(id) ?? []; }

  /**
   * Removes every entry that `source` added (and those ids from all tag lists), every tag membership
   * `source` gave that no other source also gave, and every `replace` it made. Limitation: patches that `source` applied to entries
   * added by other sources stay.
   */
  removeSource(source: string): void {
    this.mutable(source);
    const doomed = new Set<Id>();
    for (const [id, srcs] of this.sources) if (srcs[0] === source) doomed.add(id);
    for (const id of doomed) {
      this.entries.delete(id);
      this.sources.delete(id);
      this.replaced.delete(id);
    }
    for (const [id, layers] of this.replaced) {
      for (let k = layers.length - 1; k >= 0; k--) {
        if (layers[k]!.source !== source) continue;
        // The newest layer gives the current value back; an older one hands its value to the layer above it.
        if (k === layers.length - 1) this.entries.set(id, layers[k]!.prev);
        else layers[k + 1]!.prev = layers[k]!.prev;
        layers.splice(k, 1);
        const srcs = this.sources.get(id)!;
        srcs.splice(srcs.lastIndexOf(source), 1);
      }
      if (layers.length === 0) this.replaced.delete(id);
    }
    let changed = doomed.size > 0;
    for (const [tag, ids] of this.tags) {
      const given = this.tagSources.get(tag)!;
      const kept = ids.filter((id) => {
        const by = given.get(id)!;
        const rest = by.filter((s) => s !== source);
        if (doomed.has(id) || rest.length === 0) {
          given.delete(id);
          return false;
        }
        if (rest.length !== by.length) given.set(id, rest);
        return true;
      });
      if (kept.length !== ids.length) {
        this.tags.set(tag, kept);
        changed = true;
      }
    }
    if (changed) this.invalidate();
  }

  freeze(): void { this.frozen = true; }

  private mutable(what: string): void {
    if (this.frozen) throw new RegistryError(`${this.kind} registry is frozen; cannot modify "${what}"`, what);
  }

  private checkId(id: string): void {
    if (!parseId(id)) throw new RegistryError(`invalid ${this.kind} id "${id}"`, id);
  }

  private validate(id: Id, value: unknown): T {
    const r = this.schema.safeParse(value);
    if (!r.success) {
      const detail = r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
      throw new RegistryError(`invalid ${this.kind} "${id}": ${detail}`, id, r.error.issues);
    }
    return r.data;
  }

  /** Adds can change which tagged ids exist, so cached tag results go stale. */
  private invalidate(): void {
    this.idList = null;
    this.tagCache.clear();
  }
}

export class Registries {
  private readonly map = new Map<string, Registry<unknown>>();

  define<T>(kind: string, schema: z.ZodType<T>): Registry<T> {
    if (this.map.has(kind)) throw new Error(`registry kind "${kind}" already defined`);
    const r = new Registry<T>(kind, schema);
    this.map.set(kind, r as Registry<unknown>);
    return r;
  }

  get<T>(kind: string): Registry<T> {
    const r = this.map.get(kind);
    if (!r) throw new Error(`unknown registry kind "${kind}"`);
    return r as Registry<T>;
  }

  has(kind: string): boolean { return this.map.has(kind); }

  kinds(): string[] { return [...this.map.keys()]; }

  /** `Registry.removeSource` on every kind (same limitation: patches are not reverted). */
  removeSource(source: string): void {
    for (const r of this.map.values()) r.removeSource(source);
  }
}
