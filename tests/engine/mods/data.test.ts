import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { Registries, Registry } from '../../../src/engine/registry';
import type { Id, Tag } from '../../../src/engine/ids';
import { EffectSpecSchema, applyData, applyEffects, type EffectSpec } from '../../../src/engine/mods/data';
import type { World } from '../../../src/sdk/index';
import type { EffectHandler } from '../../../src/sdk/index';

afterEach(() => vi.restoreAllMocks());

const Enemy = z.object({ hp: z.number(), drops: z.array(z.string()).default([]) });
type Enemy = z.infer<typeof Enemy>;

function regs() {
  const r = new Registries();
  r.define('enemies', Enemy);
  return r;
}
const enemies = (r: Registries) => r.get<Enemy>('enemies');

describe('applyData: adding entries', () => {
  it('adds single and array files; unqualified ids are namespaced with the mod id', () => {
    const r = regs();
    const out = applyData(r, 'core', {
      'data/enemies/goblin.json': { id: 'goblin', hp: 3 },
      'data/enemies/pack.json': [{ id: 'wolf', hp: 5 }, { id: 'core:rat', hp: 1 }],
    });
    expect(out.errors).toEqual([]);
    expect(enemies(r).ids()).toEqual(['core:goblin', 'core:wolf', 'core:rat']);
    expect(enemies(r).get('core:goblin' as Id)).toEqual({ hp: 3, drops: [] });
    expect(enemies(r).sourcesOf('core:goblin' as Id)).toEqual(['core']);
  });

  it('a file for an undefined kind is an error naming file and kind; other files still apply', () => {
    const r = regs();
    const out = applyData(r, 'm', {
      'data/ghosts/boo.json': { id: 'boo' },
      'data/enemies/a.json': { id: 'a', hp: 1 },
    });
    expect(out.errors).toHaveLength(1);
    expect(out.errors[0]!.file).toBe('data/ghosts/boo.json');
    expect(out.errors[0]!.message).toContain('ghosts');
    expect(enemies(r).has('m:a' as Id)).toBe(true);
  });

  it('ignores files outside data/ and non-json files', () => {
    const r = regs();
    const out = applyData(r, 'm', { 'mod.json': { id: 'x' }, 'main.js': 'code', 'data/enemies/readme.txt': 'hi', 'data/enemies/a.json': { id: 'a', hp: 1 } });
    expect(out.errors).toEqual([]);
    expect(enemies(r).ids()).toEqual(['m:a']);
  });

  it('a .json file directly under data/ (no kind folder) is an error, not silently ignored', () => {
    const r = regs();
    const out = applyData(r, 'm', { 'data/enemies.json': [{ id: 'a', hp: 1 }], 'data/enemies/b.json': { id: 'b', hp: 1 } });
    expect(out.errors).toEqual([{ file: 'data/enemies.json', message: expect.stringContaining('data/<kind>/') }]);
    expect(enemies(r).ids()).toEqual(['m:b']);
  });

  it('reports a bad entry and still applies the others in the same file', () => {
    const r = regs();
    const out = applyData(r, 'm', {
      'data/enemies/x.json': [{ id: 'bad', hp: 'no' }, { id: 'ok', hp: 1 }, 7, { hp: 1 }, { id: 'both', patch: 'm:ok', hp: 1 }, null],
    });
    expect(out.errors).toHaveLength(5);
    expect(out.errors.every((e) => e.file === 'data/enemies/x.json')).toBe(true);
    expect(enemies(r).ids()).toEqual(['m:ok']);
  });

  it('refuses ids in another namespace and duplicate ids', () => {
    const r = regs();
    applyData(r, 'core', { 'data/enemies/a.json': { id: 'a', hp: 1 } });
    const out = applyData(r, 'm', {
      'data/enemies/x.json': [{ id: 'core:b', hp: 1 }, { id: 'core:a', hp: 2 }, { id: 'Bad Id', hp: 1 }, { id: 5, hp: 1 }],
    });
    expect(out.errors).toHaveLength(4);
    expect(enemies(r).ids()).toEqual(['core:a']);
    expect(enemies(r).get('core:a' as Id)!.hp).toBe(1);
  });

  it.each(['__proto__', 'constructor', 'prototype'])('rejects an added entry with the top-level key "%s"', (key) => {
    const r = regs();
    const entry = JSON.parse(`{"id":"a","hp":1,"${key}":{"hp":9}}`);
    const out = applyData(r, 'm', { 'data/enemies/a.json': entry });
    expect(out.errors).toHaveLength(1);
    expect(enemies(r).has('m:a' as Id)).toBe(false);
  });

  it('applies files in sorted path order', () => {
    const r = regs();
    applyData(r, 'm', { 'data/enemies/b.json': { id: 'b', hp: 1 }, 'data/enemies/a.json': { id: 'a', hp: 1 } });
    expect(enemies(r).ids()).toEqual(['m:a', 'm:b']);
  });
});

