/**
 * After a death the summary counts down and the hero goes back in at depth 1 of the newest dungeon opened
 * (`retryDungeon`), by itself or at once by `confirm`; `back` goes to the town. A death takes nothing.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { unloadMod } from '../../src/engine/mods/loader';
import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount } from '../../src/engine/save/schema';
import { DELVE, type DelveState } from '../../src/mods/core/delve/components';
import { delveContext } from '../../src/mods/core/delve/context';
import { endDelve } from '../../src/mods/core/delve/flow';
import { HeroSaveDef, PURSE_MAX, newHero, type HeroSave, type ItemInstance } from '../../src/mods/core/game/hero';
import { ownsAll, ownsNone, type Owned } from '../../src/mods/core/game/conveniences';
import { retryDungeon } from '../../src/mods/core/game/portal';
import { SUMMARY_GUARD } from '../../src/mods/core/hub/summary';
import { hintRow } from '../../src/mods/core/screens/frame';
import type { Id, LoadedMod } from '../../src/sdk/index';
import { bootCore, keysOnly, type CoreBoot } from './boot';

afterEach(() => vi.restoreAllMocks());

const CRYPT = 'core:crypt' as Id;
const MINE = 'core:sunken_mine' as Id;
const THORNWOOD = 'core:thornwood_barrow' as Id;
const CINDER = 'core:cinder_vault' as Id;
const PIT = 'bare:pit' as Id;
const RETRY_UPDATES = 5 * 60;

/** A mod's dungeon that is open from the start. */
const bare: LoadedMod = {
  manifest: { id: 'bare', name: 'Bare', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
  data: { 'data/dungeons/pit.json': [{ id: 'pit', name: 'Pit', rooms: '#core:crypt_rooms', backdrop: 'core:crypt_walls', floorRooms: [3, 3] }] },
  builtIn: false,
};

describe('retryDungeon (pure)', () => {
  const regs = bootCore(1).world.registries;
  const hero = (unlocked: Partial<HeroSave['unlocked']>): HeroSave => ({ ...newHero(), unlocked: unlocked as HeroSave['unlocked'] });

  it('is the newest dungeon the hero has opened, else the one it died in', () => {
    expect(retryDungeon(regs, hero({ [CRYPT]: 1 }), CRYPT)).toBe(CRYPT);
    expect(retryDungeon(regs, hero({ [CRYPT]: 5 }), CRYPT)).toBe(MINE);
    expect(retryDungeon(regs, hero({ [CRYPT]: 9, [MINE]: 5, [THORNWOOD]: 5 }), CRYPT)).toBe(CINDER);
    expect(retryDungeon(regs, hero({}), 'gone:pit' as Id)).toBe('gone:pit');
  });

  it('a dungeon a mod keeps open from the start does not capture the retry', () => {
    const modded = bootCore(1, [bare]).world.registries;
    expect(retryDungeon(modded, hero({ [CRYPT]: 1 }), CRYPT)).toBe(CRYPT);
    expect(retryDungeon(modded, hero({ [CRYPT]: 1, [PIT]: 1 }), PIT)).toBe(PIT);
    expect(retryDungeon(modded, hero({ [CRYPT]: 5, [PIT]: 1 }), CRYPT)).toBe(MINE);
  });
});

interface Options {
  /** What the hero has bought at the Mentor (all of it, by default). */
  owned?: Owned;
  hero?: Partial<HeroSave>;
  lang?: 'en' | 'ru';
  mods?: LoadedMod[];
  /** Core's `death` settings (default: the game's). */
  death?: { retrySeconds?: number; lossShare?: number };
  dungeon?: Id;
}

interface Run extends CoreBoot {
  starts: number;
  notices: string[];
  state(): DelveState;
  saved(): HeroSave;
  /** The hero falls; frames until the summary is up (it has had no update yet). */
  die(): void;
}

/** Ada in her hub, in a delve. */
function delve(opts: Options = {}): Run {
  const acc = newAccount();
  createSlot(acc, 0, 'Ada', 'core:warden' as Id);
  const hero = keysOnly({ ...newHero(), ...opts.hero });
  acc.slots[0]!.hero = encode(HeroSaveDef, opts.owned === undefined ? hero : { ...hero, conveniences: opts.owned });
  const settings: Record<string, unknown> = { core: { fork: { seconds: 0 }, death: opts.death ?? {} } };
  if (opts.lang !== undefined) settings.$display = { v: 2, data: { backend: 'auto', reducedMotion: false, language: opts.lang } };
  const b = bootCore(1, opts.mods ?? [], 'core:title' as Id, settings, {}, acc);
  const delves = b.world.entities.component<DelveState>(DELVE);
  const query = b.world.entities.defineQuery(DELVE);
  let starts = 0;
  const notices: string[] = [];
  b.sim.events.on('core:delve_start', () => starts++, 'tests');
  b.sim.events.on('host:notice', (p) => notices.push((p as { text: string }).text), 'tests');
  b.stack.push('core:hub' as Id);
  b.frame();
  b.sim.events.emit('core:start_delve', { dungeon: opts.dungeon ?? CRYPT, depth: 1, seed: 3 });
  return {
    ...b,
    get starts() {
      return starts;
    },
    notices,
    state: () => delves.get(query.ids[0]!)!,
    saved: () => decode(HeroSaveDef, acc.slots[0]!.hero),
    die() {
      const ctx = delveContext(b.core);
      ctx.fighters.get(ctx.hero)!.life = 0;
      for (let i = 0; i < 600 && b.stack.top() !== 'core:summary'; i++) {
        b.step();
        b.frame();
      }
      expect(b.stack.top()).toBe('core:summary');
    },
  };
}

/** Frames of the guard time after the summary opens. */
const pastGuard = Math.ceil(SUMMARY_GUARD * 60);
const retryLine = (r: Run): string => r.screen().split('\n').find((l) => l.includes('depth 1, in')) ?? '';

describe('after a death', () => {
  it('after five seconds the hero is at depth 1 of the newest dungeon', () => {
    const r = delve({ hero: { unlocked: { [CRYPT]: 5 } } });
    r.die();
    expect(r.screen()).toContain('Into the Sunken Mine, depth 1, in 5…');
    expect(r.screen()).toContain('Enter go in now');
    r.frame(RETRY_UPDATES - 1);
    expect(r.stack.top()).toBe('core:summary');
    expect(retryLine(r)).toContain('in 1…');
    expect(r.starts).toBe(1);
    r.frame(1);
    expect(r.stack.top()).toBe('core:delve');
    expect(r.starts).toBe(2);
    expect(r.state()).toMatchObject({ depth: 1, dungeon: MINE });
    const ctx = delveContext(r.core);
    const body = ctx.fighters.get(ctx.hero)!;
    expect(body.life).toBe(body.maxLife);
  });

  it('a long frame does not end the count, and it holds while the window is portrait', () => {
    const r = delve();
    r.die();
    r.stack.update(4);
    expect(r.stack.top()).toBe('core:summary');
    expect(retryLine(r)).toContain('in 5…');
    r.sim.events.emit('host:orientation', { portrait: true });
    r.frame(1000);
    expect(r.stack.top()).toBe('core:summary');
    r.sim.events.emit('host:orientation', { portrait: false });
    r.frame(RETRY_UPDATES);
    expect(r.stack.top()).toBe('core:delve');
    expect(r.starts).toBe(2);
  });

  it('Enter goes in at once, but not within the guard', () => {
    const r = delve();
    r.die();
    r.frame(30);
    r.press('confirm');
    r.frame();
    expect(r.stack.top()).toBe('core:summary');
    r.frame(17);
    r.press('confirm');
    r.frame();
    expect(r.stack.top()).toBe('core:delve');
    expect(r.starts).toBe(2);
    expect(r.state().depth).toBe(1);
  });

  it('a tap goes in at once, after the guard', () => {
    const r = delve();
    r.die();
    r.frame(pastGuard);
    r.input.tap(10, 10);
    r.frame(2);
    expect(r.stack.top()).toBe('core:delve');
    expect(r.starts).toBe(2);
  });

  const townTap = [
    [undefined, 'to the town', 'go in now', 'Into the Ashen Crypt, depth 1, in 5…'],
    ['ru', 'в город', 'войти сразу', 'Пепельный склеп, глубина 1 — спуск через 5…'],
  ] as const;
  /** The summary of a fresh death, and the cell of the first letter of `words` on its hint row. */
  const hintCell = (lang: 'ru' | undefined, words: string): [Run, number, number] => {
    const r = delve(lang === undefined ? {} : { lang });
    r.die();
    const rows = r.screen().split('\n');
    const row = rows.findIndex((l) => l.includes(words));
    expect(row).toBe(hintRow(rows.length));
    return [r, rows[row]!.indexOf(words), row];
  };

  it.each(townTap)('a tap on "to the town" goes to the town (%s)', (lang, town, _in, line) => {
    const [r, col, row] = hintCell(lang, town);
    expect(r.screen()).toContain(line);
    // Its key's label and its last letter are the same button.
    const from = r.screen().split('\n')[row]!.indexOf('Esc');
    for (const x of [from, col, col + town.length - 1]) {
      const [s] = hintCell(lang, town);
      s.frame(pastGuard);
      s.input.tap(x, row);
      s.frame(2);
      expect(s.stack.top(), `column ${x}`).toBe('core:hub');
      s.frame(RETRY_UPDATES);
      expect(s.starts).toBe(1);
    }
  });

  it.each(townTap)('a tap elsewhere on the hint row or the screen still goes in (%s)', (lang, town, go) => {
    for (const where of ['go', 'beside', 'screen'] as const) {
      const [r, col, row] = hintCell(lang, go);
      const end = r.screen().split('\n')[row]!.indexOf(town) + town.length;
      r.frame(pastGuard);
      if (where === 'go') r.input.tap(col, row);
      else if (where === 'beside') r.input.tap(end, row);
      else r.input.tap(10, 10);
      r.frame(2);
      expect(r.stack.top(), where).toBe('core:delve');
      expect(r.starts).toBe(2);
    }
  });

  it('a tap on "to the town" within the guard does nothing, and does not go in later', () => {
    const [r, col, row] = hintCell(undefined, 'to the town');
    r.frame(pastGuard - 2);
    r.input.tap(col, row);
    r.frame(3);
    expect(r.stack.top()).toBe('core:summary');
    expect(r.starts).toBe(1);
  });

  it('Esc goes to the town', () => {
    const r = delve();
    r.die();
    r.frame(pastGuard);
    r.press('back');
    r.frame();
    expect(r.stack.top()).toBe('core:hub');
    r.frame(1000);
    expect(r.stack.top()).toBe('core:hub');
    expect(r.starts).toBe(1);
  });

  it('another key does not cancel', () => {
    const r = delve();
    r.die();
    r.frame(60);
    for (const key of ['left', 'right', 'up', 'down', 'bag']) {
      r.press(key);
      r.frame();
    }
    expect(r.stack.top()).toBe('core:summary');
    r.frame(RETRY_UPDATES - 60 - 5);
    expect(r.stack.top()).toBe('core:delve');
    expect(r.starts).toBe(2);
  });

  it('Enter on the update the count ends starts one delve', () => {
    const r = delve();
    r.die();
    r.frame(RETRY_UPDATES - 1);
    r.press('confirm');
    r.frame();
    expect(r.stack.top()).toBe('core:delve');
    r.frame(RETRY_UPDATES * 2);
    expect(r.starts).toBe(2);
  });

  it('a dungeon that is gone: the hero is in the town with a notice', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = delve({ mods: [bare], dungeon: PIT });
    r.die();
    expect(r.screen()).toContain('Into the Pit, depth 1');
    expect(unloadMod(r.sim, r.host, 'bare')).toEqual([]);
    r.notices.length = 0;
    r.frame(RETRY_UPDATES);
    expect(r.stack.top()).toBe('core:hub');
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]).toContain(PIT);
    r.frame(RETRY_UPDATES);
    expect(r.stack.top()).toBe('core:hub');
    expect(r.starts).toBe(1);
  });

  it('fifty deaths in a row', { timeout: 60_000 }, () => {
    const warn = vi.spyOn(console, 'warn');
    const error = vi.spyOn(console, 'error');
    const blade: ItemInstance = { base: 'core:barrow_blade' as Id, ilvl: 1, rarity: 'common', affixes: [], upgrade: 0 };
    const bag = newHero().bag.map(() => ({ ...blade }));
    const r = delve({ hero: { gold: PURSE_MAX, bag } });
    for (let i = 0; i < 50; i++) {
      r.die();
      r.frame(RETRY_UPDATES);
      expect(r.stack.top()).toBe('core:delve');
    }
    expect(r.starts).toBe(51);
    expect(r.saved().bag).toEqual(bag);
    expect(r.saved().gold).toBe(PURSE_MAX);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('leaving alive or abandoning has no countdown', () => {
    for (const reason of ['left', 'closed'] as const) {
      const r = delve();
      endDelve(r.core, reason);
      r.frame();
      expect(r.stack.top()).toBe('core:summary');
      expect(retryLine(r)).toBe('');
      expect(r.screen()).toContain('back to the town');
      r.frame(RETRY_UPDATES * 2);
      expect(r.stack.top()).toBe('core:summary');
      r.press('confirm');
      r.frame();
      expect(r.stack.top()).toBe('core:hub');
      expect(r.starts).toBe(1);
    }
  });

  const trainLine = (r: Run): boolean => r.screen().includes(r.core.api.t('summary.training'));

  it.each(['en', 'ru'] as const)('says what the gold can buy at the Mentor, in one line (%s)', (lang) => {
    const r = delve({ lang, hero: { gold: 40 }, owned: ownsNone() });
    r.die();
    expect(r.core.api.t('summary.training')).not.toBe('summary.training');
    expect([...r.core.api.t('summary.training')].length).toBeLessThanOrEqual(72);
    expect(trainLine(r)).toBe(true);
  });

  it.each([
    ['nothing is affordable', 39, ownsNone()],
    ['all of them are owned', 1000, ownsAll()],
  ])('says nothing of training when %s', (_name, gold, owned) => {
    const r = delve({ hero: { gold }, owned });
    r.die();
    expect(trainLine(r)).toBe(false);
  });

  it('retrySeconds 0 waits', () => {
    const r = delve({ death: { retrySeconds: 0 } });
    r.die();
    expect(retryLine(r)).toBe('');
    expect(r.screen()).not.toContain('go in now');
    r.frame(RETRY_UPDATES * 2);
    expect(r.stack.top()).toBe('core:summary');
    r.press('confirm');
    r.frame();
    expect(r.stack.top()).toBe('core:hub');
    expect(r.starts).toBe(1);
  });

  it.each([
    [undefined, 'Gold: 40 kept', /lost|A fall loses/, 'go in now'],
    ['ru', 'Золото: сохранено 40', /потеряно|При гибели/, 'в город'],
  ] as const)('no loss line and no rule when nothing is lost (%s)', (lang, kept, loss, hint) => {
    const r = delve(lang === undefined ? {} : { lang });
    r.state().found.gold = 40;
    r.die();
    const text = r.screen();
    expect(text).toContain(kept);
    expect(text).not.toMatch(loss);
    expect(text).toContain(hint);
    // Every line fits the grid, uncut, with any dungeon's name.
    const regs = r.world.registries;
    for (const id of regs.ids('dungeons')) {
      const name = r.core.api.lang.find(`dungeons.${id.slice(id.indexOf(':') + 1)}.name`) ?? regs.get<{ name: string }>('dungeons', id)!.name;
      expect(r.core.api.t('summary.retry', { dungeon: name, n: 60 }).length, id).toBeLessThanOrEqual(72);
    }
    for (const row of text.split('\n')) expect([...row]).toHaveLength(80);
    expect(r.core.api.t('summary.hint_retry', { k_confirm: 'Enter', k_back: 'Backspace' }).length).toBeLessThanOrEqual(76);
  });
});
