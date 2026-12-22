/**
 * The example mods under `examples/mods/`, packed with the pack script and read back the way the game reads a dropped
 * zip: `example-pack` (content of every major kind plus a script) and `first-mod` (the modding guide's ten-minute,
 * data-only mod). They load cleanly, their models keep to core's art rules, their strings have en/ru parity, and
 * what they add works in the game.
 */

import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readModZip } from '../src/engine/mods/zip';
import { loadMods, type LoadedMod } from '../src/engine/mods/loader';
import { DEFAULT_BINDINGS, InputMap } from '../src/engine/input';
import { encode } from '../src/engine/save/codec';
import { createSlot, newAccount } from '../src/engine/save/schema';
import { Simulation } from '../src/engine/sim';
import { satisfies } from '../src/engine/mods/semver';
import { parseSprite, type SpriteModel } from '../src/engine/sprites/index';
import { SDK_VERSION, TICK_HZ, createModApi, createModHost, type Id, type Tag } from '../src/sdk/index';
import { coreMod } from '../src/mods/core/index';
import coreManifest from '../src/mods/core/mod.json';
import corePalettes from '../src/mods/core/data/palettes/core.json';
import { HeroSaveDef, newHero, type HeroSave } from '../src/mods/core/game/hero';
import { portalDungeons } from '../src/mods/core/game/portal';
import { delveContext } from '../src/mods/core/delve/context';
import { DELVE, FIGHTER, POS, UNIT, type DelveState, type Fighter, type Pos, type Unit } from '../src/mods/core/delve/components';
import { gapBetween } from '../src/mods/core/delve/ai';
import { formFields } from '../src/mods/core/screens/schemaForm';
import { NEON_LIMIT, chroma } from '../src/mods/core/look';
import { packMod } from '../scripts/pack-mod.mjs';
import { creatureProblems, emoticonRows, oddGlyphs } from './core/artRules';
import { bootCore, type CoreBoot } from './core/boot';
import { importForTests } from './fixtures/mods/index';

const dir = (name: string): string => fileURLToPath(new URL(`../examples/mods/${name}`, import.meta.url));
const RU = { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } } };
const P = (name: string): Id => `example_pack:${name}` as Id;
const MOTHS = '#example_pack:moths' as Tag;
const HOLLOW = P('moth_hollow');
/** Roles that may be strong colours; every other role stays muted (core's look). */
const STRONG_ROLES = ['eye', 'glow', 'accent', 'blood'];
/** The delve seed `e2e/mods.spec.ts` uses: a moth of the first room drops the pack's lamp. */
const LAMP_SEED = 3;

/** A mod folder packed with the pack script, read back the way the game reads a dropped zip. */
async function packed(name: string): Promise<LoadedMod & { hasScript: boolean }> {
  const pkg = readModZip(packMod(dir(name)).bytes);
  return {
    manifest: pkg.manifest,
    data: pkg.data,
    lang: pkg.lang,
    sprites: pkg.sprites,
    ...(pkg.script !== undefined ? { entry: await importForTests(pkg.script) } : {}),
    builtIn: false,
    hasScript: pkg.script !== undefined,
  };
}

const examplePack = () => packed('example-pack');
const firstMod = () => packed('first-mod');

describe('both example mods', () => {
  it('load after core through loadMods with no failures and no data or sprite problems', async () => {
    const account = newAccount();
    const host = createModHost(account, new InputMap(DEFAULT_BINDINGS));
    const result = loadMods(new Simulation({ seed: 1 }), host, [coreMod, await examplePack(), await firstMod()], account);
    expect(result).toEqual({ loaded: ['core', 'example_pack', 'first_mod'], failed: [], dataErrors: [] });
  });

  it("declare a core range that core's version satisfies, and this game's SDK range", async () => {
    for (const mod of [await examplePack(), await firstMod()]) {
      expect(satisfies(coreManifest.version, mod.manifest.dependencies!.core!), mod.manifest.id).toBe(true);
      expect(satisfies(SDK_VERSION, mod.manifest.sdk), mod.manifest.id).toBe(true);
    }
    // The pack asks for the versions that brought what it uses (a backdrop's `far` and `near`); the first mod for none.
    expect((await examplePack()).manifest).toMatchObject({ version: '1.2.0', sdk: '^0.1.2', dependencies: { core: '^0.2.2' } });
    expect((await firstMod()).manifest.sdk).toBe('^0.1.0');
  });

  it('the example pack has a script (the trust dialog warns); the first mod is data only', async () => {
    expect((await examplePack()).hasScript).toBe(true);
    expect((await firstMod()).hasScript).toBe(false);
  });

  it('have the same language keys in English and Russian, every string non-empty', async () => {
    for (const mod of [await examplePack(), await firstMod()]) {
      const { en, ru } = mod.lang!;
      expect(Object.keys(ru!).sort(), mod.manifest.id).toEqual(Object.keys(en!).sort());
      for (const [k, v] of [...Object.entries(en!), ...Object.entries(ru!)]) expect(v.trim(), k).not.toBe('');
    }
  });
});

