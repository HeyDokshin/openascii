/**
 * What a new hero buys at the Mentor: the rules (`game/conveniences.ts`), the speed key and the HUD without them, the
 * Mentor's sheet of purchases, and the dev hero that owns them all.
 */

import { describe, expect, it } from 'vitest';
import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { allAuto, noAuto } from '../../src/mods/core/game/autoUse';
import { CONVENIENCE_DEFAULTS, CONVENIENCES, buyConvenience, nextSpeed, ownsAll, ownsNone, ownsSpeed, usableSpeed, whyNotBuy, type Owned } from '../../src/mods/core/game/conveniences';
import { HeroSaveDef, newHero, type HeroSave } from '../../src/mods/core/game/hero';
import { chosenSpeed, delveContext } from '../../src/mods/core/delve/context';
import { devHero } from '../../src/mods/core/index';
import { LOOK } from '../../src/mods/core/look';
import type { Id } from '../../src/sdk/index';
import { bootCore, type CoreBoot } from './boot';

const P = CONVENIENCE_DEFAULTS;
const speed2: Owned = { ...ownsNone(), speed2: true };

describe('the rules of the purchases', () => {
  const rich = (gold: number): HeroSave => ({ ...newHero(), gold });

  it('costs 40, 120 and 60 gold by default, shown in this order', () => {
    expect(P).toEqual({ speed2: 40, speed3: 120, autoUse: 60 });
    expect(CONVENIENCES).toEqual(['speed2', 'speed3', 'autoUse']);
    expect((bootCore(1).core.api.settings.get('core') as { conveniences: unknown }).conveniences).toEqual(P);
  });

  it('with a gold short it is refused; with the exact price it is bought and the gold taken', () => {
    const h = rich(39);
    expect(whyNotBuy(h, 'speed2', P)).toBe('gold');
    expect(buyConvenience(h, 'speed2', P)).toBe('gold');
    expect(h).toEqual(rich(39));
    h.gold = 40;
    expect(buyConvenience(h, 'speed2', P)).toBeNull();
    expect(h.gold).toBe(0);
    expect(h.conveniences).toEqual(speed2);
    expect(h.auto).toEqual(noAuto());
  });

  it('Quicker step needs Quick step; nothing is bought twice', () => {
    const h = rich(500);
    expect(buyConvenience(h, 'speed3', P)).toBe('needs_speed2');
    expect(h.gold).toBe(500);
    expect(buyConvenience(h, 'speed2', P)).toBeNull();
    expect(buyConvenience(h, 'speed2', P)).toBe('owned');
    expect(buyConvenience(h, 'speed3', P)).toBeNull();
    expect(h.gold).toBe(340);
  });

  it('Trained hands turns every auto flag on', () => {
    const h = rich(60);
    expect(buyConvenience(h, 'autoUse', P)).toBeNull();
    expect(h.auto).toEqual(allAuto());
  });

  it('owns 1× always, 2× with Quick step, anything above with Quicker step', () => {
    expect([1, 2, 3].map((s) => ownsSpeed(ownsNone(), s))).toEqual([true, false, false]);
    expect([1, 2, 3, 4].map((s) => ownsSpeed(speed2, s))).toEqual([true, true, false, false]);
    expect([2, 3, 4].map((s) => ownsSpeed(ownsAll(), s))).toEqual([true, true, true]);
  });

  it('the speed key steps through the owned speeds only, and stays when there is one', () => {
    expect(nextSpeed([1, 2, 3], 0, ownsNone())).toBe(0);
    expect(nextSpeed([1, 2, 3], 0, speed2)).toBe(1);
    expect(nextSpeed([1, 2, 3], 1, speed2)).toBe(0);
    expect([0, 1, 2].map((i) => nextSpeed([1, 2, 3], i, ownsAll()))).toEqual([1, 2, 0]);
    expect(nextSpeed([1.5, 4], 0, ownsNone())).toBe(0);
  });

  it('an unowned speed gives way to the highest owned one below it, else the lowest listed', () => {
    expect(usableSpeed([1, 2, 3], 2, ownsNone())).toBe(0);
    expect(usableSpeed([1, 2, 3], 2, speed2)).toBe(1);
    expect(usableSpeed([1, 2, 3], 2, ownsAll())).toBe(2);
    expect(usableSpeed([2, 3], 1, ownsNone())).toBe(0);
    expect(usableSpeed([3, 2], 0, ownsNone())).toBe(1);
  });
});

