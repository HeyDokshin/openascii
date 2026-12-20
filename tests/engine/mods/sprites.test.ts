import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { strToU8 } from 'fflate';
import { DEFAULT_BINDINGS, InputMap } from '../../../src/engine/input';
import { loadMods, prepareInstalled, unloadMod, type LoadedMod } from '../../../src/engine/mods/loader';
import { openModStore } from '../../../src/engine/mods/store';
import { ModZipError, describePackage, readModZip, type ModZipErrorCode } from '../../../src/engine/mods/zip';
import { Registries } from '../../../src/engine/registry';
import { openKV } from '../../../src/engine/save/idb';
import { newAccount } from '../../../src/engine/save/schema';
import { Simulation } from '../../../src/engine/sim';
import { SPRITE_LIMITS, type SpriteModel } from '../../../src/engine/sprites/model';
import { createModApi, createModHost, ensureSdkRegistries, TICK_HZ, type Id, type ModApi, type ModEntry, type ModManifest } from '../../../src/sdk/index';
import { importForTests, json, manifest as zipManifest, zip } from '../../fixtures/mods/index';

afterEach(() => vi.restoreAllMocks());

/** A valid 3×2 model with two palettes; `glyph` fills its idle frame. */
function spriteText(name: string, glyph = 'o', w = 3, h = 2): string {
  return [
    `sprite ${name}`,
    `size ${w} ${h}`,
    'palette default',
    '  b body #102030',
    '  e eye  #405060',
    'palette pale',
    '  b body #a0b0c0',
    '  e eye  #d0e0f0',
    'action idle fps 4',
    '--- art',
    ...Array.from({ length: h }, () => glyph.repeat(w)),
    '--- colour',
    ...Array.from({ length: h }, (_, r) => (r === 0 ? 'e' : 'b').repeat(w)),
  ].join('\n');
}

/** A sprite file with a mistake on line 3 (an unknown directive) and nothing fatal. */
const SLIGHTLY_BROKEN = ['sprite wonky', 'size 2 1', 'wobble 3', 'palette p', '  a body #ffffff', 'action idle', '--- art', 'ab'].join('\n');
/** No `idle` action: the model cannot be read. */
const BROKEN = ['sprite broken', 'size 2 1', 'palette p', '  a body #ffffff', 'action walk', '--- art', 'ab'].join('\n');
const TOO_BIG = spriteText('huge', 'x', SPRITE_LIMITS.maxW + 1, SPRITE_LIMITS.maxH + 1);

function manifest(id: string, extra: Partial<ModManifest> = {}): ModManifest {
  return { id, name: id, version: '1.0.0', sdk: '^0.1.0', ...extra };
}

function mod(id: string, sprites: Record<string, string>, extra: Partial<LoadedMod> = {}, deps: Record<string, string> = {}): LoadedMod {
  return {
    manifest: manifest(id, Object.keys(deps).length > 0 ? { dependencies: deps } : {}),
    data: {},
    builtIn: false,
    sprites: Object.entries(sprites).map(([path, text]) => ({ path, text })),
    ...extra,
  };
}

function setup() {
  const sim = new Simulation({ seed: 1 });
  const account = newAccount();
  const host = createModHost(account, new InputMap(DEFAULT_BINDINGS));
  const logs: string[] = [];
  host.log = (id, level, args) => void logs.push(`${level} [${id}] ${args.join(' ')}`);
  const api = (): ModApi => createModApi(sim, host, 'tests');
  return { sim, account, host, logs, api };
}

function codeOf(fn: () => unknown): ModZipErrorCode | 'no error' {
  try {
    fn();
  } catch (err) {
    if (err instanceof ModZipError) return err.code;
    throw err;
  }
  return 'no error';
}

const zipWith = (files: Record<string, Uint8Array>): Uint8Array => zip({ 'mod.json': json(zipManifest('m')), ...files });

