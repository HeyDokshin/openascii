import { describe, expect, it } from 'vitest';
import { SPRITE_LIMITS, STANDARD_ACTIONS } from '../../../src/engine/sprites/model';
import { fallbackModel, parseSprite } from '../../../src/engine/sprites/parse';

const SKELETON = `sprite skeleton
size 6 4
anchor 3 3            # column and row of the feet, for placement

palette default
  b bone   #d8d2c0
  e eyes   #ff5040
  w weapon #9aa0a8

action idle  fps 3  loop
--- art
  .-.
 (o o)
  |=|\\
  / \\
--- colour
  bbb
 beeeb
  bbbw
  b b
--- art
  .-.
 (o o)
  |=|/
  / \\
--- colour
  bbb
 beeeb
  bbbw
  b b

action attack  fps 10  hit 2
--- art
  .-.
 (o o)
  |=|\\
  / \\
--- art
  .-.
 (o o)
  |=|/
  / \\
`;

const MIN = (extra = '') => `sprite t\npalette p\n  a main #112233\naction idle fps 2 loop\n--- art\nab\ncd\n${extra}`;
const cps = (s: string): number[] => Array.from(s).map((c) => c.codePointAt(0)!);

describe('parseSprite — the format example', () => {
  const { model, problems } = parseSprite(SKELETON, 'skeleton.sprite');

  it('parses cleanly into the declared shape', () => {
    expect(problems).toEqual([]);
    expect(model).not.toBeNull();
    expect([model!.name, model!.w, model!.h]).toEqual(['skeleton', 6, 4]);
    expect(model!.anchor).toEqual({ col: 3, row: 3 });
    expect(model!.roles.map((r) => r.letter)).toEqual(['b', 'e', 'w']);
    expect(model!.roles.map((r) => r.name)).toEqual(['bone', 'eyes', 'weapon']);
    expect(Array.from(model!.palettes[0]!.colors)).toEqual([0xd8d2c0, 0xff5040, 0x9aa0a8]);
  });

  it('has two idle frames with padded art and roles', () => {
    const idle = model!.actions.get('idle')!;
    expect([idle.fps, idle.loop, idle.frames.length]).toEqual([3, true, 2]);
    const f = idle.frames[0]!;
    expect(f.codes.length).toBe(24);
    expect(Array.from(f.codes.subarray(0, 6))).toEqual([0, 0, 46, 45, 46, 0]);
    expect(Array.from(f.roles.subarray(6, 12))).toEqual([0, 0, 1, 1, 1, 0]); // " beeeb"
    expect(f.roles[12 + 5]).toBe(2); // 'w'
  });

  it('turns `hit 2` into a hit event on frame index 1', () => {
    const attack = model!.actions.get('attack')!;
    expect(attack.frames.map((fr) => fr.events)).toEqual([[], ['hit']]);
    expect(attack.loop).toBe(false);
    expect(attack.fps).toBe(10);
  });

  it('has default mirror pairs both ways', () => {
    expect(model!.mirror).toBe(true);
    expect(model!.pairs.get(47)).toBe(92);
    expect(model!.pairs.get(92)).toBe(47);
    expect(model!.pairs.get(40)).toBe(41);
  });
});