describe("the example models keep to core's art rules", () => {
  const roleNames = Object.keys(corePalettes.find((p) => p.id === 'base')!.roles);
  const models = async (): Promise<[string, SpriteModel][]> => {
    const out: [string, SpriteModel][] = [];
    for (const mod of [await examplePack(), await firstMod()]) {
      for (const f of mod.sprites!) {
        const r = parseSprite(f.text, f.path);
        expect(r.problems, `${mod.manifest.id} ${f.path}`).toEqual([]);
        out.push([`${mod.manifest.id}:${f.path}`, r.model!]);
      }
    }
    return out;
  };

  it('parse with no problems; every glyph mirrors cleanly; no row spells an emoticon', async () => {
    const all = await models();
    expect(all.map(([n]) => n)).toEqual(['example_pack:sprites/lamplighter.sprite', 'example_pack:sprites/lantern_moth.sprite', 'first_mod:sprites/cinder_hound.sprite']);
    for (const [name, m] of all) {
      expect(oddGlyphs(m), name).toEqual([]);
      expect(emoticonRows(m), name).toEqual([]);
    }
  });

  it('creatures have the standard actions, a hit on the strike after a wind-up, a fall to the floor, head and feet', async () => {
    for (const [name, m] of await models()) if (!name.includes('lamplighter')) expect(creatureProblems(m), name).toEqual([]);
  });

  it("name only core's roles (so core's palettes recolour them) and keep bodies muted in every palette", async () => {
    for (const [name, m] of await models()) {
      for (const r of m.roles) expect(roleNames, `${name} ${r.name}`).toContain(r.name);
      for (const p of m.palettes) {
        m.roles.forEach((r, i) => {
          if (!STRONG_ROLES.includes(r.name)) expect(chroma(p.colors[i]!), `${name} ${p.name} ${r.name}`).toBeLessThan(NEON_LIMIT);
        });
      }
    }
  });
});

/** Core and `mod` with one Warden (`hero` over a new one) in slot 0, the active one. */
function heroIn(mod: LoadedMod, hero: Partial<HeroSave> = {}, settings: Record<string, unknown> = {}): CoreBoot {
  const account = newAccount();
  createSlot(account, 0, 'Ada', 'core:warden' as Id);
  account.slots[0]!.hero = encode(HeroSaveDef, { ...newHero(), ...hero });
  return bootCore(1, [mod], 'core:title' as Id, settings, {}, account);
}

