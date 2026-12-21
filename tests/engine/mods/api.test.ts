import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IdSchema,
  RefSchema,
  SDK_VERSION,
  TagSchema,
  box,
  createRng,
  TICK_HZ,
  createModApi,
  createModHost,
  applySavedBindings,
  DisplaySettingsDef,
  DisplaySettingsSchema,
  InputSettingsDef,
  z,
  type Id,
  type ModHost,
  type Tag,
  type Versioned,
  type World,
} from '../../../src/sdk/index';
import * as sdkModule from '../../../src/sdk/index';
import { z as hostZod } from 'zod';
import { Simulation } from '../../../src/engine/sim';
import { DEFAULT_BINDINGS, InputMap } from '../../../src/engine/input';
import { createSlot, newAccount } from '../../../src/engine/save/schema';
import { TICK_HZ as ENGINE_TICK_HZ } from '../../../src/engine/loop';
import { Rng } from '../../../src/engine/rng';
import { GridBuffer } from '../../../src/engine/grid';
import { ScreenStack } from '../../../src/ui/screens';

function setup() {
  const sim = new Simulation({ seed: 1 });
  const account = newAccount();
  const logs: [string, string, unknown[]][] = [];
  const host: ModHost = createModHost(account, new InputMap(DEFAULT_BINDINGS));
  host.log = (id, level, args) => logs.push([id, level, args]);
  return { sim, account, host, logs, api: (id: string) => createModApi(sim, host, id) };
}

afterEach(() => vi.restoreAllMocks());

