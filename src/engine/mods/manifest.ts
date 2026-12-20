import { z } from 'zod';
import { UNSAFE_KEYS } from '../registry';
import { parseRange, parseVersion } from './semver';

export interface ModManifest {
  id: string;
  name: string;
  version: string;
  sdk: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  loadAfter?: string[];
  entry?: string;
  description?: string;
  author?: string;
}

export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestError';
  }
}

const RESERVED = 'is reserved (__proto__, constructor and prototype cannot be mod ids)';
/** Mod ids key plain objects (`account.settings`, `account.modData`, `writtenWith`), so object-key names are reserved. */
const modId = z
  .string()
  .regex(/^[a-z0-9_]+$/, 'must match [a-z0-9_]+')
  .refine((s) => !UNSAFE_KEYS.has(s), RESERVED);
const version = z.string().refine((s) => parseVersion(s) !== null, 'must be a semver version x.y.z');
const range = z.string().refine((s) => parseRange(s) !== null, 'must be a version range (^x.y.z, ~x.y.z, >=x.y.z, x.y.z or *)');
const deps = z.record(modId, range);

const ManifestSchema: z.ZodType<ModManifest> = z
  .object({
    id: modId,
    name: z.string().min(1),
    version,
    sdk: range,
    dependencies: deps.optional(),
    optionalDependencies: deps.optional(),
    loadAfter: z.array(modId).optional(),
    entry: z.string().min(1).optional(),
    description: z.string().optional(),
    author: z.string().optional(),
  })
  .superRefine((m, ctx) => {
    for (const key of ['dependencies', 'optionalDependencies'] as const)
      if (m[key] && m.id in m[key]) ctx.addIssue({ code: 'custom', path: [key, m.id], message: 'a mod cannot depend on itself' });
  });

/** Validates a parsed `mod.json`; throws ManifestError listing every problem by field path. */
export function parseManifest(raw: unknown): ModManifest {
  const r = ManifestSchema.safeParse(raw);
  const problems = r.success ? [] : r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
  // A record schema drops a `__proto__` key without an issue; a dependency must not vanish silently.
  for (const key of ['dependencies', 'optionalDependencies'] as const) {
    const deps = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>)[key] : undefined;
    if (typeof deps !== 'object' || deps === null) continue;
    for (const id of Object.keys(deps)) if (UNSAFE_KEYS.has(id)) problems.push(`${key}.${id}: ${RESERVED}`);
  }
  if (r.success && problems.length === 0) return r.data;
  throw new ManifestError(`invalid mod.json: ${problems.join('; ')}`);
}
