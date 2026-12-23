/**
 * The hub: the Portal's dungeons and depths (pure, `game/portal.ts`), and the hub's screens — the town scene and its
 * posts, the shop (the Smith and the Alchemist), the Smith's item services in the bag screen, the Stash, the Portal and
 * the summary of a delve — driven by keys, in English and Russian, within 80×30.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { MOD_FAILED_EVENT } from '../../src/sdk/index';
import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { HeroSaveDef, newHero, type HeroSave, type ItemInstance } from '../../src/mods/core/game/hero';
import { STASH_SIZE, StoredItemDef } from '../../src/mods/core/game/parking';
import { delveContext } from '../../src/mods/core/delve/context';
import { endDelve } from '../../src/mods/core/delve/flow';
import { SUMMARY_GUARD } from '../../src/mods/core/hub/summary';
import { TOWN_ROWS, TownBackdrop } from '../../src/mods/core/hub/town';
import { DungeonDefSchema } from '../../src/mods/core/game/defs';
import { portalDungeons, startDepths } from '../../src/mods/core/game/portal';
import type { Id, LoadedMod } from '../../src/sdk/index';
import { bootCore, equipped, type CoreBoot } from './boot';

afterEach(() => vi.restoreAllMocks());

const CRYPT = 'core:crypt' as Id;
const MINE = 'core:sunken_mine' as Id;
const THORNWOOD = 'core:thornwood_barrow' as Id;
const CINDER = 'core:cinder_vault' as Id;

describe('the portal (pure)', () => {
  it('lists the loaded dungeons in registry order; one with an unlock is open once its requirement is reached (the Sunken Mine at Ashen Crypt depth 5)', () => {
    const regs = bootCore(1).world.registries;
    const at = (crypt: number, mine?: number) => portalDungeons(regs, { ...newHero(), unlocked: { [CRYPT]: crypt, ...(mine === undefined ? {} : { [MINE]: mine }) } });
    expect(at(4).map((d) => [d.id, d.open])).toEqual([[CRYPT, true], [MINE, false], [THORNWOOD, false], [CINDER, false]]);
    expect(at(4)[1]!.unlock).toEqual({ dungeon: CRYPT, depth: 5 });
    expect(at(5).map((d) => d.open)).toEqual([true, true, false, false]);
    // A hero that has been in a dungeon keeps it open whatever its requirement says now.
    expect(at(1, 3).map((d) => d.open)).toEqual([true, true, false, false]);
  });

  it('offers Thornwood Barrow only once the hero has reached depth 5 of the Sunken Mine, then does', () => {
    const regs = bootCore(1).world.registries;
    const thornwood = (mine: number) => portalDungeons(regs, { ...newHero(), unlocked: { [CRYPT]: 12, [MINE]: mine } }).find((d) => d.id === THORNWOOD)!;
    expect(thornwood(1).unlock).toEqual({ dungeon: MINE, depth: 5 });
    for (const mine of [1, 4]) expect(thornwood(mine).open, `mine ${mine}`).toBe(false);
    for (const mine of [5, 9]) expect(thornwood(mine).open, `mine ${mine}`).toBe(true);
    expect(thornwood(5).def.name).toBe('Thornwood Barrow');
  });

  it('offers the Cinder Vault only once the hero has reached depth 5 of Thornwood Barrow, then does', () => {
    const regs = bootCore(1).world.registries;
    const cinder = (thornwood: number) => portalDungeons(regs, { ...newHero(), unlocked: { [CRYPT]: 12, [MINE]: 12, [THORNWOOD]: thornwood } }).find((d) => d.id === CINDER)!;
    expect(cinder(1).unlock).toEqual({ dungeon: THORNWOOD, depth: 5 });
    for (const depth of [1, 4]) expect(cinder(depth).open, `thornwood ${depth}`).toBe(false);
    for (const depth of [5, 9]) expect(cinder(depth).open, `thornwood ${depth}`).toBe(true);
    expect(cinder(5).def.name).toBe('Cinder Vault');
    // Deep in the mine is not enough: the vault asks for Thornwood Barrow.
    expect(portalDungeons(regs, { ...newHero(), unlocked: { [CRYPT]: 12, [MINE]: 12 } }).find((d) => d.id === CINDER)!.open).toBe(false);
  });

  it('offers every depth from 1 to the deepest reached; a dungeon never entered offers depth 1', () => {
    const h = { ...newHero(), unlocked: { [CRYPT]: 7 } };
    expect(startDepths(h, CRYPT)).toBe(7);
    expect(startDepths(h, MINE)).toBe(1);
  });

  it("a dungeon whose mod is not loaded is not listed; a hero whose deepest depths are there still has the others", () => {
    const regs = bootCore(1).world.registries;
    const h = { ...newHero(), unlocked: { ['gone:catacomb' as Id]: 12 } };
    expect(portalDungeons(regs, h).map((d) => d.id)).toEqual([CRYPT, MINE, THORNWOOD, CINDER]);
    expect(portalDungeons(regs, h)[0]!.open).toBe(true);
  });

  it('an unlock is data: a dungeon may name one, as a dungeon and a depth from 1', () => {
    const base = { name: 'X', rooms: '#core:crypt_rooms', backdrop: 'core:crypt_walls' };
    expect(DungeonDefSchema.safeParse({ ...base, unlock: { dungeon: 'core:crypt', depth: 0 } }).success).toBe(false);
    expect(DungeonDefSchema.parse({ ...base, unlock: { dungeon: 'core:crypt', depth: 3 } }).unlock).toEqual({ dungeon: 'core:crypt', depth: 3 });
  });
});

const RU = { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } } };
const WARDEN = 'core:warden' as Id;
const POSTS_EN = ['Stash', 'Smith', 'Alchemist', 'Campfire', 'Mentor', 'Portal'];
const POSTS_RU = ['Сундук', 'Кузнец', 'Алхимик', 'Костёр', 'Наставник', 'Портал'];

interface Town extends CoreBoot {
  go(...actions: string[]): void;
  saved(slot?: number): HeroSave;
  rows(): string[];
  text(): string;
  events: [string, unknown][];
  /** The post the town's cursor is on (the Portal at first; the town keeps it while a post is open). */
  at: number;
}

