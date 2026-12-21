import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { strToU8 } from 'fflate';
import { createGame } from '../../src/app/game';
import { setupDropInstall } from '../../src/app/dropInstall';
import { addAppStrings, appText } from '../../src/app/strings';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';
import { loadMods, prepareInstalled } from '../../src/engine/mods/loader';
import { Simulation } from '../../src/engine/sim';
import { openModStore } from '../../src/engine/mods/store';
import { openKV } from '../../src/engine/save/idb';
import { newAccount } from '../../src/engine/save/schema';
import { coreMod } from '../../src/mods/core/index';
import { BESTIARY_SCREEN } from '../../src/mods/core/screens/ids';
import { bestiaryScreen } from '../../src/mods/core/screens/bestiary';
import { SPRITE_LIMITS, SPRITE_PREVIEW_SCREEN, TICK_HZ, createModHost, type Id, type LoadedMod, type ModApi, type SpritePreview } from '../../src/sdk/index';
import en from '../../src/mods/core/lang/en.json';
import { importForTests, json, manifest, zip } from '../fixtures/mods/index';
import { bootCore, type CoreBoot } from './boot';

afterEach(() => vi.restoreAllMocks());

const DT = 1 / 60;
const TITLE = 'core:title' as Id;
const DUMMY = 'core:test_dummy' as Id;
const DUMMY_TOP = '  (x)';
/** Columns left of the Bestiary's stage. */
const STAGE_X = 26;
const BROKEN = ['sprite broken', 'size 2 1', 'palette p', '  a body #ffffff', 'action walk', '--- art', 'ab'].join('\n');
/** Core's sprite ids (the starter art and the two engine fixtures), sorted as the Bestiary lists them. */
const CORE_SPRITES = coreMod.sprites!.map((s) => `core:${s.path.slice('sprites/'.length, -'.sprite'.length)}`).sort();
const SMALL = ['sprite dropped', 'size 3 1', 'palette p', '  a body #123456', 'action idle', '--- art', 'ZZZ'].join('\n');

function go(b: CoreBoot, ...actions: string[]): void {
  for (const a of actions) {
    b.press(a);
    b.frame();
  }
}

/** Boots to the main menu and opens the Bestiary from it. */
function openBestiary(extra: LoadedMod[] = []): CoreBoot {
  const b = bootCore(1, extra, TITLE);
  go(b, 'confirm');
  expect(b.stack.top()).toBe('core:main_menu');
  for (let i = 0; i < 12 && !b.screen().includes('> Bestiary'); i++) go(b, 'down');
  go(b, 'confirm');
  expect(b.stack.top()).toBe(BESTIARY_SCREEN);
  return b;
}

/** Selects model `id` in the list (it starts at the first). */
function select(b: CoreBoot, id: string): string {
  for (let i = 0; i < CORE_SPRITES.length + 10; i++) {
    const text = b.screen();
    if (text.includes(`> ${id}`)) return text;
    go(b, 'down');
  }
  throw new Error(`${id} cannot be selected:\n${b.screen()}`);
}

/** Foreground colour of the first cell in the stage showing `ch`. */
function fgOf(b: CoreBoot, ch: string): number {
  b.screen();
  const g = b.sim.grid;
  for (let i = 0; i < g.glyph.length; i++) if (g.glyph[i] === ch.codePointAt(0) && i % g.cols > 26 && Math.floor(i / g.cols) < 12) return g.fg[i]!;
  throw new Error(`no "${ch}" on the stage`);
}

function capture(): { mod: LoadedMod; api: () => ModApi } {
  let api: ModApi | undefined;
  return {
    mod: { manifest: { id: 'art', name: 'Art', version: '1.0.0', sdk: '^0.1.0' }, data: {}, builtIn: false, entry: (a) => void (api = a) },
    api: () => api!,
  };
}

describe('core sprites', () => {
  it('core ships its sprite files and they read without problems', () => {
    const paths = coreMod.sprites!.map((s) => s.path);
    expect(paths).toContain('sprites/fallback.sprite');
    expect(paths).toContain('sprites/test_dummy.sprite');
    const b = bootCore(1);
    const sprites = b.world.registries;
    expect(sprites.ids('sprites')).toEqual(CORE_SPRITES);
    const api = b.core.api;
    expect(api.sprites.problems()).toEqual([]);
    const dummy = api.sprites.model(DUMMY);
    expect([...dummy.actions.keys()].sort()).toEqual(['attack', 'cast', 'die', 'hurt', 'idle', 'walk']);
    expect(dummy.palettes.map((p) => p.name)).toEqual(['default', 'charred']);
    const fallback = api.sprites.model('core:fallback' as Id);
    expect([fallback.w, fallback.h]).toEqual([SPRITE_LIMITS.defaultW, SPRITE_LIMITS.defaultH]);
  });

  it('core registers the built-in sprite effects and tweens, which other mods can add to', () => {
    const b = bootCore(1);
    expect(b.world.registries.ids('sprite_effects')).toEqual(['core:tint', 'core:flash', 'core:fade', 'core:dissolve', 'core:silhouette', 'core:scramble', 'core:recolor']);
    expect(b.world.registries.ids('tweens')).toEqual(['core:lunge', 'core:knockback', 'core:bob', 'core:shake', 'core:drop_in', 'core:rise']);
  });
});