describe('createModApi', () => {
  it('exposes modId and sdkVersion', () => {
    const { api } = setup();
    const a = api('core');
    expect(a.modId).toBe('core');
    expect(a.sdkVersion).toBe(SDK_VERSION);
  });

  it('registries.add qualifies unqualified names with the mod id and owns them', () => {
    const { sim, api } = setup();
    const a = api('modid');
    a.registries.define('enemies', z.object({ hp: z.number() }));
    a.registries.add('enemies', 'goblin', { hp: 3 });
    expect(a.registries.get('enemies', 'modid:goblin' as Id)).toEqual({ hp: 3 });
    expect(sim.registries.get('enemies').sourcesOf('modid:goblin' as Id)).toEqual(['modid']);
    a.registries.add('enemies', 'modid:orc', { hp: 4 });
    expect(a.registries.get('enemies', 'modid:orc' as Id)).toEqual({ hp: 4 });
  });

  it('refuses names in another namespace and redefinition of an existing kind', () => {
    const { api } = setup();
    const core = api('core');
    core.registries.define('enemies', z.object({ hp: z.number() }));
    const other = api('other');
    expect(() => other.registries.add('enemies', 'core:goblin', { hp: 1 })).toThrow(/namespace/);
    expect(() => other.registries.define('enemies', z.object({}))).toThrow(/enemies/);
    expect(() => other.registries.define('core:things', z.object({}))).toThrow(/namespace/);
    expect(() => other.systems.add('core:sneaky', 0, () => {})).toThrow(/namespace/);
    expect(() => other.ui.screen('core:menu', { update() {}, draw() {} })).toThrow(/namespace/);
    expect(() => other.effects.register('core:burn', () => {})).toThrow(/namespace/);
  });

  it('get/resolve on unknown kinds are empty; tag and resolve work across mods', () => {
    const { api } = setup();
    const core = api('core');
    core.registries.define('enemies', z.object({ hp: z.number() }));
    core.registries.add('enemies', 'goblin', { hp: 1 });
    const other = api('other');
    other.registries.add('enemies', 'imp', { hp: 2 });
    other.registries.tag('enemies', '#core:hostile' as Tag, ['core:goblin' as Id, 'other:imp' as Id]);
    expect(core.registries.resolve('enemies', '#core:hostile' as Tag)).toEqual(['core:goblin', 'other:imp']);
    expect(core.registries.resolve('nope', '#core:hostile' as Tag)).toEqual([]);
    expect(core.registries.get('nope', 'core:goblin' as Id)).toBeUndefined();
  });

  it('systems run with one shared World, owned by the mod, under modid:name', () => {
    const { sim, api } = setup();
    const seen: World[] = [];
    const ticks: number[] = [];
    api('a').systems.add('first', 10, (w) => {
      seen.push(w);
      ticks.push(w.tickCount);
    });
    api('b').systems.add('second', 5, (w) => seen.push(w));
    sim.tick();
    sim.tick();
    expect(seen.length).toBe(4);
    expect(new Set(seen).size).toBe(1);
    expect(ticks).toEqual([0, 1]);
    const w = seen[0]!;
    // The shared store, without its host-only parts (listening for destroys is owned: api.entities.onDestroy).
    const e = w.entities.create();
    expect(sim.entities.alive(e)).toBe(true);
    expect(Object.keys(w.entities).sort()).toEqual(['alive', 'component', 'create', 'defineComponent', 'defineQuery', 'destroy', 'hasComponent', 'query']);
    expect(w.grid).toBe(sim.grid);
    expect(w.rng).toBe(sim.rng);
    sim.removeOwner('a');
    sim.tick();
    expect(seen.length).toBe(5);
  });

  it('duplicate system names within a mod throw', () => {
    const { api } = setup();
    const a = api('a');
    a.systems.add('s', 0, () => {});
    expect(() => a.systems.add('s', 1, () => {})).toThrow(/a:s/);
  });

  it('World.stats is one StatBlock per entity against the stats registry, dropped on destroy', () => {
    const { sim, api } = setup();
    const a = api('core');
    a.registries.add('stats', 'hp', { base: 10 });
    let world!: World;
    a.systems.add('grab', 0, (w) => (world = w));
    sim.tick();
    const e = sim.entities.create();
    const s = world.stats(e);
    expect(world.stats(e)).toBe(s);
    expect(s.get('core:hp' as Id)).toBe(10);
    s.add({ stat: 'core:hp' as Id, op: 'flat', value: 5, source: 'x' });
    expect(world.stats(e).get('core:hp' as Id)).toBe(15);
    sim.entities.destroy(e);
    expect(() => world.stats(e)).toThrow(/alive/);
    const e2 = sim.entities.create();
    expect(world.stats(e2)).not.toBe(s);
  });

  it('World.registries is a read-only view; World.events only emits', () => {
    const { sim, api } = setup();
    const a = api('core');
    a.registries.define('things', z.object({ n: z.number() }));
    a.registries.add('things', 'one', { n: 1 });
    a.registries.tag('things', '#core:t' as Tag, ['core:one' as Id]);
    const got: unknown[] = [];
    a.events.on('ping', (p) => got.push(p));
    let world!: World;
    a.systems.add('grab', 0, (w) => (world = w));
    sim.tick();
    expect(world.registries.get('things', 'core:one' as Id)).toEqual({ n: 1 });
    expect(world.registries.resolve('things', '#core:t' as Tag)).toEqual(['core:one']);
    expect(world.registries.get('nope', 'core:one' as Id)).toBeUndefined();
    expect(world.registries.ids('things')).toEqual(['core:one']);
    expect(world.registries.ids('nope')).toEqual([]);
    expect(Object.keys(world.registries).sort()).toEqual(['get', 'ids', 'resolve', 'sourceOf']);
    expect(world.registries.sourceOf('things', 'core:one' as Id)).toBe('core');
    expect(world.registries.sourceOf('nope', 'core:one' as Id)).toBeUndefined();
    world.events.emit('ping', 7);
    expect(got).toEqual([7]);
    expect(Object.keys(world.events)).toEqual(['emit']);
  });

  it('effects register modid:name into the effects registry', () => {
    const { sim, api } = setup();
    const h = vi.fn();
    api('core').effects.register('burn', h);
    const eff = sim.registries.get<typeof h>('effects');
    expect(eff.get('core:burn' as Id)).toBe(h);
    expect(eff.sourcesOf('core:burn' as Id)).toEqual(['core']);
  });

  it('events.on is owned by the mod', () => {
    const { sim, api } = setup();
    const got: unknown[] = [];
    api('a').events.on('x', (p) => got.push(p));
    api('b').events.emit('x', 1);
    sim.removeOwner('a');
    api('b').events.emit('x', 2);
    expect(got).toEqual([1]);
  });

  it('ui.screen registers modid:name keeping the object; menuEntry keeps order then insertion', () => {
    const { host, api } = setup();
    class Title {
      count = 0;
      update() { this.count++; }
      draw() {}
    }
    const t = new Title();
    api('core').ui.screen('title', t);
    const s = host.screens.get('core:title' as Id)!;
    expect(s).toBe(t);
    expect(s.id).toBe('core:title');
    expect(host.screens.sourcesOf('core:title' as Id)).toEqual(['core']);
    const a = api('core');
    a.ui.menuEntry({ label: 'Quit', screen: 'core:quit' as Id, order: 100 });
    a.ui.menuEntry({ label: 'Play', screen: 'core:play' as Id, order: 0 });
    api('x').ui.menuEntry({ label: 'Mod A', screen: 'x:a' as Id, order: 50 });
    api('y').ui.menuEntry({ label: 'Mod B', screen: 'y:b' as Id, order: 50 });
    expect(host.menuEntries.map((e) => `${e.label}/${e.owner}`)).toEqual(['Play/core', 'Mod A/x', 'Mod B/y', 'Quit/core']);
  });

  it('ui.push/pop/replace/top act on host.stack; without a stack they do nothing and warn once', () => {
    const { host, logs, api } = setup();
    const a = api('m');
    const entered: string[] = [];
    const screen = (name: string) => ({ enter: () => entered.push(name), update() {}, draw() {} });
    a.ui.screen('base', screen('base'));
    a.ui.screen('over', screen('over'));
    a.ui.screen('other', screen('other'));
    expect(a.ui.push('m:base' as Id)).toBe(false);
    expect(a.ui.top()).toBeUndefined();
    a.ui.pop();
    expect(a.ui.replace('m:over' as Id)).toBe(false);
    expect(entered).toEqual([]);
    expect(logs.filter(([id, level]) => id === 'm' && level === 'warn')).toHaveLength(1);
    host.stack = new ScreenStack(host.screens, { input: host.input, services: {} });
    expect(a.ui.push('m:base' as Id)).toBe(true);
    expect(a.ui.push('m:over' as Id, { n: 1 })).toBe(true);
    expect(host.stack.top()).toBe('m:over');
    expect(a.ui.top()).toBe('m:over');
    expect(a.ui.replace('m:other' as Id)).toBe(true);
    expect(host.stack.top()).toBe('m:other');
    a.ui.pop();
    expect(host.stack.top()).toBe('m:base');
    expect(entered).toEqual(['base', 'over', 'other']);
  });

  it('ui.touchStrip and ui.touch go to the app\'s touch; without one they do nothing and read as no touch', () => {
    const { host, api } = setup();
    const a = api('m');
    expect(() => a.ui.touchStrip([{ action: 'potion', label: 'Potion' }])).not.toThrow();
    expect(a.ui.touch()).toEqual({ active: false, stripPlaced: false });
    const set: [unknown, unknown][] = [];
    host.touch = { setStrip: (b, owner) => set.push([b, owner]), active: () => true, stripPlaced: () => false };
    a.ui.screen('base', { update() {}, draw() {} });
    host.stack = new ScreenStack(host.screens, { input: host.input, services: {} });
    host.stack.push('m:base' as Id);
    a.ui.touchStrip([{ action: 'potion', label: 'Potion' }]);
    a.ui.touchStrip(null);
    expect(set).toEqual([[[{ action: 'potion', label: 'Potion' }], 'm:base'], [null, 'm:base']]);
    expect(a.ui.touch()).toEqual({ active: true, stripPlaced: false });
  });

  it('exports the box widget for mod screens', () => {
    const g = new GridBuffer(10, 5);
    box(g, 0, 0, 4, 3);
    expect(g.glyph[0]).toBe('┌'.codePointAt(0));
  });

  it('api.z is the zod the host uses, so schemas a script builds with it pass the host\'s instanceof checks', () => {
    const { api } = setup();
    const a = api('m');
    expect(a.z).toBe(z);
    expect(a.z).toBe(hostZod);
    expect(a.z.object({ n: a.z.number().default(1) })).toBeInstanceOf(hostZod.ZodObject);
  });

  it('api.sdk carries every runtime export of the SDK module, as the module has it', () => {
    const { api } = setup();
    const sdk = api('m').sdk as unknown as Record<string, unknown>;
    const exported = Object.keys(sdkModule).sort();
    expect(exported.length).toBeGreaterThan(0);
    expect(Object.keys(sdk).sort()).toEqual(exported);
    for (const name of exported) expect(sdk[name], name).toBe((sdkModule as Record<string, unknown>)[name]);
    expect(Object.isFrozen(sdk)).toBe(true);
    // The same object for every mod.
    expect(api('n').sdk).toBe(api('m').sdk);
  });

  it('config.define applies defaults, reads stored values, stores the schema, returns a stable getter', () => {
    const { account, host, api } = setup();
    account.settings.core = { speed: 3 };
    const schema = z.object({ speed: z.number().default(1), lanes: z.number().default(5) });
    const get = api('core').config.define(schema);
    expect(get()).toEqual({ speed: 3, lanes: 5 });
    expect(get()).toBe(get());
    expect(host.configSchemas.get('core')).toBe(schema);
    account.settings.core = { speed: 4 };
    expect(get()).toEqual({ speed: 4, lanes: 5 });
  });

  it('config.define falls back to defaults on invalid stored values with a warning; second define throws', () => {
    const { account, api, logs } = setup();
    account.settings.core = { speed: 'fast' };
    const a = api('core');
    const get = a.config.define(z.object({ speed: z.number().default(1) }));
    expect(get()).toEqual({ speed: 1 });
    expect(logs.filter(([id, level]) => id === 'core' && level === 'warn').length).toBe(1);
    expect(account.settings.core).toEqual({ speed: 'fast' });
    expect(() => a.config.define(z.object({}))).toThrow(/config/);
  });

  it('save.define: absent → initial; set writes encoded section; stored section decodes with migration', () => {
    const { account, api } = setup();
    const def: Versioned<{ best: number }> = {
      version: 2,
      schema: z.object({ best: z.number() }),
      migrate: { 1: (old: { top: number }) => ({ best: old.top }) },
    };
    const s = api('core').save.define(def, () => ({ best: 0 }));
    expect(s.get()).toEqual({ best: 0 });
    expect(account.modData.core).toBeUndefined();
    s.set({ best: 9 });
    expect(account.modData.core).toEqual({ v: 2, data: { best: 9 } });
    expect(s.get()).toEqual({ best: 9 });

    account.modData.other = { v: 1, data: { top: 4 } };
    expect(api('other').save.define(def, () => ({ best: 0 })).get()).toEqual({ best: 4 });
  });

  it('save.define: undecodable section is kept untouched until the first set; second define throws', () => {
    const { account, api, logs } = setup();
    const def: Versioned<{ best: number }> = { version: 1, schema: z.object({ best: z.number() }), migrate: {} };
    const raw = { v: 5, data: { from: 'future' } };
    account.modData.core = raw;
    const a = api('core');
    const s = a.save.define(def, () => ({ best: 0 }));
    expect(s.get()).toEqual({ best: 0 });
    expect(account.modData.core).toBe(raw);
    expect(logs.some(([id, level]) => id === 'core' && level === 'warn')).toBe(true);
    s.set({ best: 1 });
    expect(account.modData.core).toEqual({ v: 1, data: { best: 1 } });
    expect(() => a.save.define(def, () => ({ best: 0 }))).toThrow(/save/);
  });

  it('save.define: set checks the value with the section\'s schema and that it can be stored; a refused value changes nothing', () => {
    const { account, api } = setup();
    type Section = { best: number; extra?: unknown };
    const def: Versioned<Section> = { version: 1, schema: z.object({ best: z.number(), extra: z.unknown().optional() }), migrate: {} };
    const s = api('core').save.define<Section>(def, () => ({ best: 0 }));
    s.set({ best: 3 });
    expect(() => s.set({ best: 'many' } as unknown as { best: number })).toThrow(/save\.set/);
    expect(() => s.set({ best: 4, extra: () => 1 })).toThrow(/save\.set/);
    expect(account.modData.core).toEqual({ v: 1, data: { best: 3 } });
    expect(s.get()).toEqual({ best: 3 });
    // What is stored is a copy: changing the object passed afterwards changes nothing stored.
    const v = { best: 5 };
    s.set(v);
    v.best = 6;
    expect(account.modData.core).toEqual({ v: 1, data: { best: 5 } });
    expect(() => structuredClone(account)).not.toThrow();
  });

  it("account.stash() hands out the stash's two live arrays and nothing else of the account", () => {
    const { account, api } = setup();
    const st = api('m').account.stash();
    expect(Object.keys(st).sort()).toEqual(['parkedStash', 'stash']);
    expect(st.stash).toBe(account.stash);
    expect(st.parkedStash).toBe(account.parkedStash);
    expect((st as unknown as Record<string, unknown>).slots).toBeUndefined();
    expect((st as unknown as Record<string, unknown>).settings).toBeUndefined();
  });

  it('rng(label) is deterministic per mod and label', () => {
    const { api } = setup();
    const x = api('a').rng('spawn').next();
    expect(api('a').rng('spawn').next()).toBe(x);
    expect(api('b').rng('spawn').next()).not.toBe(x);
  });

  it('log goes to host.log, or console by default', () => {
    const { host, api, logs } = setup();
    api('a').log.info('hello', 1);
    expect(logs).toEqual([['a', 'info', ['hello', 1]]]);
    delete host.log;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api('a').log.warn('careful');
    expect(warn).toHaveBeenCalledWith('[a]', 'careful');
  });

  it.each(['__proto__', 'constructor', 'prototype'])('refuses the object-key name %s as a mod id', (bad) => {
    const { sim, host } = setup();
    expect(() => createModApi(sim, host, bad)).toThrow(/reserved/);
  });

  it('the app settings definitions every mod shares through the SDK are frozen, migrate maps included', () => {
    for (const def of [DisplaySettingsDef, InputSettingsDef]) {
      expect(Object.isFrozen(def)).toBe(true);
      expect(Object.isFrozen(def.migrate)).toBe(true);
    }
  });

  it('api exposes exactly the documented surface', () => {
    const { api } = setup();
    expect(Object.keys(api('a')).sort()).toEqual(
      ['account', 'config', 'effects', 'entities', 'events', 'files', 'lang', 'log', 'modId', 'mods', 'registries', 'rng', 'save', 'sdk', 'sdkVersion', 'settings', 'sprites', 'systems', 't', 'time', 'ui', 'world', 'z'].sort(),
    );
  });

  it('time: the speed starts at 0 (stopped), is shared by every mod through the host, and only takes whole numbers up to SPEED_LIMITS.max', () => {
    const { host, api } = setup();
    const a = api('a');
    const b = api('b');
    expect(host.speed).toBe(0);
    expect(a.time.speed()).toBe(0);
    a.time.setSpeed(2);
    expect(host.speed).toBe(2);
    expect(b.time.speed()).toBe(2);
    b.time.setSpeed(sdkModule.SPEED_LIMITS.max);
    expect(a.time.speed()).toBe(sdkModule.SPEED_LIMITS.max);
    for (const bad of [-1, 1.5, NaN, Infinity, sdkModule.SPEED_LIMITS.max + 1]) expect(() => a.time.setSpeed(bad), String(bad)).toThrow(/speed/);
    expect(host.speed).toBe(sdkModule.SPEED_LIMITS.max);
    a.time.setSpeed(0);
    expect(b.time.speed()).toBe(0);
  });

  it('account.activeSlot returns the live active slot object or null; requestSave emits host:save_requested', () => {
    const { sim, account, api } = setup();
    const a = api('m');
    expect(a.account.activeSlot()).toBeNull();
    createSlot(account, 3, 'Ash', 'core:warden' as Id);
    const slot = a.account.activeSlot()!;
    expect(slot).toBe(account.slots[3]);
    slot.counters.kills = 7;
    expect(account.slots[3]!.counters).toEqual({ kills: 7 });
    account.activeSlot = null;
    expect(a.account.activeSlot()).toBeNull();
    const seen: unknown[] = [];
    sim.events.on('host:save_requested', (p) => seen.push(p), 'host');
    a.account.requestSave();
    expect(seen).toEqual([{ by: 'm' }]);
  });

  it('entities.onDestroy listeners are owned by the mod: removeOwner drops them', () => {
    const { sim, api } = setup();
    const heard: string[] = [];
    api('m').entities.onDestroy(() => heard.push('m'));
    const off = api('n').entities.onDestroy(() => heard.push('n'));
    sim.entities.destroy(sim.entities.create());
    sim.removeOwner('m');
    sim.entities.destroy(sim.entities.create());
    off();
    sim.entities.destroy(sim.entities.create());
    expect(heard).toEqual(['m', 'n', 'n']);
  });

  it('api.world is the shared World, usable at load time', () => {
    const { sim, api } = setup();
    const a = api('m');
    const b = api('n');
    expect(a.world).toBe(b.world);
    const hp = a.world.entities.defineComponent('m:hp', () => ({ n: 0 }), (c) => void (c.n = 0));
    expect(hp).toBeDefined();
    expect(sim.entities.hasComponent('m:hp')).toBe(true);
    expect(a.world.entities.component('m:hp')).toBe(hp);
    expect(a.world.entities.hasComponent('m:hp')).toBe(true);
  });

  it('api.effects.apply runs data-declared effects with the shared world, target and stacks (default 1)', () => {
    const { api } = setup();
    const a = api('m');
    const calls: unknown[][] = [];
    a.effects.register('hit', (w, t, p, s) => calls.push([w === a.world, t, p, s]));
    a.effects.apply(4, [{ effect: 'm:hit' as Id, params: { n: 2 } }]);
    a.effects.apply(5, [{ effect: 'm:hit' as Id }], 3);
    expect(calls).toEqual([[true, 4, { n: 2 }, 1], [true, 5, undefined, 3]]);
  });
});

