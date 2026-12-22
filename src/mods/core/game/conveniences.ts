/**
 * What a new hero does not have yet and buys at the Mentor for gold: the faster game speeds and auto-use. Pure: no
 * world access. A hero saved before they were sold owns them all.
 */

import { allAuto } from './autoUse';
import type { HeroSave } from './hero';

export type Convenience = 'speed2' | 'speed3' | 'autoUse';
/** In the order the Mentor's sheet shows them. */
export const CONVENIENCES: readonly Convenience[] = Object.freeze(['speed2', 'speed3', 'autoUse'] as const);
export type Owned = Record<Convenience, boolean>;

/** What each costs in gold, unless the settings say otherwise. */
export const CONVENIENCE_DEFAULTS: Readonly<Record<Convenience, number>> = Object.freeze({ speed2: 40, speed3: 120, autoUse: 60 });

export const ownsAll = (): Owned => ({ speed2: true, speed3: true, autoUse: true });
export const ownsNone = (): Owned => ({ speed2: false, speed3: false, autoUse: false });

export type BuyRefusal = 'owned' | 'needs_speed2' | 'gold';

export function whyNotBuy(h: HeroSave, what: Convenience, prices: Record<Convenience, number>): BuyRefusal | null {
  if (h.conveniences[what]) return 'owned';
  if (what === 'speed3' && !h.conveniences.speed2) return 'needs_speed2';
  return h.gold < prices[what] ? 'gold' : null;
}

/**
 * Buys `what`, taking its gold (null), or says why not and changes nothing. Auto-use turns every auto flag on with it:
 * a purchase that visibly does nothing would read as broken.
 */
export function buyConvenience(h: HeroSave, what: Convenience, prices: Record<Convenience, number>): BuyRefusal | null {
  const why = whyNotBuy(h, what, prices);
  if (why !== null) return why;
  h.gold -= prices[what];
  h.conveniences[what] = true;
  if (what === 'autoUse') h.auto = allAuto();
  return null;
}

/** Whether `speed` may be played at: 1× and slower always, up to 2× with `speed2`, above it with `speed3`. */
export function ownsSpeed(o: Owned, speed: number): boolean {
  if (speed <= 1) return true;
  return speed <= 2 ? o.speed2 : o.speed3;
}

/** The next index of `speeds` after `index` that is owned, wrapping; `index` when there is no other. */
export function nextSpeed(speeds: readonly number[], index: number, o: Owned): number {
  for (let k = 1; k < speeds.length; k++) {
    const i = (index + k) % speeds.length;
    if (ownsSpeed(o, speeds[i]!)) return i;
  }
  return index;
}

/** `index` if its speed is owned, else the highest owned one below it, else the lowest listed. */
export function usableSpeed(speeds: readonly number[], index: number, o: Owned): number {
  const want = speeds[index]!;
  if (ownsSpeed(o, want)) return index;
  let best = -1;
  let lowest = 0;
  for (let i = 0; i < speeds.length; i++) {
    const s = speeds[i]!;
    if (s < speeds[lowest]!) lowest = i;
    if (s < want && ownsSpeed(o, s) && (best < 0 || s > speeds[best]!)) best = i;
  }
  return best < 0 ? lowest : best;
}
