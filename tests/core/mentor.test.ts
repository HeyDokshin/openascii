/**
 * The Mentor's post: the hub's way to it, the tree canvas, taking and refunding ranks, the skill keys, both languages
 * within the 80×30 grid.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { HeroSaveDef, newHero, type HeroSave } from '../../src/mods/core/game/hero';
import { classTree } from '../../src/mods/core/game/progression';
import type { Id, LoadedMod } from '../../src/sdk/index';
import { bootCore, equipped, type CoreBoot } from './boot';

const WARDEN = 'core:warden' as Id;
const HEXWRIGHT = 'core:hexwright' as Id;

afterEach(() => vi.restoreAllMocks());

interface Mentor extends CoreBoot {
  acc: AccountSave;
  saved(): HeroSave;
  go(...actions: string[]): void;
}

/** Ada (of `cls`) with `hero`, in her hub with the Mentor's post open (in `lang`). */
function mentor(hero: Partial<HeroSave>, opts: { cls?: Id; lang?: string; mods?: LoadedMod[]; open?: boolean } = {}): Mentor {
  const acc = newAccount();
  createSlot(acc, 0, 'Ada', opts.cls ?? WARDEN);
  acc.slots[0]!.hero = encode(HeroSaveDef, { ...equipped(newHero()), ...hero });
  const settings = opts.lang === undefined ? {} : { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: opts.lang } } };
  const b = bootCore(1, opts.mods ?? [], 'core:title' as Id, settings, {}, acc);
  const m: Mentor = {
    ...b,
    acc,
    saved: () => decode(HeroSaveDef, acc.slots[0]!.hero),
    go(...actions) {
      for (const a of actions) {
        b.press(a);
        b.frame();
      }
    },
  };
  b.stack.push('core:hub' as Id);
  if (opts.open !== false) {
    m.go('left', 'confirm'); // The Mentor's post is left of the Portal, where the town starts.
    expect(b.stack.top()).toBe('core:mentor');
  }
  return m;
}

/** The description pane's text columns and rows on the grid (its name row first). */
const PANE_X = 53;
const PANE_W = 23;
const PANE_TITLE_ROW = 3;
const PANE_ROWS = 16;

/** The screen's rows. */
const rows = (m: Mentor): string[] => m.screen().split('\n');

describe('the hub', () => {
  it('shows the level, the experience into it with a bar, the unspent points, and the Mentor’s post with the Mentor by it', () => {
    const m = mentor({ level: 3, xp: 40, gold: 9 }, { open: false });
    const text = m.screen();
    expect(text).toContain('Level 3   XP 40/197');
    expect(text).toContain('█');
    expect(text).toContain('2 unspent skill points');
    // The Mentor's post, named under it.
    expect(text).toContain('Mentor');
    // The Mentor's model (its face) by the post.
    expect(text).toContain('(o_)');
  });

  it('in Russian, the points take the plural of their number', () => {
    for (const [level, words] of [
      [2, '1 свободное очко'],
      [4, '3 свободных очка'],
      [6, '5 свободных очков'],
    ] as const) {
      const m = mentor({ level }, { lang: 'ru', open: false });
      expect(m.screen()).toContain(words);
    }
  });
});