describe('account slots', () => {
  it('slots/createSlot/deleteSlot/setActiveSlot/activeSlotIndex act on the live account and do not save', () => {
    const { sim, account, api } = setup();
    const a = api('m');
    const saves: unknown[] = [];
    sim.events.on('host:save_requested', (p) => saves.push(p), 'host');
    expect(a.account.slots()).toBe(account.slots);
    expect(a.account.activeSlotIndex()).toBeNull();
    const before = Date.now();
    a.account.createSlot(2, ' Ada ', 'core:warden' as Id);
    expect(account.slots[2]).toMatchObject({ name: 'Ada', classId: 'core:warden', hero: null, parked: [], counters: {} });
    expect(account.slots[2]!.createdAt).toBeGreaterThanOrEqual(before);
    expect(account.slots[2]!.createdAt).toBeLessThanOrEqual(Date.now());
    expect(a.account.activeSlotIndex()).toBe(2);
    a.account.createSlot(4, 'Bo', 'core:warden' as Id);
    a.account.setActiveSlot(2);
    expect(a.account.activeSlot()).toBe(account.slots[2]);
    a.account.setActiveSlot(null);
    expect(a.account.activeSlotIndex()).toBeNull();
    a.account.setActiveSlot(4);
    a.account.deleteSlot(4);
    expect(account.slots[4]).toBeNull();
    expect(account.activeSlot).toBeNull();
    expect(saves).toEqual([]);
  });

  it('createSlot refuses occupied slots and bad names; setActiveSlot refuses an empty or out-of-range slot', () => {
    const { api } = setup();
    const a = api('m');
    a.account.createSlot(0, 'Ada', 'core:warden' as Id);
    expect(() => a.account.createSlot(0, 'Bo', 'core:warden' as Id)).toThrow(/occupied/);
    expect(() => a.account.createSlot(1, '   ', 'core:warden' as Id)).toThrow(/empty/);
    expect(() => a.account.createSlot(6, 'Cy', 'core:warden' as Id)).toThrow(/range/);
    expect(() => a.account.setActiveSlot(1)).toThrow(/empty/);
    expect(() => a.account.setActiveSlot(9)).toThrow(/range/);
  });
});

