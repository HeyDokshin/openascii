/**
 * Core's later dungeons as data: Thornwood Barrow's creatures and bosses resolve their models and palettes with no
 * stand-in, its rooms' packs name enemies that exist, its backdrop stays behind its creatures, its numbers start
 * where the Sunken Mine's depth 4 is, and a level-12 hero of either class walks its first floor to the stairs.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { depthScale } from '../../src/mods/core/game/damage';
import type { BackdropDef, DungeonDef, EnemyDef, RoomDef } from '../../src/mods/core/game/defs';
import type { BossDef } from '../../src/mods/core/game/bosses';
import { newHero } from '../../src/mods/core/game/hero';
import type { Id, SpriteModel } from '../../src/sdk/index';
import { bootCore } from './boot';
import { CLASSES, playDelve } from './bot';

afterEach(() => vi.restoreAllMocks());

const THORNWOOD = 'core:thornwood_barrow' as Id;
const MINE = 'core:sunken_mine' as Id;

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
    expect(rooms.length).toBe(12);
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
