/**
 * The balance targets of the pace decision (`docs/balance.md`), measured by the balance bot (`tests/core/bot.ts`) over
 * 40 seeds per class (seeds 1–40, the set the data was tuned on; `docs/balance.md` also shows a held-out set). The
 * targets are measured with the bot's reference player (`casual`: half a second to a second before each key), and a
 * player who presses nothing and leaves skills and the potion to auto-use (`hands_off`) must still get through depth 1.
 * The replayed hero takes the Sworn Companion node and buys its ranks with Oath Marks as it goes.
 * Oath Marks must buy the first companion rank by the first boss, and gold the Mentor's conveniences within a few
 * delves. A hero nobody plays, who owns none of them, must get through depth 1 too; and the door the game takes by
 * itself at a fork must be no worse than the first one. The dungeons after the crypt are measured in
 * `chain.test.ts`.
 *
 * Slow (a few minutes: hundreds of whole delves), so it runs on GitHub with `npm run test:ci`.
 * `node scripts/playtest.mjs` (and `--chain`) prints the same numbers as tables.
 *
 * The targets are statistical: each is asserted with a named tolerance, so a change that moves a number a little
 * passes and one that breaks the pace does not. A miss is a balance question first — retune the data, then update
 * `docs/balance.md` — not a reason to widen a tolerance.
 */

import { describe, expect, it } from 'vitest';
import { CLASSES, POLICIES, REFERENCE_POLICY, campaign, firstDelve, freshRun, median, ownedAfter, seconds, summarize, survival, type CampaignReport, type DelveReport, type Summary } from '../core/bot';

const SEEDS = 40;
const FIRST_SEED = 1;
/** The first boss's depth, and how many delves a replayed hero gets to kill it. */
const BOSS_DEPTH = 5;
const MAX_DELVES = 20;
/** A fresh hero pushing on stops at the stairs of this depth at the latest. */
const MAX_DEPTH = 8;

/** A floor takes 60–120 s at 1×: every ordinary depth's median; a boss floor may add the boss fight, up to `BOSS_FIGHT_SECONDS`. */
const FLOOR_SECONDS = Object.freeze({ min: 60, max: 120 });
const BOSS_FIGHT_SECONDS = 40;
/** A delve from depth 1 to the first boss's stairs takes eight to twelve minutes (the sum of the depth medians). */
const TO_BOSS_MINUTES = Object.freeze({ min: 8, max: 12 });
/** A fresh level-1 hero clears depth 1 in at least 90% of seeds, and falls before depth 5 in at least 70%. */
const CLEARS_FIRST = 0.9;
const FALLS_BEFORE_BOSS = 0.7;
/** A hero whose player presses nothing (no skill, no potion) clears depth 1 in at least 90% of seeds. */
const HANDS_OFF_CLEARS_FIRST = 0.9;
/** Shares are measured over `SEEDS` seeds: one seed either way is noise. */
const SHARE_SLACK = 1 / SEEDS;
/** A mean depth over `SEEDS` heroes: two of them a floor deeper or not is noise (the held-out seeds of docs/balance.md say which rule is better). */
const DEPTH_SLACK = 2 / SEEDS;
/** A replayed hero first kills the depth-5 boss between delve 3 and delve 10, in the median. */
const BOSS_DELVE = Object.freeze({ min: 3, max: 10 });
/** No room leaves the bot with nothing to press for more than 10 s on average. */
const IDLE_SECONDS = 10;

/** Spec 2026-12-21 (Balance): "the first companion rank is affordable after the first boss kill" — in at least 90% of the crypt runs. */
const FIRST_RANK_AT_BOSS = 0.9;

/** Spec 2026-12-22 (Balance): gold buys the first of the Mentor's conveniences by the hub visit after delve 1 and all three by the one after delve 3, in the median. */
const FIRST_OWNED = 1;
const ALL_OWNED = 3;
/** Spec 2026-12-22 (Balance): a new hero who owns no convenience and whose player presses nothing at all clears depth 1 in at least 90% of seeds. */
const UNPLAYED_CLEARS_FIRST = 0.9;

interface Measured extends Summary {
  /** The median of every floor played, in seconds. */
  floorMedian: number;
  /** The delve whose hub visit bought the first convenience, and the last one (median; never: past `MAX_DELVES`). */
  firstOwned: number;
  allOwned: number;
}

