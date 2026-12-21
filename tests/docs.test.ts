import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ZIP_LIMITS } from '../src/engine/mods/zip';
import { IdSchema, RefSchema, SDK_VERSION, TagSchema, z } from '../src/sdk/index';
import * as sdkModule from '../src/sdk/index';
import { SCHEMA_BEGIN, SCHEMA_END, renderSchemaDocs } from '../scripts/gen-schema-docs.mjs';
import { NAMED_SCHEMAS, SCHEMA_KINDS } from '../scripts/schema-kinds';
import { parseSprite } from '../src/engine/sprites/index';
import { bootCore } from './core/boot';
import { DEFAULT_BINDINGS } from '../src/engine/input';
import { CoreConfigSchema } from '../src/mods/core/config';
import { MARK_LOOT } from '../src/mods/core/delve/loot';

const guide = (): string => readFileSync(new URL('../docs/modding.md', import.meta.url), 'utf8');
const MB = 1024 * 1024;

describe('renderSchemaDocs', () => {
  it('writes a schema as a short type listing', () => {
    const schema = z.object({
      name: z.string().min(1),
      hp: z.number().positive(),
      lane: z.number().int().min(0).default(0),
      kind: z.enum(['a', 'b']),
      target: IdSchema,
      tags: z.array(TagSchema).optional(),
      refs: z.array(RefSchema),
      pos: z.tuple([z.number().int(), z.number().int()]),
      palette: z.record(z.string(), z.number()),
      nested: z.object({ on: z.boolean() }),
      either: z.union([z.number(), z.literal('any')]),
    });
    const out = renderSchemaDocs([{ kind: 'things', owner: 'test', schema }], NAMED_SCHEMAS);
    expect(out).toBe(
      [
        '#### `things` (test)',
        '',
        '```',
        '{',
        '  name: string (min length 1)',
        '  hp: number (> 0)',
        '  lane?: integer (>= 0) = 0',
        '  kind: "a" | "b"',
        '  target: id',
        '  tags?: tag[]',
        '  refs: (id or tag)[]',
        '  pos: [integer, integer]',
        '  palette: { [key: string]: number }',
        '  nested: {',
        '    on: boolean',
        '  }',
        '  either: number | "any"',
        '}',
        '```',
        '',
      ].join('\n'),
    );
  });

  it('writes a discriminated union (loot entries, vendor services) as its variants, not as any', () => {
    const schema = z.object({
      entries: z.array(z.discriminatedUnion('type', [z.object({ type: z.literal('gold'), amount: z.number() }), z.object({ type: z.literal('nothing') })])).min(1),
    });
    expect(renderSchemaDocs([{ kind: 'loot', owner: 'test', schema }], NAMED_SCHEMAS)).toBe(
      [
        '#### `loot` (test)',
        '',
        '```',
        '{',
        '  entries: ({',
        '    type: "gold"',
        '    amount: number',
        '  } | {',
        '    type: "nothing"',
        '  })[] (at least 1)',
        '}',
        '```',
        '',
      ].join('\n'),
    );
  });

  it('writes a kind with a note (entries that come from elsewhere) as that note', () => {
    expect(renderSchemaDocs([{ kind: 'files', owner: 'test', schema: null, note: 'Read from `files/*.txt`.' }], NAMED_SCHEMAS)).toBe(
      ['#### `files` (test)', '', 'Read from `files/*.txt`.', ''].join('\n'),
    );
  });

  it('writes a function kind as registered by scripts', () => {
    expect(renderSchemaDocs([{ kind: 'fns', owner: 'test', schema: null, fn: '(w: World) => void' }], NAMED_SCHEMAS)).toContain(
      'A function `(w: World) => void`, added by a script with `api.registries.add`',
    );
  });
});

describe('docs/modding.md', () => {
  it('lists every registry kind that core and the SDK define', () => {
    const b = bootCore(1);
    expect(SCHEMA_KINDS.map((k) => k.kind).sort()).toEqual([...b.sim.registries.kinds()].sort());
  });

  it('has the generated schema section up to date (npm run schema-docs)', () => {
    const doc = guide();
    const begin = doc.indexOf(SCHEMA_BEGIN);
    const end = doc.indexOf(SCHEMA_END);
    expect(begin).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(begin);
    expect(doc.slice(begin + SCHEMA_BEGIN.length, end)).toBe(`\n${renderSchemaDocs(SCHEMA_KINDS, NAMED_SCHEMAS)}`);
  });

  it('states the SDK version and the zip limits the code has', () => {
    const doc = guide();
    expect(doc).toContain(`\`SDK_VERSION\` is \`${SDK_VERSION}\``);
    expect(doc).toContain(`${ZIP_LIMITS.maxBytes / MB} MB`);
    expect(doc).toContain(`${ZIP_LIMITS.maxEntries} files`);
    expect(doc).toContain(`${ZIP_LIMITS.maxUnpackedBytes / MB} MB unpacked`);
  });

  it('tells script authors to use api.z and api.sdk, and lists every export api.sdk has', () => {
    const doc = guide();
    const script = doc.slice(doc.indexOf('## Script API'), doc.indexOf('### The World'));
    expect(script).toContain('`api.z`');
    expect(script).toContain('`api.sdk`');
    expect(doc).not.toMatch(/own zod|bundle[sd]? (it|its own|zod)/i);
    for (const name of Object.keys(sdkModule)) expect(script, name).toContain(`\`${name}\``);
  });
});