describe('parseSprite — art rules', () => {
  it('pads short rows right and missing rows at the bottom; space is blank', () => {
    const { model, problems } = parseSprite(MIN(), 'a.sprite');
    expect(problems).toEqual([]);
    const f = model!.actions.get('idle')!.frames[0]!;
    expect(Array.from(f.codes)).toEqual([...cps('ab').concat([0, 0, 0, 0]), ...cps('cd').concat([0, 0, 0, 0]), ...new Array(12).fill(0)]);
  });

  it('colour layer is optional: everything uses role 0; `.` and space inherit role 0', () => {
    const { model } = parseSprite(
      'sprite t\npalette p\n  a main #112233\n  b alt #445566\naction idle\n--- art\nxyz\n--- colour\n.b \n',
      't.sprite',
    );
    const f = model!.actions.get('idle')!.frames[0]!;
    expect(Array.from(f.roles.subarray(0, 3))).toEqual([0, 1, 0]);
    const { model: m2 } = parseSprite('sprite t\npalette p\n  a main #112233\n  b alt #445566\naction idle\n--- art\nxyz\n', 't.sprite');
    expect(Array.from(m2!.actions.get('idle')!.frames[0]!.roles)).toEqual(new Array(24).fill(0));
  });

  it('splits non-ASCII art into code points, not UTF-16 units', () => {
    const { model, problems } = parseSprite(MIN().replace('ab\n', 'é☠😀\n'), 'a.sprite');
    expect(problems).toEqual([]);
    expect(Array.from(model!.actions.get('idle')!.frames[0]!.codes.subarray(0, 4))).toEqual([0xe9, 0x2620, 0x1f600, 0]);
  });

  it('treats # as art inside a block and a comment outside', () => {
    const { model, problems } = parseSprite('# header comment\n' + MIN().replace('ab\n', '#a#\n'), 'a.sprite');
    expect(problems).toEqual([]);
    expect(Array.from(model!.actions.get('idle')!.frames[0]!.codes.subarray(0, 3))).toEqual([35, 97, 35]);
  });

  it('keeps leading blank rows and drops trailing ones', () => {
    const { model, problems } = parseSprite(MIN().replace('ab\ncd\n', '\nab\n\n\n'), 'a.sprite');
    expect(problems).toEqual([]);
    const f = model!.actions.get('idle')!.frames[0]!;
    expect(f.codes[0]).toBe(0);
    expect(f.codes[6]).toBe(97);
  });
});

