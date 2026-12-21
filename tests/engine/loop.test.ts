import { describe, expect, it, vi } from 'vitest';
import { FixedLoop, MAX_CATCHUP_TICKS, TICK_HZ } from '../../src/engine/loop';
import { Simulation } from '../../src/engine/sim';
import type { System } from '../../src/engine/loop';
import { runTicks } from '../harness';

describe('FixedLoop', () => {
  it('runs one tick for one step of dt', () => {
    const step = vi.fn();
    const loop = new FixedLoop(step);
    expect(loop.advance(1 / TICK_HZ)).toBe(1);
    expect(step).toHaveBeenCalledTimes(1);
  });

  it('clamps catch-up and drops the backlog', () => {
    const step = vi.fn();
    const loop = new FixedLoop(step);
    expect(loop.advance(10)).toBe(MAX_CATCHUP_TICKS);
    expect(step).toHaveBeenCalledTimes(MAX_CATCHUP_TICKS);
    expect(loop.alpha).toBe(0);
    expect(loop.advance(0)).toBe(0);
  });

  it('accumulates small dts (4 x 5ms = 20ms -> 1 tick)', () => {
    const step = vi.fn();
    const loop = new FixedLoop(step);
    let total = 0;
    for (let i = 0; i < 4; i++) total += loop.advance(0.005);
    expect(total).toBe(1);
    expect(loop.alpha).toBeGreaterThanOrEqual(0);
    expect(loop.alpha).toBeLessThan(1);
  });

  it('treats negative and NaN dt as zero', () => {
    const loop = new FixedLoop(() => {});
    expect(loop.advance(-1)).toBe(0);
    expect(loop.advance(NaN)).toBe(0);
  });
});

function sys(id: `${string}:${string}`, order: number, owner: string, tick: System['tick']): System {
  return { id, order, owner, tick };
}

describe('Simulation', () => {
  it('runs systems by order then registration order and counts ticks', () => {
    const sim = new Simulation({ seed: 1 });
    const log: string[] = [];
    sim.addSystem(sys('t:b', 2, 'm', () => log.push('b')));
    sim.addSystem(sys('t:a1', 1, 'm', () => log.push('a1')));
    sim.addSystem(sys('t:a2', 1, 'm', () => log.push('a2')));
    sim.tick();
    expect(log).toEqual(['a1', 'a2', 'b']);
    expect(sim.tickCount).toBe(1);
  });

  it('removes a throwing system, reports it, and still runs later systems', () => {
    const sim = new Simulation({ seed: 1 });
    const onErr = vi.fn();
    sim.onSystemError = onErr;
    const later = vi.fn();
    const bad = sys('t:bad', 1, 'm', () => {
      throw new Error('boom');
    });
    sim.addSystem(bad);
    sim.addSystem(sys('t:later', 2, 'm', later));
    sim.tick();
    sim.tick();
    expect(onErr).toHaveBeenCalledTimes(1);
    expect(onErr.mock.calls[0]![0]).toBe(bad);
    expect(later).toHaveBeenCalledTimes(2);
  });

  it('keeps a throwing system when onSystemError returns true: it runs again on the next tick', () => {
    const sim = new Simulation({ seed: 1 });
    let calls = 0;
    sim.onSystemError = () => true;
    sim.addSystem(sys('t:flaky', 1, 'm', () => {
      if (++calls === 1) throw new Error('once');
    }));
    sim.tick();
    sim.tick();
    expect(calls).toBe(2);
    expect(sim.systemIds()).toEqual(['t:flaky']);
  });

  it('falls back to console.error when onSystemError is unset', () => {
    const sim = new Simulation({ seed: 1 });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    sim.addSystem(sys('t:bad', 1, 'm', () => { throw new Error('x'); }));
    sim.tick();
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('removeOwner drops that owner systems and event listeners', () => {
    const sim = new Simulation({ seed: 1 });
    const a = vi.fn();
    const b = vi.fn();
    const l = vi.fn();
    sim.addSystem(sys('x:a', 1, 'x', a));
    sim.addSystem(sys('y:b', 1, 'y', b));
    sim.events.on('e', l, 'x');
    sim.removeOwner('x');
    sim.events.emit('e');
    sim.tick();
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
    expect(l).not.toHaveBeenCalled();
  });

  it('removeOwner drops every system of the owner, interleaved with others', () => {
    const sim = new Simulation({ seed: 1 });
    const f = { xa: vi.fn(), yb: vi.fn(), xc: vi.fn(), xd: vi.fn() };
    sim.addSystem(sys('x:a', 1, 'x', f.xa));
    sim.addSystem(sys('y:b', 2, 'y', f.yb));
    sim.addSystem(sys('x:c', 3, 'x', f.xc));
    sim.addSystem(sys('x:d', 4, 'x', f.xd));
    sim.removeOwner('x');
    sim.tick();
    expect(f.xa).not.toHaveBeenCalled();
    expect(f.xc).not.toHaveBeenCalled();
    expect(f.xd).not.toHaveBeenCalled();
    expect(f.yb).toHaveBeenCalledTimes(1);
  });

  it('removeOwner inside a tick removes all owner systems, none run later that tick', () => {
    const sim = new Simulation({ seed: 1 });
    const f = { xa: vi.fn(), xc: vi.fn(), yb: vi.fn() };
    sim.addSystem(sys('y:killer', 0, 'y', () => sim.removeOwner('x')));
    sim.addSystem(sys('x:a', 1, 'x', f.xa));
    sim.addSystem(sys('y:b', 2, 'y', f.yb));
    sim.addSystem(sys('x:c', 3, 'x', f.xc));
    sim.tick();
    sim.tick();
    expect(f.xa).not.toHaveBeenCalled();
    expect(f.xc).not.toHaveBeenCalled();
    expect(f.yb).toHaveBeenCalledTimes(2);
  });

  it('a system added during a tick runs from the next tick', () => {
    const sim = new Simulation({ seed: 1 });
    const added = vi.fn();
    let done = false;
    sim.addSystem(sys('t:adder', 1, 'm', () => {
      if (!done) {
        done = true;
        sim.addSystem(sys('t:added', 2, 'm', added));
      }
    }));
    sim.tick();
    expect(added).not.toHaveBeenCalled();
    sim.tick();
    expect(added).toHaveBeenCalledTimes(1);
  });

  it('harness emits input:actions before the matching tick', () => {
    const sim = new Simulation({ seed: 1 });
    const seen: Array<[number, string[]]> = [];
    sim.events.on('input:actions', (p) => seen.push([sim.tickCount, p as string[]]));
    runTicks(sim, 3, { 1: ['jump'] });
    expect(seen).toEqual([[1, ['jump']]]);
    expect(sim.tickCount).toBe(3);
  });

  it('is deterministic: same seed and systems give equal snapshots after 600 ticks', () => {
    const make = (): Simulation => {
      const sim = new Simulation({ seed: 42 });
      const pos = sim.entities.defineComponent('pos', () => ({ x: 0, y: 0 }), (c) => { c.x = 0; c.y = 0; });
      for (let i = 0; i < 5; i++) pos.add(sim.entities.create());
      sim.addSystem(sys('t:walk', 1, 'm', (s) => {
        for (const e of s.entities.query('pos')) {
          const p = pos.get(e)!;
          p.x += s.rng.next();
          p.y += s.rng.next();
        }
      }));
      runTicks(sim, 600);
      return sim;
    };
    expect(make().entities.snapshot()).toEqual(make().entities.snapshot());
  });
});