describe('mod zips: sprites/*.sprite', () => {
  it('reads sprites/<name>.sprite (and sprites/<mod>/<name>.sprite overrides) as text, sorted by path', () => {
    const p = readModZip(zipWith({ 'sprites/b.sprite': strToU8(spriteText('b')), 'sprites/a.sprite': strToU8(spriteText('a')), 'sprites/core/x.sprite': strToU8('t') }));
    expect(p.sprites.map((s) => s.path)).toEqual(['sprites/a.sprite', 'sprites/b.sprite', 'sprites/core/x.sprite']);
    expect(p.sprites[0]!.text).toBe(spriteText('a'));
    expect(p.skipped).toEqual([]);
  });

  it('applies the same path rules as other files: sprites/../x → unsafe_path; a single wrapping folder is stripped', () => {
    expect(codeOf(() => readModZip(zipWith({ 'sprites/../x.sprite': strToU8('x') })))).toBe('unsafe_path');
    expect(codeOf(() => readModZip(zipWith({ 'sprites/../../x.sprite': strToU8('x') })))).toBe('unsafe_path');
    const p = readModZip(zip({ 'pack/mod.json': json(zipManifest('m')), 'pack\\sprites\\a.sprite': strToU8('x') }));
    expect(p.sprites.map((s) => s.path)).toEqual(['sprites/a.sprite']);
  });

  it('a sprite file over the size limit, or in the wrong place, is skipped with a note; one that is not UTF-8 → bad_encoding', () => {
    const big = strToU8(`sprite big\n${'#'.repeat(SPRITE_LIMITS.maxBytes)}`);
    const p = readModZip(zipWith({ 'sprites/big.sprite': big, 'sprites/a/b/c.sprite': strToU8('x'), 'sprites/notes.txt': strToU8('x'), 'sprites/ok.sprite': strToU8('x') }));
    expect(p.sprites.map((s) => s.path)).toEqual(['sprites/ok.sprite']);
    expect(p.skipped).toHaveLength(3);
    expect(p.skipped.find((s) => s.startsWith('sprites/big.sprite'))).toMatch(new RegExp(`${SPRITE_LIMITS.maxBytes / 1024} KB`));
    expect(p.skipped.find((s) => s.startsWith('sprites/a/b/c.sprite'))).toMatch(/sprites\/<name>\.sprite/);
    expect(codeOf(() => readModZip(zipWith({ 'sprites/a.sprite': new Uint8Array([0x61, 0xff, 0xfe]) })))).toBe('bad_encoding');
  });

  it('describePackage counts the sprites, lists their problems with file and line, and a data+sprites zip has no script', () => {
    const regs = new Registries();
    const p = readModZip(zipWith({ 'sprites/a.sprite': strToU8(spriteText('a')), 'sprites/wonky.sprite': strToU8(SLIGHTLY_BROKEN), 'data/palettes/dusk.json': json({ id: 'dusk', roles: {} }) }));
    expect(p.hasScript).toBe(false);
    const summary = describePackage(p, regs);
    expect(summary.hasScript).toBe(false);
    expect(summary.adds.sprites).toBe(2);
    expect(summary.problems.some((s) => s.startsWith('sprites/wonky.sprite:3: '))).toBe(true);
  });
});

