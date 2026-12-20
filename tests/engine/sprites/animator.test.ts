import { describe, expect, it } from 'vitest';
import { ACTION_PRIORITY, newAnimState, play, queue, stepAnim, type AnimState } from '../../../src/engine/sprites/animator';
import type { SpriteModel } from '../../../src/engine/sprites/model';
import { parseSprite } from '../../../src/engine/sprites/parse';

const art = (n: number): string => Array.from({ length: n }, (_, i) => `--- art\n${String.fromCharCode(97 + i)}\n`).join('');

function model(): SpriteModel {
  const text =
    'sprite t\npalette p\n  a main #112233\n' +
    `action idle fps 10 loop\n${art(3)}` +
    `action walk fps 10 loop\n${art(2)}` +
    `action attack fps 10 hit 2\n${art(3)}` +
    `action hurt fps 10\n${art(2)}` +
    `action die fps 10\n${art(3)}` +
    `action seven fps 7 loop\n${art(2)}` +
    `action step fps 10 loop\n--- art\na\n--- art\nb\n`;
  const { model: m, problems } = parseSprite(text, 't.sprite');
  expect(problems).toEqual([]);
  return m!;
}

const HZ = 60;
const noop = (): void => {};

/** Runs n ticks, collecting `tick:event` strings (1-based tick numbers). */
function run(s: AnimState, m: SpriteModel, n: number, hz = HZ): string[] {
  const out: string[] = [];
  let tick = 0;
  const on = (name: string): void => {
    out.push(`${tick}:${name}`);
  };
  for (let i = 0; i < n; i++) {
    tick++;
    stepAnim(s, m, hz, on);
  }
  return out;
}

describe('priorities', () => {
  it('has the documented table; unknown names are 1 and prototype keys are not priorities', () => {
    expect(ACTION_PRIORITY).toMatchObject({ die: 4, hurt: 3, attack: 2, cast: 2, walk: 1, idle: 0 });
    expect(ACTION_PRIORITY['constructor']).toBeUndefined();
  });
});

describe('play and looping', () => {
  it('a new state is idle on frame 0, not done, with its first frame still to be entered', () => {
    expect(newAnimState()).toEqual({ action: 'idle', frame: 0, ticksInFrame: -1, speed: 1, queued: null, fallback: 'idle', done: false });
  });

  it('loops and wraps; at fps 10 / 60 Hz a frame lasts exactly 6 ticks', () => {
    const m = model();
    const s = newAnimState();
    expect(play(s, m, 'idle')).toBe(true);
    const seen: number[] = [];
    for (let i = 0; i < 40; i++) {
      stepAnim(s, m, HZ, noop);
      seen.push(s.frame);
    }
    // frame advances on ticks 6, 12, 18 (wrap to 0), 24...
    expect(seen.slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
    expect(seen[5]).toBe(1);
    expect(seen[11]).toBe(2);
    expect(seen[17]).toBe(0);
    expect(seen[23]).toBe(1);
    expect(seen.filter((f, i) => i > 0 && f !== seen[i - 1]).length).toBe(6);
  });

  it('does not drift at fps 7: exactly 7 frame advances per 60 ticks, forever', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'seven');
    let advances = 0;
    let last = s.frame;
    for (let i = 0; i < 60 * 1000; i++) {
      stepAnim(s, m, HZ, noop);
      if (s.frame !== last) advances++;
      last = s.frame;
    }
    expect(advances).toBe(7 * 1000);
  });

  it('speed 2 halves durations', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'idle');
    s.speed = 2;
    run(s, m, 2);
    expect(s.frame).toBe(0);
    run(s, m, 1);
    expect(s.frame).toBe(1);
  });

  it('speed 0 freezes', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'idle');
    s.speed = 0;
    run(s, m, 100);
    expect(s.frame).toBe(0);
  });

  it('several frames can pass in one tick at high speed, firing each frame once', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'attack');
    s.speed = 12; // 120 credit per tick = 2 frames
    expect(run(s, m, 1)).toEqual(['1:hit']);
    expect(s.frame).toBe(2);
  });
});

describe('one-shots and events', () => {
  it('a one-shot returns to idle when it ends', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'hurt');
    run(s, m, 11);
    expect([s.action, s.frame]).toEqual(['hurt', 1]);
    run(s, m, 1);
    expect([s.action, s.frame, s.done]).toEqual(['idle', 0, false]);
  });

  it('a custom fallback is used instead of idle', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'hurt', { fallback: 'walk' });
    run(s, m, 12);
    expect(s.action).toBe('walk');
    expect(s.fallback).toBe('idle'); // reset once consumed
  });

  it('hit fires exactly once, when frame 2 is entered: tick 6 at fps 10 / 60 Hz', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'attack');
    const ev = run(s, m, 30);
    expect(ev).toEqual(['6:hit']);
    expect(s.action).toBe('idle');
  });

  it('events fire on entering a frame again when the loop wraps; frame 1 events fire on the first step', () => {
    const { model: m } = parseSprite(
      'sprite t\npalette p\n  a main #112233\naction idle fps 10 loop hit 1\n--- art\na\n--- art\nb\n',
      't.sprite',
    );
    const s = newAnimState();
    play(s, m!, 'idle');
    expect(run(s, m!, 25)).toEqual(['1:hit', '12:hit', '24:hit']);
  });

  it('replaying with force restarts and fires the hit again', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'attack');
    run(s, m, 6);
    expect(play(s, m, 'attack', { force: true })).toBe(true);
    expect(run(s, m, 6)).toEqual(['6:hit']);
  });
});