describe('examples/mods/example-pack: what it adds', () => {
  it('adds an entry of every major kind, each with its translated name', async () => {
    const b = bootCore(1, [await examplePack()], 'core:title' as Id, RU);
    const reg = b.world.registries;
    const ids: Record<string, string[]> = {
      sprites: ['lantern_moth', 'lamplighter'],
      palettes: ['ashen_wings'],
      enemies: ['lantern_moth', 'dusk_moth'],
      enemy_modifiers: ['kindled'],
      backdrops: ['hollow_walls'],
      dungeons: ['moth_hollow'],
      rooms: ['hollow_glade', 'hollow_swarm', 'hollow_lamp', 'hollow_stairs'],
      room_features: ['moth_lamp'],
      items: ['hooded_lamp'],
      affixes: ['of_the_wick'],
      uniques: ['last_ember'],
      loot_tables: ['moth_cache', 'lamp_wares'],
      skills: ['lantern_flare'],
      skill_trees: ['warden_lamp'],
      vendors: ['lamplighter'],
      effects: ['flare'],
      materials: ['moth_dust'],
      tonics: ['wick_oil'],
      emitters: ['moth_dust'],
    };
    for (const [kind, names] of Object.entries(ids)) for (const n of names) expect(reg.get(kind, P(n)), `${kind} ${n}`).toBeDefined();
    expect(b.host.i18n.t('example_pack.enemies.lantern_moth.name')).toBe('Фонарная моль');
    expect(b.host.i18n.t('example_pack.dungeons.moth_hollow.name')).toBe('Мотыльковая лощина');
  });

  it("patches and tags core's content: the crypt's bats are faster and join the moths, the chests' hoard can hold its lamp", async () => {
    const plain = bootCore(1).world.registries;
    const reg = bootCore(1, [await examplePack()]).world.registries;
    expect(plain.get<{ speed: number }>('enemies', 'core:bat_swarm' as Id)!.speed).not.toBe(10);
    expect(reg.get<{ speed: number }>('enemies', 'core:bat_swarm' as Id)!.speed).toBe(10);
    expect([...reg.resolve('enemies', MOTHS)].sort()).toEqual(['core:bat_swarm', P('dusk_moth'), P('lantern_moth')]);
    const hoard = (r: typeof reg) => r.get<{ entries: unknown[] }>('loot_tables', 'core:hoard' as Id)!.entries;
    expect(hoard(reg)).toEqual([...hoard(plain), { type: 'item', weight: 1, items: P('hooded_lamp'), ilvlBonus: 0 }]);
    // Its lamp is in `#core:items`, so core's own tables can drop it too.
    expect(reg.resolve('items', '#core:items' as Tag)).toContain(P('hooded_lamp'));
  });

  it('puts its dungeon in the Portal, open from the start', async () => {
    const b = bootCore(1, [await examplePack()]);
    expect(portalDungeons(b.world.registries, newHero()).find((d) => d.id === HOLLOW)).toMatchObject({ id: HOLLOW, open: true });
  });

  it("adds the Lamplighter's post to the town; its screen shows the tally and Enter opens its wares", async () => {
    const b = heroIn(await examplePack());
    b.stack.push('core:hub' as Id);
    expect(b.screen()).toContain('Lamplighter');
    b.stack.push(P('lamplighter'));
    expect(b.screen()).toContain('Your heroes have slain 0 moths.');
    b.press('confirm');
    b.frame();
    expect(b.stack.top()).toBe('core:shop');
    expect(b.screen()).toContain('Hooded Lamp');
  });

  it('defines its glare setting with api.z: Settings shows it as a number', async () => {
    const b = bootCore(1, [await examplePack()]);
    const settings = createModApi(b.sim, b.host, 'tests').settings;
    const label = (path: readonly string[]): string | undefined => b.host.i18n.find(`example_pack.config.${path.join('.')}`);
    expect(formFields(settings.schemas().get('example_pack')!, label)).toMatchObject([{ kind: 'number', label: 'Flare dazzle (× seconds)', path: ['glare'] }]);
    expect(settings.get('example_pack')).toEqual({ glare: 1 });
  });

  it('keeps its tally in the account, which a new game reads back (in Russian, with the plural form)', async () => {
    const b = bootCore(1, [await examplePack()], 'core:title' as Id, RU, { example_pack: { v: 1, data: { moths: 3 } } });
    b.stack.push(P('lamplighter'));
    expect(b.screen()).toContain('Ваши герои сразили 3 моли.');
  });
});

interface Hollow extends CoreBoot {
  killed: string[];
  until(done: () => boolean, max?: number): void;
  state(): DelveState | undefined;
  foes(): number[];
  hero(): number;
}

/** A delve into Moth Hollow (depth 1, the delve seed `seed`) with an unkillable hero. */
function hollow(mod: LoadedMod, seed: number, hero: Partial<HeroSave> = {}, settings: Record<string, unknown> = {}): Hollow {
  const b = heroIn(mod, hero, settings);
  const killed: string[] = [];
  b.sim.events.on('core:killed', (p) => killed.push((p as { def: string }).def), 'tests');
  b.stack.push('core:hub' as Id);
  b.sim.events.emit('core:start_delve', { dungeon: HOLLOW, depth: 1, seed });
  expect(b.stack.top()).toBe('core:delve');
  const ent = b.world.entities;
  const units = ent.component<Unit>(UNIT);
  const fq = ent.defineQuery(FIGHTER, UNIT, POS);
  const dq = ent.defineQuery(DELVE);
  const h: Hollow = {
    ...b,
    killed,
    until(done, max = 60 * 60 * 3) {
      for (let i = 0; i < max; i++) {
        if (done()) return;
        b.step();
      }
      throw new Error('never happened');
    },
    state: () => (dq.ids[0] === undefined ? undefined : ent.component<DelveState>(DELVE).get(dq.ids[0])),
    foes: () => fq.ids.filter((e) => units.get(e)!.team === 1),
    hero: () => fq.ids.find((e) => units.get(e)!.team === 0)!,
  };
  const f = ent.component<Fighter>(FIGHTER).get(h.hero())!;
  f.life = f.maxLife = 1e9;
  return h;
}

