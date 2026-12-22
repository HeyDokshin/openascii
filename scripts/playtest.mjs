#!/usr/bin/env node
/**
 * Plays the built-in `core` mod headless with the balance bot (`tests/core/bot.ts`) and prints what it measured.
 *
 *   node scripts/playtest.mjs [--seeds N] [--seed-from S] [--policy casual|sharp|hands_off|unattended|first_delve|auto_doors|first_door] [--classes core:warden,core:hexwright] [--delves N] [--boss-depth N] [--max-depth N] [--cursed-depth N] [--dungeon ID] [--trace N] [--json] [--verbose]
 *   node scripts/playtest.mjs --chain [--seeds N] [--seed-from S] [--policy P] [--classes ...] [--delves N] [--boss-depth N] [--deep-depth N] [--deep-delves N] [--json]
 *   node scripts/playtest.mjs --unattended [--hub] [--seeds N] [--seed-from S] [--classes ...] [--delves N] [--json]
 *
 * For each class it plays N fresh level-1 heroes from depth 1 of `--dungeon` (default the crypt) until they fall (or
 * reach the stairs of depth `--max-depth`), then N replayed heroes (hub between delves) until the boss of
 * `--boss-depth` first falls or `--delves` delves have passed. The tables: time per floor, depth reached, causes of
 * death, level and gear item level by depth, the delve of the first boss kill, gold and Oath Marks, the longest
 * stretch per room with nothing to press, the delve after which the Mentor's conveniences are owned, the share of
 * delves that reached the boss depth's stairs, and how often a first delve with nothing bought or pressed clears depth 1.
 *
 * `--chain` instead plays N heroes through every dungeon in turn (`chainCampaign`: the crypt until its boss of
 * `--boss-depth` falls, then each next dungeon from depth 1, at most `--delves` delves each) and prints a row per
 * dungeon: entry clear rate, delve of the first boss kill, time per floor, Oath Marks, and what the companion ranks
 * cost in delves. With `--deep-depth`, each hero that killed a dungeon's boss then goes on in it (as the hub left
 * it) to the boss of that depth, for at most `--deep-delves` delves.
 * `--unattended` plays heroes nobody plays: `--delves` delves in a row, each fall going back in where the game sends
 * the hero (`retryDungeon`), with a hub visit in between only with `--hub`; it prints where they ended and how deep
 * they got in each dungeon.
 * The bot's TypeScript is loaded through Vite's server-side module loader (no browser, no build); a run of the default
 * 40 seeds per class takes minutes. `docs/balance.md` records the numbers of the last tuning pass.
 */

