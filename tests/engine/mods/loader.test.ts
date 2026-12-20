import { afterEach, describe, expect, it, vi } from 'vitest';
import { createModHost, z, type Id, type ModApi, type ModEntry, type ModManifest } from '../../../src/sdk/index';
import { Simulation } from '../../../src/engine/sim';
import { DEFAULT_BINDINGS, InputMap } from '../../../src/engine/input';
import { newAccount } from '../../../src/engine/save/schema';
import { loadMods, unloadMod, type LoadedMod } from '../../../src/engine/mods/loader';

function manifest(id: string, extra: Partial<ModManifest> = {}): ModManifest {
  return { id, name: id, version: '1.0.0', sdk: '^0.1.0', ...extra };
}
function mod(id: string, entry?: ModEntry, extra: Partial<ModManifest> = {}, builtIn = false): LoadedMod {
  return { manifest: manifest(id, extra), data: {}, entry, builtIn };
}
function setup() {
  const sim = new Simulation({ seed: 1 });
  const account = newAccount();
  const host = createModHost(account, new InputMap(DEFAULT_BINDINGS));
  host.log = () => {};
  return { sim, account, host };
}
const onCore: Partial<ModManifest> = { dependencies: { core: '*' } };
const enemies = (api: ModApi) => api.registries.define('enemies', z.object({ hp: z.number() }));

afterEach(() => vi.restoreAllMocks());