describe('menu entries', () => {
  it('ui.menuEntries() lists every mod\'s entries sorted, with their enabled predicate', () => {
    const { api } = setup();
    let on = false;
    api('core').ui.menuEntry({ label: 'Play', screen: 'core:play' as Id, order: 10, enabled: () => on });
    api('x').ui.menuEntry({ label: 'Mod', screen: 'x:a' as Id, order: 5 });
    const list = api('y').ui.menuEntries();
    expect(list.map((e) => `${e.label}/${e.owner}`)).toEqual(['Mod/x', 'Play/core']);
    expect(list[0]!.enabled).toBeUndefined();
    expect(list[1]!.enabled!()).toBe(false);
    on = true;
    expect(list[1]!.enabled!()).toBe(true);
  });

  it('ui.notice emits host:notice with the mod id and text', () => {
    const { sim, api } = setup();
    const seen: unknown[] = [];
    sim.events.on('host:notice', (p) => seen.push(p), 'host');
    api('m').ui.notice('hello');
    expect(seen).toEqual([{ by: 'm', text: 'hello' }]);
  });
});

describe('mods.loaded', () => {
  it('lists the mods recorded on the host (id, version, name, builtIn)', () => {
    const { host, api } = setup();
    host.mods.push({ id: 'core', version: '1.0.0', name: 'Core', builtIn: true });
    const list = api('m').mods.loaded();
    expect(list).toEqual([{ id: 'core', version: '1.0.0', name: 'Core', builtIn: true }]);
  });
});

