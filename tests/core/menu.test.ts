import { afterEach, describe, expect, it, vi } from 'vitest';
import { createModApi, encode, menuLabel, z, type Id, type LoadedMod, type ModApi } from '../../src/sdk/index';
import { SLOT_COUNT, createSlot } from '../../src/engine/save/schema';
import { HeroSaveDef, newHero } from '../../src/mods/core/game/hero';
import { titleArt } from '../../src/mods/core/screens/title';
import { bootCore, type CoreBoot } from './boot';

const TITLE = 'core:title' as Id;

afterEach(() => vi.restoreAllMocks());
const WARDEN = 'core:warden' as Id;

function testMod(id: string, entry: (api: ModApi) => void): LoadedMod {
  return { manifest: { id, name: id[0]!.toUpperCase() + id.slice(1), version: '0.1.0', sdk: '^0.1.0', dependencies: { core: '^0.2.0' } }, builtIn: false, data: {}, entry };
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
  it('boots to the title (the logo, Press Enter, version); Enter opens the main menu; back returns to the title', () => {
    const b = boot();
    expect(b.stack.top()).toBe('core:title');
    const text = b.screen();
    // Every row of the logo is on screen, in order, one under the other.
    const lines = text.split('\n');
    const top = lines.findIndex((l) => l.includes(titleArt()[0]!.trim()));
    expect(top).toBeGreaterThanOrEqual(0);
    titleArt().forEach((row, r) => expect(lines[top + r]).toContain(row.trimEnd()));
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
    const rows = ['Play', 'Characters', 'Mods', 'Extras', 'Settings', 'Credits'].map((l) => lineOf(text, ` ${l}`));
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

  it('Play is disabled until a playable slot is active; Play with no slots at all is allowed', () => {
    const b = boot();
    const api = b.core.api;
    const enabled = (label: string): boolean => api.ui.menuEntries().find((e) => menuLabel(e) === label)!.enabled!();
    expect(enabled('Play')).toBe(true);
    createSlot(b.account, 0, 'Ada', WARDEN);
    b.account.activeSlot = null;
    expect(enabled('Play')).toBe(false);
    b.account.activeSlot = 0;
    expect(enabled('Play')).toBe(true);
    b.account.slots[0]!.classId = 'gone:knight' as Id; // its mod was removed
    expect(enabled('Play')).toBe(false);
  });

  it('a disabled entry cannot be highlighted; the side panel says why', () => {
    const b = boot();
    createSlot(b.account, 0, 'Ada', WARDEN);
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

  it("the side panel shows the active character: name, class, its hero's level and gold", () => {
    const b = boot();
    createSlot(b.account, 3, 'Ada', WARDEN);
    b.account.slots[3]!.hero = encode(HeroSaveDef, { ...newHero(), level: 4, gold: 120 });
    toMenu(b);
    const text = b.screen();
    expect(text).toContain('Ada');
    expect(text).toContain('Warden');
    expect(text).toMatch(/Level 4 +Gold 120/);
  });

  it('Play opens the hub of the active character; leaving it returns to the main menu', () => {
    const b = boot();
    createSlot(b.account, 2, 'Ada', WARDEN);
    toMenu(b);
    open(b, 'Play');
    expect(b.stack.top()).toBe('core:hub');
    const hub = b.screen();
    expect(hub).toContain('Ada the Warden, level 1');
    expect(hub).toContain('Choose a dungeon and a depth');
    expect(hub).toContain('B bag');
    go(b, 'back'); // Esc leaves the town for the menu.
    expect(b.stack.top()).toBe('core:main_menu');
  });
});

describe('characters', () => {
  it("shows six cards: occupied ones with name, class, the hero's level and gold; free ones as empty", () => {
    const b = boot();
    createSlot(b.account, 0, 'Ada', WARDEN);
    b.account.slots[0]!.hero = encode(HeroSaveDef, { ...newHero(), level: 3, gold: 812 });
    toMenu(b);
    open(b, 'Characters');
    const text = b.screen();
    expect(text).toContain('Ada');
    expect(text).toContain('Warden');
    expect(text).toMatch(/Level 3 +Gold 812/);
    expect(text.split('empty').length - 1).toBe(SLOT_COUNT - 1);
    expect(text).toMatch(/X delete  E export  I import/);
  });

  it('shows the level as the hub does: a hand-edited level is pulled into range', () => {
    const b = boot();
    createSlot(b.account, 0, 'Ada', WARDEN);
    createSlot(b.account, 1, 'Bo', WARDEN);
    b.account.slots[0]!.hero = encode(HeroSaveDef, { ...newHero(), level: -2, gold: 5 });
    b.account.slots[1]!.hero = encode(HeroSaveDef, { ...newHero(), level: 1e300, gold: 7 });
    toMenu(b);
    open(b, 'Characters');
    const text = b.screen();
    expect(text).toMatch(/Level 1 +Gold 5/);
    expect(text).toMatch(/Level 60 +Gold 7/);
    expect(text).not.toContain('e+300');
    expect(text).not.toContain('-2');
  });

  it('creating a character: name (Backspace edits) → class → slot created where chosen, active, saved, and its hub opens', () => {
    const b = boot();
    createSlot(b.account, 0, 'Bo', WARDEN);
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
    expect(text).toContain('Warden');
    expect(text).toContain('Hexwright');
    expect(text).toMatch(/keeper of the barrow gates/);
    expect(text).toMatch(/Life +120/);
    expect(text).toMatch(/Block +10%/);
    go(b, 'confirm');
    expect(b.stack.top()).toBe('core:hub');
    expect(b.account.slots[1]).toMatchObject({ name: 'Ada', classId: WARDEN });
    expect(b.account.activeSlot).toBe(1);
    // The new character, then its first hero (written by the hub).
    expect(b.saves).toHaveLength(2);
  });

  it('a new import request supersedes one the browser never answered; a late answer to the old one is ignored', async () => {
    const b = boot();
    createSlot(b.account, 0, 'Ada', WARDEN);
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
    expect(b.account.slots[0]).toMatchObject({ name: 'Lux', classId: 'core:hexwright' });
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
    createSlot(b.account, 0, 'Ada', WARDEN);
    createSlot(b.account, 1, 'Bo', WARDEN);
    toMenu(b);
    open(b, 'Characters');
    // The cursor starts on the active card (1); move to 0.
    go(b, 'left', 'confirm');
    expect(b.account.activeSlot).toBe(0);
    expect(b.saves).toHaveLength(1);
  });

  it('delete asks for a second confirm with Keep focused; Delete removes the slot and clears the active slot', () => {
    const b = boot();
    createSlot(b.account, 0, 'Ada', WARDEN);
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
    for (let i = 0; i < SLOT_COUNT; i++) createSlot(b.account, i, `C${i}`, WARDEN);
    toMenu(b);
    open(b, 'Characters');
    for (const move of ['left', 'up', 'right', 'down', 'down', 'left', 'down']) {
      go(b, move, 'confirm');
      expect(b.screen()).not.toMatch(/New character/);
    }
    expect(b.account.slots).toHaveLength(SLOT_COUNT);
    expect(() => b.core.api.account.createSlot(SLOT_COUNT, 'G', WARDEN)).toThrow(/range/);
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
    for (const s of ['Controls', 'Display', 'Tuner']) expect(text).toContain(s);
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
    const s = b.core.api.settings;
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

  it('by touch: a tap on a section opens it, a tap on a row changes that row (not the one under the cursor), and a tap ends the wait for a key', () => {
    const t = tuner();
    const b = boot([t.mod]);
    toMenu(b);
    open(b, 'Settings');
    const at = (label: string): { col: number; row: number } => {
      const lines = b.screen().split('\n');
      const row = lines.findIndex((l) => l.includes(label));
      return { col: lines[row]!.indexOf(label) + 1, row };
    };
    const tap = (label: string): void => {
      const p = at(label);
      b.input.tap(p.col, p.row);
      b.frame();
      b.frame();
    };
    tap('Tuner');
    expect(b.screen()).toMatch(/Speed\s+3/);
    const before = structuredClone(t.get());
    // A tap on no row changes nothing.
    b.input.tap(60, 24);
    b.frame();
    b.frame();
    expect(t.get()).toEqual(before);
    tap('Speed');
    expect(b.screen()).toMatch(/> Speed/);
    // With no keyboard, the wait for a new key ends on a tap.
    tap('Controls');
    tap('Up');
    expect(b.screen()).toMatch(/press a key/i);
    b.input.tap(60, 24);
    b.frame();
    expect(b.screen()).not.toMatch(/press a key/i);
    expect(b.stack.top()).toBe('core:settings');
  });

  /** Opens Controls and starts capturing a key for the row of `action`. */
  function capture(b: CoreBoot, action: string): void {
    section(b, 'Controls');
    const actions = Object.keys(b.core.api.settings.bindings());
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
    capture(b, 'sprite_points');
    key(b, 'KeyM');
    const s = b.core.api.settings;
    expect(s.bindings().sprite_points).toEqual(['KeyM']);
    expect(s.bindings().sprite_mirror).toEqual(['KeyO']);
  });

  it('Controls: a rebind that would leave another action without a key is refused with a notice', () => {
    const b = boot();
    b.input.rebind('sprite_points', []); // an action with no key to hand over
    const notices: string[] = [];
    b.sim.events.on('host:notice', (p) => notices.push((p as { text: string }).text), 'tests');
    capture(b, 'sprite_points');
    key(b, 'KeyM');
    const s = b.core.api.settings;
    expect(s.bindings().sprite_mirror).toEqual(['KeyM']);
    expect(notices.join('\n')).toMatch(/M is the only key of Bestiary: mirror/);
    for (const [action, codes] of Object.entries(s.bindings())) if (action !== 'sprite_points') expect(codes.length).toBeGreaterThan(0);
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
    for (const label of ['Играть', 'Персонажи', 'Моды', 'Настройки', 'Титры']) expect(menu).toContain(label);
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

describe('taps on the menus', () => {
  /** The column and row of `label` on the screen. */
  const where = (b: CoreBoot, label: string): { col: number; row: number } => {
    const lines = b.screen().split('\n');
    const row = lines.findIndex((l) => l.includes(label));
    if (row < 0) throw new Error(`"${label}" is not on the screen`);
    return { col: [...lines[row]!.slice(0, lines[row]!.indexOf(label))].length + 1, row };
  };

  it('a tap on the main menu\'s third row moves the cursor there and opens that entry', () => {
    const b = boot();
    toMenu(b);
    const at = where(b, 'Mods');
    b.input.tap(at.col, at.row);
    b.frame();
    expect(b.stack.top()).toBe('core:mods');
  });

  it('a tap on a disabled row does nothing and is consumed (no confirm follows)', () => {
    const b = boot([testMod('extra', (api) => {
      api.ui.screen('page', { update() {}, draw() {} });
      api.ui.menuEntry({ label: 'Sealed', screen: 'extra:page' as Id, order: 15, enabled: () => false });
    })]);
    toMenu(b);
    const at = where(b, 'Sealed');
    b.input.tap(at.col, at.row);
    b.frame(3);
    expect(b.stack.top()).toBe('core:main_menu');
    expect(b.screen()).toContain('> Play');
  });

  it('a tap off the rows is one confirm on the next frame: the highlighted entry opens', () => {
    const b = boot();
    toMenu(b);
    b.input.tap(50, 25);
    b.frame();
    expect(b.stack.top()).toBe('core:main_menu');
    b.frame();
    expect(b.stack.top()).toBe('core:characters');
  });

  it('a tap on a character card makes it active; on a free card with an empty name a tap names it and goes on to the classes', () => {
    const b = boot();
    b.account.slots[0] = null;
    createSlot(b.account, 1, 'Bram', WARDEN);
    b.account.activeSlot = null;
    toMenu(b);
    open(b, 'Characters');
    const bram = where(b, 'Bram');
    b.input.tap(bram.col, bram.row);
    b.frame();
    expect(b.account.activeSlot).toBe(1);
    const empty = where(b, 'empty');
    b.input.tap(empty.col, empty.row);
    b.frame();
    expect(b.screen()).toContain('New character');
    const box = where(b, 'New character');
    b.input.tap(box.col, box.row + 2);
    b.frame();
    expect(b.stack.top()).toBe('core:class_select');
    const warden = where(b, 'Warden');
    b.input.tap(warden.col, warden.row);
    b.frame();
    expect(b.stack.top()).toBe('core:hub');
    expect(b.account.slots.at(0)?.name).toBe('Wanderer');
  });
});
