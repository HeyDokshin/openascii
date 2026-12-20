type Listener = (payload: unknown) => void;
interface Entry { fn: Listener; owner: string | undefined }

/**
 * Typed-by-string event bus. Listener arrays are copy-on-write: subscribe /
 * unsubscribe allocate a new array, `emit` iterates the current one in place
 * and never allocates, so (un)subscribing during an emit is safe.
 */
export class EventBus {
  onError?: (owner: string | undefined, err: unknown) => void;
  private readonly listeners = new Map<string, readonly Entry[]>();

  on(type: string, fn: Listener, owner?: string): () => void {
    const entry: Entry = { fn, owner };
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), entry]);
    return () => {
      const cur = this.listeners.get(type);
      if (!cur || !cur.includes(entry)) return;
      this.listeners.set(type, cur.filter((e) => e !== entry));
    };
  }

  emit(type: string, payload?: unknown): void {
    const list = this.listeners.get(type);
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]!;
      try {
        entry.fn(payload);
      } catch (err) {
        if (this.onError) this.onError(entry.owner, err);
        else console.error(`[events] listener for "${type}" (owner: ${entry.owner ?? 'none'}) threw`, err);
      }
    }
  }

  removeOwner(owner: string): void {
    for (const [type, list] of this.listeners) {
      if (list.some((e) => e.owner === owner)) {
        this.listeners.set(type, list.filter((e) => e.owner !== owner));
      }
    }
  }
}
