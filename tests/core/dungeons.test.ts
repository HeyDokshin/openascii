/**
 * Core's later dungeons as data: Thornwood Barrow's and the Cinder Vault's creatures and bosses resolve their models
 * and palettes with no stand-in, their rooms' packs name enemies that exist, their backdrops stay behind their
 * creatures, their numbers start where the dungeon before them is at depth 4, and a hero of either class (level 12 in
 * the barrow, 16 in the vault) walks the first floor to the stairs. And the two schemers of each dungeon, on core's
 * behaviours, met from depth 2 on: whole in data, art and names, and in rooms a hero of the depth plays to the door.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GridBuffer } from '../../src/engine/grid';
import { DungeonBackdrop, SCENE_ROWS } from '../../src/mods/core/delve/backdrop';
import { coreMod } from '../../src/mods/core/index';
import { depthScale } from '../../src/mods/core/game/damage';
import { BEHAVIOUR_AI, HOLE, type BackdropDef, type DungeonDef, type EnemyDef, type Layer, type RoomDef } from '../../src/mods/core/game/defs';
import { generateFloor } from '../../src/mods/core/game/generate';
import type { BossDef } from '../../src/mods/core/game/bosses';
import { newHero } from '../../src/mods/core/game/hero';
import { createRng, type Id, type SpriteModel } from '../../src/sdk/index';
import { NEON_LIMIT, chroma } from '../../src/mods/core/look';
import { bootCore } from './boot';
import { CLASSES, playDelve } from './bot';

afterEach(() => vi.restoreAllMocks());

const CRYPT = 'core:crypt' as Id;
const THORNWOOD = 'core:thornwood_barrow' as Id;
const MINE = 'core:sunken_mine' as Id;
const CINDER = 'core:cinder_vault' as Id;

/** Perceived brightness (0..255) of a 0xRRGGBB colour. */
const brightness = (c: number): number => 0.299 * ((c >> 16) & 0xff) + 0.587 * ((c >> 8) & 0xff) + 0.114 * (c & 0xff);

/** The colour of a model's `body` role under `colors`, else of the role most of its idle frame is drawn in. */
function bodyColor(m: SpriteModel, colors: Uint32Array): number {
  const body = m.roles.findIndex((r) => r.name === 'body');
  if (body >= 0) return colors[body]!;
  const f = m.actions.get('idle')!.frames[0]!;
  const count = new Map<number, number>();
  f.roles.forEach((r, k) => f.codes[k] !== 0 && count.set(r, (count.get(r) ?? 0) + 1));
  const [role] = [...count].sort((a, b) => b[1] - a[1])[0]!;
  return colors[role]!;
}

