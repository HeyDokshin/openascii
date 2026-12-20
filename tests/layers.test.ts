import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

function imports(file: string): string[] {
  const src = readFileSync(file, 'utf8');
  const re = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s*['"]([^'"]+)['"]/g;
  const out: string[] = [];
  for (const m of src.matchAll(re)) out.push((m[1] ?? m[2] ?? m[3])!);
  return out;
}

describe('layer guard', () => {
  it('mods import neither engine, render nor three', () => {
    const bad: string[] = [];
    for (const f of walk('src/mods'))
      for (const s of imports(f)) if (/engine\/|\/render\/|^three/.test(s)) bad.push(`${f}: ${s}`);
    expect(bad).toEqual([]);
  });

  it('engine does not import three', () => {
    const bad: string[] = [];
    for (const f of walk('src/engine'))
      for (const s of imports(f)) if (/^three/.test(s)) bad.push(`${f}: ${s}`);
    expect(bad).toEqual([]);
  });
});
