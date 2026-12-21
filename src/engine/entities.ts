/** Plain-data entity/component store. Component instances are pooled; queries are cached. */

export interface ComponentStore<T> {
  add(e: number): T;
  get(e: number): T | undefined;
  has(e: number): boolean;
  remove(e: number): void;
}

interface DestroyListener {
  fn: (e: number) => void;
  owner: string | undefined;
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
    private readonly reset: (c: T) => void,
  ) {}

  add(e: number): T {
    if (!this.owner.alive(e)) throw new Error(`cannot add component to dead entity ${e}`);
    const existing = this.data.get(e);
    if (existing) return existing;
    let obj = this.free.pop();
    if (obj) this.reset(obj);
    else obj = this.make();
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

/** Cached entity query. Hold one; `ids` does not allocate while membership is unchanged. */
export interface Query {
  /** Ascending entity ids; same array instance until membership changes. */
  readonly ids: readonly number[];
}

class QueryImpl implements Query {
  private result: readonly number[] = [];
  private readonly versions: number[];

  constructor(private readonly pools: Pool<object>[]) {
    this.versions = pools.map(() => -1);
  }

  get ids(): readonly number[] {
    const pools = this.pools;
    let stale = false;
    for (let i = 0; i < pools.length; i++) {
      if (pools[i]!.version !== this.versions[i]) {
        stale = true;
        break;
      }
    }
    if (stale) {
      const out: number[] = [];
      const first = pools[0];
      if (first) {
        outer: for (const e of first.data.keys()) {
          for (let i = 1; i < pools.length; i++) if (!pools[i]!.has(e)) continue outer;
          out.push(e);
        }
      }
      out.sort((a, b) => a - b);
      this.result = out;
      for (let i = 0; i < pools.length; i++) this.versions[i] = pools[i]!.version;
    }
    return this.result;
  }
}

export class EntityStore {
  private nextId = 1;
  private readonly aliveSet = new Set<number>();
  private readonly pools = new Map<string, Pool<object>>();
  private readonly queries = new Map<string, QueryImpl>();
  private destroyListeners: readonly DestroyListener[] = [];
  /**
   * Called when an `onDestroy` listener throws; that listener is already removed. Default: console.error.
   * The destroy itself and the other listeners still run.
   */
  onListenerError?: (owner: string | undefined, err: unknown) => void;

  create(): number {
    const e = this.nextId++;
    this.aliveSet.add(e);
    return e;
  }

  destroy(e: number): void {
    if (!this.aliveSet.delete(e)) return;
    for (const pool of this.pools.values()) pool.remove(e);
    this.notifyDestroyed(e);
  }

  /**
   * Called after an entity is destroyed, and by `restore()` for every entity alive
   * before it (restore ends the old world; ids may then be reused). Returns an unsubscribe.
   */
  onDestroy(fn: (e: number) => void, owner?: string): () => void {
    const entry: DestroyListener = { fn, owner };
    this.destroyListeners = [...this.destroyListeners, entry];
    return () => {
      this.destroyListeners = this.destroyListeners.filter((l) => l !== entry);
    };
  }

  /** Removes every `onDestroy` listener registered with `owner`. */
  removeOwner(owner: string): void {
    if (this.destroyListeners.some((l) => l.owner === owner)) this.destroyListeners = this.destroyListeners.filter((l) => l.owner !== owner);
  }

  private notifyDestroyed(e: number): void {
    const list = this.destroyListeners;
    for (let i = 0; i < list.length; i++) {
      const l = list[i]!;
      try {
        l.fn(e);
      } catch (err) {
        this.destroyListeners = this.destroyListeners.filter((x) => x !== l);
        if (this.onListenerError) this.onListenerError(l.owner, err);
        else console.error(`[entities] onDestroy listener (owner: ${l.owner ?? 'none'}) threw and was removed`, err);
      }
    }
  }

  alive(e: number): boolean {
    return this.aliveSet.has(e);
  }

  /** `reset` re-initialises a reused (pooled) instance in place; it is not called on a fresh `make()`. */
  defineComponent<T extends object>(name: string, make: () => T, reset: (c: T) => void): ComponentStore<T> {
    if (this.pools.has(name)) throw new Error(`component "${name}" already defined`);
    const pool = new Pool<T>(this, make, reset);
    this.pools.set(name, pool as unknown as Pool<object>);
    return pool;
  }

  /** The store defined under `name`. Lets a mod reach another mod's components without importing it. */
  component<T extends object>(name: string): ComponentStore<T> {
    const pool = this.pools.get(name);
    if (!pool) throw new Error(`component "${name}" is not defined`);
    return pool as unknown as ComponentStore<T>;
  }

  hasComponent(name: string): boolean {
    return this.pools.has(name);
  }

  /** Obtain a cached Query once (e.g. at plugin setup) and read `.ids` each tick. */
  defineQuery(...names: string[]): Query {
    const key = names.join('\u0000');
    let q = this.queries.get(key);
    if (!q) {
      const pools = names.map((n) => {
        const p = this.pools.get(n);
        if (!p) throw new Error(`unknown component "${n}"`);
        return p;
      });
      q = new QueryImpl(pools);
      this.queries.set(key, q);
    }
    return q;
  }

  /** Convenience; allocates per call (rest args + key). Hot paths must hold a Query from defineQuery. */
  query(...names: string[]): readonly number[] {
    return this.defineQuery(...names).ids;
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
    const ended = [...this.aliveSet];
    this.nextId = snap.next;
    this.aliveSet.clear();
    for (const e of ended) this.notifyDestroyed(e);
    for (const e of snap.alive) this.aliveSet.add(e);
    for (const [name, pool] of this.pools) {
      pool.clear();
      for (const [e, data] of snap.components[name] ?? []) {
        Object.assign(pool.add(e), structuredClone(data));
      }
    }
  }
}