const results = new Map<string, Measured>();
/** The class's runs, played once and shared by its tests. */
function measured(cls: (typeof CLASSES)[number]): Measured {
  let m = results.get(cls);
  if (m === undefined) {
    const fresh: DelveReport[] = [];
    const runs: CampaignReport[] = [];
    const policy = POLICIES[REFERENCE_POLICY];
    for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) fresh.push(freshRun(cls, seed, MAX_DEPTH, policy));
    for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) runs.push(campaign(cls, seed, MAX_DELVES, BOSS_DEPTH, policy));
    const floors = [...fresh, ...runs.flatMap((r) => r.delves)].flatMap((d) => d.floors.map((f) => seconds(f.ticks)));
    const owned = runs.map(ownedAfter);
    m = { ...summarize(fresh, runs, BOSS_DEPTH), floorMedian: median(floors), firstOwned: median(owned.map((o) => o.first ?? MAX_DELVES + 1)), allOwned: median(owned.map((o) => o.all ?? MAX_DELVES + 1)) };
    results.set(cls, m);
  }
  return m;
}

describe.each(CLASSES)('balance of %s over 40 seeds (the bot)', (cls) => {
  it('a floor takes 60–120 s at 1× (a boss floor, its fight more), and depth 1 to the first boss eight to twelve minutes', { timeout: 20 * 60_000 }, () => {
    const m = measured(cls);
    expect(m.floorMedian).toBeGreaterThanOrEqual(FLOOR_SECONDS.min);
    expect(m.floorMedian).toBeLessThanOrEqual(FLOOR_SECONDS.max);
    for (const d of m.byDepth.filter((x) => x.depth <= BOSS_DEPTH)) {
      const extra = d.depth === BOSS_DEPTH ? BOSS_FIGHT_SECONDS : 0;
      expect(d.floorSeconds, `depth ${d.depth}`).toBeGreaterThanOrEqual(FLOOR_SECONDS.min);
      expect(d.floorSeconds, `depth ${d.depth}`).toBeLessThanOrEqual(FLOOR_SECONDS.max + extra);
    }
    expect(m.toBossMinutes).toBeGreaterThanOrEqual(TO_BOSS_MINUTES.min);
    expect(m.toBossMinutes).toBeLessThanOrEqual(TO_BOSS_MINUTES.max);
  });

  it('a hero whose player presses nothing gets through depth 1', { timeout: 20 * 60_000 }, () => {
    const runs: DelveReport[] = [];
    for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) runs.push(freshRun(cls, seed, 1, POLICIES.hands_off));
    const cleared = runs.filter((d) => d.floors.some((f) => f.depth === 1)).length;
    expect(cleared / SEEDS).toBeGreaterThanOrEqual(HANDS_OFF_CLEARS_FIRST - SHARE_SLACK);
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

describe.each(CLASSES)('the companion of %s over 40 seeds (the bot)', (cls) => {
  it('its first rank is bought at the hub after the first crypt boss', { timeout: 20 * 60_000 }, () => {
    expect(measured(cls).campaign.firstRankAffordableAtFirstBoss).toBeGreaterThanOrEqual(FIRST_RANK_AT_BOSS - SHARE_SLACK);
  });
});

describe.each(CLASSES)('a delve of %s that goes on by itself, over 40 seeds (the bot)', (cls) => {
  it("the Mentor's conveniences: the first after delve 1, all three after delve 3 (median)", { timeout: 20 * 60_000 }, () => {
    const m = measured(cls);
    expect(m.firstOwned).toBeLessThanOrEqual(FIRST_OWNED);
    expect(m.allOwned).toBeLessThanOrEqual(ALL_OWNED);
  });

  it('a new hero who owns nothing and whose player presses nothing clears depth 1', { timeout: 20 * 60_000 }, () => {
    let cleared = 0;
    for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) if (firstDelve(cls, seed).floors.some((f) => f.depth === 1)) cleared++;
    expect(cleared / SEEDS).toBeGreaterThanOrEqual(UNPLAYED_CLEARS_FIRST - SHARE_SLACK);
  });

  /**
   * Two kinds of runs, since each says one thing: a fresh hero never reaches the stairs of depth 5 whatever doors it
   * takes, so the share is that of the replayed heroes' delves; those start at the deepest depth unlocked, so the mean
   * depth reached is that of the fresh heroes, who all start at depth 1.
   */
  it("the best door is no worse than the first one: as many delves survive to depth 5's stairs, and heroes get as deep", { timeout: 40 * 60_000 }, () => {
    const play = (policy: keyof typeof POLICIES): { share: number; meanDeepest: number } => {
      const fresh: DelveReport[] = [];
      const replayed: DelveReport[] = [];
      for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) {
        fresh.push(freshRun(cls, seed, MAX_DEPTH, POLICIES[policy]));
        replayed.push(...campaign(cls, seed, MAX_DELVES, BOSS_DEPTH, POLICIES[policy]).delves);
      }
      return { share: survival(replayed, BOSS_DEPTH).share, meanDeepest: survival(fresh, BOSS_DEPTH).meanDeepest };
    };
    const best = play('auto_doors');
    const first = play('first_door');
    expect(best.share).toBeGreaterThanOrEqual(first.share);
    expect(best.meanDeepest).toBeGreaterThanOrEqual(first.meanDeepest - DEPTH_SLACK);
  });
});