interface Game extends CoreBoot {
  acc: AccountSave;
  saved(): HeroSave;
  go(...actions: string[]): void;
  notices: string[];
}

function game(hero: Partial<HeroSave>, lang?: string): Game {
  const acc = newAccount();
  createSlot(acc, 0, 'Ada', 'core:warden' as Id);
  acc.slots[0]!.hero = encode(HeroSaveDef, { ...newHero(), ...hero });
  const settings = lang === undefined ? {} : { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: lang } } };
  const b = bootCore(1, [], 'core:title' as Id, settings, {}, acc);
  const notices: string[] = [];
  b.sim.events.on('host:notice', (p) => notices.push((p as { text: string }).text), 'tests');
  b.stack.push('core:hub' as Id);
  return {
    ...b,
    acc,
    notices,
    saved: () => decode(HeroSaveDef, acc.slots[0]!.hero),
    go(...actions) {
      for (const a of actions) {
        b.press(a);
        b.frame();
      }
    },
  };
}

function delve(hero: Partial<HeroSave>, speedIndex = 0, lang?: string): Game {
  const g = game(hero, lang);
  delveContext(g.core).speedIndex = speedIndex;
  g.sim.events.emit('core:start_delve', { dungeon: 'core:crypt', depth: 1, seed: 1 });
  expect(g.stack.top()).toBe('core:delve');
  return g;
}

/** The colour of the HUD hint's speed part. */
function speedHintFg(g: Game): number {
  const rows = g.screen().split('\n');
  const y = rows.findIndex((r) => r.includes('Tab speed'));
  expect(y).toBeGreaterThanOrEqual(0);
  return g.sim.grid.fg[y * g.sim.grid.cols + rows[y]!.indexOf('Tab speed')]!;
}

describe('the speed key in a delve', () => {
  it('a hero without Quick step stays at 1×: the hint is dim and nothing is said', () => {
    const g = delve({});
    const ctx = delveContext(g.core);
    for (let i = 0; i < 5; i++) {
      g.press('speed');
      g.step();
      expect(chosenSpeed(ctx)).toBe(1);
    }
    expect(speedHintFg(g)).toBe(LOOK.stone);
    expect(g.notices).toEqual([]);
  });

  it.each([['en', 'Tab speed'], ['ru', 'Tab скорость']])('in %s exactly the speed part of the hint is dim ("%s"): the parts stand three spaces apart in every language', (lang, part) => {
    const g = delve({}, 0, lang);
    const rows = g.screen().split('\n');
    const y = rows.findIndex((r) => r.includes(part));
    expect(y, rows.join('\n')).toBeGreaterThanOrEqual(0);
    const at = rows[y]!.indexOf(part);
    const cols = g.sim.grid.cols;
    const dim = [...rows[y]!].flatMap((ch, x) => (ch !== ' ' && g.sim.grid.fg[y * cols + x] === LOOK.stone ? [x] : []));
    // The panel's frame may share the colour: only what lies between its sides counts.
    const inside = dim.filter((x) => x > 1 && x < cols - 1);
    expect(inside).toEqual([...part].flatMap((ch, i) => (ch === ' ' ? [] : [at + i])));
  });

  it('with Quick step it goes 1× and 2×, and the hint is lit', () => {
    const g = delve({ conveniences: speed2 });
    const ctx = delveContext(g.core);
    const seen = [chosenSpeed(ctx)];
    for (let i = 0; i < 3; i++) {
      g.press('speed');
      g.step();
      seen.push(chosenSpeed(ctx));
    }
    expect(seen).toEqual([1, 2, 1, 2]);
    expect(speedHintFg(g)).toBe(LOOK.ash);
  });

  it('an index left at 3× by another character runs at 1×', () => {
    const g = delve({}, 2);
    expect(chosenSpeed(delveContext(g.core))).toBe(1);
    expect(g.screen()).toContain('Speed 1×');
    g.press('speed');
    g.step();
    expect(chosenSpeed(delveContext(g.core))).toBe(1);
  });
});

