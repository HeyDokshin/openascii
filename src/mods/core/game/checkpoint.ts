/**
 * Checkpoints and the end of a delve, on the hero alone. Pure: no world access.
 *
 * A delve counts what it has `found` since it began. At every stairs room the part not yet in the hero is added to
 * it (`bankCheckpoint`) and the hero records the checkpoint, so a game closed later returns the hero to the hub with
 * everything up to those stairs. `settleDelve` is the one place a delve's outcome is applied:
 * - `left` (by the stairs): everything found is kept;
 * - `closed` (the game was closed, or the delve abandoned): what was banked stays, the gold and materials found since
 *   are lost, with no other penalty;
 * - `died`: a share of the gold and materials found during the whole delve is lost (rounded down per amount),
 *   items are kept.
 *
 * Experience is not banked here: it goes into the hero (levels included) the moment it is earned, inside the
 * simulation (`delve/progress.ts`), and no end of a delve takes it back — left, died or abandoned. `found.xp` only
 * counts it for the summary (always kept, never lost). Only a game closed mid-floor loses the experience earned since
 * the stairs, as it loses everything else since then: storage holds the hero as written at the last stairs.
 */

import type { Id } from '@openascii/sdk';
import { PURSE_MAX, type DelveCheckpoint, type Found, type HeroSave } from './hero';

export type { DelveCheckpoint, Found };

/** Why a delve ended. */
export type DelveEndReason = 'left' | 'died' | 'closed';

/** What a delve keeps and loses. */
export interface DelveOutcome {
  kept: Found;
  lost: Found;
}

export const newFound = (): Found => ({ gold: 0, materials: {}, items: 0, xp: 0 });

const copyFound = (f: Found): Found => ({ gold: f.gold, materials: { ...f.materials }, items: f.items, xp: f.xp });

/** `a − b` per amount, never below zero; materials that come to zero are left out. */
function minus(a: Found, b: Found): Found {
  const materials: Record<Id, number> = {};
  for (const [id, n] of Object.entries(a.materials) as [Id, number][]) {
    const left = n - (b.materials[id] ?? 0);
    if (left > 0) materials[id] = left;
  }
  return { gold: Math.max(0, a.gold - b.gold), materials, items: Math.max(0, a.items - b.items), xp: Math.max(0, a.xp - b.xp) };
}

/** What the hero holds of one amount from this delve: `kept`, or, when more was added than fitted (`changed` < the gain), `banked + changed`. */
const held1 = (kept: number, banked: number, changed: number): number => (kept > banked ? Math.max(0, banked + changed) : kept);

/**
 * Changes the hero's gold and materials by `kept − banked` (what it should hold from this delve minus what it holds
 * already), never below zero nor above `PURSE_MAX` (a purse that full keeps no more). Experience is the hero's already.
 * Returns the gold and materials the hero holds from this delve afterwards: `banked` plus what the hero's purse
 * really changed by (the same as `kept` unless the cap held something back).
 */
function applyDelta(hero: HeroSave, kept: Found, banked: Found): { gold: number; materials: Record<Id, number> } {
  const before = hero.gold;
  hero.gold = Math.min(PURSE_MAX, Math.max(0, hero.gold + kept.gold - banked.gold));
  const held: { gold: number; materials: Record<Id, number> } = { gold: held1(kept.gold, banked.gold, hero.gold - before), materials: {} };
  const ids = new Set([...Object.keys(kept.materials), ...Object.keys(banked.materials)] as Id[]);
  for (const id of ids) {
    const was = hero.materials[id] ?? 0;
    const n = was + (kept.materials[id] ?? 0) - (banked.materials[id] ?? 0);
    if (n > 0) hero.materials[id] = Math.min(PURSE_MAX, n);
    else delete hero.materials[id];
    const now = hero.materials[id] ?? 0;
    const have = held1(kept.materials[id] ?? 0, banked.materials[id] ?? 0, now - was);
    if (have > 0) held.materials[id] = have;
  }
  return held;
}

const NOTHING: Found = Object.freeze({ gold: 0, materials: Object.freeze({}), items: 0, xp: 0 }) as Found;

/**
 * The hero reached the stairs room of `depth` in `dungeon` having found `found` this delve: what is new since the last
 * checkpoint goes into the hero and the checkpoint is recorded. Nothing is unlocked here (see `reachDepth`).
 */
export function bankCheckpoint(hero: HeroSave, dungeon: Id, depth: number, found: Found): void {
  const banked = hero.checkpoint?.banked ?? NOTHING;
  const held = applyDelta(hero, found, banked);
  // The checkpoint holds what the hero really got (a full purse takes less than was found).
  hero.checkpoint = { dungeon, depth, banked: { ...copyFound(found), gold: held.gold, materials: held.materials } };
}

/**
 * The hero arrived on `depth` of `dungeon`: it becomes the deepest depth reached there (a starting depth the portal
 * offers) if it is deeper than the one recorded. Returns whether the hero changed.
 */
export function reachDepth(hero: HeroSave, dungeon: Id, depth: number): boolean {
  if ((hero.unlocked[dungeon] ?? 0) >= depth) return false;
  hero.unlocked[dungeon] = depth;
  return true;
}

/**
 * Banks the bosses slain (`kills`, one id per kill) into the hero's `bossKills`. A kill is a record like experience:
 * it opens no depth by itself (a depth unlocks when the hero arrives on it, `reachDepth`). Returns whether the hero
 * changed.
 */
export function bankBossKills(hero: HeroSave, kills: readonly Id[]): boolean {
  if (kills.length === 0) return false;
  for (const id of kills) hero.bossKills[id] = (hero.bossKills[id] ?? 0) + 1;
  return true;
}

/** Share of `n` lost on death, rounded down; `share` is clamped to 0..1 (NaN reads as 0). */
const lossOf = (n: number, share: number): number => Math.floor(n * (share > 0 ? Math.min(share, 1) : 0));

/**
 * Applies the end of a delve that found `found` to the hero and clears its checkpoint; returns what was kept and lost.
 * Every end counts as one of the hero's delves, after which the vendors roll their stock anew (`shop` is forgotten).
 */
export function settleDelve(hero: HeroSave, found: Found, reason: DelveEndReason, deathLossShare: number): DelveOutcome {
  const banked = hero.checkpoint?.banked ?? NOTHING;
  let kept: Found;
  let lost: Found;
  if (reason === 'left') {
    kept = copyFound(found);
    lost = newFound();
  } else if (reason === 'closed') {
    kept = copyFound(banked);
    lost = minus(found, banked);
    kept.xp = found.xp;
    lost.xp = 0;
  } else {
    lost = newFound();
    lost.gold = lossOf(found.gold, deathLossShare);
    for (const [id, n] of Object.entries(found.materials) as [Id, number][]) {
      const l = lossOf(n, deathLossShare);
      if (l > 0) lost.materials[id] = l;
    }
    kept = minus(found, lost);
  }
  if (reason !== 'closed') {
    // What a full purse could not take is not kept: it is reported as lost.
    const held = applyDelta(hero, kept, banked);
    lost.gold += kept.gold - held.gold;
    kept.gold = held.gold;
    for (const id of new Set([...Object.keys(kept.materials), ...Object.keys(held.materials)] as Id[])) {
      const have = held.materials[id] ?? 0;
      const short = (kept.materials[id] ?? 0) - have;
      if (short > 0) lost.materials[id] = (lost.materials[id] ?? 0) + short;
      if (have > 0) kept.materials[id] = have;
      else delete kept.materials[id];
    }
  }
  hero.checkpoint = null;
  hero.delves++;
  hero.shop = {};
  return { kept, lost };
}
