/**
 * The layered scene: the far and near layers' painter (`delve/layers.ts`, pure), their schema, and the delve's
 * backdrop with both — the near layer never covers what the fight, the loot, the numbers or the HUD show.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { GridBuffer } from '../../src/engine/grid';
import { DungeonBackdrop, SCENE_ROWS } from '../../src/mods/core/delve/backdrop';
import { BOSS, FIGHTER, type Boss, type Fighter } from '../../src/mods/core/delve/components';
import { delveContext } from '../../src/mods/core/delve/context';
import { createHud } from '../../src/mods/core/delve/hud';
import { createLayer } from '../../src/mods/core/delve/layers';
import { BackdropDefSchema, type BackdropDef, type DungeonDef, type EnemyDef, type Layer } from '../../src/mods/core/game/defs';
import { LOOK } from '../../src/mods/core/look';
import type { ClipRect, Id } from '../../src/sdk/index';
import { bootCore } from './boot';

const CLIP: ClipRect = { x0: 0, y0: SCENE_ROWS.top, x1: 80, y1: SCENE_ROWS.bottom };
const SPACE = 0x20;

const layer = (over: Partial<Layer> = {}): Layer => ({ glyphs: ['ABCD\nE  F'], density: 0.5, color: 0x202020, rows: [[5, 8]], scroll: 0.5, gap: 2, ...over });

/** The layer alone on a blank grid, as text rows. */
function picture(def: Layer, camX: number, o: { seed?: number; still?: boolean; clip?: ClipRect } = {}): string[] {
  const l = createLayer();
  l.use(def, o.seed ?? 7);
  const g = new GridBuffer(80, 30);
  l.draw(g, camX, o.clip ?? CLIP, o.still ?? false);
  return Array.from({ length: g.rows }, (_, y) => String.fromCodePoint(...g.glyph.subarray(y * g.cols, (y + 1) * g.cols)));
}

describe('a layer', () => {
  it('scrolls at its share of the camera: 40 columns move a 0.5 layer 20 and a 1.5 one 60; still, both move 40', () => {
    for (const [scroll, still, moved] of [[0.5, false, 20], [1.5, false, 60], [0.5, true, 40], [1.5, true, 40]] as const) {
      const def = layer({ scroll });
      const from = picture(def, 100, { still });
      const to = picture(def, 140, { still });
      expect(from[7]!.trim(), `${scroll}`).not.toBe('');
      expect(to[7]!.slice(0, 80 - moved), `${scroll} ${still}`).toBe(from[7]!.slice(moved));
      expect(to[8]!.slice(0, 80 - moved), `${scroll} ${still}`).toBe(from[8]!.slice(moved));
    }
  });

  it('the same seed draws the same; another seed does not', () => {
    expect(picture(layer(), 33)).toEqual(picture(layer(), 33));
    expect(picture(layer(), 33, { seed: 8 })).not.toEqual(picture(layer(), 33));
  });

  it('motifs are whole, at the left and right edge as the camera moves by 1 and left of the world too', () => {
    const def = layer({ scroll: 1, density: 1 });
    const clip = { ...CLIP, x0: 3, x1: 40 };
    const world = new Map<number, string>();
    for (let cam = -60; cam < 60; cam++) {
      const rows = picture(def, cam, { clip });
      expect(rows[7]!.slice(0, 3) + rows[7]!.slice(40), `cam ${cam}`).toBe(' '.repeat(43));
      for (let x = clip.x0; x < clip.x1; x++) {
        // A world column looks the same wherever on the screen it stands, the edges included.
        const seen = rows[7]![x]! + rows[8]![x]!;
        expect(world.get(cam + x) ?? seen, `cam ${cam} column ${x}`).toBe(seen);
        world.set(cam + x, seen);
      }
    }
    const columns = [...world.keys()].sort((a, b) => a - b).map((k) => world.get(k)!);
    const top = columns.map((c) => c[0]).join('');
    expect(top.match(/ABCD/g)!.length).toBeGreaterThan(15);
    // Nothing but whole motifs with a blank column between them, inside the edges of what was looked at.
    expect(top.replace(/^[^ ]*/, '').replace(/[^ ]*$/, '')).toMatch(/^( +ABCD(?= ))* *$/);
    expect(columns.map((c) => c[1]).join('')).toContain('E  F');
  });

  it('a motif stands on the last row of the first band tall enough for it, and leaves taken cells and its spaces alone', () => {
    const rows = picture(layer({ glyphs: ['A', 'B\nB\nB'], density: 1, rows: [[3, 4], [12, 17]] }), 0);
    const used = (ch: string): number[] => rows.flatMap((r, y) => (r.includes(ch) ? [y] : []));
    expect(used('A')).toEqual([4]);
    expect(used('B')).toEqual([15, 16, 17]);
    const l = createLayer();
    l.use(layer({ density: 1 }), 7);
    const g = new GridBuffer(80, 30);
    g.clear(0x2e);
    l.draw(g, 0, CLIP, false, (_col, row) => row === 7);
    expect([...g.glyph.subarray(7 * 80, 8 * 80)].every((c) => c === 0x2e)).toBe(true);
    expect(String.fromCodePoint(...g.glyph.subarray(8 * 80, 9 * 80))).toContain('E..F');
    l.use(undefined, 7);
    const blank = new GridBuffer(80, 30);
    l.draw(blank, 0, CLIP, false);
    expect(blank.glyph.every((c) => c === SPACE)).toBe(true);
  });
});

