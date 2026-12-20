import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { GridBuffer } from '../../src/engine/grid';
import { InputMap } from '../../src/engine/input';
import type { Id } from '../../src/engine/ids';
import { Registry } from '../../src/engine/registry';
import { ScreenStack, type Screen } from '../../src/ui/screens';

function setup() {
  const log: string[] = [];
  const screens = new Registry<Screen>('screen', z.custom<Screen>());
  // Each screen draws its glyph in its own column (row 0) and logs its draw call,
  // so both the cell contents and the draw order are observable.
  const make = (id: Id, glyph: string, x: number, opaque?: boolean): void => {
    screens.add(
      id,
      {
        id,
        opaque,
        enter: (_c, p) => log.push(`enter ${id} ${String(p)}`),
        update: (_c, dt) => log.push(`update ${id} ${dt}`),
        draw: (_c, g) => {
          log.push(`draw ${id}`);
          g.set(x, 0, glyph);
        },
        exit: () => log.push(`exit ${id}`),
      } satisfies Screen,
      'test',
    );
  };
  make('t:a', 'A', 0, true);
  make('t:b', 'B', 1, true);
  make('t:overlay', 'O', 1, false);
  make('t:c', 'C', 2, false);
  const stack = new ScreenStack(screens, { input: new InputMap({}), services: {} });
  return { stack, log, g: new GridBuffer(4, 2) };
}

describe('ScreenStack', () => {
  it('push enters with params, pop exits', () => {
    const { stack, log } = setup();
    stack.push('t:a', 7);
    stack.push('t:b');
    expect(stack.top()).toBe('t:b');
    stack.pop();
    expect(stack.top()).toBe('t:a');
    expect(log).toEqual(['enter t:a 7', 'enter t:b undefined', 'exit t:b']);
  });

  it('pop on a one-screen stack is a no-op', () => {
    const { stack, log } = setup();
    stack.push('t:a');
    stack.pop();
    expect(stack.top()).toBe('t:a');
    expect(log).toEqual(['enter t:a undefined']);
  });

  it('pop on an empty stack is a no-op', () => {
    const { stack } = setup();
    stack.pop();
    expect(stack.top()).toBeUndefined();
  });

  it('push of an unknown id throws', () => {
    const { stack } = setup();
    expect(() => stack.push('t:nope')).toThrow(/t:nope/);
    expect(() => stack.replace('t:nope')).toThrow(/t:nope/);
  });

  it('replace exits the old top and enters the new one', () => {
    const { stack, log } = setup();
    stack.push('t:a');
    log.length = 0;
    stack.replace('t:b', 1);
    expect(stack.top()).toBe('t:b');
    expect(log).toEqual(['exit t:a', 'enter t:b 1']);
  });

  it('only the top screen updates', () => {
    const { stack, log } = setup();
    stack.push('t:a');
    stack.push('t:overlay');
    log.length = 0;
    stack.update(0.5);
    expect(log).toEqual(['update t:overlay 0.5']);
  });

  it('a non-opaque top draws the screen beneath it first', () => {
    const { stack, log, g } = setup();
    stack.push('t:a');
    stack.push('t:overlay');
    log.length = 0;
    stack.draw(g);
    expect(log).toEqual(['draw t:a', 'draw t:overlay']);
    expect(g.glyph[0]).toBe('A'.codePointAt(0));
    expect(g.glyph[1]).toBe('O'.codePointAt(0));
  });

  it('draw starts at the topmost opaque screen, not below it', () => {
    const { stack, log, g } = setup();
    stack.push('t:a');
    stack.push('t:b');
    log.length = 0;
    stack.draw(g);
    expect(log).toEqual(['draw t:b']);
    expect(g.glyph[0]).toBe(' '.codePointAt(0));
    expect(g.glyph[1]).toBe('B'.codePointAt(0));
  });

  it('a non-opaque screen above an opaque one keeps the opaque one as the start of draw', () => {
    const { stack, log, g } = setup();
    stack.push('t:a');
    stack.push('t:b');
    stack.push('t:c');
    log.length = 0;
    stack.draw(g);
    expect(log).toEqual(['draw t:b', 'draw t:c']);
    expect(g.glyph[0]).toBe(' '.codePointAt(0));
    expect(g.glyph[1]).toBe('B'.codePointAt(0));
    expect(g.glyph[2]).toBe('C'.codePointAt(0));
  });

  it('draw clears the grid first', () => {
    const { stack, g } = setup();
    g.set(3, 1, 'Z');
    stack.push('t:a');
    stack.draw(g);
    expect(g.glyph[1 * 4 + 3]).toBe(32);
  });

  it('update and draw on an empty stack are no-ops', () => {
    const { stack, g } = setup();
    g.set(3, 1, 'Z');
    stack.update(1);
    stack.draw(g);
    expect(g.glyph[1 * 4 + 3]).toBe('Z'.codePointAt(0));
  });

  it('ctx carries the stack', () => {
    const screens = new Registry<Screen>('screen', z.custom<Screen>());
    let seen: unknown;
    screens.add('t:a', { id: 't:a', enter: (c) => (seen = c.stack), update() {}, draw() {} } satisfies Screen, 'test');
    const stack = new ScreenStack(screens, { input: new InputMap({}), services: {} });
    stack.push('t:a');
    expect(seen).toBe(stack);
  });

  it('pop calls resume on the screen that becomes the top', () => {
    const screens = new Registry<Screen>('screen', z.custom<Screen>());
    const log: string[] = [];
    for (const id of ['t:a', 't:b'] as Id[])
      screens.add(id, { id, resume: () => log.push(`resume ${id}`), update() {}, draw() {} } satisfies Screen, 'test');
    const stack = new ScreenStack(screens, { input: new InputMap({}), services: {} });
    stack.push('t:a');
    stack.push('t:b');
    stack.pop();
    stack.pop(); // the last screen is never popped, so nothing resumes
    expect(log).toEqual(['resume t:a']);
  });
});
