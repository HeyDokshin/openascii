import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ZIP_LIMITS } from '../src/engine/mods/zip';
import { IdSchema, RefSchema, SDK_VERSION, TagSchema, z } from '../src/sdk/index';
import * as sdkModule from '../src/sdk/index';
import { SCHEMA_BEGIN, SCHEMA_END, renderSchemaDocs } from '../scripts/gen-schema-docs.mjs';
import { NAMED_SCHEMAS, SCHEMA_KINDS } from '../scripts/schema-kinds';
import { bootCore } from './core/boot';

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
