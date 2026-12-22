/**
 * Core's starter art: every bundled `.sprite` file reads cleanly and carries what the game relies on (the standard
 * actions per kind of model, a `hit` frame in every attack and cast, attachment points that follow the body),
 * mirrors cleanly, and keeps to the look (named roles, recolours by role, no neon).
 */

import { describe, expect, it } from 'vitest';
import { mirrorModel, parseSprite, type SpriteModel } from '../../src/engine/sprites/index';
import { spriteFiles } from '../../src/mods/core/sprites';
import { BACKDROP, LOOK, LOOK_STRONG, NEON_LIMIT, chroma, type LookColor } from '../../src/mods/core/look';
import corePalettes from '../../src/mods/core/data/palettes/core.json';
import type { Id } from '../../src/sdk/index';
import {
  CREATURE_ACTIONS,
  CREATURE_POINTS,
  DIE_FRAMES,
  HERO_ACTIONS,
  HERO_POINTS,
  STRIKES,
  STRIKE_FRAMES,
  WALK_FRAMES,
  creatureProblems,
  emoticonRows,
  eventFrames,
  frames,
  hitFrames,
  oddGlyphs,
  pointOf,
  sameFrame,
} from './artRules';
import { bootCore } from './boot';

const HEROES = ['warden', 'hexwright'];
const ENEMIES = ['corpse', 'skeleton', 'skeleton_archer', 'bat_swarm', 'cultist', 'rat_pack', 'slime', 'ghost', 'brute', 'mimic', 'briar_hound', 'bramble_crawler', 'thorn_witch', 'mossback', 'cinder_golem', 'slag_hurler', 'ember_adept', 'forge_mite', 'grave_clutcher', 'lidbearer', 'shaft_tusker', 'powder_wretch', 'burr_knot', 'burr_knot_small', 'sap_tender', 'kiln_ram', 'slag_bloat'];
/** Creatures whose `cast` is played too: a charger's and a mender's wind-up, a lurker's rising. */
const CASTING = ['grave_clutcher', 'shaft_tusker', 'sap_tender', 'kiln_ram'];
const BOSSES: Record<string, [number, number]> = { gravelord: [12, 8], deep_maw: [14, 8], thorn_regent: [12, 8], crucible_tyrant: [14, 8] };
/** Allies the heroes' skills call (`core:summon`): creatures like the rest, never hurt for long but drawn to be. */
const SUMMONS = ['shade', 'wisp'];
/** The heroes' sworn companions (`companions`): creatures that both attack and cast (their ability). */
const COMPANIONS = ['shieldbearer', 'lantern_archer'];
const HUB: Record<string, string[]> = {
  smith: ['idle', 'work'],
  alchemist: ['idle', 'work'],
  mentor: ['idle', 'talk'],
  stash_chest: ['idle', 'open', 'close'],
  portal: ['idle', 'use'],
};
const GEAR = ['sword', 'staff', 'shield', 'bow', 'helm', 'aura_elite'];
const PROPS: Record<string, string[]> = {
  arrow: ['idle', 'die'],
  bolt: ['idle', 'die'],
  hazard_mark: ['idle'],
  spear: ['idle', 'die'],
  door: ['idle', 'open', 'close'],
  stairs: ['idle'],
  torch: ['idle'],
  shrine: ['idle', 'use', 'spent'],
  chest: ['idle', 'open', 'opened'],
  campfire: ['idle', 'use'],
};
/** The engine's own fixtures (the fallback block and the Bestiary's test model): not part of the art set. */
const FIXTURES = ['fallback', 'test_dummy'];
/** Held items and the heroes whose actions they play along with, frame for frame. */
/** The event a held item carries where its hero's `hit` is: only the body's `hit` lands a blow. */
const SWING = 'swing';
const HELD: Record<string, string[]> = { sword: ['warden'], shield: ['warden'], bow: ['warden', 'hexwright'], staff: ['hexwright'], helm: ['warden', 'hexwright'] };

/** Body roles must stay muted; `eye`, `glow`, `accent` and `blood` may be strong. */
const MUTED_ROLES = new Set(['body', 'shade', 'cloth', 'metal', 'wood', 'weapon']);

