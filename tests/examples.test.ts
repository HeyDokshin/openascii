import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readModZip } from '../src/engine/mods/zip';
import { loadMods, type LoadedMod } from '../src/engine/mods/loader';
import { DEFAULT_BINDINGS, InputMap } from '../src/engine/input';
import { newAccount } from '../src/engine/save/schema';
import { Simulation } from '../src/engine/sim';
import { createModHost, type EffectHandler, type Id } from '../src/sdk/index';
import { coreMod } from '../src/mods/core/index';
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
    // Core's level-up screen reads the upgrade's name from the mod's own language file.
    expect(ru.host.i18n.find('example_pack.upgrades.glimmer_dust.name')).toBe('Мерцающая пыль');
  });
});
