/**
 * Action mapping: DOM-free; fed `KeyboardEvent.code` strings by the app layer.
 * A press is reported on two independent edge channels over the same held state: the frame channel
 * (`pressed`, cleared by `endFrame` once per rendered frame) for screens, and the tick channel
 * (`pressedTick`, cleared by `endTick` after each simulation tick) for systems. A frame may run zero
 * or several ticks, so neither channel can stand in for the other.
 *
 * Touch reaches the same channels: `press` is one press of an action on both (a touch button, a swipe) with nothing
 * held, and `tap` puts a grid cell on the frame channel for a screen to read (`consumeTap`). A tap no screen read in its
 * frame becomes one `confirm` on the next frame (the frame channel only: it never reaches a tick).
 */

export type Action = string;

export const DEFAULT_BINDINGS: Record<Action, string[]> = {
  up: ['ArrowUp', 'KeyW'],
  down: ['ArrowDown', 'KeyS'],
  left: ['ArrowLeft', 'KeyA'],
  right: ['ArrowRight', 'KeyD'],
  confirm: ['Enter', 'Space'],
  back: ['Escape'],
  pause: ['Escape'],
  speed: ['Tab'],
  skill1: ['Digit1'],
  skill2: ['Digit2'],
  skill3: ['Digit3'],
  potion: ['KeyQ'],
  auto: ['KeyT'],
  companion: ['KeyC'],
  bag: ['KeyB'],
  junk: ['KeyJ'],
  delete: ['Delete', 'KeyX'],
  export: ['KeyE'],
  import: ['KeyI'],
  sprite_palette: ['KeyP'],
  sprite_mirror: ['KeyM'],
  sprite_effect: ['KeyF'],
  sprite_step: ['Period'],
  sprite_points: ['KeyO'],
};

export class InputMap {
  private readonly bindingMap = new Map<Action, string[]>();
  private readonly byCode = new Map<string, Action[]>();
  private readonly heldCodes = new Set<string>();
  private readonly heldCount = new Map<Action, number>();
  private readonly edge = new Set<Action>();
  private readonly tickEdge = new Set<Action>();
  private text = '';
  private lastKey: string | null = null;
  /** The frame's tap (the latest wins), kept in one object; `hasTap` says whether it is unread. */
  private readonly tapCell = { col: 0, row: 0 };
  private hasTap = false;

  constructor(bindings: Record<Action, string[]>) {
    for (const [a, codes] of Object.entries(bindings)) this.bindingMap.set(a, [...codes]);
    this.rebuild();
  }

  keyDown(code: string): void {
    if (this.heldCodes.has(code)) return;
    this.lastKey = code;
    const actions = this.byCode.get(code);
    if (actions === undefined) return;
    this.heldCodes.add(code);
    for (let i = 0; i < actions.length; i++) {
      const a = actions[i]!;
      const n = this.heldCount.get(a) ?? 0;
      if (n === 0) {
        this.edge.add(a);
        this.tickEdge.add(a);
      }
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

  /** One press of `a` on both channels (a touch button, a swipe): `pressed` until `endFrame`, `pressedTick` until `endTick`; nothing is held. */
  press(a: Action): void {
    this.edge.add(a);
    this.tickEdge.add(a);
  }

  /** A tap on grid cell (`col`, `row`) for the frame channel; a later tap in the same frame replaces it. */
  tap(col: number, row: number): void {
    this.tapCell.col = col;
    this.tapCell.row = row;
    this.hasTap = true;
  }

  /** The unread tap of this frame (the object is reused: read it at once), left unread; null when there is none. */
  peekTap(): { readonly col: number; readonly row: number } | null {
    return this.hasTap ? this.tapCell : null;
  }

  /** The unread tap of this frame, now read (the object is reused: read it at once); null when there is none. */
  consumeTap(): { readonly col: number; readonly row: number } | null {
    if (!this.hasTap) return null;
    this.hasTap = false;
    return this.tapCell;
  }

  /** Frame channel, for screens: true only between the keyDown that started the action and the next `endFrame`. */
  pressed(a: Action): boolean {
    return this.edge.has(a);
  }

  /** Tick channel, for simulation systems: true only between the keyDown that started the action and the next `endTick`. */
  pressedTick(a: Action): boolean {
    return this.tickEdge.has(a);
  }

  /** Ends a rendered frame: clears the frame channel, the text typed and the last key; a tap nobody read becomes `confirm` for the next frame. */
  endFrame(): void {
    this.edge.clear();
    this.text = '';
    this.lastKey = null;
    if (!this.hasTap) return;
    this.hasTap = false;
    this.edge.add('confirm');
  }

  /** Ends a simulation tick: clears the tick channel. */
  endTick(): void {
    this.tickEdge.clear();
  }

  /**
   * Text channel for typed input (e.g. naming a character): the app feeds each printable key
   * (`KeyboardEvent.key`), plus `'\n'` for Enter and `'\b'` for Backspace. Cleared by `endFrame`.
   */
  textInput(ch: string): void {
    this.text += ch;
  }

  /** The text typed since the last call or `endFrame`, and clears it. */
  consumeText(): string {
    const t = this.text;
    this.text = '';
    return t;
  }

  /** The code of the last key pressed (bound or not) since the last call or `endFrame`, and clears it; for key capture. */
  consumeKey(): string | null {
    const k = this.lastKey;
    this.lastKey = null;
    return k;
  }

  /** A copy of the current bindings. */
  bindings(): Record<Action, string[]> {
    const out: Record<Action, string[]> = {};
    for (const [a, codes] of this.bindingMap) out[a] = [...codes];
    return out;
  }

  rebind(a: Action, codes: string[]): void {
    this.bindingMap.set(a, [...codes]);
    this.rebuild();
  }

  /** Forgets every held key (e.g. on window blur, when keyUp events are lost). */
  releaseAll(): void {
    this.heldCodes.clear();
    this.heldCount.clear();
    this.edge.clear();
    this.tickEdge.clear();
    this.text = '';
    this.lastKey = null;
    this.hasTap = false;
  }

  /** Rebuilds the code index; held counts are recomputed from the keys still down under the new bindings. */
  private rebuild(): void {
    this.byCode.clear();
    for (const [a, codes] of this.bindingMap) {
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
