import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSlot, newAccount } from '../../src/engine/save/schema';
import { encode } from '../../src/engine/save/codec';
import { DELVE, FIGHTER, SKILLS, UNIT, type DelveState, type Fighter, type HeroSkills, type Unit } from '../../src/mods/core/delve/components';
import { delveContext } from '../../src/mods/core/delve/context';
import { createCountdown, MAX_STEP_TICKS } from '../../src/mods/core/screens/countdown';
import { FORK_BOXES } from '../../src/mods/core/screens/fork';
import { HeroSaveDef, newHero } from '../../src/mods/core/game/hero';
import type { Id } from '../../src/sdk/index';
import { bootCore, keysOnly, type CoreBoot } from './boot';

afterEach(() => vi.restoreAllMocks());

/** A crypt seed whose first room forks into a fight and a treasure room (and its second into a fight, a shrine and a rest spot). */
const SEED = 6;
const BOX = FORK_BOXES.fork;
const OPTION_ROW = BOX.y + 2;

interface Fork extends CoreBoot {
  state(): DelveState;
  /** Updates the top screen `count` times, `1 / hz` seconds each. */
  updates(count: number, hz?: number): void;
  entered(): number;
  /** Ticks to the next fork or stairs, taking whatever a room's offer starts on. */
  toChoice(): DelveState;
}

/** A crypt delve of a hero who cannot die, stopped at its first fork; `seconds` null leaves the fixture's default. */
function fork(seconds: number | null = 3, language?: string): Fork {
  const acc = newAccount();
  createSlot(acc, 0, 'Ada', 'core:warden' as Id);
  acc.slots[0]!.hero = encode(HeroSaveDef, keysOnly(newHero()));
  const settings: Record<string, unknown> = seconds === null ? {} : { core: { fork: { seconds } } };
  if (language !== undefined) settings.$display = { v: 2, data: { backend: 'auto', reducedMotion: false, language } };
  const b = bootCore(1, [], 'core:title' as Id, settings, {}, acc);
  const ent = b.world.entities;
  const fighters = ent.component<Fighter>(FIGHTER);
  const units = ent.component<Unit>(UNIT);
  const query = ent.defineQuery(FIGHTER, UNIT);
  b.sim.addSystem({
    id: 'tests:immortal' as Id,
    order: 11,
    owner: 'tests',
    tick: () => {
      for (const e of query.ids) if (units.get(e)!.team === 0) fighters.get(e)!.life = fighters.get(e)!.maxLife;
    },
  });
  let entered = 0;
  b.sim.events.on('core:room_entered', () => entered++, 'tests');
  b.stack.push('core:hub' as Id);
  b.sim.events.emit('core:start_delve', { dungeon: 'core:crypt', depth: 1, seed: SEED });
  const delves = ent.component<DelveState>(DELVE);
  const dq = ent.defineQuery(DELVE);
  const f: Fork = {
    ...b,
    state: () => delves.get(dq.ids[0]!)!,
    updates(count, hz = 60) {
      for (let i = 0; i < count; i++) {
        b.stack.update(1 / hz);
        b.input.endTick();
        b.input.endFrame();
      }
    },
    entered: () => entered,
    toChoice() {
      for (let i = 0; i < 60 * 60 * 5; i++) {
        const s = f.state();
        if (s.phase === 'fork' || s.phase === 'stairs') return s;
        if (s.phase === 'offer') {
          b.press('confirm');
          b.frame();
        }
        b.step();
      }
      throw new Error('the delve never reached a fork or the stairs');
    },
  };
  f.toChoice();
  return f;
}

const doors = (f: Fork) => f.state().floor.rooms[f.state().room]!.doors;
/** Gives the fork's doors these kinds and opens the choice again (the delve screen reopens one that went away). */
function relabel(f: Fork, kinds: string[]): void {
  const list = doors(f);
  list.length = kinds.length;
  kinds.forEach((label, i) => (list[i] = { ...(list[i] ?? list[0]!), label: label as (typeof list)[number]['label'] }));
  f.stack.pop();
  f.frame();
}
const cursor = (f: Fork): number => delveContext(f.core).choiceCursor;
const line = (f: Fork): string | undefined => /Going on in (\d+)…/.exec(f.screen())?.[1];