describe("a backdrop's layers as data", () => {
  const ok = (o: object): boolean => BackdropDefSchema.safeParse(o).success;
  const far = layer();
  const near = layer({ rows: [[1, 2], [20, 23]], scroll: 1.5 });

  it('reads both, and neither is needed', () => {
    expect(ok({ far, near })).toBe(true);
    const plain = BackdropDefSchema.parse({});
    expect([plain.far, plain.near]).toEqual([undefined, undefined]);
  });

  it.each([
    ['a near layer on the hazards\' row', { near: { ...near, rows: [[19, 21]] } }],
    ['a near layer where numbers float', { near: { ...near, rows: [[1, 3]] } }],
    ['a near layer slower than the camera', { near: { ...near, scroll: 0.5 } }],
    ['a near layer over three times as fast', { near: { ...near, scroll: 3.5 } }],
    ['a far layer faster than the camera', { far: { ...far, scroll: 1.5 } }],
    ['a far layer below the floor line', { far: { ...far, rows: [[16, 20]] } }],
    ['a band upside down', { far: { ...far, rows: [[8, 5]] } }],
    ['no motif', { far: { ...far, glyphs: [] } }],
    ['nine motifs', { far: { ...far, glyphs: Array.from({ length: 9 }, () => 'A') } }],
    ['a blank motif', { far: { ...far, glyphs: [' \n '] } }],
    ['a motif of sixteen lines', { near: { ...near, rows: [[1, 2], [20, 23]], glyphs: [Array(16).fill('A').join('\n')] } }],
    ['a motif too tall for its rows', { far: { ...far, glyphs: ['A\nA\nA\nA\nA'] } }],
    ['a motif twenty-five cells wide', { far: { ...far, glyphs: ['A'.repeat(25)] } }],
    ['props that slide along the wall', { props: { ...far, scroll: 0.5 } }],
    ['props below the floor line', { props: { ...far, scroll: 1, rows: [[16, 20]] } }],
    ['a tint for two characters', { far: { ...far, tints: { AB: '#202020' } } }],
    ['a tab in a motif', { far: { ...far, glyphs: ['A\tB'] } }],
    ['a density over 1', { far: { ...far, density: 1.1 } }],
  ])('refuses %s', (_what, o) => expect(ok(o)).toBe(false));
});

