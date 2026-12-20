import { afterEach, describe, expect, it, vi } from 'vitest';
import { createModApi, menuLabel, z, type Id, type LoadedMod, type ModApi } from '../../src/sdk/index';
import { SLOT_COUNT, createSlot } from '../../src/engine/save/schema';
import { coreOf, runEntity } from '../../src/mods/core/run/context';
import { bootCore, type CoreBoot } from './boot';

const TITLE = 'core:title' as Id;

afterEach(() => vi.restoreAllMocks());
const WANDERER = 'core:wanderer' as Id;

function testMod(id: string, entry: (api: ModApi) => void): LoadedMod {
  return { manifest: { id, name: id[0]!.toUpperCase() + id.slice(1), version: '0.1.0', sdk: '^0.1.0', dependencies: { core: '^0.1.0' } }, builtIn: false, data: {}, entry };
}

/** Boots like the app: core's title screen at the bottom, saves counted. */
function boot(extra: LoadedMod[] = []): CoreBoot & { saves: unknown[] } {
  const b = bootCore(1, extra, TITLE);
  const saves: unknown[] = [];
  b.sim.events.on('host:save_requested', (p) => saves.push(p), 'tests');
  return { ...b, saves };
}

function go(b: CoreBoot, ...actions: string[]): void {
  for (const a of actions) {
    b.press(a);
    b.frame();
  }
}

function type(b: CoreBoot, text: string): void {
  b.input.textInput(text);
  b.frame();
}

/** Line index of the first row containing `s`, or -1. */
const lineOf = (text: string, s: string): number => text.split('\n').findIndex((l) => l.includes(s));

/** From the main menu: moves the marker to `label` and opens it. */
function open(b: CoreBoot, label: string): void {
  for (let i = 0; i < 12; i++) {
    if (b.screen().includes(`> ${label}`)) {
      go(b, 'confirm');
      return;
    }
    go(b, 'down');
  }
  throw new Error(`menu entry "${label}" cannot be highlighted:\n${b.screen()}`);
}

function toMenu(b: CoreBoot): void {
  go(b, 'confirm');
  expect(b.stack.top()).toBe('core:main_menu');
}

