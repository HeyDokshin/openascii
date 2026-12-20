/**
 * Parser for hand-typed `.sprite` files (see the design spec, "Creature models → File format").
 * Never throws: every mistake becomes a problem with file and line; a model is produced whenever
 * a sensible reading exists (it must at least have an `idle` action and a legal size).
 *
 * Decisions where the format is open:
 * - A BOM and CRLF/CR line endings are accepted silently. Tabs in art/colour rows count as one
 *   blank cell and are reported. Control characters and lone surrogates become blanks (reported).
 * - Art and colour blocks run until the next line that starts at column 0 with `---` or with a
 *   directive keyword (`attach`, `event`, `action`, ...). `#` is art inside a block, a comment outside.
 * - Trailing blank lines of a block are dropped; leading and inner ones are blank rows.
 * - `size` must come before the first `action`; `palette` blocks may come anywhere.
 * - Roles come from the first palette; later palettes are matched by letter.
 * - `maxFrames` is per action. `idle` and `walk` loop unless they say `once`; every other action plays
 *   once unless it says `loop`.
 * - `priority <action> <number>` (anywhere before or between actions) overrides that action's animator priority for this model.
 * - Keywords, option words and block kinds are case-insensitive; `---art` (no space) is accepted.
 * - Non-ASCII whitespace (no-break space, ideographic space, ...) in art is blank, reported once per file.
 * - Only non-blank characters past the declared width are a problem; trailing spaces are not.
 */

import {
  DEFAULT_MIRROR_PAIRS,
  LOOPING_ACTIONS,
  MAX_ROLES,
  SPRITE_LIMITS,
  fallbackModel,
  type Cell,
  type SpriteAction,
  type SpriteFrame,
  type SpriteModel,
  type SpritePalette,
  type SpriteProblem,
  type SpriteRole,
} from './model';

export { fallbackModel };

const MAX_PROBLEMS = 100;
const DEFAULT_FPS = 8;
const MAX_FPS = 120;
const NEUTRAL_COLOR = 0xc0c0c0;
const KEYWORDS = new Set(['sprite', 'size', 'anchor', 'nomirror', 'pair', 'attach', 'event', 'palette', 'action', 'priority']);
const BLOCK_END = /^(?:---|(?:sprite|size|anchor|nomirror|pair|attach|event|palette|action|priority)(?:[ \t]|$))/i;
const HEX = /^#(?:[0-9a-f]{6}|[0-9a-f]{3})$/i;
const UINT = /^\d{1,6}$/;

interface FrameBuild {
  codes: Uint32Array;
  /** Colour letters as code points; 0 = inherit. */
  letters: Uint32Array;
  events: string[];
  attach: Map<string, Cell>;
  artLine: number;
  colourLine: number;
  hasColour: boolean;
}

interface ActionBuild {
  name: string;
  fps: number;
  loop: boolean;
  hit: number;
  hitLine: number;
  frames: FrameBuild[];
  line: number;
  /** Parsed for diagnostics but not kept (duplicate or over the limit). */
  discard: boolean;
}

interface PaletteBuild {
  name: string;
  line: number;
  entries: { letter: number; role: string; color: number; line: number }[];
  discard: boolean;
}

interface Row {
  text: string;
  line: number;
}

const isBlank = (s: string): boolean => /^\s*$/.test(s);
/** Whitespace that is not a plain space or tab (NBSP, ideographic space, ...). */
const isOddSpace = (cp: number): boolean => cp === 0xa0 || cp === 0x1680 || (cp >= 0x2000 && cp <= 0x200a) || cp === 0x2028 || cp === 0x2029 || cp === 0x202f || cp === 0x205f || cp === 0x3000;

function parseColor(token: string): number | null {
  if (!HEX.test(token)) return null;
  const h = token.slice(1);
  return parseInt(h.length === 3 ? h[0]! + h[0]! + h[1]! + h[1]! + h[2]! + h[2]! : h, 16);
}

function baseName(file: string): string {
  const leaf = file.split(/[\\/]/).pop() ?? file;
  const dot = leaf.lastIndexOf('.');
  return (dot > 0 ? leaf.slice(0, dot) : leaf) || 'sprite';
}

function isBadCell(cp: number): boolean {
  return cp < 32 || (cp >= 0x7f && cp <= 0x9f) || (cp >= 0xd800 && cp <= 0xdfff) || cp === 0xfeff || cp === 0xfffe || cp === 0xffff;
}

