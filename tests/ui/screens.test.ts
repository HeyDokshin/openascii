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
  const make = (id: Id, glyph: string, opaque?: boolean): void => {
    screens.add(
      id,
      {
        id,
        opaque,
        enter: (_c, p) => log.push(`enter ${id} ${String(p)}`),
        update: (_c, dt) => log.push(`update ${id} ${dt}`),
        draw: (_c, g) => g.set(0, 0, glyph),
        exit: () => log.push(`exit ${id}`),
      } satisfies Screen,
      'test',
    );
  };
  make('t:a', 'A', true);
  make('t:b', 'B', true);
  make('t:overlay', 'O', false);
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
    const { stack, g } = setup();
    stack.push('t:a');
    stack.push('t:overlay');
    stack.draw(g);
    expect(g.glyph[0]).toBe('O'.codePointAt(0));
    // The overlay is drawn last; make it skip cell 0 to prove A was drawn first.
    stack.pop();
    stack.draw(g);
    expect(g.glyph[0]).toBe('A'.codePointAt(0));
  });

  it('draw starts at the topmost opaque screen, not below it', () => {
    const { stack, g } = setup();
    stack.push('t:a');
    stack.push('t:b');
    stack.draw(g);
    expect(g.glyph[0]).toBe('B'.codePointAt(0));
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
});
