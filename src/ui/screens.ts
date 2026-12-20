/** Screen stack: menus and overlays drawn into the character grid. DOM-free and three-free. */

import type { GridBuffer } from '../engine/grid';
import type { Id } from '../engine/ids';
import type { InputMap } from '../engine/input';
import type { Registry } from '../engine/registry';

export interface ScreenCtx {
  input: InputMap;
  stack: ScreenStack;
  services: Record<string, unknown>;
}

export interface Screen {
  id: Id;
  enter?(ctx: ScreenCtx, params?: unknown): void;
  update(ctx: ScreenCtx, dt: number): void;
  draw(ctx: ScreenCtx, g: GridBuffer): void;
  exit?(ctx: ScreenCtx): void;
  /** Called when the screen becomes the top again because the one above it was popped. */
  resume?(ctx: ScreenCtx): void;
  /** Screens beneath are not drawn when true. Default true; set `false` for overlays. */
  opaque?: boolean;
}

export class ScreenStack {
  private readonly stack: Screen[] = [];
  private readonly ctx: ScreenCtx;

  constructor(private readonly screens: Registry<Screen>, ctx: Omit<ScreenCtx, 'stack'>) {
    this.ctx = { ...ctx, stack: this };
  }

  push(id: Id, params?: unknown): void {
    const s = this.lookup(id);
    this.stack.push(s);
    s.enter?.(this.ctx, params);
  }

  /** Never pops the last screen. */
  pop(): void {
    if (this.stack.length <= 1) return;
    this.stack.pop()!.exit?.(this.ctx);
    this.stack[this.stack.length - 1]!.resume?.(this.ctx);
  }

  replace(id: Id, params?: unknown): void {
    const s = this.lookup(id);
    this.stack.pop()?.exit?.(this.ctx);
    this.stack.push(s);
    s.enter?.(this.ctx, params);
  }

  /** How many screens are on the stack. */
  depth(): number {
    return this.stack.length;
  }

  top(): Id | undefined {
    return this.stack[this.stack.length - 1]?.id;
  }

  update(dt: number): void {
    this.stack[this.stack.length - 1]?.update(this.ctx, dt);
  }

  /** Clears the grid, then draws from the topmost opaque screen up to the top. */
  draw(g: GridBuffer): void {
    const n = this.stack.length;
    if (n === 0) return;
    g.clear();
    let first = n - 1;
    while (first > 0 && this.stack[first]!.opaque === false) first--;
    for (let i = first; i < n; i++) this.stack[i]!.draw(this.ctx, g);
  }

  private lookup(id: Id): Screen {
    const s = this.screens.get(id);
    if (s === undefined) throw new Error(`unknown screen "${id}"`);
    return s;
  }
}