describe('applyData: patches', () => {
  it('a patch from mod B changes core:goblin and sourcesOf shows B', () => {
    const r = regs();
    applyData(r, 'core', { 'data/enemies/goblin.json': { id: 'goblin', hp: 3, drops: ['a'] } });
    const out = applyData(r, 'b', {
      'data/enemies/buff.json': { patch: 'core:goblin', set: { hp: 9 }, append: { drops: ['b'] }, remove: { drops: ['a'] } },
    });
    expect(out.errors).toEqual([]);
    expect(enemies(r).get('core:goblin' as Id)).toEqual({ hp: 9, drops: ['b'] });
    expect(enemies(r).sourcesOf('core:goblin' as Id)).toEqual(['core', 'b']);
  });

  it('a patch failing the schema is reported and leaves the entry unchanged', () => {
    const r = regs();
    applyData(r, 'core', { 'data/enemies/goblin.json': { id: 'goblin', hp: 3 } });
    const out = applyData(r, 'b', { 'data/enemies/x.json': { patch: 'core:goblin', set: { hp: 'lots' } } });
    expect(out.errors).toHaveLength(1);
    expect(enemies(r).get('core:goblin' as Id)!.hp).toBe(3);
    expect(enemies(r).sourcesOf('core:goblin' as Id)).toEqual(['core']);
  });

  it('a patch of an unknown target is an error', () => {
    const r = regs();
    const out = applyData(r, 'b', { 'data/enemies/x.json': { patch: 'core:nobody', set: { hp: 1 } } });
    expect(out.errors).toHaveLength(1);
    expect(out.errors[0]!.message).toContain('core:nobody');
  });

  it('an unqualified patch target means the mod\'s own entry', () => {
    const r = regs();
    applyData(r, 'm', { 'data/enemies/a.json': { id: 'a', hp: 1 } });
    const out = applyData(r, 'm', { 'data/enemies/z.json': { patch: 'a', set: { hp: 2 } } });
    expect(out.errors).toEqual([]);
    expect(enemies(r).get('m:a' as Id)!.hp).toBe(2);
  });

  it('malformed patch ops are errors', () => {
    const r = regs();
    applyData(r, 'm', { 'data/enemies/a.json': { id: 'a', hp: 1 } });
    const out = applyData(r, 'm', {
      'data/enemies/z.json': [
        { patch: 'm:a', set: 5 },
        { patch: 'm:a', append: { drops: 'x' } },
        { patch: 'm:a', bogus: {} },
        { patch: 7 },
        JSON.parse('{"patch":"m:a","set":{"__proto__":{"hp":1}}}'),
      ],
    });
    expect(out.errors).toHaveLength(5);
    expect(enemies(r).get('m:a' as Id)).toEqual({ hp: 1, drops: [] });
  });
});

describe('applyData: tags declared on entries', () => {
  it('a top-level tags array on an entry tags its id', () => {
    const r = regs();
    const out = applyData(r, 'm', { 'data/enemies/a.json': [{ id: 'a', hp: 1, tags: ['#m:fast', '#core:beasts'] }, { id: 'b', hp: 1, tags: ['#m:fast'] }] });
    expect(out.errors).toEqual([]);
    expect(enemies(r).resolve('#m:fast' as Tag)).toEqual(['m:a', 'm:b']);
    expect(enemies(r).resolve('#core:beasts' as Tag)).toEqual(['m:a']);
  });

  it('an invalid tag string is an error for that entry, which is not added', () => {
    const r = regs();
    const out = applyData(r, 'm', { 'data/enemies/a.json': [{ id: 'a', hp: 1, tags: ['fast'] }, { id: 'b', hp: 1, tags: 'x' }, { id: 'c', hp: 1 }] });
    expect(out.errors).toHaveLength(2);
    expect(enemies(r).ids()).toEqual(['m:c']);
  });
});