describe('examples/mods/example-pack: in a delve', () => {
  it('its moths come at the hero in Moth Hollow; their deaths are counted in its saved section', async () => {
    const d = hollow(await examplePack(), 1);
    d.until(() => d.foes().length > 0);
    const moths = d.world.registries.resolve('enemies', MOTHS);
    for (const e of d.foes()) expect(moths).toContain(d.world.entities.component<Fighter>(FIGHTER).get(e)!.def);
    d.until(() => d.killed.length >= 2);
    expect(d.account.modData.example_pack).toEqual({ v: 1, data: { moths: d.killed.length } });
  });

  it(`with the delve seed ${LAMP_SEED} a moth of the first room drops the pack's lamp, which the hero picks up`, async () => {
    const d = hollow(await examplePack(), LAMP_SEED);
    const ctx = delveContext(d.core);
    d.until(() => ctx.heroSave!.bag.some((x) => x?.base === P('hooded_lamp')), 60 * 60);
    expect(d.state()!.room).toBe(0);
  });

  it('Lantern Flare (its tree node teaches it to the Warden) stuns every foe within its range, longer with each rank and the glare setting', async () => {
    const pack = await examplePack();
    const stunned = (rank: number, glare?: number): number[] => {
      const d = hollow(
        pack,
        1,
        { level: 4, tree: { [P('flare_rite')]: rank }, skillSlots: [P('lantern_flare'), null, null], skillsSlotted: true },
        glare === undefined ? {} : { example_pack: { glare } },
      );
      const pos = d.world.entities.component<Pos>(POS);
      const fighters = d.world.entities.component<Fighter>(FIGHTER);
      // Columns between the hero's front and the foe's back, as core measures ranges (`gapBetween`).
      const near = (e: number): boolean => gapBetween(pos.get(d.hero())!, pos.get(e)!) <= 6;
      d.until(() => d.foes().some(near));
      let cast = false;
      d.sim.events.on('core:skill_cast', () => (cast = true), 'tests');
      d.press('skill1');
      d.until(() => cast, 120);
      // Stun ticks of the foes in range; those out of range are not stunned.
      expect(d.foes().filter((e) => !near(e)).map((e) => fighters.get(e)!.stunTicks)).toEqual(d.foes().filter((e) => !near(e)).map(() => 0));
      return d.foes().filter(near).map((e) => fighters.get(e)!.stunTicks);
    };
    const one = stunned(1);
    expect(one.length).toBeGreaterThan(0);
    // Seconds × 60 ticks, less the one the stun already counted down on the tick the flare landed.
    const left = (seconds: number): number => seconds * TICK_HZ - 1;
    expect(Math.max(...one)).toBe(left(1.5));
    expect(Math.max(...stunned(3))).toBe(left(1.5 + 2 * 0.25));
    expect(Math.max(...stunned(1, 2))).toBe(left(1.5 * 2));
  });
});

describe('examples/mods/first-mod: the ten-minute mod', () => {
  it('adds the Cinder Hound to the crypt: in #core:undead, drawn with its own model in its embers palette', async () => {
    const b = bootCore(1, [await firstMod()], 'core:title' as Id, RU);
    const reg = b.world.registries;
    expect(reg.resolve('enemies', '#core:undead' as Tag)).toContain('first_mod:cinder_hound');
    expect(reg.get('enemies', 'first_mod:cinder_hound' as Id)).toMatchObject({ sprite: 'first_mod:cinder_hound', palette: 'embers' });
    expect(b.core.api.sprites.model('first_mod:cinder_hound' as Id).palettes.map((p) => p.name)).toEqual(['default', 'embers']);
    expect(b.host.i18n.t('first_mod.enemies.cinder_hound.name')).toBe('Пепельный пёс');
  });
});