/** Ada (and, with `second`, Bo in slot 1) with `hero`, in her hub. */
function town(hero: Partial<HeroSave> = {}, opts: { lang?: 'ru'; mods?: LoadedMod[]; second?: Partial<HeroSave>; account?: AccountSave; core?: Record<string, unknown> } = {}): Town {
  const acc = opts.account ?? newAccount();
  if (opts.account === undefined) {
    createSlot(acc, 0, 'Ada', WARDEN);
    acc.slots[0]!.hero = encode(HeroSaveDef, { ...equipped(newHero()), ...hero });
    if (opts.second !== undefined) {
      createSlot(acc, 1, 'Bo', 'core:hexwright' as Id);
      acc.slots[1]!.hero = encode(HeroSaveDef, { ...newHero(), ...opts.second });
    }
    acc.activeSlot = 0;
  }
  const b = bootCore(1, opts.mods ?? [], 'core:title' as Id, { ...(opts.lang === 'ru' ? RU : {}), ...(opts.core === undefined ? {} : { core: opts.core }) }, {}, acc);
  const events: [string, unknown][] = [];
  for (const type of ['core:delve_start', 'core:delve_end', 'host:notice', 'host:save_requested', MOD_FAILED_EVENT]) b.sim.events.on(type, (p) => events.push([type, structuredClone(p)]), 'tests');
  b.stack.push('core:hub' as Id);
  b.frame();
  const t: Town = {
    ...b,
    events,
    go(...actions) {
      for (const a of actions) {
        b.press(a);
        b.frame();
      }
    },
    saved: (slot = 0) => decode(HeroSaveDef, acc.slots[slot]!.hero),
    rows: () => b.screen().split('\n'),
    text: () => b.screen(),
    at: POSTS_EN.indexOf('Portal'),
  };
  return t;
}

/** Walks the hub's cursor to the post named `name` (en) and opens it. */
function openPost(t: Town, name: string): void {
  const k = POSTS_EN.indexOf(name);
  const n = POSTS_EN.length;
  for (let i = 0; i < (k - t.at + n) % n; i++) t.go('right');
  t.at = k;
  t.go('confirm');
}

const fits = (t: Town): void => {
  const r = t.rows();
  expect(r).toHaveLength(30);
  for (const row of r) expect([...row]).toHaveLength(80);
};

const blade = (over: Partial<ItemInstance> = {}): ItemInstance => ({ base: 'core:barrow_blade' as Id, ilvl: 5, rarity: 'common', affixes: [], upgrade: 0, ...over });
const helm = (): ItemInstance => ({ base: 'core:pot_helm' as Id, ilvl: 4, rarity: 'magic', affixes: [{ id: 'core:ironhide' as Id, rolls: [10] }], upgrade: 0 });
const unique = (): ItemInstance => ({ base: 'core:barrow_blade' as Id, ilvl: 8, rarity: 'unique', unique: 'core:cinderwake' as Id, affixes: [], upgrade: 0 });
const bagOf = (...items: ItemInstance[]): (ItemInstance | null)[] => newHero().bag.map((_, i) => items[i] ?? null);

