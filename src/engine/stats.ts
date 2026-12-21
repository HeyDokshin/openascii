import { z } from 'zod';
import type { Id } from './ids';
import type { Registry } from './registry';

export const ModOpSchema = z.enum(['flat', 'add_pct', 'mul']);
export type ModOp = z.infer<typeof ModOpSchema>;

export const StatDefSchema = z.object({
  base: z.number().finite(),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
});
export type StatDef = z.infer<typeof StatDefSchema>;

export const ModifierSchema = z.object({
  stat: z.string().regex(/^[a-z0-9_]+:[a-z0-9_/]+$/) as unknown as z.ZodType<Id>,
  op: ModOpSchema,
  value: z.number().finite(),
  source: z.string(),
});
export type Modifier = z.infer<typeof ModifierSchema>;

/**
 * Stat values from ordered modifiers: (base + Σflat) × (1 + Σadd_pct) × Πmul, clamped to min/max.
 * Results are cached per stat; add/removeSource/setBase invalidate only the stats they touch.
 */
export class StatBlock {
  private readonly mods = new Map<Id, Modifier[]>();
  private readonly bySource = new Map<string, Set<Id>>();
  private readonly baseOverrides = new Map<Id, number>();
  private readonly cache = new Map<Id, number>();

  constructor(private readonly defs: Registry<StatDef>) {}

  add(m: Modifier): void {
    if (!Number.isFinite(m.value)) return;
    let list = this.mods.get(m.stat);
    if (!list) this.mods.set(m.stat, (list = []));
    list.push(m);
    let touched = this.bySource.get(m.source);
    if (!touched) this.bySource.set(m.source, (touched = new Set()));
    touched.add(m.stat);
    this.cache.delete(m.stat);
  }

  removeSource(source: string): void {
    const touched = this.bySource.get(source);
    if (!touched) return;
    for (const stat of touched) {
      const list = this.mods.get(stat)!;
      let w = 0;
      for (let i = 0; i < list.length; i++) if (list[i]!.source !== source) list[w++] = list[i]!;
      list.length = w;
      this.cache.delete(stat);
    }
    this.bySource.delete(source);
  }

  /** Per-block override of the registry base (e.g. class base stats). */
  setBase(stat: Id, value: number): void {
    this.baseOverrides.set(stat, value);
    this.cache.delete(stat);
  }

  get(stat: Id): number {
    const hit = this.cache.get(stat);
    if (hit !== undefined) return hit;
    const def = this.defs.get(stat);
    if (!def) return 0;
    const v = this.compute(stat, def);
    this.cache.set(stat, v);
    return v;
  }

  private compute(stat: Id, def: StatDef): number {
    let flat = 0;
    let pct = 0;
    let mul = 1;
    const list = this.mods.get(stat);
    if (list) {
      for (let i = 0; i < list.length; i++) {
        const m = list[i]!;
        if (m.op === 'flat') flat += m.value;
        else if (m.op === 'add_pct') pct += m.value;
        else mul *= m.value;
      }
    }
    let v = ((this.baseOverrides.get(stat) ?? def.base) + flat) * (1 + pct) * mul;
    if (def.min !== undefined && v < def.min) v = def.min;
    if (def.max !== undefined && v > def.max) v = def.max;
    return v;
  }
}
