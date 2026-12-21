/**
 * The balance targets of the pace decision (`docs/balance.md`), measured by the balance bot (`tests/core/bot.ts`) over
 * 40 seeds per class. Slow (a few minutes: hundreds of whole delves), so it runs on GitHub with `npm run test:ci`.
 * `node scripts/playtest.mjs` prints the same numbers as tables.
 *
 * The targets are statistical: each is asserted with a named tolerance, so a change that moves a number a little
 * passes and one that breaks the pace does not. A miss is a balance question first — retune the data, then update
 * `docs/balance.md` — not a reason to widen a tolerance.
 */

import { describe, expect, it } from 'vitest';
import { CLASSES, campaign, freshRun, median, seconds, summarize, type CampaignReport, type DelveReport, type Summary } from '../core/bot';

const SEEDS = 40;
/** The first boss's depth, and how many delves a replayed hero gets to kill it. */
const BOSS_DEPTH = 5;
const MAX_DELVES = 20;
/** A fresh hero pushing on stops at the stairs of this depth at the latest. */
const MAX_DEPTH = 8;

/** A floor takes 60–120 s at 1×: the median floor of all; each depth's median may stray by `FLOOR_SLACK` seconds. */
const FLOOR_SECONDS = Object.freeze({ min: 60, max: 120 });
const FLOOR_SLACK = 15;
/** A fresh level-1 hero clears depth 1 in at least 90% of seeds, and falls before depth 5 in at least 70%. */
const CLEARS_FIRST = 0.9;
const FALLS_BEFORE_BOSS = 0.7;
/** Shares are measured over `SEEDS` seeds: one seed either way is noise. */
const SHARE_SLACK = 1 / SEEDS;
/** A replayed hero first kills the depth-5 boss between delve 3 and delve 10, in the median. */
const BOSS_DELVE = Object.freeze({ min: 3, max: 10 });
/** No room leaves the bot with nothing to press for more than 10 s on average. */
const IDLE_SECONDS = 10;

interface Measured extends Summary {
  /** The median of every floor played, in seconds. */
  floorMedian: number;
}

const results = new Map<string, Measured>();
/** The class's runs, played once and shared by its tests. */
function measured(cls: (typeof CLASSES)[number]): Measured {
  let m = results.get(cls);
  if (m === undefined) {
    const fresh: DelveReport[] = [];
    const runs: CampaignReport[] = [];
    for (let seed = 1; seed <= SEEDS; seed++) fresh.push(freshRun(cls, seed, MAX_DEPTH));
    for (let seed = 1; seed <= SEEDS; seed++) runs.push(campaign(cls, seed, MAX_DELVES, BOSS_DEPTH));
    const floors = [...fresh, ...runs.flatMap((r) => r.delves)].flatMap((d) => d.floors.map((f) => seconds(f.ticks)));
    m = { ...summarize(fresh, runs, BOSS_DEPTH), floorMedian: median(floors) };
    results.set(cls, m);
  }
  return m;
}

describe.each(CLASSES)('balance of %s over 40 seeds (the bot)', (cls) => {
  it('a floor takes 60–120 s at 1×', { timeout: 20 * 60_000 }, () => {
    const m = measured(cls);
    expect(m.floorMedian).toBeGreaterThanOrEqual(FLOOR_SECONDS.min);
    expect(m.floorMedian).toBeLessThanOrEqual(FLOOR_SECONDS.max);
    for (const d of m.byDepth.filter((x) => x.depth <= BOSS_DEPTH)) {
      expect(d.floorSeconds, `depth ${d.depth}`).toBeGreaterThanOrEqual(FLOOR_SECONDS.min - FLOOR_SLACK);
      expect(d.floorSeconds, `depth ${d.depth}`).toBeLessThanOrEqual(FLOOR_SECONDS.max + FLOOR_SLACK);
    }
  });

  it('a fresh level-1 hero clears depth 1 almost always and falls before depth 5 most of the time', { timeout: 20 * 60_000 }, () => {
    const { fresh } = measured(cls);
    expect(fresh.clearedFirst / fresh.n).toBeGreaterThanOrEqual(CLEARS_FIRST - SHARE_SLACK);
    expect(fresh.diedBeforeBoss / fresh.n).toBeGreaterThanOrEqual(FALLS_BEFORE_BOSS - SHARE_SLACK);
  });

  it('a replayed hero first kills the depth-5 boss between delve 3 and delve 10 (median)', { timeout: 20 * 60_000 }, () => {
    const { campaign: c } = measured(cls);
    expect(c.medianBossDelve).toBeGreaterThanOrEqual(BOSS_DELVE.min);
    expect(c.medianBossDelve).toBeLessThanOrEqual(BOSS_DELVE.max);
  });

  it('no room leaves the bot with nothing to press for more than 10 s on average', { timeout: 20 * 60_000 }, () => {
    expect(measured(cls).idleMean).toBeLessThanOrEqual(IDLE_SECONDS);
  });
});
