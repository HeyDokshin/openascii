/** Action mapping: DOM-free; fed `KeyboardEvent.code` strings by the app layer. */

export type Action = string;

export const DEFAULT_BINDINGS: Record<Action, string[]> = {
  up: ['ArrowUp', 'KeyW'],
  down: ['ArrowDown', 'KeyS'],
  left: ['ArrowLeft', 'KeyA'],
  right: ['ArrowRight', 'KeyD'],
  confirm: ['Enter', 'Space'],
  back: ['Escape'],
  pause: ['Escape'],
  dash: ['ShiftLeft'],
  ability1: ['KeyJ'],
  ability2: ['KeyK'],
};

export class InputMap {
  private readonly bindings = new Map<Action, string[]>();
  private readonly byCode = new Map<string, Action[]>();
  private readonly heldCodes = new Set<string>();
  private readonly heldCount = new Map<Action, number>();
  private readonly edge = new Set<Action>();

  constructor(bindings: Record<Action, string[]>) {
    for (const [a, codes] of Object.entries(bindings)) this.bindings.set(a, [...codes]);
    this.rebuild();
  }

  keyDown(code: string): void {
    const actions = this.byCode.get(code);
    if (actions === undefined || this.heldCodes.has(code)) return;
    this.heldCodes.add(code);
    for (let i = 0; i < actions.length; i++) {
      const a = actions[i]!;
      const n = this.heldCount.get(a) ?? 0;
      if (n === 0) this.edge.add(a);
      this.heldCount.set(a, n + 1);
    }
  }

  keyUp(code: string): void {
    if (!this.heldCodes.delete(code)) return;
    const actions = this.byCode.get(code);
    if (actions === undefined) return;
    for (let i = 0; i < actions.length; i++) {
      const a = actions[i]!;
      this.heldCount.set(a, Math.max(0, (this.heldCount.get(a) ?? 0) - 1));
    }
  }

  held(a: Action): boolean {
    return (this.heldCount.get(a) ?? 0) > 0;
  }

  /** True only between the keyDown that started the action and the next `endFrame`. */
  pressed(a: Action): boolean {
    return this.edge.has(a);
  }

  endFrame(): void {
    this.edge.clear();
  }

  rebind(a: Action, codes: string[]): void {
    this.bindings.set(a, [...codes]);
    this.rebuild();
  }

  /** Forgets every held key (e.g. on window blur, when keyUp events are lost). */
  releaseAll(): void {
    this.heldCodes.clear();
    this.heldCount.clear();
    this.edge.clear();
  }

  /** Rebuilds the code index; held counts are recomputed from the keys still down under the new bindings. */
  private rebuild(): void {
    this.byCode.clear();
    for (const [a, codes] of this.bindings) {
      for (const c of codes) {
        const list = this.byCode.get(c);
        if (list === undefined) this.byCode.set(c, [a]);
        else if (!list.includes(a)) list.push(a);
      }
    }
    this.heldCount.clear();
    for (const c of this.heldCodes) {
      const actions = this.byCode.get(c);
      if (actions === undefined) this.heldCodes.delete(c);
      else for (const a of actions) this.heldCount.set(a, (this.heldCount.get(a) ?? 0) + 1);
    }
  }
}