describe('priority', () => {
  it('walk cannot interrupt attack; hurt can; force can', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'attack');
    expect(play(s, m, 'walk')).toBe(false);
    expect(s.action).toBe('attack');
    expect(play(s, m, 'hurt')).toBe(true);
    expect(s.action).toBe('hurt');
    expect(play(s, m, 'attack')).toBe(false);
    expect(play(s, m, 'attack', { force: true })).toBe(true);
    expect(s.action).toBe('attack');
  });

  it('an idle or walk loop is interrupted by anything higher; calling walk every tick does not restart it', () => {
    const m = model();
    const s = newAnimState();
    expect(play(s, m, 'walk')).toBe(true);
    for (let i = 0; i < 7; i++) {
      expect(play(s, m, 'walk')).toBe(true);
      stepAnim(s, m, HZ, noop);
    }
    expect(s.frame).toBe(1);
    expect(play(s, m, 'attack')).toBe(true);
    expect(s.action).toBe('attack');
  });

  it('an unknown action name has priority 1', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'idle');
    expect(play(s, m, 'step')).toBe(true);
    expect(play(s, m, 'idle')).toBe(false);
  });
});

describe('queue', () => {
  it('plays the queued action when a one-shot ends, then returns to idle', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'attack');
    queue(s, 'walk');
    run(s, m, 17);
    expect(s.action).toBe('attack');
    run(s, m, 1);
    expect([s.action, s.queued]).toEqual(['walk', null]);
    expect(s.fallback).toBe('idle');
  });

  it('a queued action starts at the end of the current loop cycle', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'walk');
    queue(s, 'attack');
    run(s, m, 11);
    expect(s.action).toBe('walk');
    run(s, m, 1);
    expect(s.action).toBe('attack');
  });

  it('the credit carried over is not lost when switching', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'attack');
    s.speed = 1.5; // 15 credit per tick: attack's 3 frames take 12 ticks
    queue(s, 'seven');
    run(s, m, 11);
    expect(s.action).toBe('attack');
    run(s, m, 1);
    expect([s.action, s.frame, s.ticksInFrame]).toEqual(['seven', 0, 0]);
  });

  it('a queued action missing from the model becomes idle', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'hurt');
    queue(s, 'nope');
    run(s, m, 12);
    expect(s.action).toBe('idle');
  });
});

describe('missing actions and die', () => {
  it('a missing action is replaced by idle, not refused for its own priority', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'hurt');
    expect(play(s, m, 'cast')).toBe(false); // resolved to idle: lower than hurt
    const s2 = newAnimState();
    play(s2, m, 'walk');
    expect(play(s2, m, 'dance', { force: true })).toBe(true);
    expect(s2.action).toBe('idle');
  });

  it('a model without idle and without the action refuses', () => {
    const full = model();
    const m: SpriteModel = { ...full, actions: new Map([['walk', full.actions.get('walk')!]]) };
    const s = newAnimState();
    expect(play(s, m, 'attack')).toBe(false);
    expect(() => run(s, m, 10)).not.toThrow();
  });

  it('stepAnim survives a model that lost the current action', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'attack');
    const { model: other } = parseSprite('sprite t\npalette p\n  a main #112233\naction idle fps 10 loop\n--- art\na\n', 'o.sprite');
    expect(() => run(s, other!, 20)).not.toThrow();
  });

  it('die holds its last frame with done = true and cannot be interrupted', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'die');
    run(s, m, 100);
    expect([s.action, s.frame, s.done]).toEqual(['die', 2, true]);
    expect(play(s, m, 'hurt')).toBe(false);
    expect(play(s, m, 'walk')).toBe(false);
    run(s, m, 100);
    expect([s.action, s.frame, s.done]).toEqual(['die', 2, true]);
    expect(play(s, m, 'idle', { force: true })).toBe(true);
    expect(s.done).toBe(false);
  });

  it('die ignores a queued action', () => {
    const m = model();
    const s = newAnimState();
    play(s, m, 'die');
    queue(s, 'walk');
    run(s, m, 100);
    expect(s.action).toBe('walk');
  });
});

describe('stepAnim does not allocate', () => {
  it('keeps the same state object and keys, and its source creates no closures, arrays or objects', () => {
    const m = model();
    const s = newAnimState();
    const keys = Object.keys(s).join();
    play(s, m, 'walk');
    for (let i = 0; i < 1000; i++) stepAnim(s, m, HZ, noop);
    expect(Object.keys(s).join()).toBe(keys);
    const src = stepAnim.toString() + play.toString();
    expect(src).not.toMatch(/=>|`|\bnew\b|\bfunction\s*\(|\[\s*\]|\{\s*\}/);
  });
});
