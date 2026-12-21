/**
 * The companion's sheet at the Mentor (key C): the companion, its numbers, its three lines of ranks and their costs in
 * Oath Marks; buying a rank (written at once), the refusals, a hero with no companion or one whose mod is not loaded,
 * taps (a row buys, a stray tap never spends), both languages within the 80×30 grid.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { OATH_MARK, newCompanion } from '../../src/mods/core/game/companion';
import { HeroSaveDef, newHero, type HeroSave } from '../../src/mods/core/game/hero';
import type { Id } from '../../src/sdk/index';
import { bootCore, type CoreBoot } from './boot';

const WARDEN = 'core:warden' as Id;
const HEXWRIGHT = 'core:hexwright' as Id;
const ARCHER = 'core:lantern_archer' as Id;
const SHIELDBEARER = 'core:shieldbearer' as Id;

afterEach(() => vi.restoreAllMocks());

interface Sheet extends CoreBoot {
  acc: AccountSave;
  saved(): HeroSave;
  go(...actions: string[]): void;
  rows(): string[];
}

/** Ada (of `cls`, level 6) with `hero` and `companion`, at the Mentor's post, with the companion's sheet open (in `lang`). */
function sheet(companion: Partial<HeroSave['companion']> | null, marks: number, opts: { cls?: Id; lang?: string; hero?: Partial<HeroSave>; open?: boolean } = {}): Sheet {
  const acc = newAccount();
  createSlot(acc, 0, 'Ada', opts.cls ?? WARDEN);
  const h: HeroSave = { ...newHero(), level: 6, ...opts.hero };
  h.companion = companion === null ? newCompanion() : { ...newCompanion(), id: ARCHER, ...companion };
  if (marks > 0) h.materials[OATH_MARK] = marks;
  acc.slots[0]!.hero = encode(HeroSaveDef, h);
  const settings = opts.lang === undefined ? {} : { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: opts.lang } } };
  const b = bootCore(1, [], 'core:title' as Id, settings, {}, acc);
  const s: Sheet = {
    ...b,
    acc,
    saved: () => decode(HeroSaveDef, acc.slots[0]!.hero),
    go(...actions) {
      for (const a of actions) {
        b.press(a);
        b.frame();
      }
    },
    rows: () => b.screen().split('\n'),
  };
  b.stack.push('core:hub' as Id);
  s.go('left', 'confirm');
  expect(b.stack.top()).toBe('core:mentor');
  if (opts.open !== false) {
    s.go('companion');
    expect(b.stack.top()).toBe('core:companion');
  }
  return s;
}

/** Where the sheet's three lines are (each takes two rows), and a column inside them. */
const LINE_ROWS = [13, 15, 17];
const LINE_COL = 10;

const marksOf = (h: HeroSave): number => h.materials[OATH_MARK] ?? 0;

