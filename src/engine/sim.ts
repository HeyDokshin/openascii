import { EntityStore } from './entities';
import { EventBus } from './events';
import { GridBuffer } from './grid';
import type { System } from './loop';
import { Registries } from './registry';
import { Rng } from './rng';

export class Simulation {
  readonly registries = new Registries();
  readonly events = new EventBus();
  readonly entities = new EntityStore();
  readonly rng: Rng;
  readonly grid = new GridBuffer();
  tickCount = 0;
  /**
   * Called when a system throws. Returning true keeps the system (it runs again on the next tick, e.g. a built-in one
   * whose owner recovered); otherwise it is removed. Default: logged and removed.
   */
  onSystemError?: (s: System, err: unknown) => boolean | void;

  private systems: System[] = [];
  private sorted: System[] = [];
  private seq = new Map<System, number>();
  private nextSeq = 0;
  private dirty = false;
  private running = false;
  /** Systems added/removed while a tick runs are applied after it. */
  private pendingAdd: System[] = [];
  private pendingRemove = new Set<System>();

  constructor(opts: { seed: number }) {
    this.rng = new Rng(opts.seed);
  }

  /**
   * Systems added during a tick first run on the next tick; systems removed
   * during a tick (removeSystem/removeOwner/throwing and not kept by `onSystemError`) do not run later in that tick.
   */
  addSystem(s: System): void {
    if (this.running) {
      this.pendingAdd.push(s);
      return;
    }
    this.seq.set(s, this.nextSeq++);
    this.systems.push(s);
    this.dirty = true;
  }

  removeOwner(owner: string): void {
    const doomed = this.systems.filter((s) => s.owner === owner);
    for (const s of doomed) this.dropSystem(s);
    this.pendingAdd = this.pendingAdd.filter((s) => s.owner !== owner);
    this.events.removeOwner(owner);
    this.entities.removeOwner(owner);
  }

  /** Ids of the systems that run on the next tick (added ones included, removed ones not), in no particular order. */
  systemIds(): string[] {
    const ids: string[] = [];
    for (const s of this.systems) if (!this.pendingRemove.has(s)) ids.push(s.id);
    for (const s of this.pendingAdd) ids.push(s.id);
    return ids;
  }

  tick(): void {
    this.applyPending();
    if (this.dirty) {
      const seq = this.seq;
      this.sorted = [...this.systems].sort((a, b) => a.order - b.order || seq.get(a)! - seq.get(b)!);
      this.dirty = false;
    }
    const list = this.sorted;
    this.running = true;
    try {
      for (let i = 0; i < list.length; i++) {
        const s = list[i]!;
        if (this.pendingRemove.has(s)) continue;
        try {
          s.tick(this);
        } catch (err) {
          if (this.onSystemError) {
            if (this.onSystemError(s, err) !== true) this.dropSystem(s);
          } else {
            this.dropSystem(s);
            console.error(`[sim] system "${s.id}" (owner: ${s.owner}) threw and was removed`, err);
          }
        }
      }
    } finally {
      this.running = false;
    }
    this.tickCount++;
  }

  private dropSystem(s: System): void {
    if (this.running) {
      this.pendingRemove.add(s);
      return;
    }
    this.removeNow(s);
  }

  private removeNow(s: System): void {
    const i = this.systems.indexOf(s);
    if (i >= 0) this.systems.splice(i, 1);
    this.seq.delete(s);
    this.dirty = true;
  }

  private applyPending(): void {
    if (this.pendingRemove.size > 0) {
      for (const s of this.pendingRemove) this.removeNow(s);
      this.pendingRemove.clear();
    }
    if (this.pendingAdd.length > 0) {
      for (const s of this.pendingAdd) this.addSystem(s);
      this.pendingAdd.length = 0;
    }
  }
}
