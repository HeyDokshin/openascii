/**
 * A screen's countdown. Screens are updated once per rendered frame with real time, so it counts whole ticks of
 * `1 / TICK_HZ` out of that time: as long at any refresh rate, and never more than `MAX_STEP_TICKS` in one update, so a
 * tab coming back does not finish it.
 */

import { TICK_HZ } from '@openascii/sdk';

export interface Countdown {
  /** Counts `seconds` from now; 0: off. */
  start(seconds: number): void;
  stop(): void;
  /** Counts the time of one update; true once, on the update in which it ends (it is stopped then). */
  step(dt: number): boolean;
  /** Whole seconds to show, rounded up; 0 when it is not running. */
  left(): number;
}

/** The most one update may count. */
export const MAX_STEP_TICKS = 15;
/** What the sum of frame times may fall short of a whole tick by, in ticks (rounding). */
const SLACK = 1e-6;

export function createCountdown(): Countdown {
  /** Ticks still to count, and the part of a tick counted so far. */
  let ticks = 0;
  let part = 0;
  return {
    start(seconds) {
      ticks = seconds > 0 ? Math.max(1, Math.round(seconds * TICK_HZ)) : 0;
      part = 0;
    },
    stop() {
      ticks = 0;
    },
    step(dt) {
      if (ticks === 0 || !(dt > 0)) return false;
      part += dt * TICK_HZ;
      let whole = Math.floor(part + SLACK);
      part -= whole;
      if (whole > MAX_STEP_TICKS) {
        whole = MAX_STEP_TICKS;
        part = 0;
      }
      ticks = Math.max(0, ticks - whole);
      return ticks === 0;
    },
    left: () => Math.ceil(ticks / TICK_HZ),
  };
}