describe('the Bestiary', () => {
  it('is a main-menu entry between Mods and Settings, and lists every loaded model', () => {
    const b = bootCore(1, [], TITLE);
    go(b, 'confirm');
    const menu = b.screen().split('\n');
    const row = (label: string): number => menu.findIndex((l) => l.includes(`  ${label}`) || l.includes(`> ${label}`));
    expect(row('Mods')).toBeLessThan(row('Bestiary'));
    expect(row('Bestiary')).toBeLessThan(row('Settings'));
    const o = openBestiary();
    const text = o.screen();
    expect(text).toContain(`> ${CORE_SPRITES[0]}`);
    expect(text).toContain(`  ${CORE_SPRITES[1]}`);
    go(o, 'back');
    expect(o.stack.top()).toBe('core:main_menu');
  });

  it('up/down change the model, left/right the action; it shows size, frame n/N and the frame events', () => {
    const b = openBestiary();
    let text = select(b, DUMMY);
    expect(text).toContain('6×4, anchor 3,3');
    expect(text).toContain('Action idle (1/6)');
    expect(text).toContain(DUMMY_TOP);
    go(b, 'right');
    text = b.screen();
    expect(text).toContain('Action walk (2/6)');
    expect(text).toContain('Events: step');
    go(b, 'right', 'right');
    expect(b.screen()).toContain('Action cast (4/6)');
    go(b, 'left');
    expect(b.screen()).toContain('Action attack (3/6)');
    go(b, 'up');
    expect(b.screen()).toContain(`> ${CORE_SPRITES[CORE_SPRITES.indexOf(DUMMY) - 1]}`);
    select(b, 'core:fallback');
    expect(b.screen()).toContain('Action idle (1/1)');
  });

  it('plays the action; confirm pauses it and the step key advances exactly one frame', () => {
    const b = openBestiary();
    select(b, DUMMY);
    go(b, 'right', 'right');
    expect(b.screen()).toContain('Action attack (3/6)');
    go(b, 'confirm');
    const paused = b.screen();
    expect(paused).toContain('paused');
    const frame = /Frame (\d)\/3/.exec(paused)![1]!;
    b.frame(TICK_HZ * 2);
    expect(b.screen()).toContain(`Frame ${frame}/3`);
    go(b, 'sprite_step');
    const next = (Number(frame) % 3) + 1;
    expect(b.screen()).toContain(`Frame ${next}/3`);
    if (next === 2) expect(b.screen()).toContain('Events: hit');
    go(b, 'confirm');
    expect(b.screen()).not.toContain('paused');
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) {
      b.frame(4);
      seen.add(/Frame (\d)\/3/.exec(b.screen())![1]!);
    }
    expect([...seen].sort()).toEqual(['1', '2', '3']);
  });

  it('p cycles palettes (the model’s, then palette entries), m mirrors, e cycles effects, o shows attachment points', () => {
    const b = openBestiary();
    select(b, DUMMY);
    go(b, 'confirm');
    expect(b.screen()).toContain('Palette default');
    expect(fgOf(b, 'x')).toBe(0x8c2a20);
    go(b, 'sprite_palette');
    expect(b.screen()).toContain('Palette charred');
    expect(fgOf(b, 'x')).toBe(0xc06030);
    // Then the `palettes` entries, then round to the model's first palette again.
    const entries = b.world.registries.ids('palettes');
    for (const id of entries) {
      go(b, 'sprite_palette');
      expect(b.screen()).toContain(`Palette ${id}`);
    }
    go(b, 'sprite_palette');
    expect(b.screen()).toContain('Palette default');

    // The crossbar is the one row that is not symmetric: `--=+=-` turns into `-=+=--` around the anchor.
    const bar = (text: string): string => text.split('\n').find((l) => l.includes('=+='))!.slice(STAGE_X, -1);
    expect(bar(b.screen()).trim()).toBe('--=+=-');
    go(b, 'sprite_mirror');
    expect(b.screen()).toContain('mirrored');
    expect(bar(b.screen()).trim()).toBe('-=+=--');

    expect(b.screen()).toContain('Effect none');
    go(b, 'sprite_effect');
    expect(b.screen()).toContain('Effect core:tint');
    for (let i = 0; i < 6; i++) go(b, 'sprite_effect');
    expect(b.screen()).toContain('Effect core:recolor');
    go(b, 'sprite_effect');
    expect(b.screen()).toContain('Effect none');

    expect(b.screen()).not.toContain('hand 5,1');
    go(b, 'sprite_points');
    expect(b.screen()).toMatch(/Points: .*hand 0,1.*head 2,0|Points: .*head 2,0.*hand 0,1/);
  });

  it('shows the parse problems of the selected model, with their lines; a model that cannot be read is the fallback block', () => {
    const art = capture();
    const b = openBestiary([art.mod]);
    art.api().sprites.update('sprites/broken.sprite', BROKEN);
    b.frame();
    const text = select(b, 'art:broken');
    expect(text).toContain("line 1: model has no 'idle' action");
    expect(text).toContain('??????');
    select(b, DUMMY);
    expect(b.screen()).not.toContain('line 1:');
  });

  it('follows live edits: a sprite updated while it is open is shown at once', () => {
    const b = openBestiary();
    select(b, DUMMY);
    const core = b.core.api;
    const text = coreMod.sprites!.find((s) => s.path === 'sprites/test_dummy.sprite')!.text;
    core.sprites.update('sprites/test_dummy.sprite', text.replaceAll('(x)', '(o)'));
    b.frame();
    const shown = b.screen();
    expect(shown).toContain('> core:test_dummy');
    expect(shown).toContain('  (o)');
    expect(shown).not.toContain('  (x)');
  });

  it('a dropped .sprite preview shows the model and its problems, and adds nothing to the registry', () => {
    const b = bootCore(1, [], TITLE);
    const params: SpritePreview = { preview: { file: 'dropped.sprite', text: SMALL } };
    b.stack.push(SPRITE_PREVIEW_SCREEN, params);
    let text = b.screen();
    expect(text).toContain('dropped.sprite');
    expect(text).toContain('ZZZ');
    expect(text).toContain('Preview only');
    expect(b.world.registries.ids('sprites')).toEqual(CORE_SPRITES);
    b.stack.replace(SPRITE_PREVIEW_SCREEN, { preview: { file: 'bad.sprite', text: BROKEN } } satisfies SpritePreview);
    text = b.screen();
    expect(text).toContain('bad.sprite');
    expect(text).toContain("line 1: model has no 'idle' action");
    expect(text).toContain('??????');
    expect(b.world.registries.ids('sprites')).toHaveLength(CORE_SPRITES.length);
    go(b, 'back');
    expect(b.stack.top()).toBe(TITLE);
  });

  it('behaves when the scene has no room (the pool hands back a hidden stand-in)', () => {
    const b = bootCore(1, [], TITLE);
    const c = b.core;
    const full = c.api.sprites.scene({ instances: 1, maxInstances: 1 });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const filler = c.api.sprites.model(DUMMY);
    full.add(filler, c.api.sprites.palette(filler));
    b.host.screens.add('tests:bestiary' as Id, Object.assign(bestiaryScreen(c, { scene: () => full }), { id: 'tests:bestiary' as Id }), 'tests');
    b.stack.push('tests:bestiary' as Id);
    expect(b.screen()).toContain('No room');
    go(b, 'down', 'right', 'confirm', 'sprite_step', 'sprite_effect', 'sprite_palette', 'sprite_mirror', 'sprite_points');
    b.frame(10);
    expect(b.screen()).toContain('No room');
  });
});

