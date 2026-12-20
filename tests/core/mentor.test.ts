/**
 * The Mentor's post: the hub's way to it, the tree canvas, taking and refunding ranks, the skill keys, both languages
 * within the 80×30 grid.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { HeroSaveDef, newHero, type HeroSave } from '../../src/mods/core/game/hero';
import type { Id, LoadedMod } from '../../src/sdk/index';
import { bootCore, type CoreBoot } from './boot';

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
  acc.slots[0]!.hero = encode(HeroSaveDef, { ...newHero(), ...hero });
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
    m.go('right', 'right', 'confirm');
    expect(b.stack.top()).toBe('core:mentor');
  }
  return m;
}

/** The screen's rows. */
const rows = (m: Mentor): string[] => m.screen().split('\n');

describe('the hub', () => {
  it('shows the level, the experience into it with a bar, the unspent points, and the Mentor’s post with the Mentor by it', () => {
    const m = mentor({ level: 3, xp: 40, gold: 9 }, { open: false });
    const text = m.screen();
    expect(text).toContain('Level 3   XP 40/197');
    expect(text).toContain('█');
    expect(text).toContain('2 unspent skill points');
    expect(text).toContain('Mentor: skills and the skill tree');
    // The Mentor's model (its staff's top; he faces the posts).
    expect(text).toContain('Y.-.');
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

  it('Esc returns to the hub, which shows what changed', () => {
    const m = mentor({ level: 2 });
    m.go('right', 'confirm', 'back');
    expect(m.stack.top()).toBe('core:hub');
    expect(m.screen()).not.toContain('unspent skill point');
  });
});