export function parseSprite(text: string, file: string): { model: SpriteModel | null; problems: SpriteProblem[] } {
  const problems: SpriteProblem[] = [];
  try {
    return { model: run(String(text), file, problems), problems };
  } catch (e) {
    problems.push({ file, line: 0, message: `internal parser error: ${e instanceof Error ? e.message : String(e)}` });
    return { model: null, problems };
  }
}

function run(input: string, file: string, problems: SpriteProblem[]): SpriteModel | null {
  const report = (line: number, message: string): void => {
    if (problems.length < MAX_PROBLEMS) problems.push({ file, line, message });
    else if (problems.length === MAX_PROBLEMS) problems.push({ file, line, message: 'too many problems; the rest are not listed' });
  };
  /** A problem that stops the model: kept even after the cap. */
  const fatal = (line: number, message: string): null => {
    problems.push({ file, line, message });
    return null;
  };

  if (input.length * 3 > SPRITE_LIMITS.maxBytes && new TextEncoder().encode(input).length > SPRITE_LIMITS.maxBytes) {
    return fatal(0, `file is larger than ${SPRITE_LIMITS.maxBytes} bytes`);
  }
  const lines = (input.charCodeAt(0) === 0xfeff ? input.slice(1) : input).split(/\r\n|\r|\n/);

  let name: string | null = null;
  let w: number = SPRITE_LIMITS.defaultW;
  let h: number = SPRITE_LIMITS.defaultH;
  let anchor: { col: number; row: number; line: number } | null = null;
  let mirror = true;
  const userPairs: [number, number][] = [];
  const modelAttach = new Map<string, Cell>();
  const priority = new Map<string, number>();
  const pendingAttach: { name: string; col: number; row: number; line: number }[] = [];
  let oddSpaceReported = false;
  const palettes: PaletteBuild[] = [];
  const actions = new Map<string, ActionBuild>();

  let palette: PaletteBuild | null = null;
  let action: ActionBuild | null = null;
  let started = false; // an action has been seen: size is frozen
  let blockKind: 'art' | 'colour' | null = null;
  let blockHeader = 0;
  let blockDiscard = false;
  let blockRows: Row[] = [];

  const placeBlock = (): void => {
    const kind = blockKind;
    const rows = blockRows;
    blockKind = null;
    blockRows = [];
    if (!kind || blockDiscard || !action) return;
    while (rows.length > 0 && isBlank(rows[rows.length - 1]!.text)) rows.pop();
    let frame: FrameBuild | undefined;
    if (kind === 'art') {
      frame = {
        codes: new Uint32Array(w * h),
        letters: new Uint32Array(w * h),
        events: [],
        attach: new Map(),
        artLine: blockHeader,
        colourLine: 0,
        hasColour: false,
      };
      action.frames.push(frame);
    } else {
      frame = action.frames[action.frames.length - 1];
      if (!frame) return;
      frame.hasColour = true;
      frame.colourLine = blockHeader;
    }
    const out = kind === 'art' ? frame.codes : frame.letters;
    const label = kind === 'art' ? 'art' : 'colour';
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r]!;
      if (r >= h) {
        report(row.line, `${label} block has ${rows.length} lines but the model is ${h} tall; the extra lines are ignored (lines starting with # inside a block are picture rows, not comments)`);
        break;
      }
      let tabs = false;
      let bad = false;
      let wide = false;
      let c = 0;
      for (const ch of row.text) {
        let cp = ch.codePointAt(0)!;
        if (isOddSpace(cp)) {
          if (!oddSpaceReported) {
            oddSpaceReported = true;
            report(row.line, `non-ASCII whitespace (e.g. no-break space) in a picture row counts as a blank (first at line ${row.line}); use plain spaces`);
          }
          cp = 32;
        }
        if (c >= w) {
          if (cp !== 32 && cp !== 9) wide = true;
          continue;
        }
        if (cp === 9) {
          tabs = true;
          cp = 32;
        } else if (isBadCell(cp)) {
          bad = true;
          cp = 32;
        }
        out[r * w + c] = cp === 32 ? 0 : cp;
        c++;
      }
      if (tabs) report(row.line, 'tab in a picture row counts as one blank cell; use spaces');
      if (bad) report(row.line, 'control character or invalid character in a picture row was replaced by a blank');
      if (wide) report(row.line, `${label} row is wider than the model (${w}); the extra cells are ignored`);
    }
  };

  const takeInt = (token: string | undefined): number | null => (token !== undefined && UINT.test(token) ? parseInt(token, 10) : null);

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const ln = i + 1;

    if (blockKind) {
      if (BLOCK_END.test(raw)) placeBlock();
      else {
        blockRows.push({ text: raw, line: ln });
        continue;
      }
    }

    const tokens = raw.split(/[ \t]+/).filter((t) => t.length > 0);
    if (tokens.length === 0 || tokens[0]!.startsWith('#')) continue;
    // Comments end a directive line; `pair` and palette entries may legitimately contain '#'.
    let kw = tokens[0]!;
    if (kw.startsWith('---')) {
      // `---art` and `--- art` are the same header.
      if (kw.length > 3) tokens.splice(0, 1, '---', kw.slice(3));
      kw = '---';
    } else if (KEYWORDS.has(kw.toLowerCase())) kw = kw.toLowerCase();

    if (palette && !KEYWORDS.has(kw) && kw !== '---') {
      const letterCps = Array.from(kw);
      const color = tokens[2] !== undefined ? parseColor(tokens[2]) : null;
      if (letterCps.length !== 1 || tokens.length < 3) {
        report(ln, `expected "<letter> <role name> #rrggbb" in palette '${palette.name}'`);
      } else if (color === null) {
        report(ln, `bad colour '${tokens[2]}'; expected #rrggbb or #rgb`);
      } else if (tokens.length > 3 && !tokens[3]!.startsWith('#')) {
        report(ln, 'unexpected text after the colour');
      } else {
        palette.entries.push({ letter: kw.codePointAt(0)!, role: tokens[1]!, color, line: ln });
      }
      continue;
    }
    palette = null;

    const hash = tokens.findIndex((t) => t.startsWith('#'));
    const args = kw === 'pair' ? tokens.slice(1, 3) : tokens.slice(1, hash < 0 ? undefined : hash);

    switch (kw) {
      case 'sprite':
        if (name !== null) report(ln, "duplicate 'sprite' line");
        else if (args[0] === undefined) report(ln, "expected 'sprite <name>'");
        else name = args[0];
        break;
      case 'size': {
        const sw = takeInt(args[0]);
        const sh = takeInt(args[1]);
        if (started) {
          report(ln, "'size' must come before the first action; ignored");
        } else if (sw === null || sh === null || args.length !== 2) {
          report(ln, "expected 'size <width> <height>' with whole numbers");
        } else if (sw < 1 || sh < 1 || sw > SPRITE_LIMITS.maxW || sh > SPRITE_LIMITS.maxH) {
          return fatal(ln, `size ${sw} ${sh} is outside 1..${SPRITE_LIMITS.maxW} x 1..${SPRITE_LIMITS.maxH}`);
        } else {
          w = sw;
          h = sh;
        }
        break;
      }
      case 'anchor': {
        const c = takeInt(args[0]);
        const r = takeInt(args[1]);
        if (c === null || r === null || args.length !== 2) report(ln, "expected 'anchor <column> <row>' with whole numbers");
        else anchor = { col: c, row: r, line: ln };
        break;
      }
      case 'nomirror':
        mirror = false;
        break;
      case 'pair': {
        const a = args[0] !== undefined ? Array.from(args[0]) : [];
        const b = args[1] !== undefined ? Array.from(args[1]) : [];
        if (a.length !== 1 || b.length !== 1) report(ln, "expected 'pair <char> <char>'");
        else userPairs.push([a[0]!.codePointAt(0)!, b[0]!.codePointAt(0)!]);
        break;
      }
      case 'priority': {
        const pr = takeInt(args[1]);
        if (args[0] === undefined || pr === null || args.length !== 2) report(ln, "expected 'priority <action> <number>' with a whole number");
        else if (priority.has(args[0])) report(ln, `duplicate priority for '${args[0]}'; ignored`);
        else priority.set(args[0], pr);
        break;
      }
      case 'attach': {
        const col = takeInt(args[1]);
        const row = takeInt(args[2]);
        if (args[0] === undefined || col === null || row === null || args.length !== 3) {
          report(ln, "expected 'attach <name> <column> <row>'");
        } else if (!action) {
          pendingAttach.push({ name: args[0], col, row, line: ln }); // bounds are checked once `size` is final
        } else if (col >= w || row >= h) {
          report(ln, `attachment point ${col},${row} is outside the ${w}x${h} model`);
        } else {
          const target = action.frames[action.frames.length - 1]?.attach;
          if (!target) report(ln, "'attach' inside an action must come after a frame");
          else target.set(args[0], { col, row });
        }
        break;
      }
      case 'event': {
        const frame = action?.frames[action.frames.length - 1];
        if (args[0] === undefined) report(ln, "expected 'event <name>'");
        else if (!frame) report(ln, "'event' must come after a frame");
        else if (!frame.events.includes(args[0])) frame.events.push(args[0]);
        break;
      }
      case 'palette': {
        const pname = args[0] ?? 'default';
        const dup = palettes.some((p) => p.name === pname);
        if (dup) report(ln, `duplicate palette '${pname}'; ignored`);
        palette = { name: pname, line: ln, entries: [], discard: dup };
        if (!dup) palettes.push(palette);
        break;
      }
      case 'action': {
        started = true;
        const aname = args[0];
        if (aname === undefined) {
          report(ln, "expected 'action <name> [fps N] [loop|once] [hit N]'");
        }
        const build: ActionBuild = { name: aname ?? '?', fps: DEFAULT_FPS, loop: aname !== undefined && LOOPING_ACTIONS.has(aname), hit: 0, hitLine: ln, frames: [], line: ln, discard: aname === undefined };
        if (aname !== undefined && actions.has(aname)) {
          report(ln, `duplicate action '${aname}'; ignored`);
          build.discard = true;
        } else if (aname !== undefined && actions.size >= SPRITE_LIMITS.maxActions) {
          report(ln, `more than ${SPRITE_LIMITS.maxActions} actions; '${aname}' ignored`);
          build.discard = true;
        }
        let sawLoopWord: string | null = null;
        for (let a = 1; a < args.length; a++) {
          const opt = args[a]!.toLowerCase();
          if (opt === 'loop' || opt === 'once') {
            if (sawLoopWord !== null && sawLoopWord !== opt) {
              report(ln, "'loop' and 'once' contradict each other; using the action's default");
              build.loop = aname !== undefined && LOOPING_ACTIONS.has(aname);
            } else build.loop = opt === 'loop';
            sawLoopWord = opt;
          } else if (opt === 'fps' || opt === 'hit') {
            const v = args[a + 1];
            const n = opt === 'fps' ? Number(v) : takeInt(v);
            a++;
            if (v === undefined || n === null || !Number.isFinite(n) || n <= 0 || (opt === 'fps' && n > MAX_FPS)) {
              report(ln, opt === 'fps' ? `fps needs a number from 0 to ${MAX_FPS}` : "'hit' needs a frame number starting at 1");
            } else if (opt === 'fps') build.fps = n;
            else build.hit = n;
          } else {
            report(ln, `unknown action option '${opt}'`);
          }
        }
        if (aname !== undefined && !build.discard) actions.set(aname, build);
        action = build;
        break;
      }
      case '---': {
        const word = args[0]?.toLowerCase();
        const kind = word === 'art' ? 'art' : word === 'colour' || word === 'color' ? 'colour' : null;
        blockDiscard = false;
        if (!kind) {
          report(ln, "expected '--- art' or '--- colour'");
          blockDiscard = true;
          blockKind = 'art';
        } else if (!action) {
          report(ln, `'--- ${args[0]}' outside an action`);
          blockDiscard = true;
          blockKind = kind;
        } else if (kind === 'art' && action.frames.length >= SPRITE_LIMITS.maxFrames) {
          if (!action.discard) report(ln, `more than ${SPRITE_LIMITS.maxFrames} frames in '${action.name}'; extra frames ignored`);
          blockDiscard = true;
          blockKind = kind;
        } else if (kind === 'colour' && (action.frames.length === 0 || action.frames[action.frames.length - 1]!.hasColour)) {
          report(ln, action.frames.length === 0 ? "'--- colour' must follow a '--- art' block" : 'this frame already has a colour layer');
          blockDiscard = true;
          blockKind = kind;
        } else {
          blockKind = kind;
        }
        blockHeader = ln + 1;
        blockRows = [];
        break;
      }
      default:
        report(ln, `unknown directive '${kw.length > 24 ? kw.slice(0, 24) + '…' : kw}'`);
    }
  }
  placeBlock();

  // ---- finish: actions, roles, palettes ----
  const lastLine = lines.length;
  for (const a of actions.values()) {
    if (a.frames.length === 0) {
      report(a.line, `action '${a.name}' has no frames`);
      actions.delete(a.name);
      continue;
    }
    if (a.hit > 0) {
      const f = a.frames[a.hit - 1];
      if (!f) report(a.hitLine, `'hit ${a.hit}' but '${a.name}' has only ${a.frames.length} frame(s)`);
      else if (!f.events.includes('hit')) f.events.push('hit');
    }
  }
  if (!actions.has('idle')) {
    return fatal(1, "model has no 'idle' action");
  }

  const roles: SpriteRole[] = [];
  const roleOf = new Map<number, number>();
  const firstPalette = palettes[0];
  if (!firstPalette || firstPalette.entries.length === 0) {
    report(firstPalette ? firstPalette.line : 1, 'no palette colours defined; using one grey role');
    roles.push({ letter: 'x', name: 'main' });
    roleOf.set(120, 0);
  } else {
    for (const e of firstPalette.entries) {
      if (roleOf.has(e.letter)) report(e.line, `duplicate role letter '${String.fromCodePoint(e.letter)}'`);
      else if (roles.length >= MAX_ROLES) report(e.line, `more than ${MAX_ROLES} roles; '${String.fromCodePoint(e.letter)}' ignored`);
      else {
        roleOf.set(e.letter, roles.length);
        roles.push({ letter: String.fromCodePoint(e.letter), name: e.role });
      }
    }
  }

  const builtPalettes: SpritePalette[] = [];
  for (const p of palettes) {
    if (p.discard) continue;
    const colors = new Uint32Array(roles.length);
    const seen = new Set<number>();
    const first = p.entries.find((e) => roleOf.get(e.letter) === 0);
    colors.fill(first ? first.color : NEUTRAL_COLOR);
    for (const e of p.entries) {
      const idx = roleOf.get(e.letter);
      if (idx === undefined) report(e.line, `palette '${p.name}' defines role letter '${String.fromCodePoint(e.letter)}' that the first palette does not`);
      else if (seen.has(idx)) {
        if (p !== firstPalette) report(e.line, `duplicate role letter '${String.fromCodePoint(e.letter)}' in palette '${p.name}'`);
      } else {
        seen.add(idx);
        colors[idx] = e.color;
      }
    }
    for (let r = 0; r < roles.length; r++) {
      if (!seen.has(r) && firstPalette && firstPalette.entries.length > 0) report(p.line, `palette '${p.name}' has no colour for role '${roles[r]!.letter}'; using the first role's colour`);
    }
    builtPalettes.push(Object.freeze({ name: p.name, colors }));
  }
  if (builtPalettes.length === 0) builtPalettes.push(Object.freeze({ name: 'default', colors: new Uint32Array([NEUTRAL_COLOR]) }));

  const unknownLetters = new Set<number>();
  const builtActions = new Map<string, SpriteAction>();
  for (const a of actions.values()) {
    const frames: SpriteFrame[] = [];
    for (const f of a.frames) {
      const rolesArr = new Uint8Array(w * h);
      if (f.hasColour) {
        for (let k = 0; k < rolesArr.length; k++) {
          const letter = f.letters[k]!;
          if (letter === 0 || letter === 46) continue;
          const idx = roleOf.get(letter);
          if (idx !== undefined) rolesArr[k] = idx;
          else if (f.codes[k] !== 0 && !unknownLetters.has(letter)) {
            unknownLetters.add(letter);
            report(f.colourLine + Math.floor(k / w), `unknown role letter '${String.fromCodePoint(letter)}' (not in the palette); using the first role`);
          }
        }
      }
      frames.push(Object.freeze({ codes: f.codes, roles: rolesArr, events: Object.freeze(f.events), attach: f.attach }));
    }
    builtActions.set(a.name, Object.freeze({ name: a.name, fps: a.fps, loop: a.loop, frames: Object.freeze(frames) }));
  }

  let anchorCell: Cell = { col: w >> 1, row: h - 1 };
  if (anchor) {
    if (anchor.col >= w || anchor.row >= h) {
      report(anchor.line, `anchor ${anchor.col},${anchor.row} is outside the ${w}x${h} model; clamped`);
      anchorCell = { col: Math.min(anchor.col, w - 1), row: Math.min(anchor.row, h - 1) };
    } else anchorCell = { col: anchor.col, row: anchor.row };
  }

  for (const at of pendingAttach) {
    if (at.col >= w || at.row >= h) report(at.line, `attachment point ${at.col},${at.row} is outside the ${w}x${h} model`);
    else modelAttach.set(at.name, { col: at.col, row: at.row });
  }

  const pairs = new Map<number, number>();
  if (mirror) {
    for (const [a, b] of DEFAULT_MIRROR_PAIRS) {
      pairs.set(a.codePointAt(0)!, b.codePointAt(0)!);
      pairs.set(b.codePointAt(0)!, a.codePointAt(0)!);
    }
    for (const [a, b] of userPairs) {
      pairs.set(a, b);
      pairs.set(b, a);
    }
  }

  if (name === null) {
    report(lastLine > 0 ? 1 : 0, "missing 'sprite <name>' line; using the file name");
    name = baseName(file);
  }

  return Object.freeze({
    name,
    w,
    h,
    anchor: Object.freeze(anchorCell),
    roles: Object.freeze(roles.map((r) => Object.freeze(r))),
    palettes: Object.freeze(builtPalettes),
    actions: builtActions,
    attach: modelAttach,
    mirror,
    pairs,
    priority,
  });
}
