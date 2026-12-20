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

/** Each import or re-export with whether it is type-only (`import type` / `export type`, erased from the build). */
function importKinds(src: string): { spec: string; typeOnly: boolean }[] {
  const re = /(import|export)\s+(type\s+)?[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s*['"]([^'"]+)['"]/g;
  const out: { spec: string; typeOnly: boolean }[] = [];
  for (const m of src.matchAll(re)) out.push({ spec: (m[3] ?? m[4] ?? m[5])!, typeOnly: m[2] !== undefined });
  return out;
}

const importsOf = (src: string): string[] => importKinds(src).map((k) => k.spec);
const imports = (file: string): string[] => importsOf(readFileSync(file, 'utf8'));
const forbiddenInMods = (spec: string): boolean => /engine\/|\/render\/|(^|\/)(ui|app)\/|^three/.test(spec);
const isSdk = (spec: string): boolean => spec === '@openascii/sdk' || /(^|\/)sdk(\/index)?$/.test(spec);

/** Engine files that may import the SDK (the host side of it), and whether only `import type` is allowed. */
const ENGINE_SDK_IMPORTERS: Record<string, 'value' | 'type'> = {
  'src/engine/mods/loader.ts': 'value',
  'src/engine/mods/data.ts': 'type',
  'src/engine/mods/store.ts': 'type',
};

/** The engine → SDK imports in `file` (source `src`) that break the rule above. */
function badEngineSdkImports(file: string, src: string): string[] {
  const allowed = ENGINE_SDK_IMPORTERS[file.replace(/\\/g, '/')];
  return importKinds(src)
    .filter(({ spec, typeOnly }) => isSdk(spec) && (allowed === undefined || (allowed === 'type' && !typeOnly)))
    .map(({ spec, typeOnly }) => `${file}: ${typeOnly ? 'import type' : 'import'} ${spec}`);
}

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
    expect(["import { box } from '../../ui/widgets';", "import type { Game } from '../app/game';"].flatMap((l) => importsOf(l)).filter(forbiddenInMods)).toHaveLength(2);
  });

  it('detector tells type-only engine → SDK imports from value imports (positive control)', () => {
    const value = "import { createModApi } from '../../sdk/index';";
    const typeOnly = "import type { ModEntry } from '../../sdk/index';";
    expect(badEngineSdkImports('src/engine/mods/loader.ts', value)).toEqual([]);
    expect(badEngineSdkImports('src/engine/mods/data.ts', typeOnly)).toEqual([]);
    expect(badEngineSdkImports('src/engine/mods/data.ts', value)).toEqual(["src/engine/mods/data.ts: import ../../sdk/index"]);
    expect(badEngineSdkImports('src/engine/mods/store.ts', "export { createModApi } from '../../sdk/index';")).toHaveLength(1);
    expect(badEngineSdkImports('src/engine/sim.ts', typeOnly.replace('../../', '../'))).toEqual(['src/engine/sim.ts: import type ../sdk/index']);
    expect(badEngineSdkImports('src/engine/sim.ts', "import type { Id } from '@openascii/sdk';")).toHaveLength(1);
  });

  it('only the mod loader imports the SDK from the engine; data and store only its types', () => {
    const bad: string[] = [];
    for (const f of walk('src/engine')) bad.push(...badEngineSdkImports(f, readFileSync(f, 'utf8')));
    expect(bad).toEqual([]);
  });

  it('mods import neither engine, render, ui, app nor three', () => {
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
