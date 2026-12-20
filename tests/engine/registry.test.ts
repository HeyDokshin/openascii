import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Registries, Registry, RegistryError } from '../../src/engine/registry';
import type { Id, Tag } from '../../src/engine/ids';

const schema = z.object({ hp: z.number(), drops: z.array(z.string()).default([]) });
const mk = () => new Registry<z.infer<typeof schema>>('enemy', schema);
const A = 'core:a' as Id, B = 'core:b' as Id, C = 'core:c' as Id;

describe('Registry', () => {
  it('add validates, stores parsed value; get/has/ids work', () => {
    const r = mk();
    r.add(A, { hp: 3 }, 'core');
    expect(r.get(A)).toEqual({ hp: 3, drops: [] });
    expect(r.has(A)).toBe(true);
    expect(r.has(B)).toBe(false);
    expect(r.ids()).toEqual([A]);
  });

  it('add with invalid value throws RegistryError naming the id with issues', () => {
    const r = mk();
    try {
      r.add(A, { hp: 'x' }, 'core');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(RegistryError);
      expect((e as RegistryError).id).toBe(A);
      expect((e as RegistryError).issues.length).toBeGreaterThan(0);
      expect((e as Error).message).toContain('core:a');
    }
    expect(r.has(A)).toBe(false);
  });

  it('duplicate add throws', () => {
    const r = mk();
    r.add(A, { hp: 1 }, 'core');
    expect(() => r.add(A, { hp: 2 }, 'other')).toThrow(RegistryError);
    expect(r.get(A)!.hp).toBe(1);
  });

  it('rejects malformed ids and tags', () => {
    const r = mk();
    expect(() => r.add('bad' as Id, { hp: 1 }, 'core')).toThrow(RegistryError);
    expect(() => r.tag('nohash:x' as Tag, [], 'core')).toThrow(RegistryError);
    expect(() => r.patch('bad' as Id, {}, 'core')).toThrow(RegistryError);
  });

  it('patch on missing id throws', () => {
    expect(() => mk().patch(A, { set: { hp: 1 } }, 'm')).toThrow(RegistryError);
  });

  it.each(['__proto__', 'constructor', 'prototype'])('patch rejects the key "%s" in set, append and remove', (key) => {
    const r = mk();
    r.add(A, { hp: 3 }, 'core');
    const own = (v: unknown) => JSON.parse(`{"${key}": ${JSON.stringify(v)}}`);
    expect(() => r.patch(A, { set: own({ hp: 1 }) }, 'm')).toThrow(RegistryError);
    expect(() => r.patch(A, { append: own([1]) }, 'm')).toThrow(RegistryError);
    expect(() => r.patch(A, { remove: own([1]) }, 'm')).toThrow(RegistryError);
    expect(r.get(A)).toEqual({ hp: 3, drops: [] });
    expect(r.sourcesOf(A)).toEqual(['core']);
    expect(({} as Record<string, unknown>).hp).toBeUndefined();
  });

  it('patch set re-validates and leaves entry unchanged on failure', () => {
    const r = mk();
    r.add(A, { hp: 3 }, 'core');
    r.patch(A, { set: { hp: 9 } }, 'm');
    expect(r.get(A)!.hp).toBe(9);
    expect(() => r.patch(A, { set: { hp: 'no' } }, 'm2')).toThrow(RegistryError);
    expect(r.get(A)!.hp).toBe(9);
    expect(r.sourcesOf(A)).toEqual(['core', 'm']);
  });

  it('append then remove on a list field', () => {
    const r = mk();
    r.add(A, { hp: 1, drops: ['x'] }, 'core');
    r.patch(A, { append: { drops: ['y', 'z'] } }, 'm');
    expect(r.get(A)!.drops).toEqual(['x', 'y', 'z']);
    r.patch(A, { remove: { drops: ['y'] } }, 'm');
    expect(r.get(A)!.drops).toEqual(['x', 'z']);
  });

  it('append creates an absent array field; remove deletes deep-equal items', () => {
    const s = z.object({ list: z.array(z.object({ k: z.number() })).optional() });
    const r = new Registry('t', s);
    r.add(A, {}, 'core');
    r.patch(A, { append: { list: [{ k: 1 }, { k: 2 }] } }, 'm');
    r.patch(A, { remove: { list: [{ k: 1 }] } }, 'm');
    expect(r.get(A)!.list).toEqual([{ k: 2 }]);
  });

  it('byTag is cached, new instance after tag(), accumulates, only existing ids', () => {
    const r = mk();
    r.add(A, { hp: 1 }, 'core');
    r.add(B, { hp: 1 }, 'core');
    const t = '#core:fruits' as Tag;
    r.tag(t, [A, C], 'core');
    const first = r.byTag(t);
    expect(first).toEqual([A]);
    expect(r.byTag(t)).toBe(first);
    r.tag(t, [B, A], 'core');
    const second = r.byTag(t);
    expect(second).not.toBe(first);
    expect(second).toEqual([A, B]);
    r.add(C, { hp: 1 }, 'core');
    expect(r.byTag(t)).toEqual([A, C, B]);
  });

  it('resolve handles ids, tags and unknowns', () => {
    const r = mk();
    r.add(A, { hp: 1 }, 'core');
    r.tag('#core:x' as Tag, [A], 'core');
    expect(r.resolve('#core:x')).toEqual([A]);
    expect(r.resolve('#x:y')).toEqual([]);
    expect(r.resolve(A)).toEqual([A]);
    expect(r.resolve(B)).toEqual([]);
  });

  it('sourcesOf lists adding mod then patchers', () => {
    const r = mk();
    r.add(A, { hp: 1 }, 'core');
    r.patch(A, { set: { hp: 2 } }, 'othermod');
    expect(r.sourcesOf(A)).toEqual(['core', 'othermod']);
    expect(r.sourcesOf(B)).toEqual([]);
  });

  it('stores parsed values as-is (function-bearing values survive)', () => {
    const fn = () => 1;
    const r = new Registry('screen', z.custom<{ run: () => number }>());
    r.add(A, { run: fn }, 'core');
    expect(r.get(A)!.run).toBe(fn);
  });

  it('replace swaps an entry for a later source, recorded in sourcesOf; removing the replacer restores the value before it', () => {
    const r = mk();
    expect(() => r.replace(A, { hp: 1 }, 'b')).toThrow(RegistryError);
    r.add(A, { hp: 1 }, 'a');
    r.tag('#core:t' as Tag, [A], 'a');
    r.replace(A, { hp: 2 }, 'b');
    r.replace(A, { hp: 3 }, 'c');
    expect(r.get(A)!.hp).toBe(3);
    expect(r.sourcesOf(A)).toEqual(['a', 'b', 'c']);
    expect(() => r.replace(A, { hp: 'x' }, 'd')).toThrow(RegistryError);
    expect(r.get(A)!.hp).toBe(3);
    r.removeSource('b');
    expect(r.get(A)!.hp).toBe(3);
    expect(r.sourcesOf(A)).toEqual(['a', 'c']);
    r.removeSource('c');
    expect(r.get(A)!.hp).toBe(1);
    expect(r.sourcesOf(A)).toEqual(['a']);
    expect(r.byTag('#core:t' as Tag)).toEqual([A]);
    r.replace(A, { hp: 4 }, 'b');
    r.removeSource('a');
    expect(r.has(A)).toBe(false);
    r.add(A, { hp: 5 }, 'a');
    r.removeSource('b');
    expect(r.get(A)!.hp).toBe(5);
    r.freeze();
    expect(() => r.replace(A, { hp: 6 }, 'b')).toThrow(/frozen/);
  });

  it('replace by the source that added the entry updates it in place (no new source), also under later replacements', () => {
    const r = mk();
    r.add(A, { hp: 1 }, 'a');
    r.replace(A, { hp: 2 }, 'a');
    expect(r.get(A)!.hp).toBe(2);
    expect(r.sourcesOf(A)).toEqual(['a']);
    r.replace(A, { hp: 3 }, 'b');
    r.replace(A, { hp: 4 }, 'a');
    expect(r.get(A)!.hp).toBe(3);
    r.removeSource('b');
    expect(r.get(A)!.hp).toBe(4);
    expect(r.sourcesOf(A)).toEqual(['a']);
  });

  it('mutation after freeze throws', () => {
    const r = mk();
    r.add(A, { hp: 1 }, 'core');
    r.freeze();
    expect(() => r.add(B, { hp: 1 }, 'm')).toThrow();
    expect(() => r.patch(A, { set: { hp: 2 } }, 'm')).toThrow();
    expect(() => r.tag('#core:x' as Tag, [A], 'm')).toThrow();
    expect(() => r.removeSource('m')).toThrow(RegistryError);
  });

  it('removeSource drops entries added by that source, including from tags, and nothing else', () => {
    const r = mk();
    r.add(A, { hp: 1 }, 'core');
    r.add(B, { hp: 2 }, 'mod');
    r.add(C, { hp: 3 }, 'mod');
    const t = '#core:all' as Tag;
    r.tag(t, [A, B, C], 'core');
    expect(r.ids()).toEqual([A, B, C]);
    expect(r.byTag(t)).toEqual([A, B, C]);
    r.removeSource('mod');
    expect(r.has(B)).toBe(false);
    expect(r.has(C)).toBe(false);
    expect(r.ids()).toEqual([A]);
    expect(r.byTag(t)).toEqual([A]);
    expect(r.sourcesOf(B)).toEqual([]);
    // re-adding the id later does not resurrect its old tag membership
    r.add(B, { hp: 5 }, 'other');
    expect(r.byTag(t)).toEqual([A]);
  });

  it('removeSource keeps patches that source made onto other sources\' entries (documented limitation)', () => {
    const r = mk();
    r.add(A, { hp: 1 }, 'core');
    r.patch(A, { set: { hp: 9 } }, 'mod');
    r.removeSource('mod');
    expect(r.get(A)!.hp).toBe(9);
    expect(r.sourcesOf(A)).toEqual(['core', 'mod']);
  });

  it('removeSource drops the tag memberships that source gave to other sources\' ids, unless another source gave them too', () => {
    const r = mk();
    r.add(A, { hp: 1 }, 'core');
    r.add(B, { hp: 2 }, 'core');
    const only = '#core:only' as Tag;
    const both = '#core:both' as Tag;
    r.tag(both, [A], 'core');
    r.tag(only, [A, B], 'mod');
    r.tag(both, [A, B], 'mod');
    expect(r.byTag(only)).toEqual([A, B]);
    expect(r.byTag(both)).toEqual([A, B]);
    r.removeSource('mod');
    expect(r.ids()).toEqual([A, B]);
    expect(r.byTag(only)).toEqual([]);
    expect(r.byTag(both)).toEqual([A]);
  });

  it('removeSource of an unknown source is a no-op', () => {
    const r = mk();
    r.add(A, { hp: 1 }, 'core');
    const ids = r.ids();
    r.removeSource('nobody');
    expect(r.ids()).toBe(ids);
  });
});

describe('Registries', () => {
  it('define/get/kinds; duplicate define and unknown get throw', () => {
    const rs = new Registries();
    const r = rs.define('enemy', schema);
    expect(rs.get('enemy')).toBe(r);
    expect(rs.kinds()).toEqual(['enemy']);
    expect(() => rs.define('enemy', schema)).toThrow();
    expect(() => rs.get('nope')).toThrow();
    expect(rs.has('enemy')).toBe(true);
    expect(rs.has('nope')).toBe(false);
  });

  it('removeSource applies to every kind', () => {
    const rs = new Registries();
    const e = rs.define('enemy', schema);
    const w = rs.define('weapon', z.object({ dmg: z.number() }));
    e.add(A, { hp: 1 }, 'mod');
    w.add(B, { dmg: 1 }, 'mod');
    w.add(C, { dmg: 1 }, 'core');
    rs.removeSource('mod');
    expect(e.ids()).toEqual([]);
    expect(w.ids()).toEqual([C]);
  });
});