describe('dropping files on the game', () => {
  it('a single .sprite file opens the preview; it is not installed, stored or registered', async () => {
    const kv = await openKV('bestiary-drop-1');
    const input = new InputMap(DEFAULT_BINDINGS);
    const game = createGame({ input, kv, account: newAccount(), seed: 1, store: openModStore(kv) });
    game.frame(DT);
    game.previewSprite(SMALL, 'dropped.sprite');
    game.frame(DT);
    expect(game.screen()).toBe(BESTIARY_SCREEN);
    expect(await kv.keys('mod.')).toEqual([]);
    expect(game.sim.registries.get('sprites').ids()).toEqual(CORE_SPRITES);
    // A second drop replaces the preview instead of stacking another.
    game.previewSprite(BROKEN, 'bad.sprite');
    game.frame(DT);
    expect(game.screen()).toBe(BESTIARY_SCREEN);
    input.keyDown('Escape');
    game.frame(DT);
    expect(game.screen()).toBe('core:title');
  });

  it('the drop handler sends .sprite files to the preview and zips to the install dialog', async () => {
    const target = new EventTarget();
    const got: string[] = [];
    const host = createModHost(newAccount(), new InputMap(DEFAULT_BINDINGS));
    addAppStrings(host.i18n);
    const text = appText(host.i18n);
    setupDropInstall(target as unknown as Window, { onZip: (_b, f) => got.push(`zip ${f}`), onSprite: (t, f) => got.push(`sprite ${f} ${t}`), onRefused: (t) => got.push(`refused ${t}`) }, text);
    const drop = (file: File): void => {
      const e = new Event('drop', { cancelable: true });
      Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files: Object.assign([file], { item: (i: number) => [file][i] }) } });
      target.dispatchEvent(e);
    };
    drop(new File(['sprite a'], 'Hero.SPRITE'));
    drop(new File([new Uint8Array([80, 75])], 'mod.zip'));
    drop(new File(['x'.repeat(SPRITE_LIMITS.maxBytes + 1)], 'huge.sprite'));
    await new Promise((r) => setTimeout(r, 30));
    expect(got.sort()).toEqual(['refused huge.sprite is larger than 256 KB, the limit for a sprite file.', 'sprite Hero.SPRITE sprite a', 'zip mod.zip']);
  });

  it('several files dropped at once: only the first is used, and the notice says whether it is installed or previewed', async () => {
    const target = new EventTarget();
    const got: string[] = [];
    const host = createModHost(newAccount(), new InputMap(DEFAULT_BINDINGS));
    addAppStrings(host.i18n);
    setupDropInstall(target as unknown as Window, { onZip: (_b, f) => got.push(`zip ${f}`), onSprite: (_t, f) => got.push(`sprite ${f}`), onRefused: (t) => got.push(`refused ${t}`) }, appText(host.i18n));
    const drop = (...files: File[]): void => {
      const e = new Event('drop', { cancelable: true });
      Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files: Object.assign(files, { item: (i: number) => files[i] }) } });
      target.dispatchEvent(e);
    };
    drop(new File(['sprite a'], 'imp.sprite'), new File([new Uint8Array([80, 75])], 'mod.zip'));
    drop(new File([new Uint8Array([80, 75])], 'a.zip'), new File([new Uint8Array([80, 75])], 'b.zip'));
    await new Promise((r) => setTimeout(r, 30));
    expect(got.sort()).toEqual([
      'refused Drop one file at a time; previewing imp.sprite only.',
      'refused Drop one mod zip at a time; installing a.zip only.',
      'sprite imp.sprite',
      'zip a.zip',
    ]);
  });

  it("the preview's note cannot be reworded by a mod's language file", () => {
    const fake: LoadedMod = {
      manifest: manifest('reword') as unknown as LoadedMod['manifest'],
      builtIn: false,
      lang: { en: { 'core:bestiary.preview_note': 'Installed for good.' } },
      data: {},
    };
    const account = newAccount();
    const host = createModHost(account, new InputMap(DEFAULT_BINDINGS));
    const result = loadMods(new Simulation({ seed: 1 }), host, [coreMod, fake], account);
    expect(result.dataErrors).toEqual([
      { mod: 'reword', file: 'lang/en.json', message: 'protected strings of other mods cannot be changed; ignored core:bestiary.preview_note' },
    ]);
    expect(host.i18n.t('core.bestiary.preview_note')).toBe(en['bestiary.preview_note']);
  });

  it('a zip with only data and sprite files gets the data-only verdict, never the trust line (no script)', async () => {
    const kv = await openKV('bestiary-drop-2');
    const input = new InputMap(DEFAULT_BINDINGS);
    const store = openModStore(kv);
    const game = createGame({ input, kv, account: newAccount(), seed: 1, store, installed: await prepareInstalled(store, newAccount(), importForTests) });
    game.frame(DT);
    game.offerInstall(
      zip({ 'mod.json': json(manifest('skins')), 'sprites/imp.sprite': strToU8(SMALL), 'data/palettes/ash.json': json({ id: 'ash', roles: { body: '#808080' } }) }),
      'skins.zip',
    );
    game.frame(DT);
    expect(game.screen()).toBe('core:mod_install');
    const g = game.grid;
    const rows: string[] = [];
    for (let y = 0; y < g.rows; y++) rows.push(String.fromCodePoint(...g.glyph.subarray(y * g.cols, (y + 1) * g.cols)));
    const flat = rows.join('\n').replace(/[│\s]+/g, ' ');
    expect(flat).toContain(en['install.data_only']);
    expect(flat).not.toContain(en['install.trust'].slice(0, 30));
    expect(flat).toMatch(/1 palettes, 1 sprites|1 sprites, 1 palettes/);
  });
});
