import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readModZip } from '../src/engine/mods/zip';
import { loadMods, type LoadedMod } from '../src/engine/mods/loader';
import { DEFAULT_BINDINGS, InputMap } from '../src/engine/input';
import { newAccount } from '../src/engine/save/schema';
import { Simulation } from '../src/engine/sim';
import { createModApi, createModHost, type EffectHandler, type Id } from '../src/sdk/index';
import { coreMod } from '../src/mods/core/index';
import { formFields } from '../src/mods/core/screens/schemaForm';
import { packMod } from '../scripts/pack-mod.mjs';
import { bootCore } from './core/boot';
import { importForTests } from './fixtures/mods/index';

const EXAMPLE = fileURLToPath(new URL('../examples/mods/example-pack', import.meta.url));

/** The example folder packed with the pack script, read back the way the game reads a dropped zip. */
async function examplePack(): Promise<LoadedMod> {
  const pkg = readModZip(packMod(EXAMPLE).bytes);
  return { manifest: pkg.manifest, data: pkg.data, lang: pkg.lang, entry: await importForTests(pkg.script!), builtIn: false };
}

describe('examples/mods/example-pack', () => {
  it('packs into a zip that loads after core with no problems', async () => {
    const mod = await examplePack();
    expect(mod.manifest.id).toBe('example_pack');
    const b = bootCore(1, [mod]);
    expect(b.host.mods.map((m) => m.id)).toEqual(['core', 'example_pack']);
    // Its enemy joins the tag core's Mire segments spawn from, its upgrade and effect handler exist, and its patch changed a core enemy.
    const reg = b.world.registries;
    expect(reg.get('enemies', 'example_pack:glimmerfly' as Id)).toBeDefined();
    expect(reg.resolve('enemies', '#core:mire_swarm')).toContain('example_pack:glimmerfly');
    expect(reg.get('upgrades', 'example_pack:glimmer_dust' as Id)).toBeDefined();
    expect(typeof reg.get<EffectHandler>('effects', 'example_pack:add_coins' as Id)).toBe('function');
    expect(reg.get<{ coin: number }>('enemies', 'core:bog_imp' as Id)!.coin).toBe(2);
  });

  it('is reported loaded by loadMods, with no failures or data errors', async () => {
    const account = newAccount();
    const host = createModHost(account, new InputMap(DEFAULT_BINDINGS));
    const result = loadMods(new Simulation({ seed: 1 }), host, [coreMod, await examplePack()], account);
    expect(result).toEqual({ loaded: ['core', 'example_pack'], failed: [], dataErrors: [] });
    expect(host.mods.find((m) => m.id === 'example_pack')).toMatchObject({ version: '1.0.0', builtIn: false });
  });

  it("its texts about the upgrade name the multiplier setting, so they stay true when it is changed", async () => {
    const pack = await examplePack();
    const upgrade = (pack.data['data/upgrades/glimmer_dust.json'] as { desc: string }[])[0]!;
    expect(upgrade.desc).toMatch(/multiplier/i);
    for (const table of Object.values(pack.lang!)) {
      expect(table['upgrades.glimmer_dust.desc'] ?? upgrade.desc).toMatch(/multiplier|множитель/i);
      expect(table['about.line2']).toMatch(/multiplier|множитель/i);
    }
  });

  it('its upgrade pays a coin per kill through its effect handler', async () => {
    const b = bootCore(1, [await examplePack()]);
    b.sim.events.emit('core:start_run', { classId: 'core:wanderer', seed: 1, slot: 0 });
    const runs = b.world.entities.component<{ coins: number }>('run');
    const run = runs.get(b.world.entities.defineQuery('run').ids[0]!)!;
    b.sim.events.emit('core:take_upgrade', { id: 'example_pack:glimmer_dust' });
    const before = run.coins;
    b.sim.events.emit('core:enemy_killed', { enemy: 0, id: 'core:bog_imp' });
    expect(run.coins).toBe(before + 1);
    // A second stack adds a second trigger.
    b.sim.events.emit('core:take_upgrade', { id: 'example_pack:glimmer_dust' });
    b.sim.events.emit('core:enemy_killed', { enemy: 0, id: 'core:bog_imp' });
    expect(run.coins).toBe(before + 3);
  });

  it('adds a main-menu entry whose screen shows its text, in English and Russian', async () => {
    const b = bootCore(1, [await examplePack()], 'core:title' as Id);
    const entry = b.host.menuEntries.find((e) => e.owner === 'example_pack');
    expect(entry?.screen).toBe('example_pack:about');
    expect(typeof entry!.label === 'function' ? entry!.label() : entry!.label).toBe('Example pack');
    b.stack.push(entry!.screen);
    expect(b.screen()).toContain('Glimmerflies (f) now flit through the Mire.');
    b.press('back');
    b.frame();
    expect(b.stack.top()).toBe('core:title');

    const ru = bootCore(1, [await examplePack()], 'core:title' as Id, { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } } });
    const ruEntry = ru.host.menuEntries.find((e) => e.owner === 'example_pack')!;
    expect(typeof ruEntry.label === 'function' ? ruEntry.label() : ruEntry.label).toBe('Пример мода');
  });

  it("core's level-up screen offers its upgrade by the name in the mod's own language file", async () => {
    const ru = bootCore(1, [await examplePack()], 'core:run' as Id, { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } } });
    ru.sim.events.emit('core:start_run', { classId: 'core:wanderer', seed: 1, slot: 0 });
    ru.stack.push('core:level_up' as Id, { offers: ['example_pack:glimmer_dust'] });
    const text = ru.screen();
    expect(text).toContain('Мерцающая пыль');
    expect(text).toContain('1 монета за убийство за уровень × множитель');
  });

  it('defines its setting with api.z; Settings shows it as an editable number, and its effect follows it', async () => {
    const b = bootCore(1, [await examplePack()], 'core:title' as Id);
    const settings = createModApi(b.sim, b.host, 'tests').settings;
    const schema = settings.schemas().get('example_pack');
    expect(schema).toBeDefined();
    const label = (path: readonly string[]): string | undefined => b.host.i18n.find(`example_pack:config.${path.join('.')}`);
    expect(formFields(schema!, label)).toEqual([
      { kind: 'number', label: 'Coin multiplier', depth: 0, path: ['coinMultiplier'], min: 1, max: 5, step: 1, int: true },
    ]);
    expect(settings.get('example_pack')).toEqual({ coinMultiplier: 1 });

    // The Settings screen lists the mod's section by its name (cut to the sidebar's width); right steps the value up.
    b.stack.push('core:settings' as Id);
    b.frame();
    for (let i = 0; i < 10 && !b.screen().includes('> Example Pack: Glim'); i++) {
      b.press('down');
      b.frame();
    }
    expect(b.screen()).toContain('> Example Pack: Glim');
    b.press('confirm');
    b.frame();
    expect(b.screen()).toMatch(/Coin multiplier\s+1/);
    b.press('right');
    b.frame();
    expect(b.screen()).toMatch(/Coin multiplier\s+2/);
    expect(settings.get('example_pack')).toEqual({ coinMultiplier: 2 });

    // Glimmer Dust now pays two coins per kill.
    b.sim.events.emit('core:start_run', { classId: 'core:wanderer', seed: 1, slot: 0 });
    const runs = b.world.entities.component<{ coins: number }>('run');
    const run = runs.get(b.world.entities.defineQuery('run').ids[0]!)!;
    b.sim.events.emit('core:take_upgrade', { id: 'example_pack:glimmer_dust' });
    const before = run.coins;
    b.sim.events.emit('core:enemy_killed', { enemy: 0, id: 'core:bog_imp' });
    expect(run.coins).toBe(before + 2);
  });

  it('keeps a saved count of the coins its upgrade paid, which a new game reads back and its page shows', async () => {
    const b = bootCore(1, [await examplePack()]);
    expect(b.account.modData.example_pack).toBeUndefined();
    b.sim.events.emit('core:start_run', { classId: 'core:wanderer', seed: 1, slot: 0 });
    b.sim.events.emit('core:take_upgrade', { id: 'example_pack:glimmer_dust' });
    for (let i = 0; i < 3; i++) b.sim.events.emit('core:enemy_killed', { enemy: 0, id: 'core:bog_imp' });
    expect(b.account.modData.example_pack).toEqual({ v: 1, data: { coinsPaid: 3 } });

    // The section as storage keeps it (JSON), read by a fresh game with the pack loaded.
    const stored = JSON.parse(JSON.stringify(b.account.modData)) as typeof b.account.modData;
    const again = bootCore(1, [await examplePack()], 'core:title' as Id, {}, stored);
    again.stack.push('example_pack:about' as Id);
    expect(again.screen()).toContain('Glimmer Dust has paid 3 coins so far.');
  });
});
