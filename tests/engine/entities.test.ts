import { describe, expect, it } from 'vitest';
import { EntityStore } from '../../src/engine/entities';

function setup() {
  const s = new EntityStore();
  const pos = s.defineComponent('pos', () => ({ x: 0, y: 0 }), (c) => { c.x = 0; c.y = 0; });
  const hp = s.defineComponent('hp', () => ({ v: 10 }), (c) => { c.v = 10; });
  return { s, pos, hp };
}

describe('EntityStore', () => {
  it('creates, destroys and never reuses ids', () => {
    const { s } = setup();
    const a = s.create();
    s.destroy(a);
    expect(s.alive(a)).toBe(false);
    expect(s.create()).not.toBe(a);
  });

  it('rejects duplicate component names and adds on dead entities', () => {
    const { s, pos } = setup();
    expect(() => s.defineComponent('pos', () => ({}), () => {})).toThrow();
    const e = s.create();
    s.destroy(e);
    expect(() => pos.add(e)).toThrow();
  });

  it('query is cached, ascending, and updates on membership change', () => {
    const { s, pos, hp } = setup();
    const a = s.create();
    const b = s.create();
    const c = s.create();
    pos.add(c); pos.add(a); pos.add(b);
    hp.add(b); hp.add(c);
    const q1 = s.query('pos', 'hp');
    expect([...q1]).toEqual([b, c]);
    expect(s.query('pos', 'hp')).toBe(q1);
    hp.add(a);
    const q2 = s.query('pos', 'hp');
    expect(q2).not.toBe(q1);
    expect([...q2]).toEqual([a, b, c]);
    hp.remove(a);
    expect([...s.query('pos', 'hp')]).toEqual([b, c]);
  });

  it('destroyed entity leaves all queries', () => {
    const { s, pos, hp } = setup();
    const a = s.create();
    pos.add(a); hp.add(a);
    expect(s.query('pos')).toContain(a);
    s.destroy(a);
    expect(s.query('pos')).not.toContain(a);
    expect(s.query('pos', 'hp')).not.toContain(a);
    expect(pos.has(a)).toBe(false);
  });

  it('pools component instances and resets them', () => {
    const { s, pos } = setup();
    const e = s.create();
    const p = pos.add(e);
    p.x = 99;
    pos.remove(e);
    const e2 = s.create();
    const p2 = pos.add(e2);
    expect(p2).toBe(p);
    expect(p2).toEqual({ x: 0, y: 0 });
    expect(pos.get(e)).toBeUndefined();
  });

  it('snapshot/restore round-trips including next id', () => {
    const { s, pos, hp } = setup();
    const a = s.create(); const b = s.create();
    pos.add(a).x = 3; hp.add(b).v = 7;
    s.destroy(s.create());
    const snap = s.snapshot();
    expect(structuredClone(snap)).toEqual(snap);
    expect(JSON.parse(JSON.stringify(snap))).toEqual(snap);

    const r = setup();
    r.s.restore(snap);
    expect(r.s.snapshot()).toEqual(snap);
    expect(r.pos.get(a)).toEqual({ x: 3, y: 0 });
    expect(r.hp.get(b)).toEqual({ v: 7 });
    expect(r.s.alive(a)).toBe(true);
    expect(r.s.create()).toBe(s.create());
  });

  it('reuse calls reset, not make, and yields a freshly-made-looking instance', () => {
    const s = new EntityStore();
    let makes = 0;
    const c = s.defineComponent('c', () => { makes++; return { n: 1, tags: [] as string[] }; }, (o) => { o.n = 1; o.tags.length = 0; });
    const e = s.create();
    const o = c.add(e);
    o.n = 5; o.tags.push('x');
    expect(makes).toBe(1);
    c.remove(e);
    const o2 = c.add(s.create());
    expect(o2).toBe(o);
    expect(makes).toBe(1);
    expect(o2).toEqual({ n: 1, tags: [] });
  });

  it('defineQuery ids is the same instance until membership changes', () => {
    const { s, pos, hp } = setup();
    const q = s.defineQuery('pos', 'hp');
    const a = s.create(); const b = s.create();
    pos.add(a); pos.add(b); hp.add(b);
    const ids1 = q.ids;
    expect([...ids1]).toEqual([b]);
    expect(q.ids).toBe(ids1);
    hp.add(a);
    const ids2 = q.ids;
    expect(ids2).not.toBe(ids1);
    expect([...ids2]).toEqual([a, b]);
    hp.remove(a);
    expect([...q.ids]).toEqual([b]);
    s.destroy(b);
    expect([...q.ids]).toEqual([]);
    const snap = s.snapshot();
    const c = s.create(); pos.add(c); hp.add(c);
    expect([...q.ids]).toEqual([c]);
    s.restore(snap);
    expect([...q.ids]).toEqual([]);
  });

  it('query() convenience returns the cached Query ids', () => {
    const { s, pos } = setup();
    const e = s.create(); pos.add(e);
    expect(s.query('pos')).toBe(s.defineQuery('pos').ids);
  });

  it('onDestroy listeners hear destroy and every entity ended by restore; unsubscribe works', () => {
    const { s } = setup();
    const a = s.create();
    const snap = s.snapshot();
    const b = s.create();
    const heard: number[] = [];
    const off = s.onDestroy((e) => heard.push(e));
    s.destroy(a);
    s.destroy(a);
    expect(heard).toEqual([a]);
    s.restore(snap);
    expect(heard).toEqual([a, b]);
    off();
    s.destroy(a);
    expect(heard).toEqual([a, b]);
  });

  it('a throwing onDestroy listener is dropped and reported with its owner; the destroy and the other listeners finish', () => {
    const { s } = setup();
    const errors: [string | undefined, unknown][] = [];
    s.onListenerError = (owner, err) => errors.push([owner, err]);
    const heard: number[] = [];
    s.onDestroy(() => {
      throw new Error('boom');
    }, 'bad');
    s.onDestroy((e) => heard.push(e), 'good');
    const a = s.create();
    const b = s.create();
    expect(() => s.destroy(a)).not.toThrow();
    expect(s.alive(a)).toBe(false);
    expect(heard).toEqual([a]);
    expect(errors).toEqual([['bad', expect.objectContaining({ message: 'boom' })]]);
    s.destroy(b);
    expect(heard).toEqual([a, b]);
    expect(errors).toHaveLength(1);
  });

  it('removeOwner drops that owner\'s onDestroy listeners', () => {
    const { s } = setup();
    const heard: string[] = [];
    s.onDestroy(() => heard.push('x'), 'x');
    s.onDestroy(() => heard.push('y'), 'y');
    s.removeOwner('x');
    s.destroy(s.create());
    expect(heard).toEqual(['y']);
  });

  it('component(name) returns the store defined under that name; hasComponent reports it', () => {
    const { s, pos } = setup();
    expect(s.component('pos')).toBe(pos);
    expect(s.hasComponent('pos')).toBe(true);
    expect(s.hasComponent('nope')).toBe(false);
    const e = s.create();
    s.component<{ x: number; y: number }>('pos').add(e).x = 4;
    expect(pos.get(e)!.x).toBe(4);
  });

  it('component(name) throws an error naming an undefined component', () => {
    const { s } = setup();
    expect(() => s.component('ghost')).toThrow(/component "ghost"/);
  });
});