describe('parseSprite — hand-made mistakes', () => {
  it('accepts CRLF, lone CR and a BOM without problems', () => {
    const crlf = '\ufeff' + SKELETON.replace(/\n/g, '\r\n');
    const r = parseSprite(crlf, 'x.sprite');
    expect(r.problems).toEqual([]);
    expect(r.model!.actions.get('idle')!.frames.length).toBe(2);
    expect(parseSprite(SKELETON.replace(/\n/g, '\r'), 'x.sprite').problems).toEqual([]);
  });

  it('reports a tab in a picture row with its line and still builds the model', () => {
    const src = MIN().replace('ab\n', 'a\tb\n');
    const { model, problems } = parseSprite(src, 'tab.sprite');
    expect(model).not.toBeNull();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ file: 'tab.sprite', line: 6 });
    expect(problems[0]!.message).toMatch(/tab/i);
    expect(Array.from(model!.actions.get('idle')!.frames[0]!.codes.subarray(0, 3))).toEqual([97, 0, 98]);
  });

  it('allows tabs between directive words', () => {
    const { problems } = parseSprite('sprite\tt\npalette\tp\n\ta\tmain\t#112233\naction\tidle\tfps\t2\n--- art\nab\n', 'a.sprite');
    expect(problems).toEqual([]);
  });

  it('ragged rows: shorter ones pad silently, longer ones are cut with a problem at their line', () => {
    const { model, problems } = parseSprite(MIN().replace('ab\n', 'abcdefghi\nq\n'), 'r.sprite');
    expect(model).not.toBeNull();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ line: 6 });
    expect(problems[0]!.message).toMatch(/wider/);
    const f = model!.actions.get('idle')!.frames[0]!;
    expect(Array.from(f.codes.subarray(0, 6))).toEqual(cps('abcdef'));
    expect(f.codes[6]).toBe(113);
  });

  it('frame taller than declared: problem on the first extra line, model survives', () => {
    const { model, problems } = parseSprite(MIN('1\n2\n3\n'), 'tall.sprite'); // rows: ab cd 1 2 3 → 5 rows, h = 4
    expect(model).not.toBeNull();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ file: 'tall.sprite', line: 10 });
    expect(problems[0]!.message).toMatch(/tall/);
    expect(model!.actions.get('idle')!.frames[0]!.codes.length).toBe(24);
  });

  it('unknown role letter in the colour layer: problem at its row, role 0 used', () => {
    const src = 'sprite t\npalette p\n  a main #112233\n  b alt #445566\naction idle\n--- art\nxyz\nxyz\n--- colour\nabz\naab\n';
    const { model, problems } = parseSprite(src, 'role.sprite');
    expect(model).not.toBeNull();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ file: 'role.sprite', line: 10 });
    expect(problems[0]!.message).toMatch(/'z'/);
    expect(Array.from(model!.actions.get('idle')!.frames[0]!.roles.subarray(0, 3))).toEqual([0, 1, 0]);
  });

  it('a colour layer with no art, or a second colour layer, is a problem', () => {
    const a = parseSprite(MIN('--- colour\naa\n--- colour\naa\n'), 'c.sprite');
    expect(a.model).not.toBeNull();
    expect(a.problems.map((p) => p.line)).toEqual([10]);
    const b = parseSprite('sprite t\npalette p\n  a main #112233\naction idle\n--- colour\naa\n--- art\nab\n', 'c.sprite');
    expect(b.problems[0]!.line).toBe(5);
  });

  it('rejects a size beyond the limits (17×4) with a problem and no model', () => {
    const r = parseSprite(MIN().replace('sprite t\n', 'sprite t\nsize 17 4\n'), 'big.sprite');
    expect(r.model).toBeNull();
    expect(r.problems[0]).toMatchObject({ file: 'big.sprite', line: 2 });
    expect(parseSprite(MIN().replace('sprite t\n', 'sprite t\nsize 16 8\n'), 'ok.sprite').model).not.toBeNull();
    expect(parseSprite(MIN().replace('sprite t\n', 'sprite t\nsize 0 4\n'), 'z.sprite').model).toBeNull();
  });

  it('rejects a file larger than maxBytes, and never reads a UTF-8 oversize as small', () => {
    const big = MIN() + '# ' + 'x'.repeat(SPRITE_LIMITS.maxBytes);
    const r = parseSprite(big, 'huge.sprite');
    expect(r.model).toBeNull();
    expect(r.problems[0]!.message).toMatch(/larger/);
    const multi = MIN() + '# ' + 'é'.repeat(SPRITE_LIMITS.maxBytes / 2 + 10);
    expect(parseSprite(multi, 'huge2.sprite').model).toBeNull();
  });

  it('requires an idle action', () => {
    const r = parseSprite(MIN().replace('action idle', 'action walk'), 'noidle.sprite');
    expect(r.model).toBeNull();
    expect(r.problems.some((p) => /idle/.test(p.message))).toBe(true);
  });

  it('frames past maxFrames and actions past maxActions are ignored with a problem', () => {
    const many = MIN() + '--- art\nx\n'.repeat(SPRITE_LIMITS.maxFrames);
    const r = parseSprite(many, 'f.sprite');
    expect(r.model!.actions.get('idle')!.frames.length).toBe(SPRITE_LIMITS.maxFrames);
    expect(r.problems.length).toBeGreaterThan(0);
    let acts = MIN();
    for (let i = 0; i < SPRITE_LIMITS.maxActions + 2; i++) acts += `action a${i}\n--- art\nx\n`;
    const r2 = parseSprite(acts, 'a.sprite');
    expect(r2.model!.actions.size).toBe(SPRITE_LIMITS.maxActions);
  });

  it('reports unknown directives, bad numbers, duplicate actions and bad hit frames', () => {
    const src = MIN().replace('palette p', 'wibble 1\npalette p') + 'action walk fps x\n--- art\nz\naction walk\n--- art\nq\naction hurt hit 3\n--- art\nh\n';
    const { model, problems } = parseSprite(src, 'm.sprite');
    expect(model).not.toBeNull();
    const msgs = problems.map((p) => `${p.line}:${p.message}`).join('\n');
    expect(msgs).toMatch(/2:unknown directive 'wibble'/);
    expect(msgs).toMatch(/fps needs/);
    expect(msgs).toMatch(/duplicate action 'walk'/);
    expect(msgs).toMatch(/'hit 3'/);
    expect(model!.actions.get('walk')!.frames[0]!.codes[0]).toBe(122); // the first walk wins
    expect(model!.actions.get('walk')!.fps).toBe(8);
  });

  it('bad palette colours and missing roles in extra palettes are problems', () => {
    const src = 'sprite t\npalette p\n  a main #112233\n  b alt #445566\npalette q\n  a main #fff\n  c odd #123456\n  d bad #12\naction idle\n--- art\nab\n';
    const { model, problems } = parseSprite(src, 'p.sprite');
    expect(model!.palettes.map((p) => p.name)).toEqual(['p', 'q']);
    expect(Array.from(model!.palettes[1]!.colors)).toEqual([0xffffff, 0xffffff]);
    expect(problems.map((p) => p.line).sort()).toEqual([5, 7, 8]);
  });

  it('works without a palette or a sprite line, with problems', () => {
    const { model, problems } = parseSprite('action idle\n--- art\nab\n', 'dir/ghost.sprite');
    expect(model!.name).toBe('ghost');
    expect(model!.roles).toHaveLength(1);
    expect(model!.palettes).toHaveLength(1);
    expect(problems).toHaveLength(2);
  });
});