describe('title and main menu', () => {
  it('boots to the title (block lettering, Press Enter, version); Enter opens the main menu; back returns to the title', () => {
    const b = boot();
    expect(b.stack.top()).toBe('core:title');
    const text = b.screen();
    expect(text.split('\n').filter((l) => l.includes('█')).length).toBeGreaterThanOrEqual(5);
    expect(text).toMatch(/Press Enter/);
    expect(text).toMatch(/v0\.\d+\.\d+/);
    toMenu(b);
    go(b, 'back');
    expect(b.stack.top()).toBe('core:title');
  });

  it('lists core\'s entries in order, with another mod\'s entry in its place', () => {
    const b = boot([testMod('extra', (api) => {
      api.ui.screen('page', { update() {}, draw() {} });
      api.ui.menuEntry({ label: 'Extras', screen: 'extra:page' as Id, order: 45 });
    })]);
    toMenu(b);
    const text = b.screen();
    const rows = ['Play', 'Characters', 'Upgrades', 'Mods', 'Extras', 'Settings', 'Credits'].map((l) => lineOf(text, ` ${l}`));
    expect(rows.every((r) => r > 0)).toBe(true);
    expect([...rows].sort((x, y) => x - y)).toEqual(rows);
    open(b, 'Extras');
    expect(b.stack.top()).toBe('extra:page');
  });

  it('an entry naming a screen that does not exist shows a notice and leaves the menu usable', () => {
    const b = boot([testMod('broken', (api) => {
      api.ui.menuEntry({ label: 'Broken', screen: 'broken:nowhere' as Id, order: 5 });
    })]);
    const notices: string[] = [];
    b.sim.events.on('host:notice', (p) => notices.push((p as { text: string }).text), 'tests');
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    toMenu(b);
    open(b, 'Broken');
    expect(warned).toHaveBeenCalledOnce();
    expect(b.stack.top()).toBe('core:main_menu');
    expect(notices.join('\n')).toMatch(/Broken/);
    expect(notices.join('\n')).toMatch(/broken:nowhere/);
    open(b, 'Credits');
    expect(b.stack.top()).toBe('core:credits');
  });

  it('Play and Upgrades are disabled until a playable slot is active; Play with no slots at all is allowed', () => {
    const b = boot();
    const api = coreOf(b.world).api;
    const enabled = (label: string): boolean => api.ui.menuEntries().find((e) => menuLabel(e) === label)!.enabled!();
    expect([enabled('Play'), enabled('Upgrades')]).toEqual([true, false]);
    createSlot(b.account, 0, 'Ada', WANDERER);
    b.account.activeSlot = null;
    expect([enabled('Play'), enabled('Upgrades')]).toEqual([false, false]);
    b.account.activeSlot = 0;
    expect([enabled('Play'), enabled('Upgrades')]).toEqual([true, true]);
    b.account.slots[0]!.classId = 'gone:knight' as Id; // its mod was removed
    expect([enabled('Play'), enabled('Upgrades')]).toEqual([false, false]);
  });

  it('a disabled entry cannot be highlighted; the side panel says why', () => {
    const b = boot();
    createSlot(b.account, 0, 'Ada', WANDERER);
    b.account.activeSlot = null;
    toMenu(b);
    const text = b.screen();
    expect(text).not.toContain('> Play');
    expect(text).toContain('> Characters');
    expect(text).toMatch(/No character selected/);
  });

  it('Play with no characters at all opens Characters', () => {
    const b = boot();
    toMenu(b);
    open(b, 'Play');
    expect(b.stack.top()).toBe('core:characters');
    go(b, 'back');
    expect(b.stack.top()).toBe('core:main_menu');
  });

  it('the side panel shows the active character: name, class and ✦', () => {
    const b = boot();
    createSlot(b.account, 3, 'Ada', WANDERER);
    b.account.slots[3]!.metaCurrency = 120;
    toMenu(b);
    const text = b.screen();
    expect(text).toContain('Ada');
    expect(text).toContain('Wanderer');
    expect(text).toMatch(/✦ 120/);
  });

  it('Play starts a run for the active slot; after the summary the player is back on the main menu with the reward', () => {
    const b = boot();
    createSlot(b.account, 2, 'Ada', WANDERER);
    toMenu(b);
    open(b, 'Play');
    expect(b.stack.top()).toBe('core:run');
    const c = coreOf(b.world);
    const run = c.run.get(runEntity(c))!;
    expect(run).toMatchObject({ slot: 2, classId: WANDERER, ended: false });
    run.distance = 500;
    go(b, 'pause', 'down', 'confirm');
    expect(b.stack.top()).toBe('core:summary');
    go(b, 'confirm');
    expect(b.stack.top()).toBe('core:main_menu');
    expect(b.account.slots[2]!.metaCurrency).toBe(50);
    expect(b.screen()).toMatch(/✦ 50/);
    expect(b.saves.length).toBeGreaterThan(0);
  });
});

