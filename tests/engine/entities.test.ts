import { describe, expect, it } from 'vitest';
import { EntityStore } from '../../src/engine/entities';

function setup() {
  const s = new EntityStore();
  const pos = s.defineComponent('pos', () => ({ x: 0, y: 0 }));
  const hp = s.defineComponent('hp', () => ({ v: 10 }));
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
    expect(() => s.defineComponent('pos', () => ({}))).toThrow();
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
});