describe('the companion’s sheet', () => {
  it('C at the Mentor opens it; it shows the companion, its level, life and damage, its ability, the three lines and the marks held; Esc returns', () => {
    const s = sheet({ vigour: 2 }, 7);
    const text = s.screen();
    expect(text).toContain('Sworn Lantern-Archer');
    expect(text).toContain('Level 6');
    // Life 40 × (1 + 0.15 × 5) × (1 + 0.12 × 2) = 86.8; damage 4 × 1.5 = 6.
    expect(text).toContain('Life 87');
    expect(text).toContain('Damage 6');
    expect(text).toContain('Lantern Volley');
    expect(text).toContain('Vigour');
    expect(text).toContain('Arms');
    expect(text).toContain('2/10');
    expect(text).toContain('+12% life');
    expect(text).toContain('+10% damage');
    expect(text).toContain('Oath Marks: 7');
    s.go('back');
    expect(s.stack.top()).toBe('core:mentor');
  });

  it('Enter buys the selected line’s rank with marks, written at once; then refuses for want of marks, changing nothing', () => {
    const s = sheet({}, 7);
    s.go('confirm');
    expect(s.saved().companion.vigour).toBe(1);
    expect(marksOf(s.saved())).toBe(4);
    s.go('confirm');
    expect(s.saved().companion.vigour).toBe(2);
    expect(marksOf(s.saved())).toBe(0);
    const stored = JSON.stringify(s.acc.slots[0]!.hero);
    s.go('confirm');
    expect(s.screen()).toContain('Not enough Oath Marks');
    expect(JSON.stringify(s.acc.slots[0]!.hero)).toBe(stored);
  });

  it('↓↓ then Enter buys the ability line at its own cost; a line at its highest rank is refused as maxed', () => {
    const s = sheet({ arms: 10 }, 20);
    s.go('down', 'down', 'confirm');
    expect(s.saved().companion.ability).toBe(1);
    expect(marksOf(s.saved())).toBe(15);
    s.go('up', 'confirm');
    expect(s.screen()).toContain('highest rank');
    expect(s.saved().companion.arms).toBe(10);
    expect(marksOf(s.saved())).toBe(15);
  });

  it('returning to the Mentor keeps what was bought: a rank the Mentor writes next does not undo it', () => {
    const s = sheet({}, 7, { hero: { level: 2 } });
    s.go('confirm', 'back');
    expect(s.stack.top()).toBe('core:mentor');
    s.go('right', 'confirm');
    expect(s.saved().tree).toEqual({ 'core:warden_whetstone': 1 });
    expect(s.saved().companion.vigour).toBe(1);
    expect(marksOf(s.saved())).toBe(4);
  });

  it('a hero with no companion sees how to recruit one (the sworn node’s name); Enter does nothing', () => {
    const s = sheet(null, 7);
    const text = s.screen();
    expect(text).toContain('No companion has sworn to you yet');
    expect(text).toContain('Sworn Companion');
    const stored = JSON.stringify(s.acc.slots[0]!.hero);
    s.go('confirm', 'down', 'confirm');
    expect(JSON.stringify(s.acc.slots[0]!.hero)).toBe(stored);
    expect(s.stack.top()).toBe('core:companion');
  });

  it('a companion whose mod is not loaded: the sheet opens with its id and saved ranks; Enter refuses; the stored hero is byte-identical', () => {
    const s = sheet({ id: 'gone:ghost_squire' as Id, vigour: 3, arms: 1, ability: 2 }, 50, { open: false });
    const stored = JSON.stringify(s.acc.slots[0]!.hero);
    s.go('companion');
    expect(s.stack.top()).toBe('core:companion');
    const text = s.screen();
    expect(text).toContain('gone:ghost_squire');
    expect(text).toContain('returns when its mod');
    expect(s.rows()[LINE_ROWS[0]!]).toContain('3');
    expect(s.rows()[LINE_ROWS[2]!]).toContain('2');
    for (const line of [0, 1, 2]) {
      s.go('confirm');
      expect(s.screen()).toContain('its mod is not loaded');
      if (line < 2) s.go('down');
    }
    expect(JSON.stringify(s.acc.slots[0]!.hero)).toBe(stored);
  });

  it('a tap on the Arms row selects and buys it; a tap anywhere else (off the hint row) spends nothing, now or on the next frame', () => {
    const s = sheet({}, 7);
    const stored = JSON.stringify(s.acc.slots[0]!.hero);
    for (const [col, row] of [[40, 4], [10, 20], [70, 24], [60, 2]] as const) {
      s.input.tap(col, row);
      s.frame(2);
    }
    expect(JSON.stringify(s.acc.slots[0]!.hero)).toBe(stored);
    expect(s.stack.top()).toBe('core:companion');
    s.input.tap(LINE_COL, LINE_ROWS[1]! + 1);
    s.frame(2);
    expect(s.saved().companion).toMatchObject({ vigour: 0, arms: 1 });
    expect(marksOf(s.saved())).toBe(4);
    // A tap on the hint row buys the selected line (now Arms) again; then there are no marks left for it.
    s.input.tap(10, 27);
    s.frame();
    expect(s.saved().companion).toMatchObject({ vigour: 0, arms: 2 });
    expect(marksOf(s.saved())).toBe(0);
    s.input.tap(10, 27);
    s.frame();
    expect(s.saved().companion.arms).toBe(2);
    expect(s.screen()).toContain('Not enough Oath Marks');
  });

  it('a tap on the companion line of the Mentor’s keys block opens the sheet', () => {
    const s = sheet({}, 0, { open: false });
    expect(s.rows()[25]).toContain('Sworn Lantern-Archer');
    s.input.tap(8, 25);
    s.frame();
    expect(s.stack.top()).toBe('core:companion');
  });

  it('the Mentor marks the sworn node with its own glyph', () => {
    const s = sheet(null, 0, { open: false, hero: { level: 12 } });
    expect(s.screen()).toContain('[@ ]0/1');
  });

  it('fits the 80×30 grid in English and Russian, for both companions, none and an unloaded one: no line runs off, no placeholder is left, core’s text is not cut', () => {
    const cases: [Id, Partial<HeroSave['companion']> | null][] = [
      [WARDEN, { id: ARCHER, vigour: 9, arms: 10, ability: 4 }],
      [HEXWRIGHT, { id: SHIELDBEARER, vigour: 0, arms: 3, ability: 0 }],
      [WARDEN, null],
      [HEXWRIGHT, { id: 'gone:ghost_squire_of_the_long_watch' as Id, vigour: 12, arms: 0, ability: 7 }],
    ];
    for (const lang of ['en', 'ru'])
      for (const [cls, comp] of cases) {
        const s = sheet(comp, 999, { lang, cls, hero: { level: 40 } });
        for (let i = 0; i < 4; i++) {
          const r = s.rows();
          expect(r).toHaveLength(30);
          for (const row of r) expect([...row].length).toBe(80);
          const text = r.join('\n');
          expect(text, `${lang} ${cls}`).not.toMatch(/\{\w+/);
          expect(text, `${lang} ${cls}`).not.toContain('…');
          for (let y = 1; y < 28; y++) expect(r[y]!.at(-1), `${lang} ${cls} row ${y}`).toBe('│');
          s.go(i === 3 ? 'confirm' : 'down');
        }
      }
  });

  it('in Russian, the ability’s name and the sworn node are translated', () => {
    const s = sheet({ id: SHIELDBEARER }, 3, { lang: 'ru', cls: HEXWRIGHT });
    const text = s.screen();
    expect(text).toContain('Присягнувший щитоносец');
    expect(text).not.toContain('Hold the Line');
    const none = sheet(null, 0, { lang: 'ru' });
    expect(none.screen()).not.toContain('Sworn Companion');
  });

  it('follows a language change while open', () => {
    const s = sheet({}, 7);
    expect(s.screen()).toContain('Vigour');
    s.host.i18n.setLocale('ru');
    expect(s.screen()).not.toContain('Vigour');
  });
});