describe('characters', () => {
  it('shows six cards: occupied ones with name, class, ✦ and record; free ones as empty', () => {
    const b = boot();
    createSlot(b.account, 0, 'Ada', WANDERER);
    Object.assign(b.account.slots[0]!.stats, { runs: 3, wins: 1, bestDistance: 812 });
    toMenu(b);
    open(b, 'Characters');
    const text = b.screen();
    expect(text).toContain('Ada');
    expect(text).toContain('Wanderer');
    expect(text).toMatch(/Runs 3/);
    expect(text).toMatch(/Wins 1/);
    expect(text).toMatch(/Best 812/);
    expect(text.split('empty').length - 1).toBe(SLOT_COUNT - 1);
    expect(text).toMatch(/X delete  E export  I import/);
  });

  it('creating a character: name (Backspace edits) → class → slot created where chosen, active and saved', () => {
    const b = boot();
    createSlot(b.account, 0, 'Bo', WANDERER);
    toMenu(b);
    open(b, 'Characters');
    go(b, 'right'); // slot 1, free
    go(b, 'confirm');
    expect(b.screen()).toMatch(/New character/);
    type(b, 'Adx');
    type(b, '\b');
    type(b, 'a');
    expect(b.screen()).toContain('Ada');
    type(b, '\n');
    expect(b.stack.top()).toBe('core:class_select');
    const text = b.screen();
    expect(text).toContain('Wanderer');
    expect(text).toContain('Lamplighter');
    expect(text).toMatch(/sturdy traveller/);
    go(b, 'confirm');
    expect(b.stack.top()).toBe('core:characters');
    expect(b.account.slots[1]).toMatchObject({ name: 'Ada', classId: WANDERER });
    expect(b.account.activeSlot).toBe(1);
    expect(b.saves).toHaveLength(1);
  });

  it('a new import request supersedes one the browser never answered; a late answer to the old one is ignored', async () => {
    const b = boot();
    createSlot(b.account, 0, 'Ada', WANDERER);
    const exported = (() => {
      const view = createModApi(b.sim, b.host, 'tests');
      return view.account.exportSlot(0);
    })();
    const answers: ((text: string | null) => void)[] = [];
    b.host.files = { save() {}, open: () => new Promise((resolve) => answers.push(resolve)) };
    toMenu(b);
    open(b, 'Characters');
    go(b, 'right'); // slot 1, free
    go(b, 'import'); // the browser never answers (no change, no cancel event)
    go(b, 'import');
    expect(answers).toHaveLength(2);
    answers[1]!(exported);
    await Promise.resolve();
    await Promise.resolve();
    expect(b.account.slots[1]).toMatchObject({ name: 'Ada' });
    go(b, 'right'); // slot 2, free
    answers[0]!(exported);
    await Promise.resolve();
    await Promise.resolve();
    expect(b.account.slots[2]).toBeNull();
  });

  it('the second class can be chosen', () => {
    const b = boot();
    toMenu(b);
    open(b, 'Characters');
    go(b, 'confirm');
    type(b, 'Lux');
    type(b, '\n');
    go(b, 'down', 'confirm');
    expect(b.account.slots[0]).toMatchObject({ name: 'Lux', classId: 'core:lamplighter' });
  });

  it('name entry: Escape cancels; an empty name cannot be confirmed; at most 24 characters; actions typed as letters do nothing', () => {
    const b = boot();
    toMenu(b);
    open(b, 'Characters');
    go(b, 'confirm');
    type(b, '\n');
    expect(b.stack.top()).toBe('core:characters');
    expect(b.screen()).toMatch(/New character/);
    type(b, 'x'.repeat(30));
    go(b, 'delete', 'down'); // X and S are also bound to actions: ignored while typing
    expect(b.screen()).toContain('x'.repeat(24) + '_');
    expect(b.screen()).not.toContain('x'.repeat(25));
    go(b, 'back');
    expect(b.screen()).not.toMatch(/New character/);
    expect(b.stack.top()).toBe('core:characters');
    expect(b.account.slots.every((s) => s === null)).toBe(true);
  });

  it('Escape on class select returns to Characters without creating anything', () => {
    const b = boot();
    toMenu(b);
    open(b, 'Characters');
    go(b, 'confirm');
    type(b, 'Ada\n');
    expect(b.stack.top()).toBe('core:class_select');
    go(b, 'back');
    expect(b.stack.top()).toBe('core:characters');
    expect(b.account.slots.every((s) => s === null)).toBe(true);
  });

  it('Enter on an occupied card makes it the active character', () => {
    const b = boot();
    createSlot(b.account, 0, 'Ada', WANDERER);
    createSlot(b.account, 1, 'Bo', WANDERER);
    toMenu(b);
    open(b, 'Characters');
    // The cursor starts on the active card (1); move to 0.
    go(b, 'left', 'confirm');
    expect(b.account.activeSlot).toBe(0);
    expect(b.saves).toHaveLength(1);
  });

  it('delete asks for a second confirm with Keep focused; Delete removes the slot and clears the active slot', () => {
    const b = boot();
    createSlot(b.account, 0, 'Ada', WANDERER);
    toMenu(b);
    open(b, 'Characters');
    go(b, 'delete');
    expect(b.screen()).toContain('Delete Ada? This cannot be undone.');
    go(b, 'confirm'); // Keep
    expect(b.account.slots[0]).not.toBeNull();
    expect(b.screen()).not.toContain('This cannot be undone');
    go(b, 'delete', 'back');
    expect(b.account.slots[0]).not.toBeNull();
    go(b, 'delete', 'right', 'confirm');
    expect(b.account.slots[0]).toBeNull();
    expect(b.account.activeSlot).toBeNull();
    expect(b.saves).toHaveLength(1);
  });

  it('a 7th character cannot be created: with every slot taken no card starts a new one', () => {
    const b = boot();
    for (let i = 0; i < SLOT_COUNT; i++) createSlot(b.account, i, `C${i}`, WANDERER);
    toMenu(b);
    open(b, 'Characters');
    for (const move of ['left', 'up', 'right', 'down', 'down', 'left', 'down']) {
      go(b, move, 'confirm');
      expect(b.screen()).not.toMatch(/New character/);
    }
    expect(b.account.slots).toHaveLength(SLOT_COUNT);
    expect(() => coreOf(b.world).api.account.createSlot(SLOT_COUNT, 'G', WANDERER)).toThrow(/range/);
  });
});

