type Listener = (payload: unknown) => void;
interface Entry { fn: Listener; owner: string | undefined }

/**
 * Typed-by-string event bus. Listener arrays are copy-on-write: subscribe /
 * unsubscribe allocate a new array, `emit` iterates the current one in place
 * and never allocates, so (un)subscribing during an emit is safe.
 */
export class EventBus {
  /** Called when a listener throws (its owner, the error and the event's type); the other listeners still get the event. */
  onError?: (owner: string | undefined, err: unknown, type: string) => void;
  /** Called with the type of every event sent, before its listeners (whether or not it has any); the app's debug hook counts them. */
  onEmit?: (type: string) => void;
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
    this.onEmit?.(type);
    const list = this.listeners.get(type);
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]!;
      try {
        entry.fn(payload);
      } catch (err) {
        this.report(type, entry.owner, err);
      }
    }
  }

  /** Reports a listener's error to `onError` (default: console.error); an `onError` that throws is logged too, never rethrown. */
  private report(type: string, owner: string | undefined, err: unknown): void {
    if (!this.onError) {
      console.error(`[events] listener for "${type}" (owner: ${owner ?? 'none'}) threw`, err);
      return;
    }
    try {
      this.onError(owner, err, type);
    } catch (handlerErr) {
      console.error(`[events] onError threw while reporting a listener for "${type}" (owner: ${owner ?? 'none'})`, handlerErr, err);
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
