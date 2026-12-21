import type { Simulation } from '../src/engine/sim';

/** Run `n` ticks; `inputs[tick]` is emitted as `input:actions` right before that tick. */
export function runTicks(sim: Simulation, n: number, inputs?: Record<number, string[]>): void {
  for (let i = 0; i < n; i++) {
    const actions = inputs?.[sim.tickCount];
    if (actions) sim.events.emit('input:actions', actions);
    sim.tick();
  }
}