describe('upgrades (meta tree)', () => {
  it('Enter buys the highlighted node, deducts ✦ and saves; the panel says why others cannot be bought', () => {
    const b = boot();
    createSlot(b.account, 0, 'Ada', WANDERER);
    b.account.slots[0]!.metaCurrency = 15;
    toMenu(b);
    open(b, 'Upgrades');
    expect(b.stack.top()).toBe('core:meta_tree');
    let text = b.screen();
    expect(text).toMatch(/Vigor/);
    expect(text).toMatch(/Cost 10 ✦/);
    expect(text).toMatch(/Hardy/); // labels on the canvas
    go(b, 'confirm');
    expect(b.account.slots[0]).toMatchObject({ metaCurrency: 5, treeNodes: ['core:wanderer/vigor'] });
    expect(b.saves).toHaveLength(1);
    expect(b.screen()).toMatch(/Owned/);
    go(b, 'confirm'); // owned: nothing happens
    expect(b.saves).toHaveLength(1);
    go(b, 'down'); // Keen: 20 ✦
    expect(b.screen()).toMatch(/Not enough ✦/);
    go(b, 'left', 'down'); // Hardy, then Bulwark (requires Hardy)
    text = b.screen();
    expect(text).toMatch(/Bulwark/);
    expect(text).toMatch(/Requires Hardy/);
    go(b, 'confirm');
    expect(b.account.slots[0]!.metaCurrency).toBe(5);
    go(b, 'back');
    expect(b.stack.top()).toBe('core:main_menu');
  });

  it('draws connecting lines between prerequisite and dependent nodes', () => {
    const b = boot();
    createSlot(b.account, 0, 'Ada', WANDERER);
    toMenu(b);
    open(b, 'Upgrades');
    const text = b.screen();
    expect(text).toMatch(/[┬┴┼├┤]/);
    expect(text).toMatch(/[─]{3}/);
    expect(text).toMatch(/│/);
  });
});

