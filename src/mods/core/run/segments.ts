/** Segment planning for a biome: pure (no World), deterministic for a given Rng. */

import type { Id, Rng, Tag } from '@openascii/sdk';
import type { BiomeDef, SegmentDef } from './defs';

/** Read access to segment entries; a `segments` registry satisfies it. */
export interface SegmentSource {
  resolve(ref: Id | Tag): readonly Id[];
  get(id: Id): SegmentDef | undefined;
}

export interface PlannedSegment {
  id: Id;
  /** World x (cells from the plan's start) where the segment begins. */
  startX: number;
}

interface Candidate {
  id: Id;
  def: SegmentDef;
}

const byWeight = (c: Candidate): number => c.def.weight;

/**
 * Lays segments end to end from x = 0 until they cover `[0, biome.length)`.
 * At each x a segment qualifies when its `minDifficulty` ≤ the biome's difficulty there
 * (linear from `difficulty[0]` to `difficulty[1]` over the length); while none do, the
 * easiest ones are used. Picks are weighted; the previous segment is excluded when at
 * least two qualify. An empty tag gives `[]`.
 */
export function planSegments(biome: BiomeDef, segs: SegmentSource, rng: Rng): PlannedSegment[] {
  const all: Candidate[] = [];
  for (const id of segs.resolve(biome.segments)) {
    const def = segs.get(id);
    if (def !== undefined) all.push({ id, def });
  }
  if (all.length === 0) return [];
  let easiest = Infinity;
  for (const c of all) easiest = Math.min(easiest, c.def.minDifficulty);

  const [from, to] = biome.difficulty;
  const plan: PlannedSegment[] = [];
  const eligible: Candidate[] = [];
  let prev: Id | undefined;
  for (let x = 0; x < biome.length; ) {
    const d = from + (to - from) * (x / biome.length);
    eligible.length = 0;
    for (const c of all) if (c.def.minDifficulty <= Math.max(d, easiest)) eligible.push(c);
    if (eligible.length >= 2) {
      const i = eligible.findIndex((c) => c.id === prev);
      if (i >= 0) eligible.splice(i, 1);
    }
    const pick = rng.pickWeighted(eligible, byWeight)!;
    plan.push({ id: pick.id, startX: x });
    prev = pick.id;
    x += pick.def.length;
  }
  return plan;
}
