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

function importsOf(src: string): string[] {
  const re = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s*['"]([^'"]+)['"]/g;
  const out: string[] = [];
  for (const m of src.matchAll(re)) out.push((m[1] ?? m[2] ?? m[3])!);
  return out;
}

const imports = (file: string): string[] => importsOf(readFileSync(file, 'utf8'));
const forbiddenInMods = (spec: string): boolean => /engine\/|\/render\/|^three/.test(spec);

describe('layer guard', () => {
  it('detector catches forbidden imports in a sample (positive control)', () => {
    const sample = [
      "import { Simulation } from '../../engine/sim';",
      "import type { Id } from '@openascii/sdk';",
      "export { GridRenderer } from '../../render/gridRenderer';",
      "import * as THREE from 'three';",
      "const lazy = import('three/webgpu');",
      "import './side-effect';",
    ].join('\n');
    const specs = importsOf(sample);
    expect(specs).toEqual([
      '../../engine/sim',
      '@openascii/sdk',
      '../../render/gridRenderer',
      'three',
      'three/webgpu',
      './side-effect',
    ]);
    expect(specs.filter(forbiddenInMods)).toEqual(['../../engine/sim', '../../render/gridRenderer', 'three', 'three/webgpu']);
  });

  it('mods import neither engine, render nor three', () => {
    const bad: string[] = [];
    for (const f of walk('src/mods'))
      for (const s of imports(f)) if (forbiddenInMods(s)) bad.push(`${f}: ${s}`);
    expect(bad).toEqual([]);
  });

  it('engine does not import three', () => {
    const bad: string[] = [];
    for (const f of walk('src/engine'))
      for (const s of imports(f)) if (/^three/.test(s)) bad.push(`${f}: ${s}`);
    expect(bad).toEqual([]);
  });

  it('sdk does not import three', () => {
    const bad: string[] = [];
    for (const f of walk('src/sdk'))
      for (const s of imports(f)) if (/^three/.test(s)) bad.push(`${f}: ${s}`);
    expect(bad).toEqual([]);
  });
});