describe('loading sprites', () => {
  it('a zip with sprites/a.sprite loads and api.sprites.model("m:a") returns it', async () => {
    const { sim, host, account, api } = setup();
    const kv = await openKV('sprites-zip-1');
    const store = openModStore(kv);
    await store.put(zip({ 'mod.json': json(manifest('m')), 'sprites/a.sprite': strToU8(spriteText('alpha')) }));
    const installed = await prepareInstalled(store, account, importForTests);
    expect(installed.mods[0]!.sprites).toEqual([{ path: 'sprites/a.sprite', text: spriteText('alpha') }]);
    const r = loadMods(sim, host, installed.mods, account);
    expect(r.failed).toEqual([]);
    expect(r.dataErrors).toEqual([]);
    const m = api().sprites.model('m:a' as Id);
    expect(m.name).toBe('alpha');
    expect([m.w, m.h]).toEqual([3, 2]);
    expect(sim.registries.get('sprites').sourcesOf('m:a' as Id)).toEqual(['m']);
  });

  it('a mod entry sees its own sprites already loaded', () => {
    const { sim, host, account } = setup();
    let seen: SpriteModel | undefined;
    const entry: ModEntry = (a) => void (seen = a.sprites.model('m:a' as Id));
    loadMods(sim, host, [mod('m', { 'sprites/a.sprite': spriteText('a') }, { entry })], account);
    expect(seen?.name).toBe('a');
  });

  it('a broken sprite → a data error with file and line, the fallback model under its id, and the mod still loads (review focus 1)', () => {
    const { sim, host, account, api } = setup();
    const r = loadMods(sim, host, [mod('m', { 'sprites/broken.sprite': BROKEN, 'sprites/wonky.sprite': SLIGHTLY_BROKEN, 'sprites/ok.sprite': spriteText('ok') })], account);
    expect(r.loaded).toEqual(['m']);
    const broken = r.dataErrors.filter((e) => e.file === 'sprites/broken.sprite');
    expect(broken.map((e) => e.mod)).toEqual(['m', 'm']);
    expect(broken[0]!.message).toMatch(/^line 1: model has no 'idle' action/);
    expect(broken[1]!.message).toMatch(/could not be read/);
    expect(r.dataErrors.find((e) => e.file === 'sprites/wonky.sprite')!.message).toMatch(/^line 3: unknown directive 'wobble'/);
    const s = api().sprites;
    const fallback = s.model('m:broken' as Id);
    expect(fallback.actions.get('idle')!.frames[0]!.codes.every((c) => c === 63)).toBe(true);
    expect(s.model('m:wonky' as Id).name).toBe('wonky');
    expect(s.problemsOf('m:broken' as Id).map((p) => [p.file, p.line])).toEqual([['sprites/broken.sprite', 1]]);
    expect(s.problemsOf('m:ok' as Id)).toEqual([]);
    expect(s.problems().map((p) => p.file).sort()).toEqual(['sprites/broken.sprite', 'sprites/wonky.sprite']);
  });

  it('a model larger than 16×8 is reported and drawn as the fallback', () => {
    const { sim, host, account, api } = setup();
    const r = loadMods(sim, host, [mod('m', { 'sprites/huge.sprite': TOO_BIG })], account);
    expect(r.dataErrors[0]).toEqual({ mod: 'm', file: 'sprites/huge.sprite', message: expect.stringMatching(/^line 2: size 17 9 is outside 1\.\.16 x 1\.\.8/) });
    expect(api().sprites.model('m:huge' as Id).name).toBe('huge');
    expect(api().sprites.model('m:huge' as Id).w).toBe(SPRITE_LIMITS.defaultW);
  });

  it('a file name that is not a valid id name, or an override of an unknown sprite, is reported and skipped', () => {
    const { sim, host, account } = setup();
    const r = loadMods(sim, host, [mod('m', { 'sprites/Big Guy.sprite': spriteText('a'), 'sprites/other/x.sprite': spriteText('x') })], account);
    expect(r.loaded).toEqual(['m']);
    expect(r.dataErrors.map((e) => e.file)).toEqual(['sprites/Big Guy.sprite', 'sprites/other/x.sprite']);
    expect(r.dataErrors[0]!.message).toMatch(/lowercase/);
    expect(r.dataErrors[1]!.message).toMatch(/unknown sprite "other:x"/);
    expect(sim.registries.get('sprites').ids()).toEqual([]);
  });

  it('a later mod replaces a sprite with sprites/<mod>/<name>.sprite; unloading it brings the original back; two replacers are a conflict', () => {
    const { sim, host, account, api } = setup();
    const r = loadMods(
      sim,
      host,
      [
        mod('a', { 'sprites/x.sprite': spriteText('first') }),
        mod('b', { 'sprites/a/x.sprite': spriteText('second') }, {}, { a: '*' }),
        mod('c', { 'sprites/a/x.sprite': spriteText('third') }, {}, { b: '*' }),
      ],
      account,
    );
    expect(r.dataErrors).toEqual([]);
    const reg = sim.registries.get('sprites');
    expect(api().sprites.model('a:x' as Id).name).toBe('third');
    // Like data patched by two mods: more than two sources is what the Mods screen lists as a conflict.
    expect(reg.sourcesOf('a:x' as Id)).toEqual(['a', 'b', 'c']);
    unloadMod(sim, host, 'c');
    expect(api().sprites.model('a:x' as Id).name).toBe('second');
    unloadMod(sim, host, 'b');
    expect(api().sprites.model('a:x' as Id).name).toBe('first');
  });

  it('unloading a mod removes its sprites and their problems; instances keep the model they hold; unknown ids warn once', () => {
    const { sim, host, account, api, logs } = setup();
    loadMods(sim, host, [mod('m', { 'sprites/a.sprite': spriteText('a'), 'sprites/wonky.sprite': SLIGHTLY_BROKEN })], account);
    const s = api().sprites;
    const scene = s.scene();
    const held = s.model('m:a' as Id);
    const inst = scene.add(held, s.palette(held));
    const before = s.revision();
    expect(unloadMod(sim, host, 'm')).toEqual([]);
    expect(s.revision()).not.toBe(before);
    expect(sim.registries.get('sprites').ids()).toEqual([]);
    expect(s.problems()).toEqual([]);
    expect(inst.model).toBe(held);
    const gone = s.model('m:a' as Id);
    expect(gone.w).toBe(SPRITE_LIMITS.defaultW);
    expect(s.model('m:a' as Id)).toBe(gone);
    expect(logs.filter((l) => l.includes('m:a'))).toHaveLength(1);
  });

  it('data/sprites/*.json cannot add or patch models: they come from .sprite files only', () => {
    const { sim, host, account } = setup();
    const r = loadMods(
      sim,
      host,
      [mod('m', { 'sprites/a.sprite': spriteText('a') }, { data: { 'data/sprites/a.json': [{ id: 'fake', w: 99 }, { patch: 'm:a', set: { w: 99 } }] } })],
      account,
    );
    expect(r.dataErrors.map((e) => e.message)).toEqual([expect.stringMatching(/\.sprite files/), expect.stringMatching(/\.sprite files/)]);
    expect(createModApi(sim, host, 'tests').sprites.model('m:a' as Id).w).toBe(3);
  });

  it('update re-reads one of the mod\'s own sprites in place (live editing) and bumps the revision', () => {
    const { sim, host, account, api } = setup();
    let own: ModApi | undefined;
    loadMods(sim, host, [mod('m', { 'sprites/a.sprite': spriteText('a', 'o') }, { entry: (a) => void (own = a) })], account);
    const s = api().sprites;
    const rev = s.revision();
    expect(own!.sprites.update('sprites/a.sprite', spriteText('a', 'x'))).toEqual([]);
    expect(s.revision()).not.toBe(rev);
    expect(String.fromCodePoint(s.model('m:a' as Id).actions.get('idle')!.frames[0]!.codes[0]!)).toBe('x');
    expect(sim.registries.get('sprites').sourcesOf('m:a' as Id)).toEqual(['m']);
    expect(own!.sprites.update('sprites/a.sprite', BROKEN).map((p) => p.line)).toEqual([1]);
    expect(s.model('m:a' as Id).actions.get('idle')!.frames[0]!.codes[0]).toBe(63);
    expect(s.problemsOf('m:a' as Id)).toHaveLength(1);
    expect(own!.sprites.update('sprites/new.sprite', spriteText('n'))).toEqual([]);
    expect(s.model('m:new' as Id).name).toBe('n');
  });
});