/** A fenced block of the guide: its language, its info words (`file=…`, `id=…`, `kind=…`) and its text. */
interface Snippet {
  lang: string;
  info: Record<string, string>;
  text: string;
  line: number;
}

function snippets(doc: string): Snippet[] {
  const out: Snippet[] = [];
  const re = /^```(\w*)([^\n]*)\n([\s\S]*?)^```$/gm;
  for (let m = re.exec(doc); m !== null; m = re.exec(doc)) {
    const info = Object.fromEntries([...m[2]!.matchAll(/(\w+)=(\S+)/g)].map((x) => [x[1]!, x[2]!]));
    out.push({ lang: m[1]!, info, text: m[3]!, line: doc.slice(0, m.index).split('\n').length });
  }
  return out;
}

/** In a script excerpt, the line marking lines of the file left out. */
const GAP = '// …';
const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
/** The registry kind of a data file path (`…/data/<kind>/…`), if it is one. */
const kindOf = (path: string): string | undefined => /\/data\/([a-z_]+)\//.exec(path)?.[1];
/** The kinds whose entries data files add (every kind with a schema). */
const DATA_KINDS = SCHEMA_KINDS.filter((k) => k.schema !== null).map((k) => k.kind);

describe('docs/modding.md: worked examples that cannot drift', () => {
  const all = snippets(guide());
  const checked = all.filter((s) => s.info.file !== undefined || s.info.kind !== undefined);

  it('quotes example files exactly: a JSON snippet is its file (or the entry `id=`), a .sprite snippet its file, a JS snippet runs of its lines, exact and contiguous (`// …` between runs)', () => {
    expect(checked.length).toBeGreaterThan(20);
    for (const s of checked.filter((x) => x.info.file !== undefined)) {
      const where = `docs/modding.md:${s.line} (${s.info.file})`;
      const file = read(s.info.file!);
      if (s.lang === 'json') {
        const snippet = JSON.parse(s.text) as unknown;
        const whole = JSON.parse(file) as unknown;
        const want = s.info.id === undefined ? whole : (whole as { id?: string }[]).find((e) => e.id === s.info.id);
        expect(snippet, where).toEqual(want);
      } else if (s.lang === 'sprite') {
        expect(s.text, where).toBe(file);
      } else {
        // An excerpt: runs of whole lines of the file, indentation and all, each run contiguous; a line `// …` between
        // two runs marks the lines left out.
        const lines = file.split('\n');
        const runs: string[][] = [[]];
        for (const l of s.text.replace(/\n$/, '').split('\n')) {
          if (l.trim() === GAP) runs.push([]);
          else runs.at(-1)!.push(l);
        }
        let at = 0;
        for (const run of runs) {
          expect(run.length, `${where}: an empty run around a gap marker`).toBeGreaterThan(0);
          let start = -1;
          for (let k = lines.indexOf(run[0]!, at); k >= 0; k = lines.indexOf(run[0]!, k + 1))
            if (run.every((l, j) => lines[k + j] === l)) {
              start = k;
              break;
            }
          expect(start, `${where}: the lines from "${run[0]!.trim()}" are not a contiguous part of the file (after the previous part)`).toBeGreaterThanOrEqual(0);
          at = start + run.length;
        }
      }
    }
  });

  it('every JSON snippet of a kind fits that kind\'s schema as the game reads it; every .sprite snippet parses with no problem', () => {
    for (const s of checked) {
      const where = `docs/modding.md:${s.line}`;
      if (s.lang === 'sprite') {
        expect(parseSprite(s.text, 'docs').problems, where).toEqual([]);
        continue;
      }
      if (s.lang !== 'json') continue;
      const kind = s.info.kind ?? (s.info.file === undefined ? undefined : kindOf(s.info.file));
      const def = SCHEMA_KINDS.find((k) => k.kind === kind);
      if (def?.schema == null) continue;
      const value = JSON.parse(s.text) as unknown;
      for (const entry of Array.isArray(value) ? value : [value]) {
        const { id: _id, tags: _tags, patch, ...fields } = entry as Record<string, unknown>;
        if (patch !== undefined) continue;
        const r = def.schema.safeParse(fields);
        expect(r.success, `${where} (${kind}): ${r.success ? '' : r.error.message}`).toBe(true);
      }
    }
  });

  it('has a worked example of every kind data files can add, and of every kind the example pack adds', () => {
    const shown = new Set(checked.flatMap((s) => [s.info.kind, s.info.file === undefined ? undefined : kindOf(s.info.file)]).filter((k) => k !== undefined));
    const pack = readdirSync(new URL('../examples/mods/example-pack/data/', import.meta.url));
    for (const kind of new Set([...DATA_KINDS, ...pack])) expect(shown, kind).toContain(kind);
  });

  it('documents every event core sends and every component it defines', () => {
    const doc = guide();
    const sources = (dir: string): string[] =>
      readdirSync(new URL(`../${dir}`, import.meta.url), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => read(`${dir}/${f}`));
    const code = sources('src/mods/core').join('\n');
    const events = new Set([...code.matchAll(/emit(?:<[^>]*>)?\('(core:[a-z_]+)'/g)].map((m) => m[1]!));
    expect(events.size).toBeGreaterThan(15);
    for (const e of events) expect(doc, e).toContain(`\`${e}\``);
    const components = [...read('src/mods/core/delve/components.ts').matchAll(/export const [A-Z_]+ = '(core:[a-z_]+)'/g)].map((m) => m[1]!);
    expect(components.length).toBe(7);
    for (const c of components) expect(doc, c).toMatch(new RegExp(`\\| \`${c}\` \\|`));
  });
});


describe('docs/modding.md and docs/platforms.md: what a player, a script or a test can name', () => {
  const platforms = (): string => read('docs/platforms.md');
  const section = (doc: string, heading: string): string => {
    const at = doc.indexOf(heading);
    expect(at, heading).toBeGreaterThanOrEqual(0);
    const next = doc.indexOf('\n## ', at + heading.length);
    return doc.slice(at, next < 0 ? undefined : next);
  };

  it('lists every input action (each can be rebound, and a screen or system reads it by name)', () => {
    const doc = guide();
    const list = doc.slice(doc.indexOf('The actions are'), doc.indexOf('the player can rebind them'));
    expect(list.length).toBeGreaterThan(0);
    for (const action of Object.keys(DEFAULT_BINDINGS)) expect(list, action).toContain(`\`${action}\``);
  });

  it('names every setting of core\'s auto-use and companion groups, and the Oath Mark tables', () => {
    const doc = guide();
    const config = CoreConfigSchema.parse({});
    for (const group of ['autoUse', 'companion'] as const)
      for (const key of Object.keys(config[group])) expect(doc, `${group}.${key}`).toContain(`\`${group}.${key}\``);
    expect(doc).toContain('`MARK_LOOT`');
    for (const table of Object.values(MARK_LOOT)) expect(doc, table).toContain(`\`${table}\``);
  });

  it('lists every URL parameter the app reads under Debug URL parameters', () => {
    const debug = section(guide(), '## Debug URL parameters');
    const main = read('src/app/main.ts');
    const names = new Set([...main.matchAll(/(?:params\.(?:get|has)|intParam)\('([a-z]+)'/g)].map((m) => m[1]!));
    expect(names.size).toBeGreaterThan(10);
    for (const name of names) expect(debug, name).toMatch(new RegExp(`\`${name}(=[^\`]*)?\``));
  });

  it('describes every member of the debug hook (`window.__openascii`) the end-to-end tests read', () => {
    const e2e = section(platforms(), '## End-to-end tests');
    const main = read('src/app/main.ts');
    const hook = main.slice(main.indexOf('export interface DebugHook'), main.indexOf('declare global'));
    const members = [...hook.matchAll(/^ {2}(?:readonly )?([a-zA-Z]+)\??[(:]/gm)].map((m) => m[1]!);
    expect(members).toContain('eventCount');
    for (const m of members) expect(e2e, m).toContain(`\`${m}`);
  });

  it('lists every end-to-end spec, the slow ones under what runs only in CI', () => {
    const doc = platforms();
    for (const f of readdirSync(new URL('../e2e/', import.meta.url)).filter((f) => f.endsWith('.spec.ts'))) expect(section(doc, '## End-to-end tests'), f).toContain(`\`${f}\``);
    for (const f of readdirSync(new URL('../e2e/ci/', import.meta.url)).filter((f) => f.endsWith('.spec.ts'))) expect(doc, f).toContain(`\`e2e/ci/${f}\``);
  });
});