describe('settings', () => {
  const Schema = z.object({ speed: z.number().min(0).max(10).default(2), fast: z.boolean().default(false) });

  it('schemas() lists each mod\'s config schema; get() reads current values with defaults', () => {
    const { account, api } = setup();
    api('m').config.define(Schema);
    const s = api('other').settings;
    expect([...s.schemas().keys()]).toEqual(['m']);
    expect(s.schemas().get('m')).toBe(Schema);
    expect(s.get('m')).toEqual({ speed: 2, fast: false });
    account.settings.m = { speed: 7 };
    expect(s.get('m')).toEqual({ speed: 7, fast: false });
    expect(() => s.get('nope')).toThrow(/no settings/);
  });

  it('set() validates, replaces account.settings[modId] with a new object, and the config getter sees it', () => {
    const { account, api } = setup();
    const get = api('m').config.define(Schema);
    expect(get().speed).toBe(2);
    const s = api('other').settings;
    const before = account.settings.m;
    s.set('m', { speed: 5, fast: true });
    expect(account.settings.m).not.toBe(before);
    expect(account.settings.m).toEqual({ speed: 5, fast: true });
    expect(get()).toEqual({ speed: 5, fast: true });
    expect(() => s.set('m', { speed: 50 })).toThrow(/speed/);
    expect(account.settings.m).toEqual({ speed: 5, fast: true });
  });

  it('$display has the SDK\'s display schema (renderer backend, reduced motion, language)', () => {
    const { account, api } = setup();
    const s = api('m').settings;
    expect(s.get('$display')).toEqual({ backend: 'auto', reducedMotion: false, language: 'en' });
    s.set('$display', { backend: 'webgl2', reducedMotion: true });
    expect(account.settings.$display).toEqual({ v: 2, data: { backend: 'webgl2', reducedMotion: true, language: 'en' } });
    expect(DisplaySettingsSchema.parse((account.settings.$display as { data: unknown }).data)).toEqual({ backend: 'webgl2', reducedMotion: true, language: 'en' });
    expect(s.get('$display')).toEqual({ backend: 'webgl2', reducedMotion: true, language: 'en' });
    expect(() => s.set('$display', { backend: 'metal' })).toThrow();
  });

  it('setting $display.language switches the language at once', () => {
    const { host, api } = setup();
    const a = api('m');
    host.i18n.add('en', 'm', { hi: 'Hello' });
    host.i18n.add('ru', 'm', { hi: 'Привет' });
    a.settings.set('$display', { language: 'ru' });
    expect(a.lang.locale()).toBe('ru');
    expect(a.t('hi')).toBe('Привет');
    expect(() => a.settings.set('$display', { language: '' })).toThrow();
    expect(a.lang.locale()).toBe('ru');
  });

  it("lang.protect protects the mod's own keys from other mods' tables; a prefix with ':' is refused", () => {
    const { host, api } = setup();
    const a = api('m');
    host.i18n.add('en', 'm', { 'warn.x': 'Real' });
    a.lang.protect('warn.');
    expect(host.i18n.add('en', 'other', { 'm:warn.x': 'Fake' })).toEqual(['m:warn.x']);
    expect(a.t('warn.x')).toBe('Real');
    expect(() => api('other').lang.protect('m:warn.')).toThrow(/cannot contain ":"/);
    expect(host.i18n.add('en', 'other', { 'm:other.y': 'ok' })).toEqual([]);
  });

  it('bindings/rebind change host.input and persist under account.settings.$input; defaultBindings is a copy', () => {
    const { account, host, api } = setup();
    const s = api('m').settings;
    expect(s.bindings().up).toEqual(['ArrowUp', 'KeyW']);
    s.rebind('up', ['KeyI', 'KeyW']);
    expect(host.input.bindings().up).toEqual(['KeyI', 'KeyW']);
    expect(account.settings.$input).toMatchObject({ v: 1, data: { up: ['KeyI', 'KeyW'] } });
    host.input.keyDown('KeyI');
    expect(host.input.pressed('up')).toBe(true);
    expect(s.defaultBindings().up).toEqual(['ArrowUp', 'KeyW']);
    s.defaultBindings().up!.push('KeyZ');
    expect(s.defaultBindings().up).toEqual(['ArrowUp', 'KeyW']);
    expect(() => s.rebind('nope', ['KeyQ'])).toThrow(/unknown action/);
  });

  it('rebind refuses an empty key list for any action', () => {
    const { account, host, api } = setup();
    const s = api('m').settings;
    for (const action of ['confirm', 'back', 'sprite_mirror']) expect(() => s.rebind(action, [])).toThrow();
    expect(host.input.bindings().confirm).toEqual(['Enter', 'Space']);
    expect(account.settings.$input).toBeUndefined();
  });

  it('applySavedBindings applies stored bindings of known actions and ignores unknown ones', () => {
    const { account, host } = setup();
    account.settings.$input = { v: 1, data: { up: ['KeyI'], nope: ['KeyQ'] } };
    applySavedBindings(host);
    expect(host.input.bindings().up).toEqual(['KeyI']);
    expect(host.input.bindings().down).toEqual(['ArrowDown', 'KeyS']);
    expect(host.input.bindings().nope).toBeUndefined();
  });
});