const nameOf = (path: string): string => path.replace(/^sprites\//, '').replace(/\.sprite$/, '');

const parsed = spriteFiles.map((f) => ({ name: nameOf(f.path), text: f.text, ...parseSprite(f.text, f.path) }));
const models = new Map<string, SpriteModel>(parsed.flatMap((p) => (p.model ? [[p.name, p.model] as const] : [])));
const model = (name: string): SpriteModel => {
  const m = models.get(name);
  if (m === undefined) throw new Error(`no model ${name}`);
  return m;
};
const creatures = [...HEROES, ...ENEMIES, ...SUMMONS, ...COMPANIONS, ...Object.keys(BOSSES)];
const artSet = [...creatures, ...Object.keys(HUB), ...GEAR, ...Object.keys(PROPS)];

const hex = (n: number): string => `#${n.toString(16).padStart(6, '0')}`;

describe('core sprite files', () => {
  it('are exactly the art set plus the engine fixtures, and every one parses with no problems', () => {
    expect(parsed.map((p) => p.name).sort()).toEqual([...artSet, ...FIXTURES].sort());
    for (const p of parsed) {
      expect(p.problems, p.name).toEqual([]);
      expect(p.model?.name, p.name).toBe(p.name);
    }
  });

  it('load into core with no problems, along with the palettes and emitters', () => {
    const b = bootCore(1);
    expect(b.core.api.sprites.problems()).toEqual([]);
    const ids = b.world.registries.ids('sprites');
    for (const name of artSet) expect(ids).toContain(`core:${name}`);
    expect(b.world.registries.ids('palettes')).toEqual(['core:base', 'core:frost', 'core:glacial', 'core:plague', 'core:ember', 'core:gilded', 'core:moss', 'core:cinder']);
    expect(b.world.registries.ids('emitters')).toEqual([
      'core:hit_spark',
      'core:blood',
      'core:dust',
      'core:embers',
      'core:magic',
      'core:ooze',
      'core:sweep',
      'core:ward',
      'core:mend',
      'core:daze',
      'core:blessing',
      'core:curse',
      'core:glint',
    ]);
  });
});

describe('the actions each kind of model needs', () => {
  it('heroes have all six standard actions; enemies and bosses idle, walk, attack or cast, hurt and die', () => {
    for (const name of HEROES) for (const a of HERO_ACTIONS) expect(model(name).actions.has(a), `${name} ${a}`).toBe(true);
    for (const name of [...ENEMIES, ...SUMMONS, ...COMPANIONS, ...Object.keys(BOSSES)]) {
      const m = model(name);
      for (const a of CREATURE_ACTIONS) expect(m.actions.has(a), `${name} ${a}`).toBe(true);
      expect(m.actions.has('attack') || m.actions.has('cast'), `${name} attack or cast`).toBe(true);
    }
    for (const name of [...COMPANIONS, ...CASTING]) for (const a of STRIKES) expect(model(name).actions.has(a), `${name} ${a}`).toBe(true);
  });

  it('hub inhabitants and props have their own actions', () => {
    for (const [name, list] of [...Object.entries(HUB), ...Object.entries(PROPS)]) {
      expect([...model(name).actions.keys()].sort(), name).toEqual([...list].sort());
    }
  });

  it('bosses have their larger sizes; the rest of the creatures are 6x4', () => {
    for (const [name, [w, h]] of Object.entries(BOSSES)) expect([model(name).w, model(name).h], name).toEqual([w, h]);
    for (const name of [...HEROES, ...ENEMIES, ...SUMMONS, ...COMPANIONS]) expect([model(name).w, model(name).h], name).toEqual([6, 4]);
  });

  it('every attack and cast lands a hit, after a wind-up and before a recovery', () => {
    for (const name of artSet.filter((n) => !(n in HELD))) {
      const m = model(name);
      for (const s of STRIKES) {
        const a = m.actions.get(s);
        if (a === undefined) continue;
        const hits = hitFrames(a);
        expect(hits.length, `${name} ${s}`).toBeGreaterThan(0);
        if (!creatures.includes(name)) continue;
        expect(hits[0], `${name} ${s}: wind-up before the hit`).toBeGreaterThan(0);
        expect(hits[0], `${name} ${s}: recovery after the hit`).toBeLessThan(a.frames.length - 1);
      }
    }
  });

  it('creatures breathe, walk, strike and fall in frame counts that read', () => {
    const within = (n: number, [lo, hi]: readonly number[], what: string) => {
      expect(n, what).toBeGreaterThanOrEqual(lo!);
      expect(n, what).toBeLessThanOrEqual(hi!);
    };
    for (const name of creatures) {
      const m = model(name);
      const idle = m.actions.get('idle')!;
      expect(idle.frames.length, `${name} idle`).toBeGreaterThanOrEqual(2);
      expect(idle.frames.some((f) => !sameFrame(f, idle.frames[0]!)), `${name} idle moves`).toBe(true);
      within(m.actions.get('walk')!.frames.length, WALK_FRAMES, `${name} walk`);
      for (const s of STRIKES) if (m.actions.has(s)) within(m.actions.get(s)!.frames.length, STRIKE_FRAMES, `${name} ${s}`);
      within(m.actions.get('die')!.frames.length, DIE_FRAMES, `${name} die`);
      expect(m.actions.get('hurt')!.frames.length, `${name} hurt`).toBeGreaterThanOrEqual(1);
    }
  });

  it("the shared creature rules (artRules.ts, which the example mods' models are checked with) find nothing in core's", () => {
    for (const name of [...ENEMIES, ...SUMMONS, ...COMPANIONS, ...Object.keys(BOSSES)]) expect(creatureProblems(model(name)), name).toEqual([]);
  });

  it('a death ends in a remnant on the floor: nothing left in the top half of the last frame', () => {
    for (const name of creatures) {
      const m = model(name);
      const die = m.actions.get('die')!;
      const last = die.frames[die.frames.length - 1]!;
      const top = last.codes.subarray(0, m.w * Math.floor(m.h / 2));
      expect(top.every((c) => c === 0), name).toBe(true);
      expect(last.codes.some((c) => c !== 0), `${name} leaves something`).toBe(true);
    }
  });
});

describe('attachment points', () => {
  it('lie inside the model in every frame', () => {
    for (const [name, m] of models) {
      for (const [, cell] of m.attach) expect(cell.col < m.w && cell.row < m.h, name).toBe(true);
      for (const [a, i, f] of frames(m)) {
        for (const [p, cell] of f.attach) expect(cell.col < m.w && cell.row < m.h, `${name} ${a} ${i + 1} ${p}`).toBe(true);
      }
    }
  });

  it('heroes have hand, offhand, head and back in every frame; other creatures head and feet', () => {
    for (const name of creatures) {
      const m = model(name);
      const needed = HEROES.includes(name) ? HERO_POINTS : CREATURE_POINTS;
      for (const [a, i, f] of frames(m)) for (const p of needed) expect(pointOf(m, f, p), `${name} ${a} ${i + 1} ${p}`).toBeDefined();
    }
  });

  it("a hero's points move with the body: the hand is not where it rests during the swing and the fall", () => {
    for (const name of HEROES) {
      const m = model(name);
      const rest = m.attach.get('hand')!;
      for (const a of ['attack', 'die']) {
        const moved = m.actions.get(a)!.frames.some((f) => {
          const p = pointOf(m, f, 'hand')!;
          return p.col !== rest.col || p.row !== rest.row;
        });
        expect(moved, `${name} ${a}`).toBe(true);
      }
    }
  });

  it('held items play along with their heroes: the same frame count and speed, a swing where the hero hits', () => {
    for (const [item, heroes] of Object.entries(HELD)) {
      const m = model(item);
      for (const [name, a] of m.actions) expect(hitFrames(a), `${item} ${name} has no hit of its own`).toEqual([]);
      for (const hero of heroes) {
        for (const [name, a] of m.actions) {
          const h = model(hero).actions.get(name);
          if (a.frames.length === 1 || h === undefined) continue;
          expect([a.frames.length, a.fps], `${item} ${name} with ${hero}`).toEqual([h.frames.length, h.fps]);
          expect(eventFrames(a, SWING), `${item} ${name} swings with ${hero}`).toEqual(hitFrames(h));
        }
      }
    }
  });

  it("a creature's head point sits on or beside its body in every frame", () => {
    for (const name of creatures) {
      const m = model(name);
      for (const [a, i, f] of frames(m)) {
        const p = pointOf(m, f, 'head')!;
        let near = false;
        for (let r = p.row - 1; r <= p.row + 1; r++) {
          for (let c = p.col - 1; c <= p.col + 1; c++) {
            if (r >= 0 && r < m.h && c >= 0 && c < m.w && f.codes[r * m.w + c] !== 0) near = true;
          }
        }
        expect(near, `${name} ${a} ${i + 1} head at ${p.col},${p.row}`).toBe(true);
      }
    }
  });
});

describe('mirroring', () => {
  it('every model mirrored twice is itself (its character pairs are consistent)', () => {
    for (const [name, m] of models) {
      const back = mirrorModel(mirrorModel(m));
      expect(back.anchor, name).toEqual(m.anchor);
      expect([...back.attach], name).toEqual([...m.attach]);
      for (const [a, i, f] of frames(m)) {
        const g = back.actions.get(a)!.frames[i]!;
        expect(Array.from(g.codes), `${name} ${a} ${i + 1}`).toEqual(Array.from(f.codes));
        expect(Array.from(g.roles), `${name} ${a} ${i + 1}`).toEqual(Array.from(f.roles));
        expect([...g.attach], `${name} ${a} ${i + 1}`).toEqual([...f.attach]);
      }
    }
  });

  it('every glyph of a model that mirrors is mirror-neutral or one of its pairs, so the left-facing copy reads', () => {
    for (const name of artSet) expect(oddGlyphs(model(name)), name).toEqual([]);
  });

  it('no row of any model, in either facing, spells an emoticon', () => {
    for (const [name, m] of models) expect(emoticonRows(m), name).toEqual([]);
  });

  it('a mirrored model swaps the paired characters', () => {
    const left = mirrorModel(model('warden'));
    const row = (m: SpriteModel, r: number): string =>
      String.fromCodePoint(...Array.from(m.actions.get('idle')!.frames[0]!.codes.subarray(r * m.w, (r + 1) * m.w)).map((c) => c || 32));
    expect(row(model('warden'), 2)).toBe(' /[#] ');
    expect(row(left, 2)).toBe(' [#]\\ ');
  });
});

describe('palettes and the look', () => {
  const base = corePalettes.find((p) => p.id === 'base')!;
  const vocabulary = Object.keys(base.roles).sort();

  it('every role a model names is one of the base roles, and every base role is used', () => {
    const used = new Set<string>();
    for (const name of artSet) {
      for (const r of model(name).roles) {
        expect(vocabulary, `${name} role ${r.name}`).toContain(r.name);
        used.add(r.name);
      }
    }
    expect([...used].sort()).toEqual(vocabulary);
  });

  it('every recolour gives a colour for every base role, and for nothing else', () => {
    for (const p of corePalettes) expect(Object.keys(p.roles).sort(), p.id).toEqual(vocabulary);
  });

  it("every model's palettes colour every role it uses", () => {
    for (const name of artSet) {
      const m = model(name);
      const usedRoles = new Set<number>();
      for (const [, , f] of frames(m)) f.roles.forEach((r, k) => f.codes[k] !== 0 && usedRoles.add(r));
      for (const r of usedRoles) expect(r, `${name} role index ${r}`).toBeLessThan(m.roles.length);
      expect(m.palettes.length, name).toBeGreaterThan(0);
    }
  });

  it('no look colour is neon except blood and magic; backdrops stay dimmer than any creature body', () => {
    for (const [key, color] of Object.entries(LOOK) as [LookColor, number][]) {
      if (LOOK_STRONG.includes(key)) continue;
      expect(chroma(color), `${key} ${hex(color)}`).toBeLessThan(NEON_LIMIT);
    }
    for (const [key, color] of Object.entries(BACKDROP)) expect(chroma(color), key).toBeLessThan(NEON_LIMIT);
  });

  it('creature bodies, clothes, metal, wood and weapons are muted in every palette; only eyes, glow, accent and blood may burn', () => {
    for (const name of artSet) {
      const m = model(name);
      for (const p of m.palettes) {
        m.roles.forEach((r, i) => {
          if (MUTED_ROLES.has(r.name)) expect(chroma(p.colors[i]!), `${name} ${p.name} ${r.name} ${hex(p.colors[i]!)}`).toBeLessThan(NEON_LIMIT);
        });
      }
    }
    for (const p of corePalettes) {
      for (const [role, color] of Object.entries(p.roles)) {
        if (MUTED_ROLES.has(role)) expect(chroma(parseInt(color.slice(1), 16)), `${p.id} ${role}`).toBeLessThan(NEON_LIMIT);
      }
    }
  });

  it('the core palettes recolour any model by role name', () => {
    const b = bootCore(1);
    const skeleton = b.core.api.sprites.model('core:skeleton' as Id);
    const frost = b.core.api.sprites.palette(skeleton, 'core:frost');
    const body = skeleton.roles.findIndex((r) => r.name === 'body');
    expect(hex(frost[body]!)).toBe(corePalettes.find((p) => p.id === 'frost')!.roles.body);
  });
});