describe('the countdown', () => {
  it('counts whole ticks, at most MAX_STEP_TICKS an update, and ends once', () => {
    const c = createCountdown();
    expect([c.left(), c.step(1)]).toEqual([0, false]);
    c.start(1);
    for (let i = 0; i < 59; i++) expect(c.step(1 / 60)).toBe(false);
    expect(c.left()).toBe(1);
    expect(c.step(1 / 60)).toBe(true);
    expect([c.left(), c.step(1)]).toEqual([0, false]);
    c.start(1);
    for (let i = 0; i < 60 / MAX_STEP_TICKS - 1; i++) expect(c.step(100)).toBe(false);
    expect(c.step(100)).toBe(true);
    c.start(0);
    expect([c.left(), c.step(100)]).toEqual([0, false]);
    c.start(1);
    c.stop();
    expect([c.left(), c.step(100)]).toEqual([0, false]);
  });
});

describe('a fork that goes on by itself', () => {
  it('takes the best door after three seconds', () => {
    const f = fork();
    expect(doors(f).map((d) => d.label)).toEqual(['fight', 'treasure']);
    const next = doors(f)[1]!.room;
    expect(cursor(f)).toBe(1);
    expect(line(f)).toBe('3');
    f.updates(179);
    expect(f.stack.top()).toBe('core:fork');
    expect(line(f)).toBe('1');
    f.updates(1);
    expect(f.stack.top()).toBe('core:delve');
    for (let i = 0; i < 60 * 60 && f.state().room !== next; i++) f.step();
    expect(f.state().floor.rooms[f.state().room]!.kind).toBe('treasure');
  });

  it('prefers a rest spot only when the hero needs one: with half its life or half its mana left, before anything else', () => {
    const f = fork();
    relabel(f, ['fight', 'rest']);
    expect(cursor(f)).toBe(0);
    const hero = delveContext(f.core).hero;
    const body = f.world.entities.component<Fighter>(FIGHTER).get(hero)!;
    const skills = f.world.entities.component<HeroSkills>(SKILLS).get(hero)!;
    const mana = f.world.stats(hero).get('core:mana' as Id);
    skills.mana = mana;
    body.life = body.maxLife * 0.5;
    relabel(f, ['treasure', 'shrine', 'rest']);
    expect(cursor(f)).toBe(2);
    body.life = body.maxLife;
    relabel(f, ['treasure', 'shrine', 'rest']);
    expect(cursor(f)).toBe(0);
    skills.mana = mana * 0.5;
    relabel(f, ['treasure', 'shrine', 'rest']);
    expect(cursor(f)).toBe(2);
    // An empty potion alone sends no one to rest: a rest gives none back.
    skills.mana = mana;
    skills.potions = 0;
    relabel(f, ['fight', 'rest']);
    expect(cursor(f)).toBe(0);
  });

  it.each([1, 3])('lasts as long at 144 Hz, at %d× speed', (speed) => {
    const f = fork();
    const ctx = delveContext(f.core);
    ctx.speedIndex = ctx.config().speeds.indexOf(speed);
    f.updates(431, 144);
    expect(f.stack.top()).toBe('core:fork');
    f.updates(2, 144);
    expect(f.stack.top()).toBe('core:delve');
  });

  it('is not ended by one long frame', () => {
    const f = fork();
    f.stack.update(4);
    expect(f.stack.top()).toBe('core:fork');
    expect(line(f)).toBe('3');
  });

  it.each(['pause', 'bag'])('holds while %s is open over it', (action) => {
    const f = fork();
    f.updates(60);
    f.press(action);
    f.updates(1);
    expect(f.stack.top()).not.toBe('core:fork');
    f.updates(600);
    f.press('back');
    f.updates(1);
    expect(f.stack.top()).toBe('core:fork');
    f.updates(119);
    expect(f.stack.top()).toBe('core:fork');
    f.updates(1);
    expect(f.stack.top()).toBe('core:delve');
  });

  it('holds while the window is portrait, and goes on when it turns back', () => {
    const f = fork();
    f.updates(60);
    f.sim.events.emit('host:orientation', { portrait: true });
    f.updates(600);
    expect(f.stack.top()).toBe('core:fork');
    f.sim.events.emit('host:orientation', { portrait: false });
    f.updates(119);
    expect(f.stack.top()).toBe('core:fork');
    f.updates(1);
    expect(f.stack.top()).toBe('core:delve');
  });

  it('a cursor key stops it for this fork, and the next fork counts again', () => {
    const f = fork();
    f.press('right');
    f.updates(600);
    expect(f.stack.top()).toBe('core:fork');
    expect(line(f)).toBeUndefined();
    f.press('confirm');
    f.updates(1);
    f.toChoice();
    expect(line(f)).toBe('3');
    f.updates(180);
    expect(f.stack.top()).toBe('core:delve');
  });

  it('a cursor key at the left edge stops it too', () => {
    const f = fork();
    relabel(f, ['treasure', 'fight']);
    expect(cursor(f)).toBe(0);
    f.press('left');
    f.updates(600);
    expect(f.stack.top()).toBe('core:fork');
    expect(line(f)).toBeUndefined();
  });

  it('Enter takes the highlighted door at once', () => {
    const f = fork();
    const next = doors(f)[1]!.room;
    f.press('confirm');
    f.updates(1);
    expect(f.stack.top()).toBe('core:delve');
    expect(f.state().next).toBe(next);
  });

  it('Enter on the update the count ends takes one door', () => {
    const f = fork();
    const before = f.entered();
    let chosen = 0;
    f.sim.events.on('core:door_chosen', () => chosen++, 'tests');
    f.updates(179);
    f.press('confirm');
    f.updates(1);
    expect(f.stack.top()).toBe('core:delve');
    for (let i = 0; i < 60 * 60 && f.entered() === before; i++) f.step();
    expect(chosen).toBe(1);
    expect(f.entered()).toBe(before + 1);
  });

  it('at the stairs it descends', () => {
    const f = fork();
    while (f.state().phase !== 'stairs') {
      f.press('confirm');
      f.updates(1);
      f.toChoice();
    }
    expect(cursor(f)).toBe(0);
    expect(line(f)).toBe('3');
    f.updates(180);
    expect(f.state().depth).toBe(2);
  });

  it('a tap on a door takes that door', () => {
    const f = fork();
    const next = doors(f)[0]!.room;
    const col = f.screen().split('\n')[OPTION_ROW]!.indexOf('1 Fight');
    expect(col).toBeGreaterThan(0);
    f.input.tap(col, OPTION_ROW);
    f.updates(1);
    expect(f.stack.top()).toBe('core:delve');
    expect(f.state().next).toBe(next);
  });

  it('a tap beside the box changes nothing and the count goes on', () => {
    const f = fork();
    f.updates(60);
    f.input.tap(0, 0);
    f.updates(1);
    expect(f.stack.top()).toBe('core:fork');
    expect(cursor(f)).toBe(1);
    f.updates(118);
    expect(f.stack.top()).toBe('core:fork');
    f.updates(1);
    expect(f.stack.top()).toBe('core:delve');
  });

  it.each(['en', 'ru'])('a tap in the box off the options stops the count and takes nothing (%s)', (language) => {
    const f = fork(3, language);
    f.updates(60);
    f.input.tap(((f.world.grid.cols - BOX.w) >> 1) + 2, BOX.y + 1);
    f.updates(1);
    expect(cursor(f)).toBe(1);
    f.updates(1000);
    expect(f.stack.top()).toBe('core:fork');
    expect(f.screen()).not.toContain(f.core.api.t('fork.countdown', { n: 1 }));
  });

  it.each([
    ['en', 'stops the count'],
    ['ru', 'счёт встанет'],
  ])('the hint says a move stops the count, only while there is one (%s)', (language, words) => {
    const counting = fork(3, language).screen().split('\n')[BOX.y + BOX.h - 2]!;
    expect(counting).toContain(words);
    expect(counting).not.toContain('…');
    expect(fork(0, language).screen()).not.toContain(words);
  });

  it('seconds 0 waits, and no countdown line is drawn (the test fixture default)', () => {
    for (const f of [fork(0), fork(null)]) {
      f.updates(1000);
      expect(f.stack.top()).toBe('core:fork');
      expect(line(f)).toBeUndefined();
    }
  });

  it.each(['en', 'ru'])('the countdown line fits the box (%s)', (language) => {
    const f = fork(60, language);
    const text = f.core.api.t('fork.countdown', { n: 60 });
    expect(text).toContain('60');
    for (const box of Object.values(FORK_BOXES)) expect(text.length).toBeLessThanOrEqual(box.w - 4);
    expect(f.screen().split('\n')[BOX.y + BOX.h - 3]).toContain(text);
  });
});