describe('applyData: tags', () => {
  it('a tags file mixes qualified and unqualified ids', () => {
    const r = regs();
    applyData(r, 'core', { 'data/enemies/goblin.json': { id: 'goblin', hp: 3 } });
    const out = applyData(r, 'm', {
      'data/enemies/wolf.json': { id: 'wolf', hp: 5 },
      'data/tags/enemies.json': { '#core:beasts': ['core:goblin', 'wolf'] },
    });
    expect(out.errors).toEqual([]);
    expect(enemies(r).byTag('#core:beasts' as Tag)).toEqual(['core:goblin', 'm:wolf']);
  });

  it('tag files apply after entry files regardless of path order', () => {
    const r = regs();
    applyData(r, 'm', { 'data/tags/enemies.json': { '#m:t': ['a'] }, 'data/zzz/none.json': {}, 'data/enemies/a.json': { id: 'a', hp: 1 } });
    expect(enemies(r).byTag('#m:t' as Tag)).toEqual(['m:a']);
  });

  it('unqualified tag names are namespaced with the mod id', () => {
    const r = regs();
    applyData(r, 'm', { 'data/enemies/a.json': { id: 'a', hp: 1 }, 'data/tags/enemies.json': { '#fast': ['a'] } });
    expect(enemies(r).byTag('#m:fast' as Tag)).toEqual(['m:a']);
  });

  it('reports bad tags files: undefined kind, non-object, bad tag name, non-array, bad id', () => {
    const r = regs();
    const out = applyData(r, 'm', {
      'data/tags/ghosts.json': { '#m:t': [] },
      'data/tags/enemies.json': { '#m:ok': ['a'], 'nohash': ['a'], '#m:list': 'a', '#m:ids': ['Bad Id'] },
    });
    expect(out.errors.map((e) => e.file).sort()).toEqual(['data/tags/enemies.json', 'data/tags/enemies.json', 'data/tags/enemies.json', 'data/tags/ghosts.json']);
    expect(enemies(r).byTag('#m:ok' as Tag)).toEqual([]);
    const out2 = applyData(r, 'm', { 'data/tags/enemies.json': [1] });
    expect(out2.errors).toHaveLength(1);
  });
});

describe('EffectSpecSchema', () => {
  it('accepts a qualified effect id with optional params and rejects the rest', () => {
    expect(EffectSpecSchema.safeParse({ effect: 'core:damage', params: { n: 1 } }).success).toBe(true);
    expect(EffectSpecSchema.safeParse({ effect: 'core:damage' }).success).toBe(true);
    expect(EffectSpecSchema.safeParse({ effect: 'damage' }).success).toBe(false);
    expect(EffectSpecSchema.safeParse({ params: 1 }).success).toBe(false);
  });
});

describe('applyEffects', () => {
  const world = {} as World;
  const handlers = () => new Registry<EffectHandler>('effects', z.custom<EffectHandler>((v) => typeof v === 'function'));

  it('passes world, target, params and stacks to the handler and runs specs in order', () => {
    const h = handlers();
    const calls: unknown[][] = [];
    h.add('core:a' as Id, ((w, t, p, s) => calls.push(['a', w, t, p, s])) as EffectHandler, 'core');
    h.add('core:b' as Id, ((_w, t, p, s) => calls.push(['b', t, p, s])) as EffectHandler, 'core');
    const specs: EffectSpec[] = [{ effect: 'core:a' as Id, params: { x: 1 } }, { effect: 'core:b' as Id }];
    applyEffects(world, 7, specs, 3, h);
    expect(calls).toEqual([['a', world, 7, { x: 1 }, 3], ['b', 7, undefined, 3]]);
  });

  it('an unknown effect id does not throw, is logged once per id, and the rest still run', () => {
    const h = handlers();
    const ran: string[] = [];
    h.add('core:ok' as Id, () => ran.push('ok'), 'core');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const specs: EffectSpec[] = [{ effect: 'x:nope' as Id }, { effect: 'core:ok' as Id }, { effect: 'x:nope' as Id }];
    expect(() => applyEffects(world, 1, specs, 1, h)).not.toThrow();
    applyEffects(world, 1, specs, 1, h);
    expect(ran).toEqual(['ok', 'ok']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('x:nope');
  });

  it('the logged-once set belongs to the handlers registry, not to the module', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const specs: EffectSpec[] = [{ effect: 'x:nope' as Id }];
    applyEffects(world, 1, specs, 1, handlers());
    applyEffects(world, 1, specs, 1, handlers());
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('a throwing handler is caught, logged once per effect id, and later specs still run', () => {
    const h = handlers();
    const ran: string[] = [];
    h.add('core:boom' as Id, () => { throw new Error('kaput'); }, 'core');
    h.add('core:ok' as Id, () => ran.push('ok'), 'core');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const specs: EffectSpec[] = [{ effect: 'core:boom' as Id }, { effect: 'core:ok' as Id }];
    expect(() => applyEffects(world, 1, specs, 1, h)).not.toThrow();
    applyEffects(world, 1, specs, 1, h);
    expect(ran).toEqual(['ok', 'ok']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('core:boom');
  });
});