describe('the town', () => {
  it('stands its posts left to right by order, each named under it, with the hero at the Portal; fits 80×30 in English and Russian', () => {
    for (const lang of [undefined, 'ru'] as const) {
      const t = town({ gold: 75 }, lang === undefined ? {} : { lang });
      fits(t);
      const text = t.text();
      const names = lang === 'ru' ? POSTS_RU : POSTS_EN;
      const labels = t.rows().find((r) => r.includes(names[0]!))!;
      let at = -1;
      for (const n of names) {
        const k = labels.indexOf(n);
        expect(k, n).toBeGreaterThan(at);
        at = k;
      }
      expect(text).toContain(lang === 'ru' ? 'Ada, Страж, уровень 1' : 'Ada the Warden, level 1');
      expect(text).toContain(lang === 'ru' ? 'Золото 75' : 'Gold 75');
      // The Portal is chosen first: its line says what it does.
      expect(text).toContain(lang === 'ru' ? 'Выберите подземелье и глубину' : 'Choose a dungeon and a depth');
      // The smith's model by its post.
      expect(text).toContain('(o=)');
    }
  });

  it("the hero stands in the street below the posts: with it at any post, every post's own rows are the same as with it elsewhere", () => {
    for (const lang of [undefined, 'ru'] as const) {
      const names = lang === 'ru' ? POSTS_RU : POSTS_EN;
      const t = town({}, lang === undefined ? {} : { lang });
      /** Walks the hero to post `k` and stands it there; returns the screen rows. */
      const standAt = (k: number): string[] => {
        const n = names.length;
        for (let i = 0; i < (k - t.at + n) % n; i++) t.go('right');
        t.at = k;
        t.frame(300);
        return t.rows();
      };
      /** The cells of post `k`'s model (four rows, centred on its name). */
      const cells = (rows: string[], k: number): string[] => {
        const label = rows[TOWN_ROWS.bottom]!;
        const mid = label.indexOf(names[k]!) + (names[k]!.length >> 1);
        return rows.slice(TOWN_ROWS.posts - 3, TOWN_ROWS.posts + 1).map((r) => [...r].slice(mid - 3, mid + 3).join(''));
      };
      /** Every look the post has over a few seconds of its idle (it animates). */
      const looks = (k: number): Set<string> => {
        const seen = new Set<string>();
        for (let i = 0; i < 180; i++) {
          t.frame();
          seen.add(cells(t.rows(), k).join('\n'));
        }
        return seen;
      };
      for (let k = 0; k < names.length; k++) {
        const far = (k + 3) % names.length;
        standAt(far);
        const away = looks(k);
        standAt(k);
        const near = looks(k);
        // The post is really there to be covered.
        expect([...away].join('').trim().length).toBeGreaterThan(0);
        for (const look of near) expect(away.has(look), `${names[k]} (${lang ?? 'en'}):\n${look}`).toBe(true);
      }
    }
  });

  it('the skyline and the fence cover nothing: every post, name, prompt and the hero look the same with and without them', () => {
    for (const lang of [undefined, 'ru'] as const) {
      const layout = vi.spyOn(TownBackdrop.prototype, 'layout');
      const t = town({ gold: 75 }, lang === undefined ? {} : { lang });
      const g = t.sim.grid;
      const cells = (): string[] => {
        t.screen();
        return Array.from(g.glyph, (ch, i) => `${String.fromCodePoint(ch)} ${g.fg[i]} ${g.bg[i]}`);
      };
      const looks: string[][] = [];
      for (let k = 0; k < POSTS_EN.length; k++) {
        t.go('right');
        t.frame(20 + k * 25); // at a post or on the way to it
        looks.push(cells());
      }
      layout.mockClear();
      const bare = town({ gold: 75 }, lang === undefined ? {} : { lang });
      (layout.mock.contexts[0] as TownBackdrop).useLayers({});
      const rows = { sky: 0, front: 0 };
      for (let k = 0; k < POSTS_EN.length; k++) {
        bare.go('right');
        bare.frame(20 + k * 25);
        bare.screen();
        const b = bare.sim.grid;
        looks[k]!.forEach((cell, i) => {
          const plain = `${String.fromCodePoint(b.glyph[i]!)} ${b.fg[i]} ${b.bg[i]}`;
          if (cell === plain) return;
          const y = Math.floor(i / 80);
          // A layer shows only where there was nothing, or a star it hides.
          expect(plain.slice(0, 1), `cell ${i % 80},${y}`).toMatch(y < TOWN_ROWS.roof ? /[ ·*]/ : / /);
          if (y < TOWN_ROWS.roof + 3) rows.sky++;
          else {
            // Under the names' row, which is the same cell for cell.
            expect(y).toBe(TOWN_ROWS.bottom + 1);
            rows.front++;
          }
        });
      }
      // Both are there to be seen.
      expect(rows.sky).toBeGreaterThan(100);
      expect(rows.front).toBeGreaterThan(50);
      layout.mockRestore();
    }
  });

  it('with reduced motion set, the town and the delve are told to keep their layers still, also when the setting changes under them', () => {
    const layout = vi.spyOn(TownBackdrop.prototype, 'layout');
    const t = town();
    const backdrop = layout.mock.contexts[0] as TownBackdrop;
    expect(backdrop.still).toBe(false);
    openPost(t, 'Stash');
    t.core.api.settings.set('$display', { reducedMotion: true });
    t.go('back');
    expect(t.stack.top()).toBe('core:hub');
    expect(backdrop.still).toBe(true);
    const delve = delveContext(t.core).backdrop;
    expect(delve.still).toBe(false);
    openPost(t, 'Portal');
    t.go('confirm');
    for (let i = 0; i < 4 && t.stack.top() !== 'core:delve'; i++) t.go('confirm');
    expect(t.stack.top()).toBe('core:delve');
    expect(delve.still).toBe(true);
    t.go('pause');
    t.core.api.settings.set('$display', { reducedMotion: false });
    t.go('back');
    expect(t.stack.top()).toBe('core:delve');
    expect(delve.still).toBe(false);
  });

  it('left and right walk the hero along the posts (wrapping), and Enter opens the post chosen; Esc leaves the town', () => {
    const t = town();
    const screens: Record<string, string> = { Stash: 'core:stash', Smith: 'core:shop', Alchemist: 'core:shop', Campfire: 'core:bag', Mentor: 'core:mentor', Portal: 'core:portal' };
    for (const [post, screen] of Object.entries(screens)) {
      openPost(t, post);
      expect(t.stack.top(), post).toBe(screen);
      t.go('back');
      expect(t.stack.top()).toBe('core:hub');
    }
    // From the Portal, right wraps round to the Stash.
    t.go('right');
    expect(t.text()).toContain('Shared by all your heroes');
    t.go('back');
    expect(t.stack.top()).toBe('core:title');
  });

  it('the hero walks over frames to the post chosen, and the screen builds no text while it does', () => {
    const t = town();
    const i18n = t.host.i18n;
    t.go('left', 'left', 'left');
    t.screen();
    const before = t.text();
    const tSpy = vi.spyOn(i18n, 't');
    const findSpy = vi.spyOn(i18n, 'find');
    const frames: string[] = [];
    for (let i = 0; i < 60; i++) {
      t.frame();
      frames.push(t.screen());
    }
    expect(tSpy).not.toHaveBeenCalled();
    expect(findSpy).not.toHaveBeenCalled();
    // It moved, and then it stands.
    expect(new Set(frames).size).toBeGreaterThan(5);
    expect(frames.at(-1)).not.toBe(before);
  });

  it("a vendor added by a mod stands among the posts and opens its own screen; one that is only data opens the shop with its wares", () => {
    const mod: LoadedMod = {
      manifest: { id: 'tinker', name: 'Tinker', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
      builtIn: false,
      data: {
        'data/vendors/posts.json': [
          { id: 'tinker', name: 'Tinkerer', desc: 'Mends clocks.', sprite: 'core:mentor', order: 25, screen: 'tinker:bench' },
          { id: 'pedlar', name: 'Pedlar', sprite: 'core:alchemist', order: 26, stock: { table: 'core:gear', size: 3 } },
        ],
      },
      entry: (api) =>
        api.ui.screen('bench', {
          update(ctx) {
            if (ctx.input.pressed('back')) ctx.stack.pop();
          },
          draw(_ctx, g) {
            g.text(2, 2, 'At the bench');
          },
        }),
    };
    const t = town({}, { mods: [mod] });
    expect(t.text()).toContain('Tinkerer');
    expect(t.text()).toContain('Pedlar');
    // By order: Stash, Smith, Tinkerer, Pedlar, Alchemist, Campfire, Mentor, Portal. From the Portal, right wraps to the
    // Stash; the Tinkerer is two further.
    t.go('right', 'right', 'right', 'confirm');
    expect(t.stack.top()).toBe('tinker:bench');
    t.go('back', 'right', 'confirm');
    expect(t.stack.top()).toBe('core:shop');
    expect(t.text()).toContain('Pedlar');
    // Its wares, each with a price.
    expect(t.rows().filter((r) => !r.includes('Gold') && /\d+ +│/.test(r.slice(0, 40)))).toHaveLength(3);
  });

  it('a post whose screen is missing or fails to open tells the player and the town stays; a mod whose screen threw is reported', () => {
    const mod: LoadedMod = {
      manifest: { id: 'broken', name: 'Broken', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
      builtIn: false,
      data: {
        'data/vendors/posts.json': [
          { id: 'ghost', name: 'Ghost Stall', sprite: 'core:ghost', order: 1, screen: 'broken:nowhere' },
          { id: 'crash', name: 'Crash Stall', sprite: 'core:ghost', order: 2, screen: 'broken:crash' },
        ],
      },
      entry: (api) =>
        api.ui.screen('crash', {
          enter() {
            throw new Error('boom');
          },
          update() {},
          draw() {},
        }),
    };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = town({}, { mods: [mod] });
    // The stalls stand first by order: from the Portal, right wraps round to the Ghost Stall.
    t.go('right', 'confirm');
    expect(t.stack.top()).toBe('core:hub');
    expect(t.events.some(([type, p]) => type === 'host:notice' && String((p as { text: string }).text).includes('Ghost Stall'))).toBe(true);
    t.go('right', 'confirm');
    expect(t.stack.top()).toBe('core:hub');
    expect(t.events.filter(([type]) => type === MOD_FAILED_EVENT)).toEqual([[MOD_FAILED_EVENT, { mod: 'broken', reason: expect.stringContaining('boom') }]]);
  });

  it('says which tonics wait for the next delve', () => {
    const t = town({ tonics: ['core:marrow_draught' as Id] });
    expect(t.text()).toContain('Marrow Draught');
  });
});

describe('the Smith (the shop)', () => {
  const smith = (hero: Partial<HeroSave>, lang?: 'ru'): Town => {
    const t = town(hero, lang === undefined ? {} : { lang });
    openPost(t, 'Smith');
    expect(t.stack.top()).toBe('core:shop');
    return t;
  };
  /** The price on the selected row (its last number). */
  const price = (t: Town): number => {
    const row = t.rows().find((r) => r.includes('>'))!;
    return Number(/(\d+)\s*│?\s*$/.exec(row.slice(0, 40))![1]);
  };

  it('lists its wares with prices, the purse and its services; the selected ware is described and compared; 80×30 in both languages', () => {
    for (const lang of [undefined, 'ru'] as const) {
      const t = smith({ gold: 500, materials: { ['core:iron_scrap' as Id]: 3 } }, lang);
      fits(t);
      const text = t.text();
      expect(text).toContain(lang === 'ru' ? 'Золото 500' : 'Gold 500');
      expect(text).toContain(lang === 'ru' ? 'Железный лом 3' : 'Iron Scrap 3');
      for (const s of lang === 'ru' ? ['Продать предметы…', 'Улучшить предмет…', 'Перековать свойство…', 'Разобрать предметы…'] : ['Sell items…', 'Upgrade an item…', 'Reroll an affix…', 'Salvage items…'])
        expect(text).toContain(s);
      expect(text).toContain(lang === 'ru' ? 'Там ничего не надето' : 'Nothing is worn there');
      expect(price(t)).toBeGreaterThan(0);
    }
  });

  it('Enter buys the ware: the gold is paid, the item is in the bag and written at once; a second press finds it sold', () => {
    const t = smith({ gold: 5000 });
    const p = price(t);
    const saves = t.events.filter(([e]) => e === 'host:save_requested').length;
    t.go('confirm');
    expect(t.saved().gold).toBe(5000 - p);
    expect(t.saved().bag.filter((x) => x !== null)).toHaveLength(1);
    expect(t.events.filter(([e]) => e === 'host:save_requested').length).toBeGreaterThan(saves);
    expect(t.text()).toMatch(/Bought .+\. Price: \d+ gold/);
    t.go('confirm');
    expect(t.saved().gold).toBe(5000 - p);
    expect(t.saved().bag.filter((x) => x !== null)).toHaveLength(1);
    expect(t.text()).toContain('Sold already.');
  });

  it('with exactly enough gold the purse is emptied; one short, or with a full bag, nothing is bought and the reason is shown', () => {
    const probe = smith({ gold: 0 });
    const p = price(probe);
    const exact = smith({ gold: p });
    exact.go('confirm');
    expect(exact.saved().gold).toBe(0);
    const short = smith({ gold: p - 1 });
    short.go('confirm');
    expect(short.saved().gold).toBe(p - 1);
    expect(short.text()).toContain('Not enough gold.');
    const full = smith({ gold: p, bag: newHero().bag.map(() => blade()) });
    full.go('confirm');
    expect(full.saved().gold).toBe(p);
    expect(full.text()).toContain('The bag is full.');
  });

  it('Sell items… opens the bag: Enter sells, a unique only on a second Enter, what is worn is refused', () => {
    const t = smith({ gold: 10, bag: bagOf(helm(), unique()), equipped: { weapon: blade() } });
    t.go('down', 'down', 'down', 'down', 'down', 'down', 'confirm');
    expect(t.stack.top()).toBe('core:bag');
    expect(t.text()).toContain('Sells for');
    // The worn weapon is selected first.
    t.go('confirm');
    expect(t.text()).toContain('Take it off first');
    expect(t.saved().equipped.weapon).toEqual(blade());
    for (let i = 0; i < 7; i++) t.go('down');
    t.go('confirm');
    expect(t.saved().bag[0]).toBeNull();
    expect(t.saved().gold).toBeGreaterThan(10);
    const gold = t.saved().gold;
    t.go('right', 'confirm');
    expect(t.saved().bag[1]).toEqual(unique());
    expect(t.text()).toContain('a unique');
    t.go('confirm');
    expect(t.saved().bag[1]).toBeNull();
    expect(t.saved().gold).toBeGreaterThan(gold);
  });

  it('Upgrade an item… raises the chosen item by one for gold and iron; Reroll changes the chosen affix; Salvage turns an item into materials', () => {
    const t = smith({ gold: 1000, bag: bagOf(helm(), blade()), materials: { ['core:iron_scrap' as Id]: 5, ['core:ember_shard' as Id]: 2 } });
    const toBag = (row: number): void => {
      for (let i = 0; i < row; i++) t.go('down');
      t.go('confirm');
      expect(t.stack.top()).toBe('core:bag');
      for (let i = 0; i < 7; i++) t.go('down');
    };
    toBag(8); // the wares, Sell items…, Sell marked, then Upgrade
    t.go('confirm');
    expect(t.saved().bag[0]!.upgrade).toBe(1);
    expect(t.saved().gold).toBeLessThan(1000);
    expect(t.saved().materials['core:iron_scrap' as Id]).toBe(4);
    t.go('back');
    expect(t.stack.top()).toBe('core:shop');
    // The shop keeps its cursor: Reroll is the next row.
    toBag(1);
    // A reroll asks which affix; Enter on the first.
    t.go('confirm');
    expect(t.text()).toContain('Ironhide');
    t.go('confirm');
    expect(t.saved().bag[0]!.affixes[0]!.id).not.toBe('core:ironhide');
    expect(t.saved().materials['core:ember_shard' as Id]).toBe(1);
    t.go('back');
    if (t.stack.top() === 'core:bag') t.go('back');
    toBag(1);
    t.go('right', 'confirm');
    expect(t.saved().bag[1]).toBeNull();
    expect(t.saved().materials['core:iron_scrap' as Id]).toBe(5);
  });
});

describe('a long shop', () => {
  /** A mod's vendor with the most the schema allows: eight wares, five tonics and the item services (more rows than the list shows). */
  const bazaar = (): LoadedMod => ({
    manifest: { id: 'hoard', name: 'Hoard', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
    builtIn: false,
    data: {
      'data/vendors/posts.json': [
        {
          id: 'bazaar',
          name: 'Bazaar',
          sprite: 'core:alchemist',
          order: 25,
          stock: { table: 'core:gear', size: 8 },
          services: [
            { type: 'potion', field: 'heal', step: 0.1, max: 1, gold: { base: 10, growth: 1 } },
            { type: 'tonics', tonics: '#hoard:all' },
            { type: 'sell', share: 0.25 },
            { type: 'upgrade', gold: { base: 25, growth: 1.6 } },
            { type: 'reroll', material: 'core:ember_shard', amount: 1, gold: 20 },
            { type: 'salvage', yields: { common: [{ material: 'core:iron_scrap', amount: 1 }] } },
          ],
        },
      ],
      'data/tonics/all.json': [1, 2, 3, 4, 5].map((n) => ({ id: `brew${n}`, name: `Brew ${n}`, icon: '!', price: 10 * n, mods: [{ stat: 'core:life', op: 'add_pct', value: 0.01 }], tags: ['#hoard:all'] })),
    },
  });

  it('scrolls to keep the chosen row in view, with a marker where rows are out of sight, and wraps from the first row to the last', () => {
    const t = town({}, { mods: [bazaar()] });
    // Stash, Smith, Bazaar (third), then the rest: from the Portal, right wraps to the Stash.
    t.go('right', 'right', 'right', 'confirm');
    expect(t.stack.top()).toBe('core:shop');
    fits(t);
    expect(t.text()).toContain('Wares');
    expect(t.text()).toContain('▼');
    expect(t.text()).not.toContain('▲');
    // The last row is the last service (salvaging the marked items): up from the first row wraps to it, and it is
    // visible, with rows above out of sight.
    t.go('up');
    expect(t.text()).toContain('Salvage marked');
    expect(t.text()).toContain('▲');
    expect(t.text()).not.toContain('▼');
    expect(t.rows().some((r) => r.includes('> ') && r.includes('Salvage marked'))).toBe(true);
    // Every row can be reached and is drawn when chosen: walk down the list to the wrap.
    t.go('down');
    expect(t.text()).toContain('Wares');
    expect(t.text()).not.toContain('▲');
    for (let i = 0; i < 12; i++) t.go('down');
    expect(t.text()).toContain('Brew');
  });
});

describe('the Alchemist', () => {
  it('sells potion ranks and tonics; each is paid, written, and refused with the reason when it cannot be had; 80×30 in both languages', () => {
    for (const lang of [undefined, 'ru'] as const) {
      const t = town({ gold: 100 }, lang === undefined ? {} : { lang });
      openPost(t, 'Alchemist');
      fits(t);
      expect(t.text()).toContain(lang === 'ru' ? 'Зелье лечит 35% → 40%' : 'Potion heals 35% → 40%');
    }
    const t = town({ gold: 100 });
    openPost(t, 'Alchemist');
    t.go('confirm');
    expect(t.saved().potion.heal).toBeCloseTo(0.4);
    const after = t.saved().gold;
    expect(after).toBeLessThan(100);
    // The charges rank costs more than is left.
    t.go('down', 'confirm');
    expect(t.saved().gold).toBe(after);
    expect(t.text()).toContain('Not enough gold.');
    // A tonic: the next rows.
    t.go('down', 'confirm');
    expect(t.saved().tonics).toEqual(['core:marrow_draught']);
    t.go('confirm');
    expect(t.text()).toContain('You already carry this tonic.');
  });
});

describe('the Stash', () => {
  it('moves an item from one hero\'s bag to the stash and on to another hero, once; full stash and full bag are refused', () => {
    const t = town({ bag: bagOf(helm()) }, { second: {} });
    openPost(t, 'Stash');
    expect(t.stack.top()).toBe('core:stash');
    fits(t);
    expect(t.text()).toContain('Stash 0/48');
    t.go('confirm');
    expect(t.saved().bag[0]).toBeNull();
    expect(t.account.stash.map((e) => decode(StoredItemDef, e))).toEqual([helm()]);
    expect(t.text()).toContain('Stash 1/48');
    // Bo takes it.
    t.go('back', 'back');
    t.account.activeSlot = 1;
    t.stack.push('core:hub' as Id);
    t.frame();
    t.at = POSTS_EN.indexOf('Portal');
    openPost(t, 'Stash');
    for (let i = 0; i < 3; i++) t.go('down');
    t.go('confirm');
    expect(t.saved(1).bag[0]).toEqual(helm());
    expect(t.account.stash).toEqual([]);
    expect(t.saved(0).bag[0]).toBeNull();
  });

  it('refuses a full stash and a full bag, saying why', () => {
    const acc = newAccount();
    createSlot(acc, 0, 'Ada', WARDEN);
    acc.slots[0]!.hero = encode(HeroSaveDef, { ...newHero(), bag: bagOf(helm()) });
    acc.activeSlot = 0;
    for (let i = 0; i < STASH_SIZE; i++) acc.stash.push(encode(StoredItemDef, blade({ ilvl: i + 1 })));
    const t = town({}, { account: acc });
    openPost(t, 'Stash');
    t.go('confirm');
    expect(t.text()).toContain('The stash is full.');
    expect(t.saved().bag[0]).toEqual(helm());
    expect(t.account.stash).toHaveLength(STASH_SIZE);

    const acc2 = newAccount();
    createSlot(acc2, 0, 'Ada', WARDEN);
    acc2.slots[0]!.hero = encode(HeroSaveDef, { ...newHero(), bag: newHero().bag.map(() => blade()) });
    acc2.activeSlot = 0;
    acc2.stash.push(encode(StoredItemDef, helm()));
    const f = town({}, { account: acc2 });
    openPost(f, 'Stash');
    for (let i = 0; i < 3; i++) f.go('down');
    f.go('confirm');
    expect(f.text()).toContain('The bag is full.');
    expect(f.account.stash.map((e) => decode(StoredItemDef, e))).toEqual([helm()]);
  });

  it('tells the player once, in the stash\'s own words, that items past its size were set aside for want of room', () => {
    for (const lang of [undefined, 'ru'] as const) {
      const acc = newAccount();
      createSlot(acc, 0, 'Ada', WARDEN);
      acc.slots[0]!.hero = encode(HeroSaveDef, newHero());
      acc.activeSlot = 0;
      // A hand-edited save: two entries more than the stash holds.
      for (let i = 0; i < STASH_SIZE + 2; i++) acc.stash.push(encode(StoredItemDef, blade({ ilvl: i + 1 })));
      const t = town({}, { account: acc, ...(lang === undefined ? {} : { lang }) });
      const told = (): string[] => t.events.filter(([e]) => e === 'host:notice').map(([, p]) => (p as { text: string }).text).filter((x) => x.includes(lang === 'ru' ? 'сундуке' : 'Stash items'));
      expect(told()).toHaveLength(1);
      expect(told()[0]).toContain('2');
      expect(acc.stash).toHaveLength(STASH_SIZE);
      expect(acc.parkedStash).toHaveLength(2);
      // Back in the town again: not told twice.
      openPost(t, 'Stash');
      t.go('back');
      expect(told()).toHaveLength(1);
    }
  });

  it('in Russian it fits 80×30', () => {
    const t = town({ bag: bagOf(unique()) }, { lang: 'ru' });
    openPost(t, 'Stash');
    fits(t);
    expect(t.text()).toContain('Сундук 0/48');
  });
});

describe('the Portal', () => {
  it('lists the dungeons (the Sunken Mine shut until crypt depth 5), offers depths 1 to the deepest, and starts the delve there', () => {
    for (const lang of [undefined, 'ru'] as const) {
      const t = town({ unlocked: { [CRYPT]: 4 } }, lang === undefined ? {} : { lang });
      openPost(t, 'Portal');
      fits(t);
      expect(t.text()).toContain(lang === 'ru' ? 'Пепельный склеп' : 'Ashen Crypt');
      expect(t.text()).toContain(lang === 'ru' ? 'Откроется на глубине 5' : 'Opens at depth 5 of the Ashen Crypt');
    }
    const t = town({ unlocked: { [CRYPT]: 4 } });
    openPost(t, 'Portal');
    // The deepest depth is offered first; left goes shallower.
    expect(t.text()).toContain('◄ 4 ►');
    t.go('left');
    expect(t.text()).toContain('◄ 3 ►');
    t.go('down');
    // The shut dungeon cannot be chosen.
    t.go('confirm');
    expect(t.stack.top()).toBe('core:delve');
    expect(t.events.find(([e]) => e === 'core:delve_start')![1]).toMatchObject({ dungeon: CRYPT, depth: 3 });
  });

  it('lists Thornwood Barrow shut until Sunken Mine depth 5, then offers it and starts the delve there', () => {
    for (const lang of [undefined, 'ru'] as const) {
      const t = town({ unlocked: { [CRYPT]: 6, [MINE]: 4 } }, lang === undefined ? {} : { lang });
      openPost(t, 'Portal');
      fits(t);
      expect(t.text()).toContain(lang === 'ru' ? 'Терновый курган' : 'Thornwood Barrow');
      expect(t.text()).toContain(lang === 'ru' ? 'Откроется на глубине 5: Затопленная шахта' : 'Opens at depth 5 of the Sunken Mine');
    }
    const shut = town({ unlocked: { [CRYPT]: 6, [MINE]: 4 } });
    openPost(shut, 'Portal');
    shut.go('down');
    shut.go('down');
    shut.go('confirm');
    // The shut dungeon is passed over (down wraps round to the crypt).
    expect(shut.events.find(([e]) => e === 'core:delve_start')![1]).not.toMatchObject({ dungeon: THORNWOOD });
    const t = town({ unlocked: { [CRYPT]: 6, [MINE]: 5 } });
    openPost(t, 'Portal');
    t.go('down');
    t.go('down');
    t.go('confirm');
    expect(t.stack.top()).toBe('core:delve');
    expect(t.events.find(([e]) => e === 'core:delve_start')![1]).toMatchObject({ dungeon: THORNWOOD, depth: 1 });
  });

  it('lists the Cinder Vault shut until Thornwood Barrow depth 5, then offers it and starts the delve there', () => {
    for (const lang of [undefined, 'ru'] as const) {
      const t = town({ unlocked: { [CRYPT]: 6, [MINE]: 6, [THORNWOOD]: 4 } }, lang === undefined ? {} : { lang });
      openPost(t, 'Portal');
      fits(t);
      expect(t.text()).toContain(lang === 'ru' ? 'Тлеющий свод' : 'Cinder Vault');
      expect(t.text()).toContain(lang === 'ru' ? 'Откроется на глубине 5: Терновый курган' : 'Opens at depth 5 of the Thornwood Barrow');
    }
    const shut = town({ unlocked: { [CRYPT]: 6, [MINE]: 6, [THORNWOOD]: 4 } });
    openPost(shut, 'Portal');
    for (let i = 0; i < 3; i++) shut.go('down');
    shut.go('confirm');
    // The shut vault is passed over.
    expect(shut.events.find(([e]) => e === 'core:delve_start')![1]).not.toMatchObject({ dungeon: CINDER });
    const t = town({ unlocked: { [CRYPT]: 6, [MINE]: 6, [THORNWOOD]: 5 } });
    openPost(t, 'Portal');
    for (let i = 0; i < 3; i++) t.go('down');
    t.go('confirm');
    expect(t.stack.top()).toBe('core:delve');
    expect(t.events.find(([e]) => e === 'core:delve_start')![1]).toMatchObject({ dungeon: CINDER, depth: 1 });
  });

  it('a fifth floor shows its boss, and how often this hero has slain it', () => {
    const t = town({ unlocked: { [CRYPT]: 5 }, bossKills: { ['core:gravelord' as Id]: 2 } });
    openPost(t, 'Portal');
    expect(t.text()).toMatch(/Boss floor: .+ \(won 2×\)/);
  });
});

describe('the summary of a delve', () => {
  const delve = (core?: Record<string, unknown>): Town => {
    // Played by keys: the deaths these tests set up are not undone by a potion that drinks itself.
    const t = town({ auto: { skills: [false, false, false], potion: false } }, core === undefined ? {} : { core });
    t.sim.events.emit('core:start_delve', { dungeon: CRYPT, depth: 1, seed: 3 });
    expect(t.stack.top()).toBe('core:delve');
    return t;
  };
  const endOf = (t: Town): Record<string, unknown> => t.events.filter(([e]) => e === 'core:delve_end').at(-1)![1] as Record<string, unknown>;

  it('opens over the town when a delve ends, with the numbers delve_end carried; keys do nothing at first, then Enter returns to the town', () => {
    const t = delve();
    const s = delveContext(t.core);
    for (let i = 0; i < 600 && t.stack.top() === 'core:delve'; i++) t.step();
    s.delves.get(s.delveQuery.ids[0]!)!.found.gold = 37;
    endDelve(t.core, 'closed');
    t.frame();
    expect(t.stack.top()).toBe('core:summary');
    const end = endOf(t);
    const text = t.text();
    fits(t);
    expect(text).toContain('Delve abandoned: Ashen Crypt');
    expect(text).toContain(`Foes slain ${end.kills}`);
    expect(text).toContain('Gold: 0 kept, 37 lost');
    // A blank line sets the tallies apart from the facts above them, and the rule line from the tallies.
    const rows = t.rows().map((r) => r.slice(1, -1).trim());
    const kills = rows.findIndex((r) => r.startsWith('Foes slain'));
    expect(rows[kills + 1]).toBe('');
    expect(rows[kills + 2]).toMatch(/^Gold:/);
    const xp = rows.findIndex((r) => r.startsWith('Experience:'));
    expect(rows[xp + 1]).toBe('');
    expect(rows[xp + 2]).toMatch(/^An abandoned delve/);
    const ticks = end.ticks as number;
    const time = `${Math.floor(ticks / 3600)}:${String(Math.floor(ticks / 60) % 60).padStart(2, '0')}`;
    expect(text).toContain(`Time ${time}`);
    // A key held from the delve does not skip it.
    t.go('confirm');
    expect(t.stack.top()).toBe('core:summary');
    t.frame(Math.ceil(SUMMARY_GUARD * 60));
    t.go('confirm');
    expect(t.stack.top()).toBe('core:hub');
  });

  it('Oath Marks found show in the summary by name with their amounts, and in the town afterwards', () => {
    const t = delve();
    const s = delveContext(t.core);
    for (let i = 0; i < 60 && t.stack.top() === 'core:delve'; i++) t.step();
    s.delves.get(s.delveQuery.ids[0]!)!.found.materials['core:oath_mark' as Id] = 4;
    endDelve(t.core, 'left');
    t.frame();
    expect(t.stack.top()).toBe('core:summary');
    expect(t.text()).toMatch(/Oath Mark: 4 kept\s/);
    fits(t);
    t.frame(Math.ceil(SUMMARY_GUARD * 60));
    t.go('confirm');
    expect(t.stack.top()).toBe('core:hub');
    t.frame();
    expect(t.text()).toMatch(/Oath Mark[^\n]*4/);
  });

  it('a death keeps the items and experience and loses the share of gold the rules say, as settled', () => {
    const t = delve({ death: { retrySeconds: 0, lossShare: 0.5 } });
    const s = delveContext(t.core);
    const st = s.delves.get(s.delveQuery.ids[0]!)!;
    st.found.gold = 40;
    s.fighters.get(s.hero)!.life = 0;
    for (let i = 0; i < 600 && t.stack.top() !== 'core:summary'; i++) {
      t.step();
      t.frame();
    }
    expect(t.stack.top()).toBe('core:summary');
    const end = endOf(t) as { lost: { gold: number }; kept: { gold: number } };
    expect(end.lost.gold).toBe(20);
    const text = t.text();
    expect(text).toContain('Fallen in the Ashen Crypt');
    expect(text).toContain('Gold: 20 kept, 20 lost');
    // The rule wraps over two lines.
    expect(text.replace(/[│\s]+/g, ' ')).toContain('items and experience are kept');
  });

  it('a fall on the very tick the stairs are taken: one outcome, the fall, and the summary says so', () => {
    const t = delve({ death: { retrySeconds: 0, lossShare: 0.5 } });
    const s = delveContext(t.core);
    const st = s.delves.get(s.delveQuery.ids[0]!)!;
    st.found.gold = 40;
    s.fighters.get(s.hero)!.life = 0;
    t.step();
    // The hero is falling; the stairs are taken in the same tick (as the room's flow does when the last foe dies).
    endDelve(t.core, 'left');
    t.frame();
    expect(t.events.filter(([e]) => e === 'core:delve_end')).toHaveLength(1);
    expect(t.stack.top()).toBe('core:summary');
    const end = endOf(t) as { reason: string; lost: { gold: number } };
    expect(end.reason).toBe('died');
    expect(end.lost.gold).toBe(20);
    const text = t.text();
    expect(text).toContain('Fallen in the Ashen Crypt');
    expect(text).not.toContain('Back from');
    expect(text).toContain('Gold: 20 kept, 20 lost');
    // Closing it returns to the town, and nothing is shown twice.
    t.frame(Math.ceil(SUMMARY_GUARD * 60));
    t.go('confirm');
    expect(t.stack.top()).toBe('core:hub');
    t.frame();
    expect(t.stack.top()).toBe('core:hub');
    expect(t.saved().gold).toBe(20);
  });

  it('a summary is shown once and only over its character: a town that could not open does not keep it for the next one', () => {
    const acc = newAccount();
    createSlot(acc, 0, 'Ada', WARDEN);
    acc.slots[0]!.hero = encode(HeroSaveDef, newHero());
    createSlot(acc, 1, 'Bo', 'core:hexwright' as Id);
    acc.slots[1]!.hero = encode(HeroSaveDef, newHero());
    acc.activeSlot = 0;
    const t = town({}, { account: acc });
    t.sim.events.emit('core:start_delve', { dungeon: CRYPT, depth: 1, seed: 3 });
    expect(t.stack.top()).toBe('core:delve');
    endDelve(t.core, 'closed');
    // Ada's save cannot be read as the town returns: it does not open.
    acc.slots[0]!.hero = { broken: true } as never;
    t.frame();
    expect(t.stack.top()).not.toBe('core:summary');
    expect(delveContext(t.core).lastEnd).toBeNull();
    // Bo's town opens clean.
    acc.activeSlot = 1;
    t.stack.push('core:hub' as Id);
    t.frame();
    expect(t.stack.top()).toBe('core:hub');
    t.frame();
    expect(t.stack.top()).toBe('core:hub');
  });

  it('a summary left by a delve that ended with no town below is not shown over a town opened later', () => {
    const t = town();
    delveContext(t.core).lastEnd = { reason: 'left', dungeon: CRYPT, depth: 2, startDepth: 1, kept: { gold: 5, materials: {}, items: 0, xp: 0 }, lost: { gold: 0, materials: {}, items: 0, xp: 0 }, kills: 1, levels: 0, bosses: [], ticks: 60 };
    t.go('back');
    expect(t.stack.top()).toBe('core:title');
    t.stack.push('core:hub' as Id);
    t.frame();
    expect(t.stack.top()).toBe('core:hub');
    expect(delveContext(t.core).lastEnd).toBeNull();
  });

  it('in Russian it fits 80×30', () => {
    const t = town({}, { lang: 'ru' });
    t.sim.events.emit('core:start_delve', { dungeon: CRYPT, depth: 1, seed: 3 });
    endDelve(t.core, 'closed');
    t.frame();
    expect(t.stack.top()).toBe('core:summary');
    fits(t);
    expect(t.text()).toContain('Спуск прерван');
  });
});

describe('the Smith: items marked as junk', () => {
  const smith = (hero: Partial<HeroSave>, lang?: 'ru'): Town => {
    const t = town(hero, lang === undefined ? {} : { lang });
    openPost(t, 'Smith');
    expect(t.stack.top()).toBe('core:shop');
    return t;
  };
  /** Moves the shop's cursor down to the row whose text contains `label`. */
  const toRow = (t: Town, label: string): void => {
    for (let i = 0; i < 20 && !t.rows().some((r) => r.includes('>') && r.includes(label)); i++) t.go('down');
    expect(t.rows().some((r) => r.includes('>') && r.includes(label))).toBe(true);
  };
  const marked = (it: ItemInstance): ItemInstance => ({ ...it, junk: true });

  it('lists "sell marked" and "salvage marked" with the count, the sale with its total; 80×30 in both languages', () => {
    for (const lang of [undefined, 'ru'] as const) {
      const t = smith({ gold: 10, bag: bagOf(marked(blade()), helm(), marked(blade())) }, lang);
      fits(t);
      expect(t.text()).toContain(lang === 'ru' ? 'Продать помеченное (2)' : 'Sell marked (2)');
      expect(t.text()).toContain(lang === 'ru' ? 'Разобрать помеченное (2)' : 'Salvage marked (2)');
    }
  });

  it('selling marked items asks once, then sells them all: the gold is paid, their cells emptied, written at once', () => {
    const t = smith({ gold: 10, bag: bagOf(marked(blade()), helm(), marked(blade())) });
    toRow(t, 'Sell marked');
    t.go('confirm');
    expect(t.saved().bag.filter((x) => x !== null)).toHaveLength(3);
    expect(t.text()).toMatch(/Sell 2 marked items for \d+ gold\? Enter again/);
    t.go('confirm');
    const h = t.saved();
    expect(h.bag.filter((x) => x !== null)).toEqual([helm()]);
    expect(h.gold).toBeGreaterThan(10);
    expect(t.text()).toMatch(/Sold 2 marked items for \d+ gold\./);
    expect(t.text()).toContain('Sell marked (0)');
    // Nothing left marked: refused, with the reason.
    t.go('confirm');
    expect(t.text()).toContain('No item in the bag is marked as junk.');
  });

  it('salvaging marked items asks once, then breaks them all down into materials', () => {
    const t = smith({ bag: bagOf(marked(blade()), marked(helm()), blade()) });
    toRow(t, 'Salvage marked');
    t.go('confirm', 'confirm');
    const h = t.saved();
    expect(h.bag.filter((x) => x !== null)).toEqual([blade()]);
    expect(h.materials['core:iron_scrap' as Id]).toBe(3);
    expect(t.text()).toMatch(/Salvaged 2 marked items: /);
  });
});

describe('the bag: marking junk', () => {
  it('the junk key marks and unmarks a bag item (shown in its cell and its description), written at once; the hint names the key', () => {
    const t = town({ bag: bagOf(blade(), helm()) });
    t.go('bag');
    expect(t.stack.top()).toBe('core:bag');
    expect(t.text()).toContain('J junk');
    for (let i = 0; i < 7; i++) t.go('down');
    t.go('right', 'junk');
    expect(t.saved().bag[1]).toEqual({ ...helm(), junk: true });
    expect(t.text()).toContain('Marked as junk');
    t.go('junk');
    expect(t.saved().bag[1]).toEqual(helm());
    // A worn slot cannot be marked.
    t.go('up', 'up', 'junk');
    expect(t.text()).toContain('Only items in the bag can be marked as junk.');
  });
});

describe('key labels follow the bindings', () => {
  it('hints, messages and the HUD name the keys as bound now, also after a rebind while a screen is open', async () => {
    const { bindingsChanged } = await import('../../src/mods/core/screens/keys');
    const t = town({ bag: bagOf(blade()) });
    expect(t.text()).toContain('B bag');
    // As the Settings screen does: rebind, then say the bindings changed.
    t.core.api.settings.rebind('bag', ['KeyG']);
    t.core.api.settings.rebind('delete', ['KeyK']);
    bindingsChanged();
    t.frame();
    expect(t.text()).toContain('G bag');
    t.input.keyDown('KeyG');
    t.frame();
    t.input.keyUp('KeyG');
    t.frame();
    expect(t.stack.top()).toBe('core:bag');
    expect(t.text()).toContain('K throw away');
    expect(t.text()).toContain('G, Esc close');
    t.go('back');
    // The delve's HUD: the skill keys and the potion's.
    t.core.api.settings.rebind('skill1', ['KeyZ']);
    t.core.api.settings.rebind('potion', ['KeyV']);
    bindingsChanged();
    t.sim.events.emit('core:start_delve', { dungeon: 'core:crypt', depth: 1, seed: 3 });
    expect(t.stack.top()).toBe('core:delve');
    t.step();
    t.frame();
    const text = t.text();
    expect(text).toContain('Z 2 3 skills');
    expect(text).toContain('V•Potion');
    expect(text).toMatch(/│ Life .* Z•\S+ Gate Sweep/);
  });
});

describe('the town by touch', () => {
  const col = (t: Town, label: string): { col: number; row: number } => {
    const row = t.rows().findIndex((r) => r.includes(label));
    return { col: t.rows()[row]!.indexOf(label) + 1, row };
  };

  it('a tap on a post walks the hero there without opening it; a tap on the post chosen opens it', () => {
    const t = town();
    const smith = col(t, 'Smith');
    t.input.tap(smith.col, smith.row);
    t.frame();
    t.frame();
    expect(t.stack.top()).toBe('core:hub');
    // The house above the name counts as the post too.
    t.input.tap(smith.col, smith.row - 6);
    t.frame();
    t.frame();
    expect(t.stack.top()).toBe('core:shop');
  });

  it('in a shop a tap on a row puts the cursor there and buys nothing; a second tap on it buys', () => {
    const t = town({ gold: 5000 });
    openPost(t, 'Smith');
    const at = t.rows().findIndex((r) => r.includes('>'));
    t.input.tap(8, at + 1);
    t.frame();
    t.frame();
    expect(t.saved().gold).toBe(5000);
    expect(t.rows()[at + 1]).toContain('>');
    t.input.tap(8, at + 1);
    t.frame();
    expect(t.saved().gold).toBeLessThan(5000);
    expect(t.saved().bag.filter((x) => x !== null)).toHaveLength(1);
  });

  it('in the stash a tap on a cell puts the cursor there and moves nothing; a second tap on it moves the item', () => {
    const t = town({ bag: bagOf(helm(), blade()) });
    openPost(t, 'Stash');
    // Cell 1 of the bag's grid (4 cells wide from column 4, on row 3).
    t.input.tap(9, 3);
    t.frame();
    t.frame();
    expect(t.saved().bag[1]).toEqual(blade());
    expect(t.account.stash).toHaveLength(0);
    t.input.tap(9, 3);
    t.frame();
    expect(t.saved().bag[1]).toBeNull();
    expect(t.account.stash.map((e) => decode(StoredItemDef, e))).toEqual([blade()]);
    // And back out of the stash's grid (its first row is row 8).
    t.input.tap(5, 8);
    t.frame();
    t.input.tap(5, 8);
    t.frame();
    expect(t.account.stash).toHaveLength(0);
  });
});