describe('settings', () => {
  const tuner = (): { mod: LoadedMod; get: () => { speed: number; loud: boolean; mode: string } } => {
    let get: () => { speed: number; loud: boolean; mode: string } = () => {
      throw new Error('not loaded');
    };
    const mod = testMod('tuner', (api) => {
      get = api.config.define(
        z.object({ speed: z.number().int().min(0).max(10).default(3), loud: z.boolean().default(false), mode: z.enum(['a', 'b', 'c']).default('a') }),
      );
    });
    return { mod, get: () => get() };
  };

  /** Opens Settings and the sidebar section `name`. */
  function section(b: CoreBoot, name: string): void {
    toMenu(b);
    open(b, 'Settings');
    expect(b.stack.top()).toBe('core:settings');
    for (let i = 0; i < 10 && !b.screen().includes(`> ${name}`); i++) go(b, 'down');
    expect(b.screen()).toContain(`> ${name}`);
    go(b, 'confirm');
  }

  it('lists Controls, Display and one section per mod config', () => {
    const t = tuner();
    const b = boot([t.mod]);
    toMenu(b);
    open(b, 'Settings');
    const text = b.screen();
    for (const s of ['Controls', 'Display', 'OpenASCII Core', 'Tuner']) expect(text).toContain(s);
  });

  it('a mod\'s number, boolean and enum fields change its config getter\'s values and request a save; reset restores defaults', () => {
    const t = tuner();
    const b = boot([t.mod]);
    section(b, 'Tuner');
    expect(b.screen()).toMatch(/Speed\s+3/);
    go(b, 'right', 'right');
    expect(t.get().speed).toBe(5);
    go(b, 'left');
    expect(t.get().speed).toBe(4);
    expect(b.saves.length).toBe(3);
    go(b, 'down', 'confirm');
    expect(t.get().loud).toBe(true);
    go(b, 'down', 'right');
    expect(t.get().mode).toBe('b');
    expect(b.screen()).toMatch(/Mode\s+b/);
    go(b, 'down', 'confirm'); // Reset section to defaults
    expect(t.get()).toEqual({ speed: 3, loud: false, mode: 'a' });
    go(b, 'back');
    go(b, 'back');
    expect(b.stack.top()).toBe('core:main_menu');
  });

  it('number fields stay within the schema\'s bounds', () => {
    const t = tuner();
    const b = boot([t.mod]);
    section(b, 'Tuner');
    for (let i = 0; i < 12; i++) go(b, 'right');
    expect(t.get().speed).toBe(10);
  });

  it('core\'s nested config objects are shown as groups; values are listed', () => {
    const b = boot();
    section(b, 'OpenASCII Core');
    const text = b.screen();
    expect(text).toMatch(/Lanes\s+5/);
    for (let i = 0; i < 60; i++) go(b, 'down');
    expect(b.screen()).toMatch(/Reward/);
  });

  it('Controls: Enter waits for a key (Escape cancels); a key bound to another action swaps', () => {
    const b = boot();
    section(b, 'Controls');
    expect(b.screen()).toMatch(/Up\s+↑, W/);
    go(b, 'confirm');
    expect(b.screen()).toMatch(/press a key/i);
    go(b, 'back');
    expect(b.screen()).not.toMatch(/press a key/i);
    expect(b.stack.top()).toBe('core:settings');
    go(b, 'confirm');
    b.input.keyDown('KeyI');
    b.frame();
    b.input.keyUp('KeyI');
    const s = coreOf(b.world).api.settings;
    expect(s.bindings().up).toEqual(['KeyI', 'KeyW']);
    expect((b.account.settings.$input as { data: Record<string, string[]> }).data.up).toEqual(['KeyI', 'KeyW']);
    go(b, 'down', 'confirm'); // Down
    b.input.keyDown('KeyI');
    b.frame();
    b.input.keyUp('KeyI');
    expect(s.bindings().down).toEqual(['KeyI', 'KeyS']);
    expect(s.bindings().up).toEqual(['ArrowDown', 'KeyW']);
    expect(b.saves.length).toBe(2);
  });

  /** Opens Controls and starts capturing a key for the row of `action`. */
  function capture(b: CoreBoot, action: string): void {
    section(b, 'Controls');
    const actions = Object.keys(coreOf(b.world).api.settings.bindings());
    for (let i = 0; i < actions.indexOf(action); i++) go(b, 'down');
    go(b, 'confirm');
    expect(b.screen()).toMatch(/press a key/i);
  }

  function key(b: CoreBoot, code: string): void {
    b.input.keyDown(code);
    b.frame();
    b.input.keyUp(code);
  }

  it('Controls: taking the only key of another action gives that action this one\'s previous key', () => {
    const b = boot();
    capture(b, 'ability2');
    key(b, 'KeyJ');
    const s = coreOf(b.world).api.settings;
    expect(s.bindings().ability2).toEqual(['KeyJ']);
    expect(s.bindings().ability1).toEqual(['KeyK']);
  });

  it('Controls: a rebind that would leave another action without a key is refused with a notice', () => {
    const b = boot();
    b.input.rebind('ability2', []); // an action with no key to hand over
    const notices: string[] = [];
    b.sim.events.on('host:notice', (p) => notices.push((p as { text: string }).text), 'tests');
    capture(b, 'ability2');
    key(b, 'KeyJ');
    const s = coreOf(b.world).api.settings;
    expect(s.bindings().ability1).toEqual(['KeyJ']);
    expect(notices.join('\n')).toMatch(/J is the only key of Ability 1/);
    for (const [action, codes] of Object.entries(s.bindings())) if (action !== 'ability2') expect(codes.length).toBeGreaterThan(0);
    expect(b.saves).toHaveLength(0);
  });

  it('Display: renderer preference and reduced motion are stored under $display; the renderer applies on reload', () => {
    const b = boot();
    section(b, 'Display');
    const text = b.screen();
    expect(text).toMatch(/Renderer\s+auto/);
    expect(text).toMatch(/reload/i);
    go(b, 'right');
    expect(b.account.settings.$display).toEqual({ v: 2, data: { backend: 'webgpu', reducedMotion: false, language: 'en' } });
    go(b, 'down', 'confirm');
    expect(b.account.settings.$display).toEqual({ v: 2, data: { backend: 'webgpu', reducedMotion: true, language: 'en' } });
  });

  it('Display: Language lists the shipped languages by their own names and switches every screen at once', () => {
    const b = boot();
    section(b, 'Display');
    expect(b.screen()).toMatch(/Language\s+English/);
    go(b, 'down', 'down', 'right');
    expect(b.account.settings.$display).toEqual({ v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } });
    expect(b.saves.length).toBeGreaterThan(0);
    const text = b.screen();
    expect(text).toMatch(/Язык\s+Русский/);
    expect(text).toContain('Настройки');
    expect(text).toContain('Управление');
    go(b, 'back', 'back');
    expect(b.stack.top()).toBe('core:main_menu');
    const menu = b.screen();
    for (const label of ['Играть', 'Персонажи', 'Улучшения', 'Моды', 'Настройки', 'Титры']) expect(menu).toContain(label);
    expect(menu).not.toContain('Characters');
    go(b, 'back');
    expect(b.screen()).toContain('Нажмите Enter');
  });

  it('boots in the language stored in $display', () => {
    const b = bootCore(1, [], TITLE, { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } } });
    expect(b.screen()).toContain('Нажмите Enter');
    toMenu(b);
    open(b, 'Титры');
    expect(b.screen()).toContain('Шрифт: DejaVu Sans Mono');
  });
});

describe('credits and mods', () => {
  it('credits name the project and the font', () => {
    const b = boot();
    toMenu(b);
    open(b, 'Credits');
    const text = b.screen();
    expect(text).toContain('OpenASCII');
    expect(text).toContain('Font: DejaVu Sans Mono');
    go(b, 'back');
    expect(b.stack.top()).toBe('core:main_menu');
  });

  it('the Mods screen lists the loaded mods by name with their versions', () => {
    const b = boot([testMod('extra', () => {})]);
    toMenu(b);
    open(b, 'Mods');
    expect(b.stack.top()).toBe('core:mods');
    const text = b.screen();
    expect(text).toMatch(/OpenASCII Core\s+0\.\d+\.\d+\s+loaded\s+built-in/);
    expect(text).toMatch(/Extra\s+0\.1\.0\s+loaded/);
  });
});