describe('the Mentor', () => {
  it('draws the class’s tree with every node, their ranks and the header; the cursor starts at the top left', () => {
    const m = mentor({ level: 4, gold: 50 });
    const text = m.screen();
    expect(text).toContain('Level 4   XP 0/283   Points 3   Gold 50');
    // The six skills' nodes show their icons; passives a "+"; ranks r/max.
    expect(text).toContain('[~>]0/4');
    expect(text).toContain('[+ ]0/5');
    expect(text).toContain('Wider Sweep');
    // Requirement lines join the nodes.
    expect(text).toMatch(/[┌┐└┘│─]/);
  });

  it('Enter takes a rank (written at once); without points, or before the requirement or the level, it says why', () => {
    const m = mentor({ level: 2, gold: 0 });
    m.go('right', 'confirm');
    expect(m.saved().tree).toEqual({ 'core:warden_whetstone': 1 });
    expect(m.screen()).toContain('Whetstone Rite: rank 1.');
    m.go('confirm');
    expect(m.screen()).toContain('Not enough skill points');
    expect(m.saved().tree).toEqual({ 'core:warden_whetstone': 1 });
  });

  it('a tap off the hint row spends nothing (neither on the selected node nor on another), now or on the next frame; a tap on the hint row takes the rank', () => {
    const m = mentor({ level: 2, gold: 0 });
    m.go('right');
    const before = structuredClone(m.saved().tree);
    // On another node, on the selected one and on the empty canvas.
    for (const [col, row] of [[10, 4], [40, 12], [60, 20]] as const) {
      m.input.tap(col, row);
      m.frame(2);
    }
    expect(m.saved().tree).toEqual(before);
    expect(m.stack.top()).toBe('core:mentor');
    m.input.tap(10, 27);
    m.frame();
    expect(m.saved().tree).toEqual({ 'core:warden_whetstone': 1 });
  });

  it('X refunds a rank for gold (by the hero’s level); not without the gold, not a rank a taken node needs', () => {
    const m = mentor({ level: 4, gold: 30, tree: { ['core:warden_whetstone' as Id]: 1, ['core:warden_grip' as Id]: 1 } });
    m.go('right', 'delete');
    expect(m.screen()).toContain('A node you have taken needs it.');
    m.go('down', 'delete');
    expect(m.saved().tree).toEqual({ 'core:warden_whetstone': 1 });
    expect(m.saved().gold).toBe(10);
    m.go('up', 'delete');
    expect(m.screen()).toContain('A refund costs 20 gold.');
    expect(m.saved().tree).toEqual({ 'core:warden_whetstone': 1 });
  });

  it('1–3 put the selected skill on a key, a skill on another key moves there; a skill not learnt is refused; a passive teaches none', () => {
    const m = mentor({ level: 6, tree: { ['core:warden_whetstone' as Id]: 1, ['core:warden_lance' as Id]: 1 }, skillSlots: ['core:gate_sweep' as Id, 'core:bulwark_oath' as Id, 'core:barrow_slam' as Id], skillsSlotted: true });
    // Down from Wider Sweep: Lancer's Oath (Iron Lance, learnt).
    m.go('down', 'skill2');
    expect(m.saved().skillSlots).toEqual(['core:gate_sweep', 'core:iron_lance', 'core:barrow_slam']);
    expect(m.screen()).toContain('Iron Lance is on key 2.');
    m.go('up', 'skill2');
    expect(m.saved().skillSlots).toEqual(['core:iron_lance', 'core:gate_sweep', 'core:barrow_slam']);
    m.go('down', 'down', 'down', 'skill3');
    expect(m.screen()).toContain('Learn Grave Rally first.');
    m.go('right', 'skill3');
    expect(m.screen()).toContain('This node teaches no skill.');
    expect(m.saved().skillSlots).toEqual(['core:iron_lance', 'core:gate_sweep', 'core:barrow_slam']);
  });

  it('T turns the selected skill’s auto-use on its key on or off, written at once; Q the potion’s; the keys block marks them', () => {
    const slots = ['core:gate_sweep' as Id, 'core:iron_lance' as Id, 'core:barrow_slam' as Id];
    const m = mentor({ level: 6, tree: { ['core:warden_whetstone' as Id]: 1, ['core:warden_lance' as Id]: 1 }, skillSlots: slots, skillsSlotted: true });
    expect(rows(m)[21]).toContain(' 1• ');
    expect(rows(m)[24]).toContain(' Q• Potion');
    // Down from Wider Sweep: Lancer's Oath (Iron Lance, on key 2).
    m.go('down', 'auto');
    expect(m.saved().auto).toEqual({ skills: [true, false, true], potion: true });
    expect(m.screen()).toContain('Iron Lance on key 2 now waits for');
    expect(rows(m)[22]).toContain(' 2  ');
    m.go('auto');
    expect(m.saved().auto.skills).toEqual([true, true, true]);
    expect(m.screen()).toContain('Iron Lance on key 2 now casts by');
    m.go('potion');
    expect(m.saved().auto).toEqual({ skills: [true, true, true], potion: false });
    expect(m.screen()).toContain('The potion now waits for its key.');
    expect(rows(m)[24]).toContain(' Q  Potion');
    m.go('potion');
    expect(m.saved().auto.potion).toBe(true);
  });

  it('T on a skill on no key says so and changes nothing; on a passive node it says it teaches no skill', () => {
    const m = mentor({ level: 6, tree: { ['core:warden_lance' as Id]: 1 }, skillSlots: ['core:gate_sweep' as Id, 'core:bulwark_oath' as Id, 'core:barrow_slam' as Id], skillsSlotted: true });
    const stored = m.acc.slots[0]!.hero;
    m.go('down', 'auto');
    expect(m.screen()).toContain('Put Iron Lance on a key first.');
    m.go('up', 'right', 'auto');
    expect(m.screen()).toContain('This node teaches no skill.');
    expect(m.acc.slots[0]!.hero).toBe(stored);
  });

  it('the selected node’s description: its rank, cost, needs, level, text, and what it gives now and at the next rank', () => {
    const m = mentor({ level: 10, tree: { ['core:warden_hide' as Id]: 2 } });
    m.go('right', 'right', 'right');
    const text = m.screen();
    expect(text).toContain('Barrow Hide');
    expect(text).toContain('Rank 2/5');
    expect(text).toContain('Now: +12% Life');
    expect(text).toContain('Next rank: +18% Life');
    m.go('left', 'left', 'left', 'down', 'down', 'right');
    const reaping = m.screen();
    expect(reaping).toContain('Reaping Stroke');
    expect(reaping).toContain('Opens at level 5');
    expect(reaping).toContain('On every kill: restore');
    expect(reaping).toContain('Life back: — → 2%');
  });

  it('a skill node shows the skill’s rank and its numbers now and at the next rank', () => {
    const m = mentor({ level: 5, tree: { ['core:warden_sweep' as Id]: 1 } });
    const text = m.screen();
    expect(text).toContain('Skill rank: 2 → 3');
    expect(text).toContain('Damage: ×1.45 → ×1.6');
  });

  it('fits the 80×30 grid in English and Russian for both classes: no line runs off, no placeholder is left', () => {
    for (const lang of ['en', 'ru'])
      for (const cls of [WARDEN, HEXWRIGHT]) {
        const m = mentor({ level: 9, gold: 999, tree: {} }, { lang, cls });
        for (let i = 0; i < 20; i++) {
          const r = rows(m);
          expect(r).toHaveLength(30);
          for (const row of r) expect([...row].length).toBe(80);
          const text = r.join('\n');
          expect(text, `${lang} ${cls}`).not.toMatch(/\{\w+/);
          // The frame's right edge is not overwritten.
          for (let y = 1; y < 28; y++) expect(r[y]!.at(-1), `${lang} ${cls} row ${y}`).toBe('│');
          m.go(i % 4 === 0 ? 'down' : 'right');
        }
      }
  });

  it('every node of both classes in both languages: core’s own content is never cut (no "…" anywhere), and the full names of what a node needs are there', () => {
    const DIRS = [
      ['right', 'left'],
      ['down', 'up'],
      ['left', 'right'],
      ['up', 'down'],
    ] as const;
    for (const lang of ['en', 'ru'])
      for (const cls of [WARDEN, HEXWRIGHT]) {
        const m = mentor({ level: 12, gold: 999, tree: {} }, { lang, cls });
        const tree = classTree(m.world.registries, cls);
        const here = (): string => rows(m)[PANE_TITLE_ROW]!.slice(PANE_X, PANE_X + PANE_W).trim();
        // Explore the cursor's graph: every node must be reachable with the arrows; edges are learnt as they are walked.
        const edges = new Map<string, Map<string, string>>();
        const start = here();
        edges.set(start, new Map());
        let cur = start;
        const route = (from: string, target: string): string[] | null => {
          const prev = new Map<string, [string, string]>([[from, ['', '']]]);
          const queue = [from];
          while (queue.length > 0 && !prev.has(target)) {
            const n = queue.shift()!;
            for (const [dir, to] of edges.get(n)!) if (!prev.has(to)) (prev.set(to, [n, dir]), queue.push(to));
          }
          if (!prev.has(target)) return null;
          const path: string[] = [];
          for (let n = target; n !== from; n = prev.get(n)![0]) path.unshift(prev.get(n)![1]);
          return path;
        };
        const goTo = (target: string): void => {
          let path = route(cur, target);
          if (path === null) {
            // An arrow does not always lead back: reopen the Mentor (the cursor is at the first node again).
            m.go('back', 'confirm');
            cur = start;
            path = route(cur, target)!;
          }
          m.go(...path);
          cur = target;
        };
        for (let again = true; again; ) {
          again = false;
          for (const [name, out] of [...edges]) {
            for (const [dir] of DIRS) {
              if (out.has(dir)) continue;
              goTo(name);
              m.go(dir);
              const to = here();
              out.set(dir, to);
              cur = to;
              if (!edges.has(to)) edges.set(to, new Map());
              again = true;
            }
          }
        }
        expect(edges.size, `${lang} ${cls}: nodes reached by the arrows`).toBe(tree.nodes.length);
        for (const name of edges.keys()) {
          goTo(name);
          const text = rows(m).join('\n');
          expect(text, `${lang} ${cls} ${name}`).not.toContain('…');
          const pane = rows(m)
            .slice(PANE_TITLE_ROW, PANE_TITLE_ROW + PANE_ROWS)
            .map((r) => r.slice(PANE_X, PANE_X + PANE_W).trim())
            .join(' ');
          const node = tree.nodes.find((n) => name === (m.core.api.lang.find(`core:skill_nodes.${n.id.slice(5)}.name`) ?? n.name))!;
          for (const q of tree.requires.get(node.id)!) {
            const need = tree.byId.get(q)!;
            const label = m.core.api.lang.find(`core:skill_nodes.${need.id.slice(5)}.name`) ?? need.name;
            expect(pane.replace(/\s+/g, ' '), `${lang} ${cls} ${name} needs`).toContain(label);
          }
        }
      }
  });

  it('a mod node with a long name is cut with a visible "…"', () => {
    const page: LoadedMod = {
      manifest: { id: 'page', name: 'Page', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
      data: {
        'data/skill_trees/p.json': [
          { id: 'p', class: 'core:warden', nodes: [{ id: 'page:long', name: 'The Exceedingly Long Name Of A Node From A Mod', pos: [0, 4], max: 1, grants: { mods: [{ stat: 'core:life', op: 'flat', value: 1 }] } }] },
        ],
      },
      builtIn: false,
    };
    const m = mentor({ level: 2 }, { mods: [page] });
    m.go('down', 'down', 'down', 'down');
    expect(m.screen()).toContain('The Exceedingly Long N…');
  });

  it('a refused or empty action writes nothing; a taken rank is written', () => {
    const m = mentor({ level: 1, gold: 0 });
    const stored = m.acc.slots[0]!.hero;
    m.go('right', 'confirm');
    expect(m.screen()).toContain('Not enough skill points');
    m.go('delete', 'skill1', 'skill2');
    expect(m.acc.slots[0]!.hero).toBe(stored);
    const lvl = mentor({ level: 2 });
    const before = lvl.acc.slots[0]!.hero;
    lvl.go('right', 'confirm');
    expect(lvl.acc.slots[0]!.hero).not.toBe(before);
  });

  it('a requirement on the same or a lower row is drawn too (the line leaves the required node and enters the dependent)', () => {
    const page: LoadedMod = {
      manifest: { id: 'page', name: 'Page', version: '1.0.0', sdk: '^0.1.0', dependencies: { core: '*' } },
      data: {
        'data/skill_trees/p.json': [
          {
            id: 'p',
            class: 'core:warden',
            nodes: [
              { id: 'page:high', name: 'High', pos: [4, 3], max: 1, requires: ['page:low'], grants: { mods: [{ stat: 'core:life', op: 'flat', value: 1 }] } },
              { id: 'page:low', name: 'Low', pos: [4, 4], max: 1, grants: { mods: [{ stat: 'core:life', op: 'flat', value: 1 }] } },
              { id: 'page:beside', name: 'Beside', pos: [5, 4], max: 1, requires: ['page:low'], grants: { mods: [{ stat: 'core:life', op: 'flat', value: 1 }] } },
            ],
          },
        ],
      },
      builtIn: false,
    };
    const m = mentor({ level: 5 }, { mods: [page] });
    const r = rows(m);
    // Cells: column = 3 + 8 × col (a token is 7 wide, its middle is +1), row = 3 + 3 × row.
    const high = { x: 3 + 8 * 4 + 1, y: 3 + 3 * 3 };
    const low = { x: 3 + 8 * 4 + 1, y: 3 + 3 * 4 };
    // Up from Low's top to the row under High (same column: a plain vertical line).
    for (let y = high.y + 1; y < low.y; y++) expect(r[y]![low.x], `row ${y}`).toBe('│');
    // Beside (right of Low, same row): the line runs along the row under them and into Beside.
    const under = r[low.y + 1]!;
    expect(under.slice(low.x, 3 + 8 * 5 + 2)).toMatch(/^[└├┴┌┬┼]─+[┘┴┤┐┬┼]$/);
  });

  it('in Russian: the title and the refund parameter read as words, not as shorthand', () => {
    const m = mentor({ level: 12 }, { lang: 'ru' });
    expect(rows(m)[0]).toContain('Наставник — древо умений: Страж');
    expect(rows(m).join('\n')).not.toContain('Жизнь назад');
  });

  it('taking the Sworn Companion node swears its companion at once: written with the hero, and named on the C line', () => {
    const m = mentor({ level: 6, tree: { 'core:warden_whetstone': 1 } });
    const cLine = (): string => rows(m).find((r) => /\bC  /.test(r))!;
    expect(cLine()).toContain('Companion: none yet');
    // The node stands at column 5, row 3 of the tree.
    m.go('right', 'right', 'right', 'right', 'right', 'down', 'down', 'down');
    expect(rows(m)[PANE_TITLE_ROW]!.slice(PANE_X, PANE_X + PANE_W)).toContain('Sworn Companion');
    expect(m.saved().companion.id).toBeNull();
    m.go('confirm');
    expect(m.screen()).toContain('Sworn Companion: rank 1.');
    expect(m.saved().tree['core:warden_sworn']).toBe(1);
    expect(m.saved().companion.id).toBe('core:lantern_archer');
    expect(cLine()).toContain('C  Sworn Lantern-Archer');
    expect(cLine()).not.toContain('none yet');
  });

  it('Esc returns to the hub, which shows what changed', () => {
    const m = mentor({ level: 2 });
    m.go('right', 'confirm', 'back');
    expect(m.stack.top()).toBe('core:hub');
    expect(m.screen()).not.toContain('unspent skill point');
  });

  it('a tap on a node puts the cursor there and spends nothing; a second tap on it takes the rank', () => {
    const m = mentor({ level: 2, gold: 0 });
    const row = rows(m).findIndex((r) => r.includes('[~>]'));
    const col = rows(m)[row]!.indexOf('[+ ]') + 1;
    m.input.tap(col, row);
    m.frame(2);
    expect(m.screen()).toContain('Whetstone Rite');
    expect(m.saved().tree).toEqual({});
    m.input.tap(col, row);
    m.frame(2);
    expect(m.saved().tree).toEqual({ 'core:warden_whetstone': 1 });
  });

  it('on top it sets the menu strip with its refund', () => {
    const strips: (readonly { action: string }[] | null)[] = [];
    const m = mentor({ level: 2 }, { open: false });
    m.host.touch = { setStrip: (b) => void strips.push(b), active: () => true, stripPlaced: () => true };
    m.stack.push('core:hub' as Id);
    m.stack.push('core:mentor' as Id);
    m.frame();
    expect(strips.at(-1)?.map((b) => b.action)).toEqual(['back', 'delete', 'up', 'left', 'right', 'down', 'confirm']);
  });
});