describe('api.sprites', () => {
  it('palette: the first model palette by default, a model palette by name, a palette entry by id; unknown → first, warned once', () => {
    const { sim, host, account, api, logs } = setup();
    loadMods(sim, host, [mod('m', { 'sprites/a.sprite': spriteText('a') }, { data: { 'data/palettes/dusk.json': { id: 'dusk', roles: { eye: '#ff0000' } } } })], account);
    const s = api().sprites;
    const m = s.model('m:a' as Id);
    expect([...s.palette(m)]).toEqual([0x102030, 0x405060]);
    expect([...s.palette(m, 'pale')]).toEqual([0xa0b0c0, 0xd0e0f0]);
    expect([...s.palette(m, 'm:dusk' as Id)]).toEqual([0x102030, 0xff0000]);
    expect(s.palette(m, 'pale')).toBe(s.palette(m, 'pale'));
    expect([...s.palette(m, 'm:nope' as Id)]).toEqual([0x102030, 0x405060]);
    expect([...s.palette(m, 'nope')]).toEqual([0x102030, 0x405060]);
    s.palette(m, 'nope');
    expect(logs.filter((l) => l.includes('nope'))).toHaveLength(2);
  });

  it('preview parses without registering anything', () => {
    const { sim, host, account, api } = setup();
    loadMods(sim, host, [], account);
    const s = api().sprites;
    const ok = s.preview(spriteText('dropped'), 'dropped.sprite');
    expect(ok.model?.name).toBe('dropped');
    expect(ok.problems).toEqual([]);
    const bad = s.preview(BROKEN, 'bad.sprite');
    expect(bad.model).toBeNull();
    expect(bad.problems[0]).toMatchObject({ file: 'bad.sprite', line: 1 });
    expect(sim.registries.get('sprites').ids()).toEqual([]);
    expect(s.problems()).toEqual([]);
  });

  it('scene: a sprite scene running at the simulation tick rate', () => {
    const { sim, host, account, api } = setup();
    loadMods(sim, host, [mod('m', { 'sprites/a.sprite': spriteText('a') })], account);
    const s = api().sprites;
    const scene = s.scene({ instances: 2, particles: 8 });
    const m = s.model('m:a' as Id);
    const i = scene.add(m, s.palette(m));
    i.x = 5;
    i.y = 5;
    for (let k = 0; k < TICK_HZ; k++) scene.step(sim.rng, () => {});
    scene.draw(sim.grid);
    expect(String.fromCodePoint(sim.grid.glyph[5 * sim.grid.cols + 4]!)).toBe('o');
    expect(scene.particles.capacity).toBe(8);
  });
});

