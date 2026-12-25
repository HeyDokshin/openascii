import { afterEach, describe, expect, it, vi } from 'vitest';
import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import type { DelveState } from '../../src/mods/core/delve/components';
import { DELVE, FIGHTER, POS, SKILLS, UNIT, type Fighter, type HeroSkills, type Pos, type Unit } from '../../src/mods/core/delve/components';
import { delveContext } from '../../src/mods/core/delve/context';
import { endDelve } from '../../src/mods/core/delve/flow';
import { TOUCH_ROW, doorLabelRow } from '../../src/mods/core/delve/hud';
import { FORK_BOXES } from '../../src/mods/core/screens/fork';
import { HeroSaveDef, newHero, type HeroSave } from '../../src/mods/core/game/hero';
import type { HostTouch, Id, LoadedMod, TouchButton } from '../../src/sdk/index';
import { bootCore, keysOnly, type CoreBoot } from './boot';

const WARDEN = 'core:warden' as Id;
const CRYPT = 'core:crypt' as Id;
/** Ticks a test lets a delve run before giving up (a floor at walking pace is well under this). */
const MAX_TICKS = 60 * 60 * 5;
/** More options than any choice screen lists. */
const MAX_OPTIONS = 8;

afterEach(() => vi.restoreAllMocks());

interface Delve extends CoreBoot {
  events: [string, unknown][];
  saves: number;
  state(): DelveState | undefined;
  heroX(): number;
  /** Ticks until the delve waits at a fork or the stairs (the screen on top is then core:fork). */
  untilChoice(): DelveState;
  /** On the fork screen: moves the cursor to option `i` and confirms. */
  choose(i: number): void;
  hero(): HeroSave;
}

function account(hero?: HeroSave): AccountSave {
  const a = newAccount();
  createSlot(a, 0, 'Ada', WARDEN);
  if (hero !== undefined) a.slots[0]!.hero = encode(HeroSaveDef, hero);
  return a;
}

/**
 * Core booted to its title with Ada's hub opened over it; `enter` (default) opens the delve post. The rooms fight, so
 * unless `mortal`, a test system keeps the hero's life full (these tests are about the room flow, not the fights);
 * and unless `loot`, another sweeps the drops off the floor before the hero reaches them (nor about drops:
 * `delve-loot.test.ts`), so what is found is what a test sets.
 */
function boot(opts: { account?: AccountSave; mods?: LoadedMod[]; enter?: boolean; seed?: number; hub?: boolean; mortal?: boolean; loot?: boolean } = {}): Delve {
  const acc = opts.account ?? account();
  const b = bootCore(opts.seed ?? 1, opts.mods ?? [], 'core:title' as Id, {}, {}, acc);
  if (opts.loot !== true) {
    const floor = delveContext(b.core).loot;
    b.sim.addSystem({ id: 'tests:no_loot' as Id, order: 16, owner: 'tests', tick: () => floor.clear() });
  }
  if (opts.mortal !== true) {
    const fighters = b.world.entities.component<Fighter>(FIGHTER);
    const units = b.world.entities.component<Unit>(UNIT);
    const query = b.world.entities.defineQuery(FIGHTER, UNIT);
    b.sim.addSystem({
      id: 'tests:immortal' as Id,
      order: 11,
      owner: 'tests',
      tick: () => {
        for (const e of query.ids) if (units.get(e)!.team === 0) fighters.get(e)!.life = 1e9;
      },
    });
  }
  const events: [string, unknown][] = [];
  for (const type of ['core:delve_start', 'core:room_entered', 'core:room_cleared', 'core:fork', 'core:door_chosen', 'core:floor_done', 'core:delve_end'])
    b.sim.events.on(type, (p) => events.push([type, structuredClone(p)]), 'tests');
  let saves = 0;
  b.sim.events.on('host:save_requested', () => saves++, 'tests');
  const delveQuery = b.world.entities.defineQuery(DELVE);
  const delves = b.world.entities.component<DelveState>(DELVE);
  const unitQuery = b.world.entities.defineQuery(UNIT, POS);
  const units = b.world.entities.component<Unit>(UNIT);
  const pos = b.world.entities.component<Pos>(POS);
  const d: Delve = {
    ...b,
    events,
    get saves() {
      return saves;
    },
    state: () => {
      const e = delveQuery.ids[0];
      return e === undefined ? undefined : delves.get(e);
    },
    heroX() {
      for (const e of unitQuery.ids) if (units.get(e)!.team === 0) return pos.get(e)!.x;
      throw new Error('no hero');
    },
    untilChoice() {
      for (let i = 0; i < MAX_TICKS; i++) {
        const s = d.state();
        if (s !== undefined && (s.phase === 'fork' || s.phase === 'stairs')) {
          expect(b.stack.top()).toBe('core:fork');
          return s;
        }
        // A room's feature that asks (a shrine's blessings, a cursed chest): its first option.
        if (s?.phase === 'offer') {
          expect(b.stack.top()).toBe('core:fork');
          b.press('confirm');
          b.frame();
        }
        b.step();
      }
      throw new Error('the delve never reached a fork or the stairs');
    },
    choose(i) {
      // The cursor starts on the best option (a floor's doors), so it is moved until it stands on `i`.
      for (let k = 0; k < MAX_OPTIONS && delveContext(b.core).choiceCursor !== i; k++) {
        b.press('right');
        b.frame();
      }
      b.press('confirm');
      b.frame();
    },
    hero: () => decode(HeroSaveDef, acc.slots[0]!.hero),
  };
  if (opts.hub !== false) b.stack.push('core:hub' as Id);
  if (opts.enter !== false) {
    // The town's cursor starts at the Portal: Enter opens it, Enter again goes down at the deepest depth (1 here).
    for (let i = 0; i < 2; i++) {
      b.press('confirm');
      b.frame();
    }
  }
  return d;
}

