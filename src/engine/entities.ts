/** Plain-data entity/component store. Component instances are pooled; queries are cached. */

export interface ComponentStore<T> {
  add(e: number): T;
  get(e: number): T | undefined;
  has(e: number): boolean;
  remove(e: number): void;
}

interface EntitySnapshot {
  next: number;
  alive: number[];
  components: Record<string, Array<[number, unknown]>>;
}

class Pool<T extends object> implements ComponentStore<T> {
  readonly data = new Map<number, T>();
  /** Bumped whenever membership changes. */
  version = 0;
  private readonly free: T[] = [];

  constructor(
    private readonly owner: EntityStore,
    private readonly make: () => T,
  ) {}

  add(e: number): T {
    if (!this.owner.alive(e)) throw new Error(`cannot add component to dead entity ${e}`);
    const existing = this.data.get(e);
    if (existing) return existing;
    const fresh = this.make();
    let obj = this.free.pop();
    if (obj) {
      const rec = obj as Record<string, unknown>;
      for (const k of Object.keys(rec)) if (!(k in fresh)) delete rec[k];
      Object.assign(obj, fresh);
    } else {
      obj = fresh;
    }
    this.data.set(e, obj);
    this.version++;
    return obj;
  }

  get(e: number): T | undefined {
    return this.data.get(e);
  }

  has(e: number): boolean {
    return this.data.has(e);
  }

  remove(e: number): void {
    const obj = this.data.get(e);
    if (!obj) return;
    this.data.delete(e);
    this.free.push(obj);
    this.version++;
  }

  clear(): void {
    for (const obj of this.data.values()) this.free.push(obj);
    this.data.clear();
    this.version++;
  }
}

interface QueryEntry {
  pools: Pool<object>[];
  versions: number[];
  result: readonly number[];
}

export class EntityStore {
  private nextId = 1;
  private readonly aliveSet = new Set<number>();
  private readonly pools = new Map<string, Pool<object>>();
  private readonly queries = new Map<string, QueryEntry>();

  create(): number {
    const e = this.nextId++;
    this.aliveSet.add(e);
    return e;
  }

  destroy(e: number): void {
    if (!this.aliveSet.delete(e)) return;
    for (const pool of this.pools.values()) pool.remove(e);
  }

  alive(e: number): boolean {
    return this.aliveSet.has(e);
  }

  defineComponent<T extends object>(name: string, make: () => T): ComponentStore<T> {
    if (this.pools.has(name)) throw new Error(`component "${name}" already defined`);
    const pool = new Pool<T>(this, make);
    this.pools.set(name, pool as Pool<object>);
    return pool;
  }

  /** Entities having all named components, ascending id. Same array until membership changes. */
  query(...names: string[]): readonly number[] {
    const key = names.join('\u0000');
    let q = this.queries.get(key);
    if (!q) {
      const pools = names.map((n) => {
        const p = this.pools.get(n);
        if (!p) throw new Error(`unknown component "${n}"`);
        return p;
      });
      q = { pools, versions: pools.map(() => -1), result: [] };
      this.queries.set(key, q);
    }
    let stale = false;
    for (let i = 0; i < q.pools.length; i++) {
      if (q.pools[i]!.version !== q.versions[i]) {
        stale = true;
        break;
      }
    }
    if (stale) {
      const out: number[] = [];
      const first = q.pools[0];
      if (first) {
        outer: for (const e of first.data.keys()) {
          for (let i = 1; i < q.pools.length; i++) if (!q.pools[i]!.has(e)) continue outer;
          out.push(e);
        }
      }
      out.sort((a, b) => a - b);
      q.result = out;
      for (let i = 0; i < q.pools.length; i++) q.versions[i] = q.pools[i]!.version;
    }
    return q.result;
  }

  snapshot(): unknown {
    const components: EntitySnapshot['components'] = {};
    for (const [name, pool] of this.pools) {
      const rows: Array<[number, unknown]> = [];
      for (const [e, data] of pool.data) rows.push([e, structuredClone(data)]);
      rows.sort((a, b) => a[0] - b[0]);
      components[name] = rows;
    }
    const snap: EntitySnapshot = { next: this.nextId, alive: [...this.aliveSet].sort((a, b) => a - b), components };
    return snap;
  }

  restore(s: unknown): void {
    const snap = s as EntitySnapshot;
    this.nextId = snap.next;
    this.aliveSet.clear();
    for (const e of snap.alive) this.aliveSet.add(e);
    for (const [name, pool] of this.pools) {
      pool.clear();
      for (const [e, data] of snap.components[name] ?? []) {
        Object.assign(pool.add(e), structuredClone(data));
      }
    }
  }
}
