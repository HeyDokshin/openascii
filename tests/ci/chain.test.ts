/**
 * The dungeons after the crypt (`docs/balance.md`, "The dungeon chain"), measured by the balance bot
 * (`tests/core/bot.ts`): heroes played from level 1 through every dungeon in turn (`chainCampaign`), over
 * `CHAIN_SEEDS` seeds per class with the reference player. Each new dungeon must let in a hero who has killed the
 * previous one's first boss, and its own first boss must fall within a dozen delves; every companion rank together
 * must take many delves of Oath Marks. Slow (a few minutes), so it runs on GitHub with `npm run test:ci`, next to
 * `balance.test.ts`; `node scripts/playtest.mjs --chain --seeds 12` prints the same numbers as tables.
 *
 * As in `balance.test.ts`, a miss is a balance question first — retune the data, then update `docs/balance.md` — not
 * a reason to widen a tolerance.
 */

import { describe, expect, it } from 'vitest';
import { CLASSES, DUNGEON_CHAIN, POLICIES, REFERENCE_POLICY, allRanksCost, chainCampaign, classCompanion, summarizeChain, type ChainSummary } from '../core/bot';

const FIRST_SEED = 1;
/** The first boss's depth in every dungeon. */
const BOSS_DEPTH = 5;
/** Heroes per class played through the whole chain, and how many delves each gets in one dungeon to kill its first boss. */
const CHAIN_SEEDS = 12;
const MAX_DELVES_EACH = 15;
/** The dungeons after the crypt that the chain measures (the mine opened before this plan and keeps its own numbers). */
const NEW_DUNGEONS = DUNGEON_CHAIN.slice(2);
/**
 * Spec 2026-12-21 (Balance): a new dungeon is tuned "so that a hero who has cleared the previous dungeon's first boss
 * can enter" — its first delve clears depth 1 in at least 75% of runs (a run that never reached it counts as not) —
 */
const ENTRY_CLEARS = 0.75;
/** — and its depth-5 boss first falls between delve 2 and delve 12 there, in the median (never: `MAX_DELVES_EACH + 1`). */
const NEW_BOSS_DELVE = Object.freeze({ min: 2, max: 12 });
/** Spec 2026-12-21 (Balance): "the last ranks take many delves" — every rank of a companion costs at least 40 delves of the
 * chain's mean Oath Marks. The mean, not the median of the spec: about half of all delves bring no mark at all, so the
 * median flips between 0 and 1 with a handful of delves. The mean is the larger number here, so 40 delves is harder to meet. */
const ALL_RANKS_DELVES = 40;

const chains = new Map<string, ChainSummary>();
/** The class's chained runs, played once and shared by its tests. */
function chained(cls: (typeof CLASSES)[number]): ChainSummary {
  let m = chains.get(cls);
  if (m === undefined) {
    const policy = POLICIES[REFERENCE_POLICY];
    const runs = Array.from({ length: CHAIN_SEEDS }, (_, i) => chainCampaign(cls, FIRST_SEED + i, MAX_DELVES_EACH, BOSS_DEPTH, policy));
    m = summarizeChain(runs, MAX_DELVES_EACH);
    chains.set(cls, m);
  }
  return m;
}

describe.each(CLASSES)('the dungeon chain of %s over 12 seeds (the bot)', (cls) => {
  it.each(NEW_DUNGEONS)('%s lets in a hero who killed the boss before it, and its first boss falls by delve 2–12 (median)', { timeout: 20 * 60_000 }, (dungeon) => {
    const row = chained(cls).rows.find((r) => r.dungeon === dungeon)!;
    expect(row.entryCleared / CHAIN_SEEDS, `${dungeon} entry`).toBeGreaterThanOrEqual(ENTRY_CLEARS);
    expect(row.medianBossDelve, `${dungeon} boss`).toBeGreaterThanOrEqual(NEW_BOSS_DELVE.min);
    expect(row.medianBossDelve, `${dungeon} boss`).toBeLessThanOrEqual(NEW_BOSS_DELVE.max);
  });

  it('every companion rank together costs many delves of Oath Marks', { timeout: 20 * 60_000 }, () => {
    const def = classCompanion(cls);
    expect(def, `${cls} has a companion`).toBeDefined();
    // Marks must come at all: none would make any cost "many delves".
    const perDelve = chained(cls).marksMean;
    expect(perDelve, `${cls} Oath Marks per delve`).toBeGreaterThan(0);
    expect(allRanksCost(def!) / perDelve).toBeGreaterThanOrEqual(ALL_RANKS_DELVES);
  });
});
