import type { Id } from './ids';
import type { Simulation } from './sim';

export const TICK_HZ = 60;
export const MAX_CATCHUP_TICKS = 5;
const STEP = 1 / TICK_HZ;

export interface System {
  id: Id;
  order: number;
  owner: string;
  tick(sim: Simulation): void;
}

/** Fixed-timestep accumulator. Bounded catch-up: excess backlog is dropped. */
export class FixedLoop {
  /** Leftover fraction of a tick, in [0,1). */
  alpha = 0;
  private acc = 0;

  constructor(private readonly step: () => void) {}

  advance(dtSeconds: number): number {
    if (!(dtSeconds > 0)) dtSeconds = 0;
    this.acc += dtSeconds;
    let ran = 0;
    while (this.acc >= STEP && ran < MAX_CATCHUP_TICKS) {
      this.acc -= STEP;
      this.step();
      ran++;
    }
    if (this.acc >= STEP) this.acc = 0;
    this.alpha = this.acc / STEP;
    return ran;
  }
}
