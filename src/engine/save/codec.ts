import type { z } from 'zod';

export interface Versioned<T> {
  version: number;
  schema: z.ZodType<T>;
  /** key = from-version; migrate[v] upgrades a v payload to v + 1 */
  migrate: Record<number, (old: any) => any>;
}

export type SaveErrorCode = 'gap' | 'future' | 'schema' | 'malformed';

export class SaveError extends Error {
  constructor(
    readonly code: SaveErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SaveError';
  }
}

export function encode<T>(def: Versioned<T>, value: T): { v: number; data: T } {
  return { v: def.version, data: value };
}

export function decode<T>(def: Versioned<T>, raw: unknown): T {
  if (typeof raw !== 'object' || raw === null) throw new SaveError('malformed', 'save is not an object');
  const env = raw as { v?: unknown; data?: unknown };
  if (typeof env.v !== 'number' || !Number.isInteger(env.v) || !('data' in env))
    throw new SaveError('malformed', 'save is not { v, data }');
  if (env.v > def.version) throw new SaveError('future', `save version ${env.v} is newer than ${def.version}`);
  let data = env.data;
  for (let v = env.v; v < def.version; v++) {
    const step = def.migrate[v];
    if (!step) throw new SaveError('gap', `no migration from version ${v}`);
    try {
      data = step(data);
    } catch (e) {
      throw new SaveError('schema', `migration from version ${v} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const res = def.schema.safeParse(data);
  if (!res.success) throw new SaveError('schema', res.error.message);
  return res.data;
}