describe('parseSprite — header details', () => {
  it('reads anchor, nomirror, pair, model-level and frame-level attach, events', () => {
    const src = [
      'sprite t', 'size 8 5', 'anchor 4 4', 'nomirror', 'pair 1 2', 'attach hand 5 2',
      'palette p', '  a main #112233 # comment',
      'action idle', '--- art', 'x',
      'action attack fps 9 loop',
      '--- art', 'ab', 'attach hand 6 1', 'event step', 'event step',
      '--- art', 'cd',
    ].join('\n');
    const { model, problems } = parseSprite(src, 'h.sprite');
    expect(problems).toEqual([]);
    expect([model!.w, model!.h, model!.mirror]).toEqual([8, 5, false]);
    expect(model!.anchor).toEqual({ col: 4, row: 4 });
    expect(model!.attach.get('hand')).toEqual({ col: 5, row: 2 });
    expect(model!.pairs.size).toBe(0);
    const [f0, f1] = model!.actions.get('attack')!.frames;
    expect(f0!.attach.get('hand')).toEqual({ col: 6, row: 1 });
    expect(f0!.events).toEqual(['step']);
    expect(f1!.attach.size).toBe(0);
  });

  it('adds user pairs both ways and defaults the anchor to bottom centre', () => {
    const { model } = parseSprite(MIN().replace('palette p', 'pair < #\npalette p'), 'h.sprite');
    expect(model!.pairs.get(60)).toBe(35);
    expect(model!.pairs.get(35)).toBe(60);
    expect(model!.anchor).toEqual({ col: 3, row: 3 });
  });

  it('clamps an anchor or rejects an attach point outside the model, with a problem', () => {
    const a = parseSprite(MIN().replace('palette p', 'anchor 9 9\nattach hand 7 0\npalette p'), 'h.sprite');
    expect(a.model!.anchor).toEqual({ col: 5, row: 3 });
    expect(a.model!.attach.size).toBe(0);
    expect(a.problems.map((p) => p.line).sort()).toEqual([2, 3]);
  });

  it('does not let `size` move after an action started', () => {
    const { model, problems } = parseSprite(MIN('size 9 9\n'), 's.sprite');
    expect(model!.w).toBe(6);
    expect(problems.length).toBeGreaterThan(0);
  });

  it('exports the standard action names', () => {
    expect([...STANDARD_ACTIONS]).toEqual(['idle', 'walk', 'attack', 'cast', 'hurt', 'die']);
  });
});

describe('parseSprite — robustness', () => {
  it('never throws on 200 seeded random strings', () => {
    let s = 0x2545f491;
    const next = (): number => {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return (s >>> 0) / 4294967296;
    };
    const alphabet = ['\0', '\t', '\r', '\n', ' ', '-', '#', '.', 'a', 'b', '\ud800', '😀', '\ufeff', '\x7f'];
    const words = ['sprite', 'size', 'anchor', 'palette', 'action', '--- art', '--- colour', 'attach', 'event', 'pair', 'hit', 'fps', 'loop', 'idle', '#fff', '99999999999', '-3'];
    for (let n = 0; n < 200; n++) {
      let text = '';
      const len = Math.floor(next() * 400);
      for (let i = 0; i < len; i++) {
        const r = next();
        text += r < 0.5 ? String.fromCharCode(Math.floor(next() * 256)) : r < 0.75 ? alphabet[Math.floor(next() * alphabet.length)]! : words[Math.floor(next() * words.length)]! + (next() < 0.5 ? ' ' : '\n');
      }
      const r = parseSprite(text, `fuzz${n}.sprite`);
      expect(r.problems.length).toBeLessThanOrEqual(102);
      if (r.model) expect(r.model.actions.has('idle')).toBe(true);
    }
  });

  it('survives mangled variants of a valid file', () => {
    for (let cut = 0; cut < SKELETON.length; cut += 7) {
      expect(() => parseSprite(SKELETON.slice(0, cut), 'cut.sprite')).not.toThrow();
      expect(() => parseSprite(SKELETON.slice(cut), 'cut.sprite')).not.toThrow();
    }
  });

  it('returns immutable models', () => {
    const { model } = parseSprite(SKELETON, 'x.sprite');
    expect(Object.isFrozen(model)).toBe(true);
    expect(Object.isFrozen(model!.actions.get('idle')!.frames)).toBe(true);
    expect(Object.isFrozen(model!.actions.get('idle')!.frames[0]!.events)).toBe(true);
  });
});

