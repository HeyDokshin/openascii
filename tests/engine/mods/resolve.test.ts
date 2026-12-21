import { describe, expect, it } from 'vitest';
import type { ModManifest } from '../../../src/engine/mods/manifest';
import { resolveOrder } from '../../../src/engine/mods/resolve';

const SDK = '0.1.0';
function m(id: string, extra: Partial<ModManifest> = {}): ModManifest {
  return { id, name: id, version: '1.0.0', sdk: '^0.1.0', ...extra };
}
const reasonOf = (r: ReturnType<typeof resolveOrder>, id: string) => r.rejected.find((x) => x.id === id)?.reason;

describe('resolveOrder', () => {
  it('orders by id when unconstrained', () => {
    expect(resolveOrder([m('c'), m('a'), m('b')], [], [], SDK)).toEqual({ order: ['a', 'b', 'c'], rejected: [] });
  });

  it('dependencies load first', () => {
    const r = resolveOrder([m('a', { dependencies: { z: '^1.0.0' } }), m('z')], [], [], SDK);
    expect(r.order).toEqual(['z', 'a']);
  });

  it('sdk range mismatch is rejected with a reason naming both versions', () => {
    const r = resolveOrder([m('a', { sdk: '^9.0.0' }), m('b')], [], [], SDK);
    expect(r.order).toEqual(['b']);
    const reason = reasonOf(r, 'a')!;
    expect(reason).toContain('^9.0.0');
    expect(reason).toContain('0.1.0');
  });

  it('A→B→A cycle rejects both and still loads unrelated C', () => {
    const r = resolveOrder(
      [m('a', { dependencies: { b: '*' } }), m('b', { dependencies: { a: '*' } }), m('c')],
      [],
      [],
      SDK,
    );
    expect(r.order).toEqual(['c']);
    expect(reasonOf(r, 'a')).toMatch(/cycle/);
    expect(reasonOf(r, 'b')).toMatch(/cycle/);
  });

  it('dependants of a cycle are rejected transitively', () => {
    const r = resolveOrder(
      [m('a', { dependencies: { b: '*' } }), m('b', { dependencies: { a: '*' } }), m('d', { dependencies: { a: '*' } })],
      [],
      [],
      SDK,
    );
    expect(r.order).toEqual([]);
    expect(reasonOf(r, 'd')).toMatch(/a/);
  });

  it('missing dependency rejects the dependant, transitively', () => {
    const r = resolveOrder(
      [m('a', { dependencies: { ghost: '*' } }), m('b', { dependencies: { a: '*' } }), m('c')],
      [],
      [],
      SDK,
    );
    expect(r.order).toEqual(['c']);
    expect(reasonOf(r, 'a')).toMatch(/ghost/);
    expect(reasonOf(r, 'b')).toMatch(/\ba\b/);
  });

  it('unsatisfied dependency version is rejected with both versions in the reason', () => {
    const r = resolveOrder([m('a', { dependencies: { b: '^2.0.0' } }), m('b')], [], [], SDK);
    expect(r.order).toEqual(['b']);
    expect(reasonOf(r, 'a')).toContain('^2.0.0');
    expect(reasonOf(r, 'a')).toContain('1.0.0');
  });

  it('disabled mods are not ordered nor rejected, and reject their hard dependants', () => {
    const r = resolveOrder(
      [m('a'), m('b', { dependencies: { a: '*' } }), m('c', { optionalDependencies: { a: '*' } })],
      [],
      ['a'],
      SDK,
    );
    expect(r.order).toEqual(['c']);
    expect(r.rejected.map((x) => x.id)).toEqual(['b']);
    expect(reasonOf(r, 'b')).toMatch(/disabled/);
  });

  it('absent optional dependency is fine; present one loads first', () => {
    expect(resolveOrder([m('a', { optionalDependencies: { ghost: '*' } })], [], [], SDK)).toEqual({
      order: ['a'],
      rejected: [],
    });
    expect(resolveOrder([m('a', { optionalDependencies: { b: '*' } }), m('b')], [], [], SDK).order).toEqual(['b', 'a']);
  });

  it('present optional dependency with an unsatisfied version is rejected', () => {
    const r = resolveOrder([m('a', { optionalDependencies: { b: '^3.0.0' } }), m('b')], [], [], SDK);
    expect(r.order).toEqual(['b']);
    expect(reasonOf(r, 'a')).toContain('^3.0.0');
  });

  it('loadAfter is honoured over id order and user order; absent targets are ignored', () => {
    expect(resolveOrder([m('a', { loadAfter: ['b', 'ghost'] }), m('b')], [], [], SDK).order).toEqual(['b', 'a']);
    expect(resolveOrder([m('a', { loadAfter: ['b'] }), m('b')], ['a', 'b'], [], SDK).order).toEqual(['b', 'a']);
  });

  it('a loadAfter cycle does not reject anything', () => {
    const r = resolveOrder([m('a', { loadAfter: ['b'] }), m('b', { loadAfter: ['a'] })], [], [], SDK);
    expect(r.rejected).toEqual([]);
    expect(r.order.sort()).toEqual(['a', 'b']);
  });

  it('user order breaks ties before id; unlisted mods come after listed ones', () => {
    expect(resolveOrder([m('a'), m('b'), m('c')], ['c', 'a'], [], SDK).order).toEqual(['c', 'a', 'b']);
  });

  it('user order never overrides dependencies', () => {
    const r = resolveOrder([m('a', { dependencies: { b: '*' } }), m('b')], ['a', 'b'], [], SDK);
    expect(r.order).toEqual(['b', 'a']);
  });

  it('duplicate ids: the second is rejected', () => {
    const r = resolveOrder([m('a'), m('a', { version: '2.0.0' })], [], [], SDK);
    expect(r.order).toEqual(['a']);
    expect(r.rejected).toEqual([{ id: 'a', reason: expect.stringMatching(/duplicate/) }]);
  });

  it('built-in mods order before installed ones wherever dependencies allow', () => {
    const r = resolveOrder([m('a'), m('b'), m('core'), m('c', { dependencies: { b: '*' } })], [], [], SDK, new Set(['core', 'b']));
    expect(r.order).toEqual(['b', 'core', 'a', 'c']);
  });

  it('cycle reason lists members without implying edges', () => {
    const r = resolveOrder([m('b', { dependencies: { a: '*' } }), m('a', { dependencies: { b: '*' } })], [], [], SDK);
    expect(reasonOf(r, 'a')).toBe('dependency cycle among a, b');
    expect(reasonOf(r, 'b')).toBe('dependency cycle among a, b');
  });
});