describe('sdk exports for mod schemas', () => {
  it('IdSchema accepts qualified ids and refuses anything else', () => {
    expect(IdSchema.safeParse('core:max_hp').success).toBe(true);
    expect(IdSchema.safeParse('core:a/b').success).toBe(true);
    for (const bad of ['max_hp', 'Core:x', '#core:x', 3, null]) expect(IdSchema.safeParse(bad).success, String(bad)).toBe(false);
  });

  it('TICK_HZ is the simulation tick rate', () => {
    expect(TICK_HZ).toBe(ENGINE_TICK_HZ);
    expect(TICK_HZ).toBe(60);
  });

  it('TagSchema accepts qualified tags only; RefSchema accepts an id or a tag', () => {
    expect(TagSchema.safeParse('#core:fruits').success).toBe(true);
    for (const bad of ['core:fruits', '#fruits', '#Core:x', 3]) expect(TagSchema.safeParse(bad).success, String(bad)).toBe(false);
    expect(RefSchema.safeParse('core:goblin').success).toBe(true);
    expect(RefSchema.safeParse('#core:goblins').success).toBe(true);
    for (const bad of ['goblin', '#goblins', '', null]) expect(RefSchema.safeParse(bad).success, String(bad)).toBe(false);
  });

  it('createRng gives a seeded Rng that matches the engine stream', () => {
    const a = createRng(99);
    const b = new Rng(99);
    for (let i = 0; i < 20; i++) expect(a.next()).toBe(b.next());
    expect(createRng(5).fork('x').next()).toBe(new Rng(5).fork('x').next());
  });
});