describe('Thornwood Barrow', () => {
  const b = bootCore(1);
  const regs = b.world.registries;
  const api = b.core.api;
  const dungeon = regs.get<DungeonDef>('dungeons', THORNWOOD)!;
  const enemies = regs.resolve('enemies', '#core:thornwood' as Id).map((id) => [id, regs.get<EnemyDef>('enemies', id)!] as const);
  const bosses = dungeon.bosses.map((id) => [id, regs.get<BossDef>('bosses', id)!] as const);
  const rooms = regs.resolve('rooms', dungeon.rooms).map((id) => [id, regs.get<RoomDef>('rooms', id)!] as const);

  it('is the dungeon the plan names: its rooms, bosses, backdrop, palette and unlock', () => {
    expect(dungeon).toMatchObject({
      name: 'Thornwood Barrow',
      rooms: '#core:thornwood_rooms',
      bosses: ['core:thorn_regent', 'core:barrow_mother'],
      bossEvery: 5,
      floorRooms: [6, 8],
      backdrop: 'core:thornwood_trees',
      palette: 'core:moss',
      unlock: { dungeon: MINE, depth: 5 },
    });
    expect(regs.get('backdrops', dungeon.backdrop)).toBeDefined();
    expect(regs.get('palettes', dungeon.palette!)).toBeDefined();
  });

  it('has six enemies of its own, in #core:thornwood and #core:enemies, fighting up close, from afar and by hex', () => {
    expect(enemies.map(([id]) => id).sort()).toEqual(
      ['core:briar_hound', 'core:bramble_crawler', 'core:thorn_witch', 'core:mossback', 'core:thicket_rats', 'core:barrow_archer'].sort(),
    );
    const all = new Set(regs.resolve('enemies', '#core:enemies' as Id));
    for (const [id] of enemies) expect(all.has(id), id).toBe(true);
    const ais = new Set(enemies.map(([, e]) => e.ai));
    for (const ai of ['core:melee', 'core:ranged', 'core:caster']) expect(ais.has(ai as Id), ai).toBe(true);
    for (const [id, e] of enemies) expect(e.loot, id).toBe('core:foe_thornwood');
  });

  it('every enemy and boss resolves its model and palettes (phases included) with no stand-in and no warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const [id, e] of [...enemies, ...bosses]) {
      const m = api.sprites.model(e.sprite);
      expect(m.name, id).not.toBe('fallback');
      expect(regs.ids('sprites'), id).toContain(e.sprite);
      api.sprites.palette(m, e.palette);
    }
    for (const [, boss] of bosses) {
      const m = api.sprites.model(boss.sprite);
      for (const p of boss.phases) if (p.palette !== undefined) api.sprites.palette(m, p.palette);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it("every room's packs and guardians resolve to at least one enemy", () => {
    expect(rooms.length).toBe(14);
    for (const [id, room] of rooms) {
      for (const pack of [...(room.packs ?? []), ...(room.guardians ?? [])]) expect(regs.resolve('enemies', pack.enemies).length, `${id} ${pack.enemies}`).toBeGreaterThan(0);
    }
    const summons = bosses.flatMap(([, boss]) => boss.phases.flatMap((p) => (p.summon === undefined ? [] : [p.summon.enemies])));
    expect(summons.length).toBeGreaterThan(0);
    for (const ref of summons) expect(regs.resolve('enemies', ref).length, ref).toBeGreaterThan(0);
  });

  it('its backdrop is dimmer than the body of every creature that fights in it', () => {
    const back = regs.get<BackdropDef>('backdrops', dungeon.backdrop)!;
    const brightest = Math.max(...Object.values(back.colors).map(brightness));
    for (const [id, e] of [...enemies, ...bosses]) {
      const m = api.sprites.model(e.sprite);
      const body = bodyColor(m, api.sprites.palette(m, e.palette));
      expect(brightness(body) - brightest, `${id} body vs the backdrop`).toBeGreaterThan(40);
    }
  });

  it("its depth 1 is about the Sunken Mine's depth 4: mean life and blow per second within a fifth of it", () => {
    const mine = regs.get<DungeonDef>('dungeons', MINE)!;
    const mean = (list: readonly EnemyDef[], f: (e: EnemyDef) => number): number => list.reduce((s, e) => s + f(e), 0) / list.length;
    const here = enemies.map(([, e]) => e);
    const there = ['core:slime', 'core:bat_swarm', 'core:brute', 'core:cultist'].map((id) => regs.get<EnemyDef>('enemies', id as Id)!);
    const life = mean(here, (e) => e.life) / (mean(there, (e) => e.life) * depthScale(mine.scaling.life, 4));
    const dps = mean(here, (e) => e.attack.damage / e.attack.interval) / (mean(there, (e) => e.attack.damage / e.attack.interval) * depthScale(mine.scaling.damage, 4));
    expect(life).toBeGreaterThan(0.8);
    expect(life).toBeLessThan(1.2);
    expect(dps).toBeGreaterThan(0.8);
    expect(dps).toBeLessThan(1.2);
  });

  it('drops its own tilted table: more jewellery and bone dust than an ordinary foe, a level of items above', () => {
    type Entry = { type: string; weight: number; items?: string; material?: string; ilvlBonus?: number; table?: string };
    const table = regs.get<{ entries: Entry[] }>('loot_tables', 'core:foe_thornwood' as Id)!;
    const foe = regs.get<{ entries: Entry[] }>('loot_tables', 'core:foe' as Id)!;
    const share = (t: { entries: Entry[] }, f: (e: Entry) => boolean): number => t.entries.filter(f).reduce((s, e) => s + e.weight, 0) / t.entries.reduce((s, e) => s + e.weight, 0);
    const jewellery = (e: Entry) => e.type === 'item' && e.items === '#core:jewellery';
    const dust = (e: Entry) => e.type === 'material' && e.material === 'core:bone_dust';
    expect(share(table, jewellery)).toBeGreaterThan(share(foe, jewellery));
    expect(share(table, dust)).toBeGreaterThan(share(foe, dust));
    for (const e of table.entries.filter((x) => x.type === 'item')) expect(e.ilvlBonus, JSON.stringify(e)).toBe(1);
    expect(regs.get('loot_tables', 'core:boss_thornwood' as Id)).toBeDefined();
    for (const [id, boss] of bosses) expect(boss.loot, id).toBe('core:boss_thornwood');
  });

  for (const cls of CLASSES) {
    it(`a level-12 ${cls} walks its first floor to the stairs (seeds 1–3)`, () => {
      const ours = new Set<string>(enemies.map(([id]) => id));
      for (const seed of [1, 2, 3]) {
        const r = playDelve({ cls, hero: { ...newHero(), level: 12 }, dungeon: THORNWOOD, seed, policy: { stopAfter: 1 } });
        expect(r.end.reason, `seed ${seed}: killed by ${r.killer} in ${r.diedIn}`).toBe('left');
        expect(r.floors.map((f) => f.depth), `seed ${seed}`).toEqual([1]);
        // It fought the barrow's own creatures there.
        expect(Object.keys(r.taken).some((who) => ours.has(who)), `seed ${seed}: hurt by ${Object.keys(r.taken).join(', ')}`).toBe(true);
      }
    });
  }
});

describe('the Cinder Vault', () => {
  const b = bootCore(1);
  const regs = b.world.registries;
  const api = b.core.api;
  const dungeon = regs.get<DungeonDef>('dungeons', CINDER)!;
  const enemies = regs.resolve('enemies', '#core:cinder' as Id).map((id) => [id, regs.get<EnemyDef>('enemies', id)!] as const);
  const bosses = dungeon.bosses.map((id) => [id, regs.get<BossDef>('bosses', id)!] as const);
  const rooms = regs.resolve('rooms', dungeon.rooms).map((id) => [id, regs.get<RoomDef>('rooms', id)!] as const);

  it('is the dungeon the plan names: its rooms, bosses, backdrop, palette and unlock', () => {
    expect(dungeon).toMatchObject({
      name: 'Cinder Vault',
      rooms: '#core:cinder_rooms',
      bosses: ['core:crucible_tyrant', 'core:ashen_forgemaster'],
      bossEvery: 5,
      floorRooms: [6, 8],
      backdrop: 'core:cinder_halls',
      palette: 'core:cinder',
      unlock: { dungeon: THORNWOOD, depth: 5 },
    });
    expect(regs.get('backdrops', dungeon.backdrop)).toBeDefined();
    expect(regs.get('palettes', dungeon.palette!)).toBeDefined();
  });

  it('has six enemies of its own, in #core:cinder and #core:enemies, and none of them in another dungeon\'s tag', () => {
    expect(enemies.map(([id]) => id).sort()).toEqual(
      ['core:cinder_golem', 'core:slag_hurler', 'core:ember_adept', 'core:forge_mite', 'core:scorched_brute', 'core:ash_cultist'].sort(),
    );
    const all = new Set(regs.resolve('enemies', '#core:enemies' as Id));
    for (const [id] of enemies) expect(all.has(id), id).toBe(true);
    const ais = new Set(enemies.map(([, e]) => e.ai));
    for (const ai of ['core:melee', 'core:ranged', 'core:caster']) expect(ais.has(ai as Id), ai).toBe(true);
    for (const [id, e] of enemies) expect(e.loot, id).toBe('core:foe_cinder');
    // The earlier dungeons' rooms and summons draw exactly what they drew before.
    const others = ['core:crypt', 'core:sunken_mine', 'core:thornwood_barrow'].map((d) => regs.get<DungeonDef>('dungeons', d as Id)!);
    const ours = new Set<string>(enemies.map(([id]) => id));
    for (const d of others) {
      for (const rid of regs.resolve('rooms', d.rooms)) {
        const room = regs.get<RoomDef>('rooms', rid)!;
        for (const pack of [...(room.packs ?? []), ...(room.guardians ?? [])]) for (const e of regs.resolve('enemies', pack.enemies)) expect(ours.has(e), `${rid} ${e}`).toBe(false);
      }
    }
  });

  it('is a vault of fire: its new enemies and its bosses resist fire, its slag hurler looses bolts, its adept lays wide fire on the ground', () => {
    const get = (id: string) => regs.get<EnemyDef>('enemies', id as Id)!;
    for (const id of ['core:cinder_golem', 'core:slag_hurler', 'core:ember_adept', 'core:forge_mite']) expect(get(id).resist?.['core:fire' as Id], id).toBeGreaterThan(0);
    for (const [id, boss] of bosses) expect(boss.resist?.['core:fire' as Id], id).toBeGreaterThan(0);
    expect(get('core:cinder_golem')).toMatchObject({ ai: 'core:melee', sprite: 'core:cinder_golem' });
    expect(get('core:slag_hurler')).toMatchObject({ ai: 'core:ranged', attack: { type: 'core:fire', projectile: { sprite: 'core:bolt' } } });
    const adept = get('core:ember_adept');
    expect(adept).toMatchObject({ ai: 'core:caster', attack: { type: 'core:fire' } });
    // Wider than any other caster's mark, so the ground is where its pressure comes from.
    const others = regs.ids('enemies').filter((id) => id !== 'core:ember_adept').map((id) => regs.get<EnemyDef>('enemies', id)!.attack.hazard?.width ?? 0);
    expect(adept.attack.hazard!.width).toBeGreaterThan(Math.max(...others));
    const mite = get('core:forge_mite');
    expect(mite.ai).toBe('core:melee');
    for (const id of ['core:cinder_golem', 'core:scorched_brute', 'core:ash_cultist']) expect(mite.speed, id).toBeGreaterThan(get(id).speed);
    expect(get('core:scorched_brute')).toMatchObject({ sprite: 'core:brute', palette: 'core:ember' });
    expect(get('core:scorched_brute').attack.windup).toBeGreaterThan(get('core:brute').attack.windup);
    expect(get('core:ash_cultist')).toMatchObject({ sprite: 'core:cultist', palette: 'core:cinder', ai: 'core:caster' });
  });

  it('its bosses: the tyrant slams, spills fire and enrages; the forgemaster is its recolour and adds a barrage', () => {
    const [[, tyrant], [, master]] = bosses;
    const moves = (def: BossDef) => new Set(def.phases.flatMap((p) => p.moves.map((m) => m.move)));
    expect(tyrant!.sprite).toBe('core:crucible_tyrant');
    expect(moves(tyrant!).has('core:slam')).toBe(true);
    expect(tyrant!.phases.some((p) => p.moves.some((m) => (m.params as { type?: string }).type === 'core:fire'))).toBe(true);
    expect(tyrant!.phases.some((p) => p.enrage !== undefined)).toBe(true);
    expect(master!.sprite).toBe('core:crucible_tyrant');
    expect(master!.palette).toBeDefined();
    expect(moves(tyrant!).has('core:barrage')).toBe(false);
    expect(moves(master!).has('core:barrage')).toBe(true);
  });

  it('every enemy and boss resolves its model and palettes (phases included) with no stand-in and no warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const [id, e] of [...enemies, ...bosses]) {
      const m = api.sprites.model(e.sprite);
      expect(m.name, id).not.toBe('fallback');
      expect(regs.ids('sprites'), id).toContain(e.sprite);
      api.sprites.palette(m, e.palette);
    }
    for (const [, boss] of bosses) {
      const m = api.sprites.model(boss.sprite);
      for (const p of boss.phases) if (p.palette !== undefined) api.sprites.palette(m, p.palette);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it("every room's packs and guardians resolve to at least one enemy", () => {
    expect(rooms.length).toBe(14);
    for (const [id, room] of rooms) {
      for (const pack of [...(room.packs ?? []), ...(room.guardians ?? [])]) expect(regs.resolve('enemies', pack.enemies).length, `${id} ${pack.enemies}`).toBeGreaterThan(0);
    }
    for (const [, boss] of bosses) for (const p of boss.phases) if (p.summon !== undefined) expect(regs.resolve('enemies', p.summon.enemies).length, p.summon.enemies).toBeGreaterThan(0);
  });

  it('its backdrop is dimmer than the body of every creature that fights in it', () => {
    const back = regs.get<BackdropDef>('backdrops', dungeon.backdrop)!;
    const brightest = Math.max(...Object.values(back.colors).map(brightness));
    for (const [id, e] of [...enemies, ...bosses]) {
      const m = api.sprites.model(e.sprite);
      const body = bodyColor(m, api.sprites.palette(m, e.palette));
      expect(brightness(body) - brightest, `${id} body vs the backdrop`).toBeGreaterThan(40);
    }
  });

  it("its depth 1 is about Thornwood Barrow's depth 3: mean life and blow per second within a fifth of it", () => {
    const barrow = regs.get<DungeonDef>('dungeons', THORNWOOD)!;
    const mean = (list: readonly EnemyDef[], f: (e: EnemyDef) => number): number => list.reduce((s, e) => s + f(e), 0) / list.length;
    const here = enemies.map(([, e]) => e);
    const there = regs.resolve('enemies', '#core:thornwood' as Id).map((id) => regs.get<EnemyDef>('enemies', id)!);
    const life = mean(here, (e) => e.life) / (mean(there, (e) => e.life) * depthScale(barrow.scaling.life, 3));
    const dps = mean(here, (e) => e.attack.damage / e.attack.interval) / (mean(there, (e) => e.attack.damage / e.attack.interval) * depthScale(barrow.scaling.damage, 3));
    expect(life).toBeGreaterThan(0.8);
    expect(life).toBeLessThan(1.2);
    expect(dps).toBeGreaterThan(0.8);
    expect(dps).toBeLessThan(1.2);
  });

  it('drops its own tilted table: more heavy weapons and ember shards than an ordinary foe, two levels of items above', () => {
    type Entry = { type: string; weight: number; items?: string; material?: string; ilvlBonus?: number; table?: string };
    const table = regs.get<{ entries: Entry[] }>('loot_tables', 'core:foe_cinder' as Id)!;
    const foe = regs.get<{ entries: Entry[] }>('loot_tables', 'core:foe' as Id)!;
    const share = (t: { entries: Entry[] }, f: (e: Entry) => boolean): number => t.entries.filter(f).reduce((s, e) => s + e.weight, 0) / t.entries.reduce((s, e) => s + e.weight, 0);
    const heavy = (e: Entry) => e.type === 'item' && e.items === '#core:heavy';
    const shard = (e: Entry) => e.type === 'material' && e.material === 'core:ember_shard';
    expect(share(table, heavy)).toBeGreaterThan(share(foe, heavy));
    expect(share(table, shard)).toBeGreaterThan(share(foe, shard));
    for (const e of table.entries.filter((x) => x.type === 'item')) expect(e.ilvlBonus, JSON.stringify(e)).toBe(2);
    const boss = regs.get<{ entries: Entry[] }>('loot_tables', 'core:boss_cinder' as Id)!;
    expect(boss.entries.some(heavy)).toBe(true);
    expect(boss.entries.some(shard)).toBe(true);
    for (const e of boss.entries.filter((x) => x.type === 'item')) expect(e.ilvlBonus, JSON.stringify(e)).toBe(2);
    for (const [id, def] of bosses) expect(def.loot, id).toBe('core:boss_cinder');
  });

  for (const cls of CLASSES) {
    it(`a level-16 ${cls} walks its first floor to the stairs (seeds 1–3)`, () => {
      const ours = new Set<string>(enemies.map(([id]) => id));
      for (const seed of [1, 2, 3]) {
        const r = playDelve({ cls, hero: { ...newHero(), level: 16 }, dungeon: CINDER, seed, policy: { stopAfter: 1 } });
        expect(r.end.reason, `seed ${seed}: killed by ${r.killer} in ${r.diedIn}`).toBe('left');
        expect(r.floors.map((f) => f.depth), `seed ${seed}`).toEqual([1]);
        // It fought the vault's own creatures there.
        expect(Object.keys(r.taken).some((who) => ours.has(who)), `seed ${seed}: hurt by ${Object.keys(r.taken).join(', ')}`).toBe(true);
      }
    });
  }
});

/** The two enemies each dungeon keeps for its deeper floors, their behaviours, their loot, and the level of a hero who plays depth 2 there. */
const SCHEMERS = [
  { dungeon: 'core:crypt', tag: '#core:crypt_schemers', loot: ['core:foe', 'core:strong_foe'], level: 1, foes: { 'core:grave_clutcher': 'core:lurker', 'core:lidbearer': 'core:warder' } },
  { dungeon: 'core:sunken_mine', tag: '#core:mine_schemers', loot: ['core:foe', 'core:strong_foe'], level: 8, foes: { 'core:shaft_tusker': 'core:charger', 'core:powder_wretch': 'core:bomber' } },
  { dungeon: 'core:thornwood_barrow', tag: '#core:thornwood_schemers', loot: ['core:foe_thornwood'], level: 14, foes: { 'core:burr_knot': 'core:splitter', 'core:sap_tender': 'core:mender' } },
  { dungeon: 'core:cinder_vault', tag: '#core:cinder_schemers', loot: ['core:foe_cinder'], level: 18, foes: { 'core:kiln_ram': 'core:charger', 'core:slag_bloat': 'core:bomber' } },
] as const;

describe('each dungeon has two new enemies on new behaviours', () => {
  const b = bootCore(1);
  const regs = b.world.registries;
  const api = b.core.api;
  const roomsOf = (d: string) => regs.resolve('rooms', regs.get<DungeonDef>('dungeons', d as Id)!.rooms).map((id) => [id, regs.get<RoomDef>('rooms', id)!] as const);
  const packsOf = (room: RoomDef) => [...(room.packs ?? []), ...(room.guardians ?? [])];
  const schemers = new Set<string>(SCHEMERS.flatMap((s) => Object.keys(s.foes)));
  const newRooms = SCHEMERS.flatMap((s) => roomsOf(s.dungeon).filter(([, room]) => packsOf(room).some((p) => regs.resolve('enemies', p.enemies).some((e) => schemers.has(e)))).map(([id, room]) => ({ ...s, id, room })));

  it('exactly the ones of the plan, all six behaviours among them', () => {
    for (const s of SCHEMERS) {
      const ids = regs.resolve('enemies', s.tag as Id);
      expect(Object.fromEntries(ids.map((id) => [id, regs.get<EnemyDef>('enemies', id)!.ai])), s.dungeon).toEqual(s.foes);
    }
    expect(new Set(SCHEMERS.flatMap((s) => Object.values(s.foes)))).toEqual(new Set(Object.values(BEHAVIOUR_AI)));
  });

  it("each is drawn by its own model with no stand-in, brighter than its dungeon's backdrop, named in both languages, and drops its dungeon's loot", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const names = new Set<string>();
    for (const s of SCHEMERS) {
      const back = regs.get<BackdropDef>('backdrops', regs.get<DungeonDef>('dungeons', s.dungeon as Id)!.backdrop)!;
      const brightest = Math.max(...Object.values(back.colors).map(brightness));
      for (const id of Object.keys(s.foes) as Id[]) {
        const e = regs.get<EnemyDef>('enemies', id)!;
        expect(e.sprite, id).toBe(id);
        const m = api.sprites.model(e.sprite);
        expect(m.name, id).toBe(id.slice('core:'.length));
        expect(brightness(bodyColor(m, api.sprites.palette(m, e.palette))) - brightest, `${id} body vs the backdrop`).toBeGreaterThan(40);
        const ru = coreMod.lang!.ru![`enemies.${id.slice('core:'.length)}.name`];
        expect(ru, id).toMatch(/[а-я]/);
        names.add(e.name).add(ru!);
        expect(s.loot as readonly string[], id).toContain(e.loot);
        expect(regs.resolve('enemies', '#core:enemies' as Id), id).toContain(id);
      }
    }
    expect(names.size).toBe(16);
    const small = regs.get<EnemyDef>('enemies', 'core:burr_knot' as Id)!.behaviour!.split!.sprite!;
    expect(small).toBe('core:burr_knot_small');
    expect(regs.ids('sprites')).toContain(small);
    expect(warn).not.toHaveBeenCalled();
  });

  it('none of them is in a room of depth 1 or called by a boss', () => {
    for (const s of SCHEMERS) for (const [id, room] of roomsOf(s.dungeon)) {
      if ((room.minDepth ?? 1) >= 2) continue;
      for (const p of packsOf(room)) for (const e of regs.resolve('enemies', p.enemies)) expect(schemers.has(e), `${id} ${e}`).toBe(false);
    }
    for (const id of regs.ids('bosses')) for (const p of regs.get<BossDef>('bosses', id)!.phases) {
      for (const e of p.summon === undefined ? [] : regs.resolve('enemies', p.summon.enemies)) expect(schemers.has(e), `${id} ${e}`).toBe(false);
    }
  });

  it('two fight rooms a dungeon bring one of them each with its old packs: a warder in front, a mender behind and alone, at most two bombers', () => {
    expect(newRooms.length).toBe(8);
    for (const s of SCHEMERS) {
      const met = newRooms.filter((r) => r.dungeon === s.dungeon).map((r) => r.room.packs!.flatMap((p) => regs.resolve('enemies', p.enemies)).filter((e) => schemers.has(e)));
      expect(met.map((m) => m.length), s.dungeon).toEqual([1, 1]);
      expect(met.flat().sort(), s.dungeon).toEqual(Object.keys(s.foes).sort());
    }
    for (const { id, room } of newRooms) {
      expect(room, id).toMatchObject({ kind: 'fight', minDepth: 2 });
      expect([2, 3], id).toContain(room.weight);
      expect(room.packs!.length, id).toBeGreaterThan(1);
      const k = room.packs!.findIndex((p) => regs.resolve('enemies', p.enemies).some((e) => schemers.has(e)));
      const pack = room.packs![k]!;
      const others = room.packs!.filter((_, i) => i !== k);
      const { ai } = regs.get<EnemyDef>('enemies', regs.resolve('enemies', pack.enemies)[0]!)!;
      if (ai === BEHAVIOUR_AI.warder) for (const o of others) expect(pack.at[1], id).toBeLessThanOrEqual(o.at[0]);
      if (ai === BEHAVIOUR_AI.mender) {
        expect(pack.count, id).toEqual([1, 1]);
        for (const o of others) expect(pack.at[0], id).toBeGreaterThanOrEqual(o.at[1]);
      }
      if (ai === BEHAVIOUR_AI.bomber) expect(pack.count[1], id).toBeLessThanOrEqual(2);
    }
  });

  for (const cls of CLASSES) {
    it(`a ${cls} of the depth's level plays a floor's first room to its door, whichever new one it is`, () => {
      for (const { id, dungeon, level } of newRooms) {
        const d = regs.get<DungeonDef>('dungeons', dungeon as Id)!;
        const pool = roomsOf(dungeon);
        let seed = 1;
        while (generateFloor(d, 2, pool, createRng(seed)).rooms[0]!.def !== id) if (++seed > 500) throw new Error(`no floor starts in ${id}`);
        const r = playDelve({ cls, hero: { ...newHero(), level }, dungeon: dungeon as Id, depth: 2, seed, policy: { stopAfter: 2 } });
        expect(r.rooms.length, `${id}, seed ${seed}: killed by ${r.killer} in room ${r.rooms.length}`).toBeGreaterThan(1);
      }
    });
  }
});

describe("every dungeon's layers", () => {
  const regs = bootCore(1).world.registries;
  const backs = [CRYPT, MINE, THORNWOOD, CINDER].map((id) => [id, regs.get<BackdropDef>('backdrops', regs.get<DungeonDef>('dungeons', id)!.backdrop)!] as const);

  it('all four have a deep, a far, a near one and props, and all differ, in their motifs and in their colours', () => {
    const layers = backs.flatMap(([, b]) => [b.deep, b.far, b.props, b.near]).filter((l): l is Layer => l !== undefined);
    expect(layers).toHaveLength(16);
    expect(new Set(layers.map((l) => l.color)).size).toBe(16);
    // A layer may name a motif twice to have more of it.
    const motifs = layers.map((l) => new Set(l.glyphs));
    expect(new Set(motifs.flatMap((m) => [...m])).size).toBe(motifs.reduce((n, m) => n + m.size, 0));
  });

  it('what is farther off is slower, all beyond the wall slower than the camera; near stands on the ground; none is neon', () => {
    for (const [id, { sky, deep, far, props, near, colors }] of backs) {
      if (sky !== undefined) expect(sky.scroll, id).toBeLessThan(deep!.scroll);
      expect(deep!.scroll, id).toBeLessThan(far!.scroll);
      expect(far!.scroll, id).toBeLessThan(1);
      expect([props!.scroll, near!.scroll], id).toEqual([1, 1]);
      expect(brightness(far!.color), `${id} far`).toBeLessThan(brightness(colors.wall));
      expect(brightness(near!.color), `${id} near`).toBeLessThan(brightness(colors.ground));
      for (const l of [deep!, far!, props!, near!]) for (const c of [l.color, ...Object.values(l.tints ?? {})]) expect(chroma(c), id).toBeLessThan(NEON_LIMIT);
    }
  });

  it('a solid wall has holes to see through, and only a solid one has', () => {
    for (const [id, { solid, props }] of backs) expect(props!.glyphs.some((m) => m.includes(HOLE)), id).toBe(solid);
    expect(backs.map(([, b]) => b.solid)).toEqual([true, false, false, true]);
  });

  it('a view that does not move (a boss fight, its bar and blessings up) still has a foreground, in at least 19 of 20', () => {
    const clip = { x0: 0, y0: SCENE_ROWS.top, x1: 80, y1: SCENE_ROWS.bottom };
    const SPACE = 0x20;
    for (const [id, def] of backs) {
      const b = new DungeonBackdrop();
      b.hudRow = () => true;
      let bare = 0;
      let views = 0;
      for (let seed = 1; seed <= 50; seed++) {
        b.use(def, seed * 7919);
        for (let cam = 0; cam < 1000; cam += 100, views++) {
          const g = new GridBuffer(80, 30);
          b.drawFront(g, cam, clip, () => false);
          if (g.glyph.every((c) => c === SPACE)) bare++;
        }
      }
      expect(bare / views, id).toBeLessThan(0.05);
    }
  });
});

describe("core's data files", () => {
  /** Keys written in a JSON text (strings are read whole, so a colon inside one is not taken for a key's). */
  const keysWritten = (text: string): number => [...text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/g)].filter((m) => m[1] !== undefined).length;
  /** Keys left in what was parsed from it. */
  const keysRead = (v: unknown): number =>
    typeof v !== 'object' || v === null ? 0 : (Array.isArray(v) ? 0 : Object.keys(v).length) + Object.values(v).reduce((n: number, x) => n + keysRead(x), 0);

  it('write no key twice in one object (parsing keeps the last and drops the other without a word)', () => {
    const twice = '{ "a": { "b": "x\\": y", "b": 2 } }';
    expect([keysWritten(twice), keysRead(JSON.parse(twice))]).toEqual([3, 2]);
    const root = 'src/mods/core';
    const files = ['data', 'lang'].flatMap((dir) => readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' }).map((f) => join(root, dir, f))).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(20);
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      expect(keysWritten(text), f).toBe(keysRead(JSON.parse(text)));
    }
  });
});