/** Walks a whole floor, taking door `door` (or the last one) at every fork; returns at the stairs. */
function walkFloor(d: Delve, door = 0): DelveState {
  for (;;) {
    const s = d.untilChoice();
    if (s.phase === 'stairs') return s;
    d.choose(Math.min(door, s.floor.rooms[s.room]!.doors.length - 1));
  }
}

describe('a delve', () => {
  it('starts from the hub post: the delve screen, the hero in room 0 of a depth-1 crypt floor, the simulation running', () => {
    const d = boot();
    expect(d.stack.top()).toBe('core:delve');
    const s = d.state()!;
    expect(s).toMatchObject({ slot: 0, dungeon: CRYPT, depth: 1, room: 0 });
    expect(['walk', 'fight']).toContain(s.phase);
    expect(s.floor.rooms.length).toBeGreaterThan(2);
    expect(d.host.speed).toBe(1);
    expect(d.events[0]).toEqual(['core:delve_start', { slot: 0, dungeon: CRYPT, depth: 1, seed: s.seed }]);
    expect(d.events[1]).toEqual(['core:room_entered', { index: 0, kind: s.floor.rooms[0]!.kind }]);
    const x = d.heroX();
    d.step(60);
    expect(d.heroX()).toBeGreaterThan(x);
    const text = d.screen();
    expect(text).toContain('Ashen Crypt');
    expect(text).toMatch(/Depth 1/);
  });

  it('reaches the stairs through its fights, taking the doors chosen by index; the rooms entered follow the doors', () => {
    const warn = vi.spyOn(console, 'warn');
    const error = vi.spyOn(console, 'error');
    for (const door of [0, 1, 2]) {
      const d = boot({ seed: 3 + door });
      const path: number[] = [0];
      for (;;) {
        const s = d.untilChoice();
        if (s.phase === 'stairs') break;
        const doors = s.floor.rooms[s.room]!.doors;
        expect(doors.length).toBeGreaterThan(1);
        expect(d.events.at(-1)).toEqual(['core:fork', { doors: doors.map((x) => x.label) }]);
        // The fork screen labels every door in the player's language.
        const text = d.screen();
        for (const x of doors) expect(text).toContain({ fight: 'Fight', elite: 'Elite pack', shrine: 'Shrine', treasure: 'Treasure room', cursed: 'Cursed chest', rest: 'Rest spot', stairs: 'Stairs down', boss: 'Boss lair' }[x.label]);
        const i = Math.min(door, doors.length - 1);
        d.choose(i);
        expect(d.stack.top()).toBe('core:delve');
        expect(d.events.filter(([t]) => t === 'core:door_chosen').at(-1)).toEqual(['core:door_chosen', { door: i }]);
        path.push(doors[i]!.room);
      }
      const s = d.state()!;
      expect(s.floor.rooms[s.room]!.kind).toBe('stairs');
      const entered = d.events.filter(([t]) => t === 'core:room_entered').map(([, p]) => (p as { index: number }).index);
      // Every room on the path was entered in order, single-door rooms included.
      let k = 0;
      for (const room of entered) if (room === path[k]) k++;
      expect(k).toBe(path.length);
      expect(entered.at(-1)).toBe(s.room);
      // Every room entered was cleared, its fight (if any) won.
      expect(d.events.filter(([t]) => t === 'core:room_cleared')).toHaveLength(entered.length);
    }
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('writes a checkpoint at the stairs room (a save is requested); a depth unlocks when the hero arrives on it', () => {
    const d = boot();
    expect(d.hero().unlocked[CRYPT]).toBe(1);
    d.state()!.found.gold = 25;
    const saves = d.saves;
    const s = walkFloor(d);
    expect(d.events.some(([t, p]) => t === 'core:floor_done' && (p as { depth: number }).depth === 1)).toBe(true);
    const hero = d.hero();
    // Experience comes from the fights on the way.
    expect(s.found.xp).toBeGreaterThan(0);
    expect(hero.checkpoint).toEqual({ dungeon: CRYPT, depth: 1, banked: { gold: 25, materials: {}, items: 0, xp: s.found.xp } });
    expect(hero.gold).toBe(25);
    expect(hero.unlocked[CRYPT]).toBe(1);
    expect(s.checkpoint).toEqual(hero.checkpoint);
    expect(d.saves).toBeGreaterThan(saves);
    // Descending: depth 2 is reached, unlocked and written at once.
    const before = d.saves;
    d.choose(0);
    expect(d.hero().unlocked[CRYPT]).toBe(2);
    expect(d.saves).toBeGreaterThan(before);
  });

  it('a stale checkpoint is resolved before a delve starts, so its banked finds are never taken off new ones', () => {
    const hero = { ...newHero(), gold: 70 };
    hero.checkpoint = { dungeon: CRYPT, depth: 1, banked: { gold: 40, materials: {}, items: 0, xp: 0 } };
    const acc = account(hero);
    acc.activeSlot = 0;
    const d = boot({ account: acc, enter: false, hub: false });
    d.sim.events.emit('core:start_delve', { dungeon: CRYPT, depth: 1, seed: 5 });
    expect(d.events[0]).toEqual(['core:delve_end', { reason: 'closed', dungeon: CRYPT, depth: 1, startDepth: 1, kept: { gold: 40, materials: {}, items: 0, xp: 0 }, lost: { gold: 0, materials: {}, items: 0, xp: 0 }, kills: 0, levels: 0, bosses: [], ticks: 0 }]);
    expect(d.events[1]![0]).toBe('core:delve_start');
    expect(d.hero().checkpoint).toBeNull();
    d.state()!.found.gold = 10;
    walkFloor(d);
    expect(d.hero().gold).toBe(80);
  });

  it('a fork or stairs choice that goes away without a choice is opened again by the delve screen', () => {
    const d = boot();
    const s = d.untilChoice();
    d.stack.pop();
    expect(d.stack.top()).toBe('core:delve');
    d.frame();
    expect(d.stack.top()).toBe('core:fork');
    expect(d.state()!.phase).toBe(s.phase);
    d.choose(0);
    expect(d.stack.top()).toBe('core:delve');
  });

  it.each([
    ['en', 'Fight', 'Rest spot', 'Treasure room'],
    ['ru', 'Схватка', 'Привал', 'Сокровищница'],
  ])('at a three-door fork no door label, marker or highlight is under the box, the cursor on each door (%s)', (language, ...names) => {
    const acc = account();
    acc.settings.$display = { v: 2, data: { backend: 'auto', reducedMotion: false, language } };
    const d = boot({ account: acc, seed: 5 });
    const s = d.untilChoice();
    expect(s.phase).toBe('fork');
    expect(s.floor.rooms[s.room]!.doors.map((x) => x.label)).toEqual(['fight', 'rest', 'treasure']);
    const box = FORK_BOXES.fork;
    for (let i = 0; i < names.length; i++) {
      const row = doorLabelRow(i);
      expect(row < box.y || row >= box.y + box.h, `door ${i + 1}'s label row ${row} is outside the box rows ${box.y}..${box.y + box.h - 1}`).toBe(true);
    }
    // The cursor starts on the best door (the treasure room, the third) and goes round.
    const first = delveContext(d.core).choiceCursor;
    expect(first).toBe(2);
    for (let k = 0; k < names.length; k++) {
      const cursor = (first + k) % names.length;
      const lines = d.screen().split('\n');
      for (let i = 0; i < names.length; i++) {
        const line = lines[doorLabelRow(i)]!;
        expect(line, `cursor ${cursor}: door ${i + 1}`).toContain(`${i + 1} ${names[i]}`);
        const at = line.indexOf(`${i + 1} ${names[i]}`);
        expect(line.slice(at - 3, at).includes('>'), `cursor ${cursor}: the marker stands before door ${i + 1}'s label only if the cursor is on it`).toBe(i === cursor);
      }
      d.press('right');
      d.frame();
    }
  });

  it.each([
    ['en', 'Fight', 'Rest spot', 'Treasure room'],
    ['ru', 'Схватка', 'Привал', 'Сокровищница'],
  ])('doors bunched at either edge of the screen keep every label and its marker whole (%s)', (language, ...names) => {
    const acc = account();
    acc.settings.$display = { v: 2, data: { backend: 'auto', reducedMotion: false, language } };
    const d = boot({ account: acc, seed: 5 });
    d.untilChoice();
    const ctx = delveContext(d.core);
    const cols = d.world.grid.cols;
    for (const at of [
      [cols - 12, cols - 6, cols - 1],
      [cols + 30, cols + 50, cols + 70],
      [-40, -20, 0],
    ]) {
      for (let i = 0; i < names.length; i++) ctx.doorXs[i] = ctx.scene.camX + at[i]!;
      for (let cursor = 0; cursor < names.length; cursor++) {
        const lines = d.screen().split('\n');
        for (let i = 0; i < names.length; i++) {
          const text = `${i + 1} ${names[i]}`;
          const line = lines[doorLabelRow(i)]!;
          expect(line, `doors at ${at.join(', ')}, cursor ${cursor}`).toContain(` ${text} `);
          if (i === ctx.choiceCursor) expect(line, `doors at ${at.join(', ')}: the marker of door ${i + 1}`).toContain(`> ${text} `);
        }
        d.press('right');
        d.frame();
      }
    }
  });

  it('the stairs offer Descend and Return to hub; returning ends the delve as left, keeping what was found, back in the hub', () => {
    const d = boot();
    d.state()!.found.gold = 25;
    walkFloor(d);
    const text = d.screen();
    expect(text).toContain('Descend');
    expect(text).toContain('Return to hub');
    d.state()!.found.gold = 30; // picked up in the stairs room
    const xp = d.state()!.found.xp;
    const saves = d.saves;
    d.choose(1);
    expect(d.events.at(-1)).toEqual(['core:delve_end', expect.objectContaining({ reason: 'left', depth: 1, kept: { gold: 30, materials: {}, items: 0, xp }, lost: { gold: 0, materials: {}, items: 0, xp: 0 } })]);
    d.frame();
    expect(d.stack.top()).toBe('core:summary'); // The delve's summary, over the town.
    expect(d.state()).toBeUndefined();
    expect(d.host.speed).toBe(0);
    expect(d.hero()).toMatchObject({ gold: 30, checkpoint: null });
    expect(d.saves).toBeGreaterThan(saves);
    expect(d.screen()).toContain('Gold: 30 kept');
  });

  it.each([
    ['by default', {}, { gold: 0, materials: {} }, 41, 7],
    ['with the loss share an old save stored', { deathLossShare: 0.5 }, { gold: 0, materials: {} }, 41, 7],
    ['with death.lossShare 0.5', { death: { lossShare: 0.5 } }, { gold: 20, materials: { 'core:oath_mark': 3 } }, 21, 4],
  ] as const)('a death keeps all gold, materials and Oath Marks found (%s)', (_name, core, lost, gold, marks) => {
    // No potion drinks itself as the hero falls.
    const acc = account(keysOnly(newHero()));
    acc.settings.core = core;
    const d = boot({ account: acc, mortal: true });
    d.state()!.found.gold = 41;
    d.state()!.found.materials['core:oath_mark' as Id] = 7;
    const ctx = delveContext(d.core);
    ctx.fighters.get(ctx.hero)!.life = 0;
    for (let i = 0; i < 600 && d.state() !== undefined; i++) {
      d.step();
      d.frame();
    }
    expect(d.events.at(-1)).toEqual(['core:delve_end', expect.objectContaining({ reason: 'died', kept: expect.objectContaining({ gold, materials: { 'core:oath_mark': marks } }), lost: { ...lost, items: 0, xp: 0 } })]);
    expect(d.hero()).toMatchObject({ gold, materials: { 'core:oath_mark': marks } });
  });

  it('delve_end carries the summary: the depth started from and reached, the kills, the levels gained, the bosses slain and the ticks it took', () => {
    const d = boot({ enter: false });
    let kills = 0;
    d.sim.events.on('core:killed', () => kills++, 'tests');
    d.sim.events.emit('core:start_delve', { dungeon: CRYPT, depth: 1, seed: 3 });
    const start = d.sim.tickCount;
    const level = delveContext(d.core).heroSave!.level;
    walkFloor(d);
    d.choose(1);
    const [, end] = d.events.at(-1)! as [string, Record<string, unknown>];
    expect(kills).toBeGreaterThan(0);
    expect(end).toMatchObject({ reason: 'left', startDepth: 1, depth: 1, kills, levels: d.hero().level - level, bosses: [] });
    expect(end.ticks).toBe(d.sim.tickCount - start);
  });

  it("the hero's tonics are drunk when a delve starts: on its stats for the delve, gone from the save; one whose mod is not loaded waits", () => {
    const d = boot({ account: account({ ...newHero(), tonics: ['core:marrow_draught' as Id, 'gone:brew' as Id] }), enter: false });
    const life = (): number => d.world.stats(delveContext(d.core).hero).get('core:life' as Id);
    d.sim.events.emit('core:start_delve', { dungeon: CRYPT, depth: 1, seed: 3 });
    expect(d.hero().tonics).toEqual(['gone:brew']);
    const withTonic = life();
    endDelve(d.core, 'closed');
    d.sim.events.emit('core:start_delve', { dungeon: CRYPT, depth: 1, seed: 3 });
    expect(withTonic).toBeCloseTo(life() * 1.15);
  });

  it('descending starts the next depth on a new floor; its stairs move the checkpoint down', () => {
    const d = boot();
    walkFloor(d);
    d.choose(0);
    const s = d.state()!;
    expect(s).toMatchObject({ depth: 2, room: 0 });
    expect(d.events.filter(([t]) => t === 'core:room_entered').at(-1)).toEqual(['core:room_entered', { index: 0, kind: s.floor.rooms[0]!.kind }]);
    walkFloor(d);
    expect(d.hero().checkpoint).toMatchObject({ dungeon: CRYPT, depth: 2 });
    expect(d.hero().unlocked[CRYPT]).toBe(2);
  });

  it('the delve ends once: a second end of the same delve does nothing', () => {
    const d = boot();
    endDelve(d.core, 'closed');
    endDelve(d.core, 'left');
    expect(d.events.filter(([t]) => t === 'core:delve_end')).toHaveLength(1);
    d.frame();
    expect(d.stack.top()).toBe('core:summary'); // The delve's summary, over the town.
  });

  it('a unit of the other team within the engage range stops the hero; once it is gone the hero walks on', () => {
    const d = boot();
    d.step(5);
    const e = d.world.entities.create();
    const p = d.world.entities.component<Pos>(POS).add(e);
    p.x = d.heroX() + 6;
    p.w = 6;
    d.world.entities.component<Unit>(UNIT).add(e).team = 1;
    d.step(2);
    const x = d.heroX();
    d.step(60);
    expect(d.heroX()).toBe(x);
    d.world.entities.destroy(e);
    d.step(60);
    expect(d.heroX()).toBeGreaterThan(x);
  });
});

describe('pause during a delve', () => {
  it('pause opens over the delve; Resume closes it, Abandon ends the delve as closed and returns to the hub', () => {
    const d = boot();
    d.state()!.found.gold = 12;
    d.press('pause');
    d.frame();
    expect(d.stack.top()).toBe('core:pause');
    expect(d.host.speed).toBe(0);
    const text = d.screen();
    expect(text).toContain('Resume');
    expect(text).toContain('Abandon delve');
    d.press('back');
    d.frame();
    expect(d.stack.top()).toBe('core:delve');
    expect(d.host.speed).toBe(1);
    d.press('pause');
    d.frame();
    d.press('down');
    d.frame();
    d.press('confirm');
    d.frame();
    expect(d.events.at(-1)).toEqual(['core:delve_end', expect.objectContaining({ reason: 'closed', depth: 1, kept: { gold: 0, materials: {}, items: 0, xp: 0 }, lost: { gold: 12, materials: {}, items: 0, xp: 0 } })]);
    d.frame();
    expect(d.stack.top()).toBe('core:summary'); // The delve's summary, over the town.
    expect(d.hero().gold).toBe(0);
  });
});

describe('a portrait window', () => {
  it('pauses a delve on top: no tick runs until the player resumes; turning back does not resume', () => {
    const d = boot();
    expect(d.stack.top()).toBe('core:delve');
    d.sim.events.emit('host:orientation', { portrait: true });
    expect(d.stack.top()).toBe('core:pause');
    expect(d.host.speed).toBe(0);
    const depth = d.stack.depth();
    const ticks = d.sim.tickCount;
    d.frame(30);
    expect(d.sim.tickCount).toBe(ticks);
    // Still portrait, or portrait again: the pause screen is not stacked twice.
    d.sim.events.emit('host:orientation', { portrait: true });
    expect(d.stack.depth()).toBe(depth);
    d.sim.events.emit('host:orientation', { portrait: false });
    d.frame(30);
    expect(d.stack.top()).toBe('core:pause');
    expect(d.host.speed).toBe(0);
    d.press('back');
    d.frame();
    expect(d.stack.top()).toBe('core:delve');
    expect(d.host.speed).toBe(1);
  });

  it('pushes nothing in the hub, nor over a choice screen', () => {
    const d = boot({ enter: false });
    expect(d.stack.top()).toBe('core:hub');
    d.sim.events.emit('host:orientation', { portrait: true });
    expect(d.stack.top()).toBe('core:hub');
    const e = boot();
    e.untilChoice();
    e.sim.events.emit('host:orientation', { portrait: true });
    expect(e.stack.top()).toBe('core:fork');
  });
});

describe('touch in a delve', () => {
  /** A host's touch as the app gives it: touched once, the strip placed or not; every strip set is recorded. */
  function fakeTouch(stripPlaced: boolean): HostTouch & { strips: (readonly TouchButton[] | null)[] } {
    const strips: (readonly TouchButton[] | null)[] = [];
    return { strips, setStrip: (b) => strips.push(b), active: () => true, stripPlaced: () => stripPlaced };
  }

  /** The column of `label` on row `row` of the screen (its first cell), or -1. */
  const colOf = (d: Delve, row: number, label: string): number => {
    const line = d.screen().split('\n')[row]!;
    const i = line.indexOf(label);
    return i < 0 ? -1 : [...line.slice(0, i)].length;
  };

  it('at a fork, a tap on the second option takes the second door', () => {
    const d = boot({ seed: 4 });
    let s = d.untilChoice();
    while (s.phase !== 'fork') {
      d.choose(0);
      s = d.untilChoice();
    }
    expect(s.floor.rooms[s.room]!.doors.length).toBeGreaterThan(1);
    const row = FORK_BOXES.fork.y + 2;
    const col = colOf(d, row, '2 ');
    expect(col).toBeGreaterThan(0);
    d.input.tap(col + 2, row);
    d.frame();
    expect(d.stack.top()).toBe('core:delve');
    expect(d.events.filter(([t]) => t === 'core:door_chosen').at(-1)).toEqual(['core:door_chosen', { door: 1 }]);
  });

  it('a tap off the fork\'s options (or on the hint row\'s buttons) leaves the fork open and takes no door', () => {
    const d = boot({ seed: 4, enter: false });
    d.host.touch = fakeTouch(false);
    for (let i = 0; i < 2; i++) {
      d.press('confirm');
      d.frame();
    }
    let s = d.untilChoice();
    while (s.phase !== 'fork') {
      d.choose(0);
      s = d.untilChoice();
    }
    const chosen = d.events.filter(([t]) => t === 'core:door_chosen').length;
    for (const [col, row] of [[40, 15], [3, FORK_BOXES.fork.y + 2], [40, TOUCH_ROW], [5, TOUCH_ROW]] as const) {
      d.input.tap(col, row);
      d.frame(2);
    }
    expect(d.stack.top()).toBe('core:fork');
    expect(d.events.filter(([t]) => t === 'core:door_chosen')).toHaveLength(chosen);
  });

  it('the tap of the frame the fork opens on is swallowed: the fork does not take a door with it', () => {
    const d = boot({ seed: 4 });
    const s = d.untilChoice();
    const chosen = d.events.filter(([t]) => t === 'core:door_chosen').length;
    d.stack.pop();
    expect(d.stack.top()).toBe('core:delve');
    d.input.tap(40, 15);
    d.frame();
    expect(d.stack.top()).toBe('core:fork');
    d.frame(2);
    expect(d.stack.top()).toBe('core:fork');
    expect(d.state()!.phase).toBe(s.phase);
    expect(d.events.filter(([t]) => t === 'core:door_chosen')).toHaveLength(chosen);
  });

  it('on the pause screen with the cursor on Abandon, a tap off the options does nothing', () => {
    const d = boot();
    d.press('pause');
    d.frame();
    d.press('down');
    d.frame();
    expect(d.screen()).toMatch(/> Abandon delve/);
    for (const [col, row] of [[5, 5], [40, 25]] as const) {
      d.input.tap(col, row);
      d.frame(2);
    }
    expect(d.stack.top()).toBe('core:pause');
    expect(d.events.some(([t]) => t === 'core:delve_end')).toBe(false);
  });

  it('sets the strip on enter (skills, potion, speed, bag, pause, auto) and removes it when the delve screen exits', () => {
    const d = boot({ enter: false });
    const touch = fakeTouch(true);
    d.host.touch = touch;
    for (let i = 0; i < 2; i++) {
      d.press('confirm');
      d.frame();
    }
    expect(d.stack.top()).toBe('core:delve');
    const strip = touch.strips.at(-1)!;
    expect(strip.map((b) => b.action)).toEqual(['skill1', 'skill2', 'skill3', 'potion', 'speed', 'bag', 'pause', 'auto']);
    expect(strip.every((b) => b.label.length > 0)).toBe(true);
    // Another screen over it takes the strip away; back on top, it returns.
    d.press('pause');
    d.frame();
    expect(touch.strips.at(-1)).toBeNull();
    d.press('back');
    d.frame();
    expect(touch.strips.at(-1)).toEqual(strip);
    endDelve(d.core, 'closed');
    d.frame();
    expect(d.stack.top()).not.toBe('core:delve');
    // The delve's strip went (null) before the screen now on top set its own.
    const removed = touch.strips.lastIndexOf(null);
    expect(removed).toBeGreaterThan(touch.strips.lastIndexOf(strip));
    expect(touch.strips.at(-1)?.map((b) => b.action)).toEqual(['back', 'bag', 'up', 'left', 'right', 'down', 'confirm']);
  });

  it('with no strip placed, a tap on the potion on the hint row drinks the potion on the next tick, once', () => {
    const d = boot({ account: account(keysOnly(newHero())), enter: false, mortal: true });
    d.host.touch = fakeTouch(false);
    for (let i = 0; i < 2; i++) {
      d.press('confirm');
      d.frame();
    }
    d.step();
    const k = d.world.entities.component<HeroSkills>(SKILLS).get(delveContext(d.core).hero)!;
    const hf = delveContext(d.core).fighters.get(delveContext(d.core).hero)!;
    const charges = k.potions;
    expect(charges).toBeGreaterThan(0);
    const col = colOf(d, TOUCH_ROW, 'Potion');
    expect(col).toBeGreaterThanOrEqual(0);
    hf.life = hf.maxLife / 2;
    d.input.tap(col + 1, TOUCH_ROW);
    d.stack.update(1 / 60);
    d.input.endFrame();
    // The tap was read: no confirm follows it.
    expect(d.input.pressed('confirm')).toBe(false);
    d.step();
    expect(k.potions).toBe(charges - 1);
    hf.life = hf.maxLife / 2;
    d.step(5);
    expect(k.potions).toBe(charges - 1);
    expect(k.potionRefusedAt).toBe(-Infinity);
    // Under the pause screen the hint row shows the keys again: the buttons are read only while the delve is on top.
    d.press('pause');
    d.frame();
    expect(colOf(d, TOUCH_ROW, 'Potion')).toBe(-1);
  });

  it('a tap on the Portal\'s dungeon starts the delve there; a tap on Abandon in the pause screen abandons it', () => {
    const d = boot({ enter: false });
    d.press('confirm');
    d.frame();
    expect(d.stack.top()).toBe('core:portal');
    const lines = d.screen().split('\n');
    const row = lines.findIndex((l) => l.includes('Ashen Crypt'));
    d.input.tap(10, row);
    d.frame();
    expect(d.stack.top()).toBe('core:delve');
    expect(d.state()).toMatchObject({ dungeon: CRYPT, depth: 1 });
    d.press('pause');
    d.frame();
    const pause = d.screen().split('\n');
    const at = pause.findIndex((l) => l.includes('Abandon delve'));
    d.input.tap(pause[at]!.indexOf('Abandon delve') + 2, at);
    d.frame();
    expect(d.events.at(-1)).toEqual(['core:delve_end', expect.objectContaining({ reason: 'closed' })]);
  });

  it("a tap off the Portal's dungeons and depth line starts nothing; a tap on its hint line starts the delve", () => {
    const d = boot({ enter: false });
    d.press('confirm');
    d.frame();
    expect(d.stack.top()).toBe('core:portal');
    const lines = d.screen().split('\n');
    const empty = lines.findIndex((l, i) => i > 2 && i < lines.length - 4 && l.slice(1, -1).trim() === '');
    expect(empty).toBeGreaterThan(0);
    for (const [col, row] of [[40, empty], [2, 1]] as const) {
      d.input.tap(col, row);
      d.frame(2);
    }
    expect(d.stack.top()).toBe('core:portal');
    expect(d.events.some(([t]) => t === 'core:delve_start')).toBe(false);
    const hint = lines.findIndex((l) => l.includes('Esc'));
    expect(hint).toBe(lines.length - 3);
    d.input.tap(4, hint);
    d.frame();
    expect(d.stack.top()).toBe('core:delve');
    expect(d.state()).toMatchObject({ dungeon: CRYPT, depth: 1 });
  });

  it('with the strip placed beside the grid, the hint row shows the keys and a tap there is no press', () => {
    const d = boot({ enter: false });
    d.host.touch = fakeTouch(true);
    for (let i = 0; i < 2; i++) {
      d.press('confirm');
      d.frame();
    }
    expect(colOf(d, TOUCH_ROW, 'Potion')).toBe(-1);
    expect(d.screen().split('\n')[TOUCH_ROW]).toContain('potion');
  });
});

describe('a save made mid-delve', () => {
  it('loads to the hub as if the hero had left at the last stairs: banked finds kept, later ones gone, no penalty', () => {
    const d = boot();
    d.state()!.found.gold = 20;
    walkFloor(d);
    const xp = d.state()!.found.xp;
    d.choose(0); // descend
    d.state()!.found.gold = 55;
    d.step(30);
    // The game is closed here: what storage holds is the account as last written.
    const stored = structuredClone(d.account);
    const again = boot({ account: stored, enter: false });
    expect(again.stack.top()).toBe('core:hub');
    expect(again.hero()).toMatchObject({ gold: 20, checkpoint: null });
    expect(again.saves).toBeGreaterThan(0);
    expect(again.events).toContainEqual(['core:delve_end', { reason: 'closed', dungeon: CRYPT, depth: 1, startDepth: 1, kept: { gold: 20, materials: {}, items: 0, xp }, lost: { gold: 0, materials: {}, items: 0, xp: 0 }, kills: 0, levels: 0, bosses: [], ticks: 0 }]);
    expect(again.screen()).toMatch(/Gold 20/);
  });

  it('a checkpoint in a dungeon whose mod is not loaded does not break the slot: the hero is in the hub with everything', () => {
    const warn = vi.spyOn(console, 'warn');
    const hero = { ...newHero(), gold: 70, unlocked: { ['gone:pit' as Id]: 4 } };
    hero.checkpoint = { dungeon: 'gone:pit' as Id, depth: 3, banked: { gold: 40, materials: {}, items: 0, xp: 5 } };
    const d = boot({ account: account(hero), enter: false });
    expect(d.stack.top()).toBe('core:hub');
    expect(d.hero()).toMatchObject({ gold: 70, checkpoint: null, unlocked: { 'gone:pit': 4 } });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('the hub saves what it changes', () => {
  it('a hero first opened (or migrated) is written and a save requested; an unchanged one is not saved again', () => {
    const d = boot({ enter: false });
    expect(d.saves).toBe(1);
    expect(d.hero()).toEqual(newHero());
    d.press('back');
    d.frame();
    d.stack.push('core:hub' as Id);
    expect(d.saves).toBe(1);
  });
});

describe('a dungeon a mod adds with nothing usable', () => {
  const bare: LoadedMod = {
    manifest: { id: 'bare', name: 'Bare', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
    data: { 'data/dungeons/pit.json': [{ id: 'pit', name: 'Pit', rooms: '#bare:nothing', backdrop: 'bare:nowhere', floorRooms: [3, 3] }] },
    builtIn: false,
  };

  it('is walked on plain rooms with a plain backdrop to its stairs, warning once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = boot({ mods: [bare], enter: false });
    d.sim.events.emit('core:start_delve', { dungeon: 'bare:pit', depth: 1, seed: 9 });
    expect(d.stack.top()).toBe('core:delve');
    d.screen();
    walkFloor(d);
    d.screen();
    expect(d.state()!.floor.rooms.every((r) => r.def.startsWith('core:fallback_'))).toBe(true);
    expect(warn.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('an unknown dungeon does not start a delve; the player is told', () => {
    const d = boot({ enter: false });
    const notices: string[] = [];
    d.sim.events.on('host:notice', (p) => notices.push((p as { text: string }).text), 'tests');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    d.sim.events.emit('core:start_delve', { dungeon: 'gone:pit', depth: 1, seed: 1 });
    expect(d.stack.top()).toBe('core:hub');
    expect(d.state()).toBeUndefined();
    expect(notices.join()).toMatch(/gone:pit/);
  });
});
