/**
 * The rules creature art follows, shared by core's art test (`art.test.ts`) and the example mods' test
 * (`tests/examples.test.ts`), so a mod author's models are held to the same standard as core's.
 */

import { mirrorModel, type SpriteAction, type SpriteFrame, type SpriteModel } from '../../src/engine/sprites/index';

export const HERO_ACTIONS = ['idle', 'walk', 'attack', 'cast', 'hurt', 'die'];
export const CREATURE_ACTIONS = ['idle', 'walk', 'hurt', 'die'];
export const HERO_POINTS = ['hand', 'offhand', 'head', 'back'];
export const CREATURE_POINTS = ['head', 'feet'];
export const STRIKES = ['attack', 'cast'];
/** Frame counts that read: a walk cycle, an attack with wind-up and recovery, a collapse. */
export const WALK_FRAMES: readonly [number, number] = [2, 4];
export const STRIKE_FRAMES: readonly [number, number] = [3, 5];
export const DIE_FRAMES: readonly [number, number] = [3, 5];
/**
 * Glyphs a mirrored model may keep as they are. Everything else in a model that mirrors must be in its pairs.
 * `SYMMETRIC` are their own mirror image in the bundled font (DejaVu Sans Mono; its `'` is a straight tick).
 * `NEAR_SYMMETRIC` lean by a pixel or two at cell size and carry no facing: the low tick `,`, the wave `~`, the cup
 * `u`, and the fill textures `%` and `@`. The backtick leans and has no ASCII partner, so the art does not use it.
 */
export const SYMMETRIC = new Set([...' !"#\'*+-.:=^_|08AHIMOTUVWXYovwx']);
export const NEAR_SYMMETRIC = new Set([...',~%@u']);
/** Faces no row of a model may spell, in either facing (they read as a grin, not as a creature). */
export const EMOTICONS = [':)', '(:', ':>', '<:', ':D'];

export const frames = (m: SpriteModel): [string, number, SpriteFrame][] =>
  [...m.actions].flatMap(([name, a]) => a.frames.map((f, i): [string, number, SpriteFrame] => [name, i, f]));
export const eventFrames = (a: SpriteAction, event: string): number[] => a.frames.flatMap((f, i) => (f.events.includes(event) ? [i] : []));
export const hitFrames = (a: SpriteAction): number[] => eventFrames(a, 'hit');
export const sameFrame = (a: SpriteFrame, b: SpriteFrame): boolean =>
  a.codes.every((c, i) => c === b.codes[i]) && a.roles.every((r, i) => r === b.roles[i]);
/** A frame's point: its own, else the model's. */
export const pointOf = (m: SpriteModel, f: SpriteFrame, name: string) => f.attach.get(name) ?? m.attach.get(name);

/** Glyphs of a mirroring model that are neither mirror-neutral nor one of its pairs, sorted. */
export function oddGlyphs(m: SpriteModel): string[] {
  if (!m.mirror) return [];
  const odd = new Set<string>();
  for (const [, , f] of frames(m)) {
    for (const c of f.codes) {
      const ch = String.fromCodePoint(c);
      if (c !== 0 && !m.pairs.has(c) && !SYMMETRIC.has(ch) && !NEAR_SYMMETRIC.has(ch)) odd.add(ch);
    }
  }
  return [...odd].sort();
}

/** Rows that spell an emoticon, in either facing, as `action frame row: text`. */
export function emoticonRows(m: SpriteModel): string[] {
  const out: string[] = [];
  for (const facing of [m, mirrorModel(m)]) {
    for (const [a, i, f] of frames(facing)) {
      for (let r = 0; r < facing.h; r++) {
        const row = String.fromCodePoint(...Array.from(f.codes.subarray(r * facing.w, (r + 1) * facing.w)).map((c) => c || 32));
        if (EMOTICONS.some((e) => row.includes(e))) out.push(`${a} ${i + 1} row ${r}: ${row}`);
      }
    }
  }
  return out;
}

/**
 * What a creature (an enemy or an ally) model lacks, as messages (empty: none): the standard actions, `attack` or
 * `cast` landing a `hit` after a wind-up and before a recovery, frame counts that read, a death that ends on the floor,
 * `head` and `feet` in every frame with `head` on or beside the body.
 */
export function creatureProblems(m: SpriteModel): string[] {
  const out: string[] = [];
  const within = (n: number, [lo, hi]: readonly [number, number], what: string): void => {
    if (n < lo || n > hi) out.push(`${what}: ${n} frames, not ${lo}..${hi}`);
  };
  for (const a of CREATURE_ACTIONS) if (!m.actions.has(a)) out.push(`no ${a}`);
  if (!m.actions.has('attack') && !m.actions.has('cast')) out.push('no attack or cast');
  if (out.length > 0) return out;
  for (const s of STRIKES) {
    const a = m.actions.get(s);
    if (a === undefined) continue;
    within(a.frames.length, STRIKE_FRAMES, s);
    const hits = hitFrames(a);
    if (hits.length === 0) out.push(`${s} has no hit`);
    else if (hits[0] === 0 || hits[0] === a.frames.length - 1) out.push(`${s}: the hit needs a wind-up frame before it and a recovery after it`);
  }
  const idle = m.actions.get('idle')!;
  if (idle.frames.length < 2 || idle.frames.every((f) => sameFrame(f, idle.frames[0]!))) out.push('idle does not move');
  within(m.actions.get('walk')!.frames.length, WALK_FRAMES, 'walk');
  within(m.actions.get('die')!.frames.length, DIE_FRAMES, 'die');
  const die = m.actions.get('die')!;
  const last = die.frames[die.frames.length - 1]!;
  if (!last.codes.subarray(0, m.w * Math.floor(m.h / 2)).every((c) => c === 0)) out.push('die: the last frame is not on the floor');
  if (!last.codes.some((c) => c !== 0)) out.push('die: the last frame leaves nothing');
  for (const [a, i, f] of frames(m)) {
    for (const p of CREATURE_POINTS) if (pointOf(m, f, p) === undefined) out.push(`${a} ${i + 1}: no ${p} point`);
    const head = pointOf(m, f, 'head');
    if (head === undefined) continue;
    let near = false;
    for (let r = head.row - 1; r <= head.row + 1; r++) {
      for (let c = head.col - 1; c <= head.col + 1; c++) if (r >= 0 && r < m.h && c >= 0 && c < m.w && f.codes[r * m.w + c] !== 0) near = true;
    }
    if (!near) out.push(`${a} ${i + 1}: head at ${head.col},${head.row} is off the body`);
  }
  return out;
}