describe('loadMods', () => {
  it('records each loaded mod on host.mods (id, version, name, builtIn); failed mods are not listed', () => {
    const { sim, host, account } = setup();
    loadMods(
      sim,
      host,
      [
        mod('base', undefined, { name: 'Base', version: '2.0.0' }, true),
        mod('bad', () => {
          throw new Error('boom');
        }),
        mod('extra', undefined, { name: 'Extra' }),
      ],
      account,
    );
    expect(host.mods).toEqual([
      { id: 'base', version: '2.0.0', name: 'Base', builtIn: true },
      { id: 'extra', version: '1.0.0', name: 'Extra', builtIn: false },
    ]);
    unloadMod(sim, host, 'extra');
    expect(host.mods.map((m) => m.id)).toEqual(['base']);
  });

  it('loads in resolved order and defines the stats and effects registries', () => {
    const { sim, host, account } = setup();
    const calls: string[] = [];
    const r = loadMods(
      sim,
      host,
      [
        mod('zed', () => calls.push('zed'), { dependencies: { core: '*' } }),
        mod('core', (api) => (enemies(api), calls.push('core')), {}, true),
      ],
      account,
    );
    expect(r).toEqual({ loaded: ['core', 'zed'], failed: [], dataErrors: [] });
    expect(calls).toEqual(['core', 'zed']);
    expect(sim.registries.has('stats')).toBe(true);
    expect(sim.registries.has('effects')).toBe(true);
  });

  it('a mod calling registries.add("enemies","goblin") creates modid:goblin', () => {
    const { sim, host, account } = setup();
    loadMods(sim, host, [mod('core', enemies, {}, true), mod('modid', (api) => api.registries.add('enemies', 'goblin', { hp: 2 }))], account);
    expect(sim.registries.get('enemies').get('modid:goblin' as Id)).toEqual({ hp: 2 });
  });

  it('entry that throws is listed in failed; its systems, listeners, entries, screens and menu entries are gone; later mods load', () => {
    const { sim, host, account } = setup();
    const ticked: string[] = [];
    const heard: string[] = [];
    const r = loadMods(
      sim,
      host,
      [
        mod('core', (api) => {
          enemies(api);
          api.registries.add('enemies', 'goblin', { hp: 1 });
          api.systems.add('tick', 0, () => ticked.push('core'));
        }, {}, true),
        mod('bad', (api) => {
          api.registries.add('enemies', 'ghoul', { hp: 5 });
          api.registries.tag('enemies', '#core:hostile' as never, ['bad:ghoul' as Id]);
          api.effects.register('curse', () => {});
          api.systems.add('tick', 0, () => ticked.push('bad'));
          api.events.on('ping', () => heard.push('bad'));
          api.ui.screen('menu', { update() {}, draw() {} });
          api.ui.menuEntry({ label: 'Bad', screen: 'bad:menu' as Id, order: 1 });
          api.config.define(z.object({ x: z.number().default(1) }));
          throw new Error('boom');
        }, onCore),
        mod('later', (api) => {
          api.registries.add('enemies', 'imp', { hp: 2 });
          api.events.on('ping', () => heard.push('later'));
        }, onCore),
      ],
      account,
    );
    expect(r.loaded).toEqual(['core', 'later']);
    expect(r.failed).toEqual([{ id: 'bad', reason: expect.stringContaining('boom') }]);
    const reg = sim.registries.get('enemies');
    expect(reg.ids()).toEqual(['core:goblin', 'later:imp']);
    expect(reg.resolve('#core:hostile' as never)).toEqual([]);
    expect(sim.registries.get('effects').ids()).toEqual([]);
    expect(host.screens.has('bad:menu' as Id)).toBe(false);
    expect(host.menuEntries).toEqual([]);
    expect(host.configSchemas.has('bad')).toBe(false);
    sim.tick();
    expect(ticked).toEqual(['core']);
    sim.events.emit('ping');
    expect(heard).toEqual(['later']);
  });

  it('dependants of a mod whose entry threw are skipped with a reason', () => {
    const { sim, host, account } = setup();
    const r = loadMods(
      sim,
      host,
      [mod('a', () => { throw new Error('x'); }), mod('b', () => {}, { dependencies: { a: '*' } }), mod('c', () => {})],
      account,
    );
    expect(r.loaded).toEqual(['c']);
    expect(r.failed.map((f) => f.id)).toEqual(['a', 'b']);
    expect(r.failed[1]!.reason).toMatch(/\ba\b/);
  });

  it('resolve rejections are reported; account mod order and disabled list are honoured; built-ins cannot be disabled', () => {
    const { sim, host, account } = setup();
    account.mods.order = ['y', 'x'];
    account.mods.disabled = ['core', 'off'];
    const calls: string[] = [];
    const r = loadMods(
      sim,
      host,
      [
        mod('core', () => calls.push('core'), {}, true),
        mod('x', () => calls.push('x'), onCore),
        mod('y', () => calls.push('y'), onCore),
        mod('off', () => calls.push('off')),
        mod('future', () => calls.push('future'), { sdk: '^9.0.0' }),
      ],
      account,
    );
    expect(calls).toEqual(['core', 'y', 'x']);
    expect(r.loaded).toEqual(['core', 'y', 'x']);
    expect(r.failed).toEqual([{ id: 'future', reason: expect.stringContaining('^9.0.0') }]);
  });

  it('a data-only mod (no entry) loads', () => {
    const { sim, host, account } = setup();
    const r = loadMods(sim, host, [{ manifest: manifest('pack'), data: { 'data/enemies.json': [] }, builtIn: false }], account);
    expect(r).toEqual({ loaded: ['pack'], failed: [], dataErrors: [] });
  });

  it('a non-Error throw still produces a readable reason', () => {
    const { sim, host, account } = setup();
    const r = loadMods(sim, host, [mod('a', () => { throw 'nope'; })], account);
    expect(r.failed).toEqual([{ id: 'a', reason: expect.stringContaining('nope') }]);
  });

  it('unloadMod removes a loaded mod\'s contributions', () => {
    const { sim, host, account } = setup();
    const ticked: string[] = [];
    loadMods(sim, host, [mod('a', (api) => api.systems.add('t', 0, () => ticked.push('a')))], account);
    unloadMod(sim, host, 'a');
    sim.tick();
    expect(ticked).toEqual([]);
  });

  it('an installed mod reusing a built-in id is refused (even listed first); the built-in loads and its dependants too', () => {
    const { sim, host, account } = setup();
    const calls: string[] = [];
    const r = loadMods(
      sim,
      host,
      [
        { ...mod('core', () => calls.push('fake-core')), manifest: manifest('core', { version: '9.9.9' }) },
        mod('dep', () => calls.push('dep'), onCore),
        mod('core', (api) => (enemies(api), calls.push('core')), {}, true),
        mod('plain', () => calls.push('plain')),
      ],
      account,
    );
    expect(calls).toEqual(['core', 'dep', 'plain']);
    expect(r.loaded).toEqual(['core', 'dep', 'plain']);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0]).toMatchObject({ id: 'core', kind: 'reserved-id', reason: expect.stringMatching(/reserved.*built-in/) });
  });

  it('two installed mods with one id: the first in the array wins, the second is reported as duplicate, dependants still load', () => {
    const { sim, host, account } = setup();
    const calls: string[] = [];
    const r = loadMods(
      sim,
      host,
      [
        mod('x', () => calls.push('x1')),
        mod('x', () => calls.push('x2')),
        mod('y', () => calls.push('y'), { dependencies: { x: '*' } }),
      ],
      account,
    );
    expect(calls).toEqual(['x1', 'y']);
    expect(r.loaded).toEqual(['x', 'y']);
    expect(r.failed).toEqual([{ id: 'x', kind: 'duplicate', reason: expect.stringMatching(/duplicate/) }]);
  });

  it('unloadMod finishes every step on frozen registries and reports what it could not remove; loadMods does not throw', () => {
    const { sim, host, account } = setup();
    const ticked: string[] = [];
    const r = loadMods(
      sim,
      host,
      [
        mod('core', (api) => {
          enemies(api);
          api.registries.add('enemies', 'goblin', { hp: 1 });
        }, {}, true),
        mod('bad', (api) => {
          api.systems.add('tick', 0, () => ticked.push('bad'));
          api.events.on('ping', () => ticked.push('ping'));
          api.ui.screen('menu', { update() {}, draw() {} });
          api.ui.menuEntry({ label: 'Bad', screen: 'bad:menu' as Id, order: 1 });
          api.config.define(z.object({ x: z.number().default(1) }));
          sim.registries.get('enemies').freeze();
          throw new Error('boom');
        }, onCore),
      ],
      account,
    );
    expect(r.loaded).toEqual(['core']);
    expect(r.failed).toEqual([{ id: 'bad', reason: expect.stringContaining('boom') }]);
    expect(host.screens.has('bad:menu' as Id)).toBe(false);
    expect(host.menuEntries).toEqual([]);
    expect(host.configSchemas.has('bad')).toBe(false);
    sim.tick();
    sim.events.emit('ping');
    expect(ticked).toEqual([]);
    expect(unloadMod(sim, host, 'bad').length).toBeGreaterThan(0);
  });

  it('applies mod data after the entry runs (it may define the kinds), collects data errors and does not fail the mod', () => {
    const { sim, host, account } = setup();
    const data = mod('data', undefined, onCore);
    data.data = {
      'data/enemies/imp.json': [{ id: 'imp', hp: 2 }, { id: 'bad', hp: 'x' }],
      'data/ghosts/g.json': { id: 'g' },
    };
    const r = loadMods(sim, host, [mod('core', enemies, {}, true), data], account);
    expect(r.loaded).toEqual(['core', 'data']);
    expect(r.failed).toEqual([]);
    expect(sim.registries.get('enemies').get('data:imp' as Id)).toEqual({ hp: 2 });
    expect(r.dataErrors.map((e) => [e.mod, e.file])).toEqual([['data', 'data/enemies/imp.json'], ['data', 'data/ghosts/g.json']]);
  });

  it('a mod that patches core data shows up in sourcesOf', () => {
    const { sim, host, account } = setup();
    const core = mod('core', enemies, {}, true);
    core.data = { 'data/enemies/goblin.json': { id: 'goblin', hp: 3 } };
    const patcher = mod('buff', undefined, onCore);
    patcher.data = { 'data/enemies/p.json': { patch: 'core:goblin', set: { hp: 9 } } };
    const r = loadMods(sim, host, [patcher, core], account);
    expect(r.dataErrors).toEqual([]);
    expect(sim.registries.get('enemies').get('core:goblin' as Id)).toEqual({ hp: 9 });
    expect(sim.registries.get('enemies').sourcesOf('core:goblin' as Id)).toEqual(['core', 'buff']);
  });
});