describe('translation (api.t, api.lang)', () => {
  it('t qualifies an own key with the mod id; "ns:key" reads mod ns\'s key; vars are filled in', () => {
    const { host, api } = setup();
    host.i18n.add('en', 'core', { 'menu.play': 'Play', greet: 'Hi {name}, {n} left' });
    host.i18n.add('en', 'extra', { title: 'Extra' });
    const core = api('core');
    expect(core.t('menu.play')).toBe('Play');
    expect(core.t('greet', { name: 'Ada', n: 2 })).toBe('Hi Ada, 2 left');
    expect(core.t('extra:title')).toBe('Extra');
    expect(api('extra').t('core:menu.play')).toBe('Play');
  });

  it('a missing key is returned as the mod wrote it; lang.find gives undefined', () => {
    const { api } = setup();
    const a = api('m');
    expect(a.t('nope.key')).toBe('nope.key');
    expect(a.t('other:x')).toBe('other:x');
    expect(a.lang.find('nope.key')).toBeUndefined();
  });

  it('lang: locale, locales, revision, find, lookup', () => {
    const { host, api } = setup();
    const a = api('m');
    const r0 = a.lang.revision();
    host.i18n.add('en', 'm', { 'language.name': 'English', only: 'Only {n}' });
    host.i18n.add('ru', 'm', { 'language.name': 'Русский' });
    expect(a.lang.revision()).not.toBe(r0);
    expect(a.lang.locale()).toBe('en');
    expect(a.lang.locales()).toEqual(['en', 'ru']);
    host.i18n.setLocale('ru');
    expect(a.lang.find('language.name')).toBe('Русский');
    expect(a.lang.find('only', { n: 1 })).toBe('Only 1');
    expect(a.lang.lookup('en', 'language.name')).toBe('English');
    expect(a.lang.lookup('ru', 'only')).toBeUndefined();
  });

  it('createModHost starts in the language stored in $display', () => {
    const account = newAccount();
    account.settings.$display = { v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } };
    expect(createModHost(account, new InputMap(DEFAULT_BINDINGS)).i18n.locale).toBe('ru');
  });
});