import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function args(argv) {
  const o = { seeds: 40, classes: ['core:warden', 'core:hexwright'], delves: 20, bossDepth: 5, maxDepth: 8, cursedDepth: 3, policy: 'casual', seedFrom: 1, json: false, verbose: false, trace: 0, dungeon: 'core:crypt', chain: false, unattended: false, hub: false, deepDepth: 0, deepDelves: 12 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--seeds') o.seeds = Number(next());
    else if (a === '--classes') o.classes = next().split(',');
    else if (a === '--delves') o.delves = Number(next());
    else if (a === '--boss-depth') o.bossDepth = Number(next());
    else if (a === '--max-depth') o.maxDepth = Number(next());
    else if (a === '--json') o.json = true;
    else if (a === '--policy') o.policy = next();
    else if (a === '--seed-from') o.seedFrom = Number(next());
    else if (a === '--verbose') o.verbose = true;
    else if (a === '--trace') o.trace = Number(next());
    else if (a === '--cursed-depth') o.cursedDepth = Number(next());
    else if (a === '--dungeon') o.dungeon = next();
    else if (a === '--chain') o.chain = true;
    else if (a === '--unattended') o.unattended = true;
    else if (a === '--hub') o.hub = true;
    else if (a === '--deep-depth') o.deepDepth = Number(next());
    else if (a === '--deep-delves') o.deepDelves = Number(next());
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

const fmt = (n, d = 1) => (Number.isFinite(n) ? n.toFixed(d) : '-');
const pct = (n, of) => (of === 0 ? '-' : `${Math.round((100 * n) / of)}%`);
const row = (cells, widths) => cells.map((c, i) => String(c).padStart(widths[i] ?? 8)).join(' ');

async function main() {
  const o = args(process.argv.slice(2));
  const server = await createServer({ root: ROOT, configFile: `${ROOT}vite.config.ts`, logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true } });
  try {
    const bot = await server.ssrLoadModule('/tests/core/bot.ts');
    const policy = bot.POLICIES[o.policy];
    if (policy === undefined) throw new Error(`unknown policy ${o.policy}: ${Object.keys(bot.POLICIES).join(', ')}`);
    if (o.chain) return chain(bot, o, policy);
    if (o.unattended) return unattended(bot, o);
    const out = {};
    for (const cls of o.classes) {
      const fresh = [];
      const runs = [];
      for (let s = o.seedFrom; s < o.seedFrom + o.seeds; s++) {
        const t0 = Date.now();
        fresh.push(bot.freshRun(cls, s, o.maxDepth, policy, o.dungeon));
        if (o.verbose) console.error(`${cls} fresh ${s}: ${Date.now() - t0} ms`);
      }
      for (let s = o.seedFrom; s < o.seedFrom + o.seeds; s++) {
        const t0 = Date.now();
        const run = bot.dungeonCampaign(cls, bot.newHero(), o.dungeon, s, s * 1009, o.delves, o.bossDepth, policy);
        runs.push(run);
        if (o.trace && s < o.seedFrom + o.trace)
          run.delves.forEach((d, i) => {
            const hub = run.hubs[i];
            console.error(
              `${cls} #${s} delve ${i + 1}: depth ${d.startDepth}->${d.deepest} ${d.end.reason}${d.killer ? ` (${d.killer})` : ''} lvl ${d.hero.level} gold ${d.hero.gold} ilvl ${bot.gearIlvl(d.hero).toFixed(1)} potion ${d.hero.potion.charges}x${d.hero.potion.heal.toFixed(2)}` +
                (hub ? ` | hub sold ${hub.sold} +${hub.earned}g bought ${hub.bought} potions ${hub.potions} spent ${hub.spent}g ranks ${hub.ranks}` : ''),
            );
          });
        if (o.verbose) console.error(`${cls} replayed ${s}: ${Date.now() - t0} ms`);
      }
      const cursed = [];
      const cursedFresh = [];
      // A hero with one delve and one hub visit behind it (the replayed hero's), from depth 1.
      for (let s = o.seedFrom; s < o.seedFrom + o.seeds; s++) cursed.push(bot.cursedTrial(cls, s, o.cursedDepth, 1, runs[s - o.seedFrom].heroes[0], policy));
      for (let s = o.seedFrom; s < o.seedFrom + o.seeds; s++) cursedFresh.push(bot.cursedTrial(cls, s, o.cursedDepth, o.cursedDepth, undefined, policy));
      out[cls] = bot.summarize(fresh, runs, o.bossDepth, cursed);
      out[cls].cursedAtLevel1 = bot.summarize([], [], o.bossDepth, cursedFresh).cursed;
      const owned = runs.map((r) => bot.ownedAfter(r));
      const after = (key) => bot.median(owned.map((x) => x[key] ?? Infinity));
      out[cls].ownedAfter = { first: after('first'), autoUse: after('autoUse'), all: after('all') };
      out[cls].survival = { fresh: bot.survival(fresh, o.bossDepth), replayed: bot.survival(runs.flatMap((r) => r.delves), o.bossDepth) };
      out[cls].firstDelveClears = runs.filter((_, i) => bot.firstDelve(cls, o.seedFrom + i).floors.some((f) => f.depth === 1)).length;
    }
    if (o.json) {
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    for (const [cls, r] of Object.entries(out)) {
      console.log(`\n== ${cls}: ${o.dungeon}, seeds ${o.seedFrom}-${o.seedFrom + o.seeds - 1}, policy ${o.policy} ==`);
      console.log(`fresh level-1 hero, pushing on: clears depth 1 ${pct(r.fresh.clearedFirst, r.fresh.n)}, falls before depth ${o.bossDepth} ${pct(r.fresh.diedBeforeBoss, r.fresh.n)}, median deepest ${fmt(r.fresh.medianDeepest, 0)}`);
      console.log('fresh deaths by depth:', r.fresh.deathDepths.map(([k, n]) => `${k}: ${n}`).join(', ') || '-');
      console.log('damage taken (fresh):', r.fresh.taken.map(([k, n]) => `${k} ${n}`).join(', ') || '-');
      console.log('causes of death (fresh):', r.fresh.killers.map(([k, n]) => `${k} ${n}`).join(', ') || '-');
      console.log(`replayed hero: first ${o.bossDepth}-depth boss kill at delve median ${fmt(r.campaign.medianBossDelve, 1)} (none within ${o.delves}: ${r.campaign.noBoss}), gold/hour ${fmt(r.campaign.goldPerHour, 0)}`);
      console.log('causes of death (replayed):', r.campaign.killers.map(([k, n]) => `${k} ${n}`).join(', ') || '-');
      console.log(`replayed: ${r.campaign.deaths} deaths in ${r.campaign.delves} delves; level at the first kill ${fmt(r.campaign.levelAtKill)}; levels gained in ${r.campaign.bossFights} boss fights: ${r.campaign.bossLevelUps}`);
      console.log(`Oath Marks: ${fmt(r.campaign.marksPerDelve)} per delve (median); a companion rank held after the hub that followed the boss in ${pct(r.campaign.firstRankAffordableAtFirstBoss, 1)} of runs`);
      console.log(`the Mentor's conveniences, owned after delve (median): the first ${fmt(r.ownedAfter.first)}, auto-use ${fmt(r.ownedAfter.autoUse)}, all three ${fmt(r.ownedAfter.all)}`);
      console.log(`reached the stairs of depth ${o.bossDepth}: ${fmt(100 * r.survival.replayed.share)}% of replayed delves, ${fmt(100 * r.survival.fresh.share)}% of fresh ones; mean deepest ${fmt(r.survival.replayed.meanDeepest, 2)} replayed, ${fmt(r.survival.fresh.meanDeepest, 2)} fresh`);
      console.log(`first delve in the crypt, nothing bought and nothing pressed: clears depth 1 ${pct(r.firstDelveClears, r.fresh.n)}`);
      console.log(`cursed chest by depth ${o.cursedDepth}, hero after one delve and the hub, from depth 1: opened in ${r.cursed.opened} of ${r.cursed.n} seeds, fell there ${r.cursed.died}`);
      console.log(`cursed chest at depth ${o.cursedDepth}, level 1 from there: opened in ${r.cursedAtLevel1.opened} of ${r.cursedAtLevel1.n} seeds, fell there ${r.cursedAtLevel1.died}`);
      console.log(`depth 1 to the stairs of depth ${o.bossDepth} (sum of median floors): ${fmt(r.toBossMinutes)} min`);
      console.log(`room idle (longest stretch with nothing to press): mean ${fmt(r.idleMean)} s, p90 ${fmt(r.idleP90)} s`);
      const w = [6, 8, 8, 8, 6, 6, 6, 7];
      console.log(row(['depth', 'floor s', 'p10 s', 'p90 s', 'level', 'ilvl', 'life', 'floors'], w));
      for (const d of r.byDepth) console.log(row([d.depth, fmt(d.floorSeconds), fmt(d.p10), fmt(d.p90), fmt(d.level), fmt(d.gearIlvl), pct(d.life, 1), d.floors], w));
    }
  } finally {
    await server.close();
  }
}

/** `--unattended`: delve after delve with nobody at the keys, a row per dungeon. */
function unattended(bot, o) {
  const out = {};
  for (const cls of o.classes) {
    const runs = [];
    for (let s = o.seedFrom; s < o.seedFrom + o.seeds; s++) runs.push(bot.unattendedRun(cls, s, o.delves, o.hub));
    out[cls] = bot.DUNGEON_CHAIN.map((dungeon) => {
      const there = runs.map((r) => r.filter((d) => d.dungeon === dungeon)).filter((ds) => ds.length > 0);
      const all = there.flat();
      const deepest = [...all.reduce((m, d) => m.set(d.deepest, (m.get(d.deepest) ?? 0) + 1), new Map())].sort((a, b) => a[0] - b[0]);
      return { dungeon, reached: there.length, endedIn: runs.filter((r) => r.at(-1)?.dungeon === dungeon).length, delves: all.length, deepest };
    });
  }
  if (o.json) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  for (const [cls, rows] of Object.entries(out)) {
    console.log(`\n== ${cls}: nobody at the keys, seeds ${o.seedFrom}-${o.seedFrom + o.seeds - 1}, ${o.delves} delves each, ${o.hub ? 'a hub visit' : 'nothing'} between them ==`);
    for (const r of rows) console.log(`${r.dungeon}: reached by ${r.reached}, the last delve of ${r.endedIn}; ${r.delves} delves, by deepest depth ${r.deepest.map(([d, n]) => `${d}: ${n}`).join(', ') || '-'}`);
  }
}

/** `--chain`: every dungeon in turn, a row per dungeon. */
function chain(bot, o, policy) {
  const out = {};
  for (const cls of o.classes) {
    const runs = [];
    const deep = {};
    for (let s = o.seedFrom; s < o.seedFrom + o.seeds; s++) {
      const t0 = Date.now();
      const run = bot.chainCampaign(cls, s, o.delves, o.bossDepth, policy);
      runs.push(run);
      if (o.deepDepth > o.bossDepth) {
        // Each dungeon deeper, by the hero its own boss left and by the hero the last boss of the chain left.
        const last = run.perDungeon.findLast((d) => d.afterBoss !== null)?.afterBoss ?? null;
        run.perDungeon.forEach((d, k) => {
          if (d.afterBoss === null) return;
          const own = bot.dungeonCampaign(cls, structuredClone(d.afterBoss), d.dungeon, s, 1_000_000 + s * 1009 + k * 250, o.deepDelves, o.deepDepth, policy);
          (deep[`${d.dungeon} (its own boss's hero)`] ??= []).push(own);
          if (last === null || last === d.afterBoss) return;
          const later = bot.dungeonCampaign(cls, structuredClone(last), d.dungeon, s, 1_000_000 + s * 1009 + k * 250, o.deepDelves, o.deepDepth, policy);
          (deep[`${d.dungeon} (the last boss's hero)`] ??= []).push(later);
        });
      }
      if (o.verbose) console.error(`${cls} chain ${s}: ${Date.now() - t0} ms, ${run.perDungeon.map((d) => `${d.dungeon} ${d.bossDelve ?? '-'}`).join(', ')}`);
    }
    const def = bot.classCompanion(cls);
    const sum = bot.summarizeChain(runs, o.delves);
    out[cls] = { ...sum, allRanksCost: def === undefined ? NaN : bot.allRanksCost(def), deep: Object.fromEntries(Object.entries(deep).map(([k, rs]) => [k, deepRow(bot, rs, o)])) };
  }
  if (o.json) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  for (const [cls, r] of Object.entries(out)) {
    console.log(`\n== ${cls}: chain, seeds ${o.seedFrom}-${o.seedFrom + o.seeds - 1}, policy ${o.policy}, at most ${o.delves} delves a dungeon, boss of depth ${o.bossDepth} ==`);
    const w = [22, 7, 8, 7, 6, 6, 7, 7, 7, 7, 8, 7, 7];
    console.log(row(['dungeon', 'reached', 'entry 1', 'boss dv', 'none', 'lvl in', 'ilvl in', 'floor s', 'delves', 'deaths', 'marks/dv', 'marks/h', 'at boss'], w));
    for (const d of r.rows)
      console.log(row([d.dungeon, d.reached, pct(d.entryCleared, r.n), fmt(d.medianBossDelve), d.noBoss, fmt(d.entryLevel), fmt(d.entryIlvl), fmt(d.floorSeconds), d.delves, d.deaths, fmt(d.marksPerDelve), fmt(d.marksPerHour, 0), fmt(d.marksAtFirstBoss, 0)], w));
    for (const d of r.rows)
      if (d.killers.length > 0)
        console.log(`deaths in ${d.dungeon}:`, d.deathDepths.map(([k, n]) => `${k}: ${n}`).join(', '), '| by', d.killers.map(([k, n]) => `${k} ${n}`).join(', '), `| levels gained in ${d.bossFights} boss fights: ${d.bossLevelUps}`);
    console.log(`Oath Marks over the chain: ${fmt(r.marksPerDelve)} per delve (median; mean ${fmt(r.marksMean, 2)}), ${fmt(r.marksPerHour, 0)} per hour; every companion rank costs ${r.allRanksCost} = ${fmt(r.allRanksCost / r.marksPerDelve)} delves of the median, ${fmt(r.allRanksCost / r.marksMean)} of the mean`);
    console.log(`companion: a rank held after the crypt boss's hub in ${pct(r.firstRankAtBoss, 1)} of runs; first rank bought after ${fmt(r.delvesToFirstRank, 0)} delves (median; never: ${r.noRank}); ranks held at the end ${fmt(r.ranksAtEnd, 0)}`);
    for (const d of r.rows) {
      if (d.reached === 0) continue;
      console.log(`  ${d.dungeon}:`, d.byDepth.map((x) => `d${x.depth} ${fmt(x.floorSeconds, 0)}s L${fmt(x.level, 0)} i${fmt(x.gearIlvl, 0)}`).join(', '));
    }
    for (const [dungeon, d] of Object.entries(r.deep))
      console.log(`deeper in ${dungeon} to the boss of depth ${o.deepDepth} (${d.n} heroes past depth ${o.bossDepth}): killed by ${d.killed}, delve median ${fmt(d.medianBossDelve)}; deaths by depth ${d.deathDepths || '-'}; killers ${d.killers || '-'}; ${d.byDepth}`);
  }
}

/** The heroes that went on deeper in one dungeon. */
function deepRow(bot, rs, o) {
  const ds = rs.flatMap((r) => r.delves);
  const died = ds.filter((d) => d.end.reason === 'died');
  const tally = (xs) => [...xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}: ${n}`).join(', ');
  const s = bot.summarize([], rs, o.deepDepth);
  return {
    n: rs.length,
    killed: rs.filter((r) => r.bossDelve !== null).length,
    medianBossDelve: bot.median(rs.map((r) => r.bossDelve ?? o.deepDelves + 1)),
    deathDepths: tally(died.map((d) => d.end.depth)),
    killers: tally(died.map((d) => d.killer)),
    byDepth: s.byDepth.map((x) => `d${x.depth} ${fmt(x.floorSeconds, 0)}s L${fmt(x.level, 0)} i${fmt(x.gearIlvl, 0)}`).join(', '),
  };
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