describe('sprite registries', () => {
  it('the SDK defines sprites, palettes, emitters, sprite_effects and tweens', () => {
    const sim = new Simulation({ seed: 1 });
    ensureSdkRegistries(sim);
    for (const kind of ['sprites', 'palettes', 'emitters', 'sprite_effects', 'tweens']) expect(sim.registries.has(kind), kind).toBe(true);
  });

  it('data files add palettes, emitters and tweens; hostile or mistaken values are refused per entry', () => {
    const { sim, host, account } = setup();
    const r = loadMods(
      sim,
      host,
      [
        mod('m', {}, {
          data: {
            'data/emitters/fx.json': [
              { id: 'sparks', glyphs: '*+', colors: ['#ffaa00'], count: [2, 4] },
              { id: 'flood', count: [1, 1e9] },
              { id: 'forever', life: [1, 1e9] },
              { id: 'warp', speed: [0, 1e6] },
              { id: 'ghost', glyphs: 'a\u0000' },
            ],
            'data/tweens/moves.json': [
              { id: 'hop', dx: 0, dy: -2, ticks: 4, ease: 'out', returnTicks: 4 },
              { id: 'stuck', dx: 0, dy: -2, ticks: 4, ease: 'out', returnTicks: 4, hold: true },
            ],
          },
        }),
      ],
      account,
    );
    expect(r.dataErrors.map((e) => e.message.match(/"m:(\w+)"/)?.[1])).toEqual(['flood', 'forever', 'warp', 'ghost', 'stuck']);
    expect(sim.registries.get('emitters').ids()).toEqual(['m:sparks']);
    expect(sim.registries.get('tweens').ids()).toEqual(['m:hop']);
  });

  it('a script adds sprite effects; an entry without apply is refused', () => {
    const { sim, host, account } = setup();
    const r = loadMods(
      sim,
      host,
      [
        mod('m', {}, {
          entry: (api) => {
            api.registries.add('sprite_effects', 'glow', { ticks: 0, apply: (_c: number, fg: number) => fg });
            expect(() => api.registries.add('sprite_effects', 'broken', { ticks: 0 })).toThrow(/apply/);
            expect(() => api.registries.add('sprite_effects', 'negative', { ticks: -1, apply: () => 0 })).toThrow();
          },
        }),
      ],
      account,
    );
    expect(r.failed).toEqual([]);
    expect(sim.registries.get('sprite_effects').ids()).toEqual(['m:glow']);
  });
});