/** Each time the game asked for a save from here on. */
function saveRequests(g: Game): unknown[] {
  const out: unknown[] = [];
  g.sim.events.on('host:save_requested', (p) => out.push(p), 'tests');
  return out;
}

/** Ada at the Mentor. */
function mentor(hero: Partial<HeroSave>, lang?: string): Game {
  const g = game(hero, lang);
  g.go('left', 'confirm');
  expect(g.stack.top()).toBe('core:mentor');
  return g;
}

describe('the Mentor’s sheet of purchases', () => {
  it('opens by the speed key, and by a tap on its line; Back returns to the Mentor', () => {
    const g = mentor({ gold: 45 });
    const line = g.screen().split('\n')[25]!;
    expect(line).toContain('Tab  Training');
    g.go('speed');
    expect(g.stack.top()).toBe('core:training');
    const text = g.screen();
    expect(text).toContain('Quick step');
    expect(text).toContain('Quicker step');
    expect(text).toContain('Trained hands');
    expect(text).toContain('40 gold');
    expect(text).toContain('after Quick step');
    expect(text).toContain('need 60 gold');
    g.go('back');
    expect(g.stack.top()).toBe('core:mentor');
    g.input.tap(line.indexOf('Training'), 25);
    g.frame();
    expect(g.stack.top()).toBe('core:training');
  });

  it('Confirm buys, written and saved at once; what cannot be bought says why and changes nothing', () => {
    const g = mentor({ gold: 45 });
    g.go('speed');
    const saves = saveRequests(g);
    g.go('confirm');
    expect(g.saved().conveniences).toEqual(speed2);
    expect(g.saved().gold).toBe(5);
    expect(saves).toHaveLength(1);
    expect(g.screen()).toContain('learned');
    const stored = g.acc.slots[0]!.hero;
    g.go('confirm');
    expect(g.screen()).toContain('Quick step is learned already.');
    g.go('down', 'confirm');
    expect(g.screen()).toContain('Not enough gold: it costs 120, you hold 5.');
    expect(g.acc.slots[0]!.hero).toBe(stored);
  });

  it('buying Trained hands turns every auto flag on and requests a save', () => {
    const g = mentor({ gold: 60 });
    g.go('speed');
    const saves = saveRequests(g);
    const rows = g.screen().split('\n');
    const y = rows.findIndex((r) => r.includes('Trained hands'));
    g.input.tap(10, y);
    g.frame();
    expect(g.saved().conveniences).toEqual({ ...ownsNone(), autoUse: true });
    expect(g.saved().auto).toEqual(allAuto());
    expect(g.saved().gold).toBe(0);
    expect(saves).toHaveLength(1);
    // Back at the Mentor the hero is read again: what is written next keeps the purchase.
    g.go('back', 'potion');
    expect(g.saved().conveniences.autoUse).toBe(true);
    expect(g.saved().auto.potion).toBe(false);
  });

  it('T and Q at the Mentor answer with a notice until Trained hands is owned', () => {
    const g = mentor({ level: 6, skillSlots: ['core:gate_sweep' as Id, null, null], skillsSlotted: true });
    const stored = g.acc.slots[0]!.hero;
    g.go('auto', 'potion');
    expect(g.notices).toEqual(['The Mentor teaches hands to act on their own', 'The Mentor teaches hands to act on their own']);
    expect(g.acc.slots[0]!.hero).toBe(stored);
  });

  it.each(['en', 'ru'])('in %s every line fits the frame, whatever a row says', (lang) => {
    for (const hero of [{}, { gold: 999_999_999 }, { conveniences: ownsAll() }]) {
      const g = mentor(hero, lang);
      expect(g.screen().split('\n')[25]!).not.toContain('…');
      g.go('speed');
      for (let i = 0; i < CONVENIENCES.length; i++) {
        g.go('confirm');
        const text = g.screen();
        expect(text).not.toContain('…');
        for (const row of text.split('\n').slice(1, 27)) expect(row.at(-1)).toBe('│');
        g.go('down');
      }
    }
  });
});

describe('the dev hero', () => {
  it('owns everything with auto-use on, at level 1 too', () => {
    const h = decode(HeroSaveDef, devHero(1));
    expect(h.conveniences).toEqual(ownsAll());
    expect(h.auto).toEqual(allAuto());
  });
});