describe('parseSprite — review round 1', () => {
  const idleOf = (src: string) => parseSprite(src, 't.sprite').model!.actions.get('idle')!;

  it('idle and walk loop by default; `once` turns it off; other actions need `loop`', () => {
    const src = (a: string) => `sprite t\npalette p\n  a main #112233\naction idle ${a}\n--- art\nab\naction walk\n--- art\nab\naction attack\n--- art\nab\naction cast LOOP\n--- art\nab\n`;
    const m = parseSprite(src(''), 't.sprite');
    expect(m.problems).toEqual([]);
    expect([...m.model!.actions.values()].map((a) => [a.name, a.loop])).toEqual([['idle', true], ['walk', true], ['attack', false], ['cast', true]]);
    expect(idleOf(src('once')).loop).toBe(false);
    const both = parseSprite(src('loop once'), 't.sprite');
    expect(both.problems.some((p) => /loop.*once|once.*loop/.test(p.message))).toBe(true);
  });

  it('trailing spaces past the declared width are not a problem; non-blank ones still are', () => {
    const ok = parseSprite(MIN().replace('ab\n', 'abcdef \t \n').replace('palette p', 'palette p'), 'a.sprite');
    expect(ok.problems).toEqual([]);
    const colour = 'sprite t\npalette p\n  a main #112233\naction idle\n--- art\nabcdef  \n--- colour\naaaaaa   \n';
    expect(parseSprite(colour, 'c.sprite').problems).toEqual([]);
    const bad = parseSprite(MIN().replace('ab\n', 'abcdefg\n'), 'a.sprite');
    expect(bad.problems).toHaveLength(1);
  });

  it('keywords and block kinds are case-insensitive; `---art` works without a space', () => {
    const src = 'Sprite t\nSIZE 2 2\nPalette p\n  a main #112233\nAction idle FPS 4 Loop\n---ART\nab\ncd\n---Colour\naa\naa\n--- art\nxy\n';
    const { model, problems } = parseSprite(src, 'a.sprite');
    expect(problems).toEqual([]);
    const idle = model!.actions.get('idle')!;
    expect([idle.fps, idle.loop, idle.frames.length]).toEqual([4, true, 2]);
    expect(idle.frames[0]!.codes[0]).toBe(97);
  });

  it('non-ASCII whitespace in art is blank, reported once per file at the first line', () => {
    const src = MIN().replace('ab\ncd\n', 'a\u00a0b\n\u3000c\n') + '--- art\nx\u00a0y\n';
    const { model, problems } = parseSprite(src, 'n.sprite');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ line: 6 });
    expect(problems[0]!.message).toMatch(/6/);
    const f = model!.actions.get('idle')!.frames[0]!;
    expect(Array.from(f.codes.subarray(0, 3))).toEqual([97, 0, 98]);
    expect(f.codes[6]).toBe(0);
  });

  it('keeps the fatal reason after the problem cap', () => {
    const junk = Array.from({ length: 150 }, () => 'bogus').join('\n');
    const { model, problems } = parseSprite(`sprite t\n${junk}\n`, 'f.sprite');
    expect(model).toBeNull();
    expect(problems.some((p) => /idle/.test(p.message))).toBe(true);
    expect(problems.length).toBeLessThanOrEqual(102);
    const big = parseSprite(`${junk}\nsize 99 99\n`, 'f.sprite');
    expect(big.problems.some((p) => /size 99 99/.test(p.message))).toBe(true);
  });

  it('checks a model-level attach against the final size, wherever `size` is typed', () => {
    const src = (att: string) => `sprite t\n${att}\nsize 8 4\npalette p\n  a main #112233\naction idle\n--- art\nab\n`;
    const ok = parseSprite(src('attach hand 7 3'), 'a.sprite');
    expect(ok.problems).toEqual([]);
    expect(ok.model!.attach.get('hand')).toEqual({ col: 7, row: 3 });
    const bad = parseSprite(src('attach hand 8 3'), 'a.sprite');
    expect(bad.problems).toHaveLength(1);
    expect(bad.problems[0]).toMatchObject({ line: 2 });
    expect(bad.model!.attach.size).toBe(0);
  });

  it('a # line inside an art block is art, and the too-tall message says so', () => {
    const { model, problems } = parseSprite(MIN('# 1\n# 2\n# 3\n'), 'h.sprite');
    expect(model!.actions.get('idle')!.frames[0]!.codes[2 * 6]).toBe(35);
    expect(problems).toHaveLength(1);
    expect(problems[0]!.message).toMatch(/#.*art|art.*#/);
  });

  it('single-byte mutations of a valid file never throw and still often parse into consistent models', () => {
    let s = 0x1badf00d;
    const next = (): number => {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return (s >>> 0) / 4294967296;
    };
    let produced = 0;
    for (let n = 0; n < 300; n++) {
      const pos = Math.floor(next() * SKELETON.length);
      const mutated = SKELETON.slice(0, pos) + String.fromCharCode(Math.floor(next() * 256)) + SKELETON.slice(pos + 1);
      const { model } = parseSprite(mutated, 'mut.sprite');
      if (!model) continue;
      produced++;
      for (const a of model.actions.values()) for (const f of a.frames) {
        expect(f.codes.length).toBe(model.w * model.h);
        expect(f.roles.length).toBe(model.w * model.h);
      }
    }
    expect(produced).toBeGreaterThan(0);
  });
});