describe('the backdrop with its layers', () => {
  it('a backdrop without far and near is drawn as before (the one of the example pack, its layers taken off)', () => {
    const [def] = JSON.parse(readFileSync('examples/mods/example-pack/data/backdrops/hollow.json', 'utf8')) as Record<string, unknown>[];
    const { far: _far, near: _near, ...plain } = def!;
    const b = new DungeonBackdrop();
    b.use(BackdropDefSchema.parse(plain), 7);
    const h = createHash('sha256');
    for (const cam of [0, 1, 137, -20]) {
      const g = new GridBuffer(80, 30);
      b.draw(g, cam, CLIP);
      b.drawFront(g, cam, CLIP, () => false);
      h.update(g.glyph).update(g.fg).update(g.bg);
    }
    // Taken from the game as it was before backdrops had layers.
    expect(h.digest('hex')).toBe('23e31fc1630db3963802eee837de42060e0b6a08206f50123bbd76a0cb9062e0');
  });

  const boot = bootCore(1);
  const regs = boot.world.registries;
  const { api } = boot.core;
  const ctx = delveContext(boot.core);
  createHud(boot.core); // tells the backdrop which rows it writes over
  ctx.scene.clip = CLIP;

  /** A model standing at world column `x`, its anchor on row `y`. */
  const place = (sprite: Id, x: number, y: number) => {
    const m = api.sprites.model(sprite);
    const inst = ctx.scene.add(m, api.sprites.palette(m));
    inst.x = x;
    inst.y = y;
    return inst;
  };

  for (const dungeon of ['core:crypt', 'core:sunken_mine', 'core:thornwood_barrow', 'core:cinder_vault'] as Id[]) {
    it(`the near layer never covers the fight in ${dungeon}, wherever the camera is`, () => {
      const def = regs.get<DungeonDef>('dungeons', dungeon)!;
      const back = regs.get<BackdropDef>('backdrops', def.backdrop)!;
      const { scene, backdrop } = ctx;
      scene.clear();
      ctx.loot.clear();
      backdrop.use(back, 11);
      const foes = regs.ids('enemies').slice(0, 8).map((id) => regs.get<EnemyDef>('enemies', id)!.sprite);
      const cast = [place('core:warden' as Id, 0, 18), ...foes.map((s) => place(s, 0, 18)), place('core:hazard_mark' as Id, 0, 19)];
      const boss = place('core:gravelord' as Id, 0, 18);
      const drop = ctx.loot.take()!;
      Object.assign(drop, { glyph: 0x24, fg: LOOK.torch });

      const before = new Uint32Array(80 * 30);
      const beforeFg = new Uint32Array(80 * 30);
      let mask: Uint8Array = new Uint8Array(0);
      const front = backdrop.drawFront.bind(backdrop);
      const spy = vi.spyOn(backdrop, 'drawFront').mockImplementation((g, cam, clip, taken) => {
        before.set(g.glyph);
        beforeFg.set(g.fg);
        mask = Uint8Array.from({ length: 80 * 30 }, (_, i) => Number(taken(i % 80, Math.floor(i / 80))));
        front(g, cam, clip, taken);
      });
      const bossEntity = boot.world.entities.create();
      /** Rows the near layer drew on over all the camera's places. */
      const run = (): Set<number> => {
        const rows = new Set<number>();
        for (let k = 0; k < 400; k++) {
          scene.camX = k;
          cast.forEach((c, i) => (c.x = k + 4 + i * 7));
          // The boss falls in through the top rows, a row a column, again and again.
          boss.x = k + 60;
          boss.dy = -(k % 19);
          drop.x = k + 30;
          scene.particles.clear();
          scene.particles.text('123!', k + (k % 70), 3, LOOK.blood, 60);
          const g = new GridBuffer(80, 30);
          scene.draw(g);
          for (let i = 0; i < g.glyph.length; i++) {
            if (g.glyph[i] === before[i] && g.fg[i] === beforeFg[i]) continue;
            expect(mask[i], `camera ${k}, cell ${i % 80},${Math.floor(i / 80)}`).toBe(0);
            rows.add(Math.floor(i / 80));
          }
        }
        return rows;
      };
      try {
        const free = [...run()].sort((a, b) => a - b);
        // It is there: over the ceiling and below the feet, and nowhere between.
        expect(free.filter((y) => y > 2)).toEqual([20, 21, 22]);
        expect(free.filter((y) => y <= 2)).toEqual([1, 2]);
        // With blessings and a boss's bar up, their two rows are left alone.
        ctx.blessings[0]!.active = true;
        Object.assign(boot.world.entities.component<Boss>(BOSS).add(bossEntity), { awake: true });
        boot.world.entities.component<Fighter>(FIGHTER).add(bossEntity);
        expect([...run()].sort((a, b) => a - b)).toEqual([20, 21, 22]);
        ctx.blessings[0]!.active = false;
        expect([...run()].sort((a, b) => a - b)).toEqual([1, 20, 21, 22]);
      } finally {
        spy.mockRestore();
        ctx.blessings[0]!.active = false;
        boot.world.entities.destroy(bossEntity);
      }
    });
  }

  describe('a solid wall', () => {
    const full = (ch: string, scroll: number): Partial<Layer> & object => layer({ glyphs: [Array(15).fill(ch.repeat(24)).join('\n')], density: 1, gap: 0, rows: [[3, 17]], scroll });
    const wall = {
      solid: true,
      wallDensity: 0,
      masonry: { course: 3, brick: 8 },
      props: layer({ glyphs: ['##########\n#□□□□□□□□#\n#□□□□□□□□#\n##########'], density: 1, gap: 12, rows: [[6, 9]], scroll: 1, tints: { '#': 0x303030 } }),
    };
    const draw = (def: object, cam: number, still = false): string[] => {
      const b = new DungeonBackdrop();
      b.use(BackdropDefSchema.parse(def), 5);
      b.still = still;
      const g = new GridBuffer(80, 30);
      b.draw(g, cam, CLIP);
      return Array.from({ length: g.rows }, (_, y) => String.fromCodePoint(...g.glyph.subarray(y * g.cols, (y + 1) * g.cols)));
    };

    it('shows what is beyond it only through its holes, the far layer before the deep one', () => {
      const both = draw({ ...wall, deep: full('D', 0.2), far: full('F', 0.5) }, 37);
      const deep = draw({ ...wall, deep: full('D', 0.2) }, 37);
      const none = draw(wall, 37);
      expect(both.join('')).not.toContain('D');
      expect(deep.map((r) => r.replaceAll('D', 'F'))).toEqual(both);
      expect(both.flatMap((r, y) => (r.includes('F') ? [y] : []))).toEqual([7, 8]);
      // Outside the holes nothing changed; inside there was nothing, no brick either.
      expect(both.map((r) => r.replaceAll('F', ' '))).toEqual(none);
      expect(both[7]).toMatch(/#F{8}#/);
      expect(none.join('')).not.toContain('□');
    });

    it('its holes move with the bricks while what they show moves slower', () => {
      const far = layer({ glyphs: ['0123456789abcdefghijklmn\n0123456789abcdefghijklmn'], density: 1, gap: 0, rows: [[7, 8]], scroll: 0.5 });
      const at = (cam: number, still = false): [number, string] => {
        const row = draw({ ...wall, far }, cam, still)[7]!;
        const x = row.indexOf('#', 30);
        const start = /^#[^#]{8}#/.test(row.slice(x)) ? x : row.indexOf('#', x + 1);
        return [start, row.slice(start + 1, start + 9)];
      };
      const [x0, seen0] = at(100);
      const [x1, seen1] = at(104);
      expect(x1).toBe(x0 - 4);
      // The hole went 4 columns left and the picture 2: two columns more of its left side show.
      expect(seen1.slice(2)).toBe(seen0.slice(0, 6));
      expect(at(104, true)[1]).toBe(at(100, true)[1]);
    });

    it('a torch is given bare wall, at most 14 columns away', () => {
      const b = new DungeonBackdrop();
      const def = BackdropDefSchema.parse(wall);
      b.use(def, 5);
      const g = new GridBuffer(400, 30);
      b.draw(g, 0, { ...CLIP, x1: 400 });
      let moved = 0;
      for (let x = 20; x < 380; x++) {
        const at = b.wallNear(x);
        expect(Math.abs(at - x)).toBeLessThanOrEqual(14);
        expect(String.fromCodePoint(...g.glyph.subarray(6 * 400 + at - 2, 6 * 400 + at + 3)), `${x}`).not.toContain('#');
        if (at !== x) moved++;
      }
      expect(moved).toBeGreaterThan(50);
    });
  });

  it('the far layer keeps out of the footprint cleared for a boss', () => {
    const back = BackdropDefSchema.parse({ wallDensity: 0, far: layer({ glyphs: ['AAAAAA\nAAAAAA\nAAAAAA\nAAAAAA\nAAAAAA\nAAAAAA'], density: 1, rows: [[12, 17]] }) });
    const b = new DungeonBackdrop();
    b.use(back, 3);
    ctx.scene.clear();
    const boss = place('core:gravelord' as Id, 40, 18);
    const count = (): number => {
      const g = new GridBuffer(80, 30);
      b.draw(g, 0, CLIP);
      const x0 = 40 - boss.model.anchor.col;
      let n = 0;
      for (let y = 12; y < 18; y++) for (let x = x0; x < x0 + boss.model.w; x++) if (g.glyph[y * 80 + x] === 0x41) n++;
      return n;
    };
    expect(count()).toBeGreaterThan(0);
    b.shade = boss;
    expect(count()).toBe(0);
  });
});
