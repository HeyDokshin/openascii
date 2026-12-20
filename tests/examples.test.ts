import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readModZip } from '../src/engine/mods/zip';
import { loadMods, type LoadedMod } from '../src/engine/mods/loader';
import { DEFAULT_BINDINGS, InputMap } from '../src/engine/input';
import { newAccount } from '../src/engine/save/schema';
import { Simulation } from '../src/engine/sim';
import { createModApi, createModHost, type Id, type PaletteDef } from '../src/sdk/index';
import { coreMod } from '../src/mods/core/index';
import { formFields } from '../src/mods/core/screens/schemaForm';
import { packMod } from '../scripts/pack-mod.mjs';
import { bootCore, type CoreBoot } from './core/boot';
import { importForTests } from './fixtures/mods/index';

const EXAMPLE = fileURLToPath(new URL('../examples/mods/example-pack', import.meta.url));
const MOTH = 'example_pack:moth' as Id;
const PAGE = 'example_pack:about' as Id;
const RU = { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } } };

/** The example folder packed with the pack script, read back the way the game reads a dropped zip. */
async function examplePack(): Promise<LoadedMod> {
  const pkg = readModZip(packMod(EXAMPLE).bytes);
  return { manifest: pkg.manifest, data: pkg.data, lang: pkg.lang, sprites: pkg.sprites, entry: await importForTests(pkg.script!), builtIn: false };
}

/** Rows above the moth: the page's text. */
const TEXT_ROWS = 12;

/** The colour of the first cell below the page's text drawn with `glyph` (the moth's eyes are its only `o` cells there). */
function colourOf(b: CoreBoot, glyph: string): number {
  b.screen();
  const g = b.sim.grid;
  const i = g.glyph.indexOf(glyph.codePointAt(0)!, TEXT_ROWS * g.cols);
  expect(i).toBeGreaterThanOrEqual(0);
  return g.fg[i]!;
}

describe('examples/mods/example-pack', () => {
  it('packs into a zip that loads after core with no problems: its model, its palette entry, its strings', async () => {
    const mod = await examplePack();
    expect(mod.manifest.id).toBe('example_pack');
    expect(mod.sprites!.map((s) => s.path)).toEqual(['sprites/moth.sprite']);
    const b = bootCore(1, [mod]);
    expect(b.host.mods.map((m) => m.id)).toEqual(['core', 'example_pack']);
    const reg = b.world.registries;
    expect(reg.get('sprites', MOTH)).toBeDefined();
    expect(b.core.api.sprites.problemsOf(MOTH)).toEqual([]);
    expect(b.core.api.sprites.model(MOTH).palettes.map((p) => p.name)).toEqual(['default', 'ember']);
    expect(reg.get<PaletteDef>('palettes', 'example_pack:frost' as Id)).toEqual({ roles: { wing: '#9fb4c4', body: '#5a6a78', eyes: '#d8e8f0' } });
  });

  it('is reported loaded by loadMods, with no failures or data errors', async () => {
    const account = newAccount();
    const host = createModHost(account, new InputMap(DEFAULT_BINDINGS));
    const result = loadMods(new Simulation({ seed: 1 }), host, [coreMod, await examplePack()], account);
    expect(result).toEqual({ loaded: ['core', 'example_pack'], failed: [], dataErrors: [] });
    expect(host.mods.find((m) => m.id === 'example_pack')).toMatchObject({ version: '1.0.0', builtIn: false });
  });

  it('adds a main-menu entry whose page shows its text and its moth, in English and Russian', async () => {
    const b = bootCore(1, [await examplePack()]);
    const entry = b.host.menuEntries.find((e) => e.owner === 'example_pack');
    expect(entry?.screen).toBe(PAGE);
    expect(typeof entry!.label === 'function' ? entry!.label() : entry!.label).toBe('Example pack');
    b.stack.push(entry!.screen);
    const text = b.screen();
    expect(text).toContain('A moth drawn in sprites/moth.sprite');
    expect(text).toContain('\\oo/'); // its first idle frame
    b.frame(20); // a third of a second at 4 fps: the second frame
    expect(b.screen()).toContain('--oo--');
    b.press('back');
    b.frame();
    expect(b.stack.top()).toBe('core:title');

    const ru = bootCore(1, [await examplePack()], 'core:title' as Id, RU);
    const ruEntry = ru.host.menuEntries.find((e) => e.owner === 'example_pack')!;
    expect(typeof ruEntry.label === 'function' ? ruEntry.label() : ruEntry.label).toBe('Пример мода');
    ru.stack.push(PAGE);
    expect(ru.screen()).toContain('Моль нарисована в sprites/moth.sprite');
  });

  it('defines its setting with api.z; Settings shows it as a choice, and the moth is drawn in the chosen colours', async () => {
    const b = bootCore(1, [await examplePack()]);
    const settings = createModApi(b.sim, b.host, 'tests').settings;
    const schema = settings.schemas().get('example_pack');
    expect(schema).toBeDefined();
    const label = (path: readonly string[]): string | undefined => b.host.i18n.find(`example_pack.config.${path.join('.')}`);
    expect(formFields(schema!, label)).toEqual([{ kind: 'enum', label: 'Wing colours', depth: 0, path: ['wings'], options: ['pale', 'ember', 'frost'] }]);
    expect(settings.get('example_pack')).toEqual({ wings: 'pale' });

    b.stack.push(PAGE);
    expect(colourOf(b, 'o')).toBe(0xe0d070);
    b.press('back');
    b.frame();

    // The Settings screen lists the mod's section by its name (cut to the sidebar's width); right steps the value.
    b.stack.push('core:settings' as Id);
    b.frame();
    for (let i = 0; i < 10 && !b.screen().includes('> Example Pack: Lan'); i++) {
      b.press('down');
      b.frame();
    }
    expect(b.screen()).toContain('> Example Pack: Lan');
    b.press('confirm');
    b.frame();
    expect(b.screen()).toMatch(/Wing colours\s+pale/);
    b.press('right');
    b.frame();
    expect(settings.get('example_pack')).toEqual({ wings: 'ember' });
    b.stack.push(PAGE);
    expect(colourOf(b, 'o')).toBe(0xf0a040);
    b.press('back');
    b.frame();
    settings.set('example_pack', { wings: 'frost' });
    b.stack.push(PAGE);
    expect(colourOf(b, 'o')).toBe(0xd8e8f0); // the data palette's `eyes`
  });

  it('keeps a saved count of visits to its page, which a new game reads back', async () => {
    const b = bootCore(1, [await examplePack()]);
    expect(b.account.modData.example_pack).toBeUndefined();
    for (let i = 0; i < 3; i++) {
      b.stack.push(PAGE);
      b.press('back');
      b.frame();
    }
    expect(b.account.modData.example_pack).toEqual({ v: 1, data: { visits: 3 } });

    // The section as storage keeps it (JSON), read by a fresh game with the pack loaded.
    const stored = JSON.parse(JSON.stringify(b.account.modData)) as typeof b.account.modData;
    const again = bootCore(1, [await examplePack()], 'core:title' as Id, {}, stored);
    again.stack.push(PAGE);
    expect(again.screen()).toContain('This page has been opened 4 time(s).');
  });
});