describe('fallbackModel', () => {
  it('is a 6×4 block of ? with an idle action and one role', () => {
    const m = fallbackModel('lost:thing');
    expect([m.name, m.w, m.h]).toEqual(['lost:thing', 6, 4]);
    expect(m.roles).toHaveLength(1);
    const idle = m.actions.get('idle')!;
    expect(idle.frames).toHaveLength(1);
    expect(Array.from(idle.frames[0]!.codes).every((c) => c === 63)).toBe(true);
    expect(m.palettes[0]!.colors).toHaveLength(1);
  });
});

describe('priority lines', () => {
  const base = (extra: string): string => `sprite t\n${extra}\npalette p\n  a main #112233\naction idle\n--- art\na\n`;

  it('a model without priority lines has an empty map; the fallback model too', () => {
    expect(parseSprite(base(''), 't.sprite').model!.priority.size).toBe(0);
    expect(fallbackModel('x').priority.size).toBe(0);
  });

  it('reads `priority <action> <number>`, case-insensitively, with a trailing comment', () => {
    const { model, problems } = parseSprite(base('priority walk 5\nPRIORITY attack 0  # weak'), 't.sprite');
    expect(problems).toEqual([]);
    expect([...model!.priority]).toEqual([
      ['walk', 5],
      ['attack', 0],
    ]);
  });

  it('reports bad numbers, missing parts and duplicates, and keeps the rest', () => {
    const { model, problems } = parseSprite(base('priority walk\npriority walk x\npriority walk -1\npriority walk 2 3\npriority hurt 4\npriority hurt 5'), 't.sprite');
    expect(problems.map((p) => [p.line, p.message])).toEqual([
      [2, "expected 'priority <action> <number>' with a whole number"],
      [3, "expected 'priority <action> <number>' with a whole number"],
      [4, "expected 'priority <action> <number>' with a whole number"],
      [5, "expected 'priority <action> <number>' with a whole number"],
      [7, "duplicate priority for 'hurt'; ignored"],
    ]);
    expect([...model!.priority]).toEqual([['hurt', 4]]);
  });

  it('is a directive: it ends a palette block and is not read as a palette entry', () => {
    const { model, problems } = parseSprite('sprite t\npalette p\n  a main #112233\npriority die 7\naction idle\n--- art\na\n', 't.sprite');
    expect(problems).toEqual([]);
    expect(model!.priority.get('die')).toBe(7);
  });
});
