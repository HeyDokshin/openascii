import { describe, expect, it } from 'vitest';
import { letterboxSide, touchOutcome } from '../../src/app/touch';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';
import { createGame } from '../../src/app/game';
import { newAccount } from '../../src/engine/save/schema';
import type { HostTouch } from '../../src/sdk/index';

describe('touchOutcome', () => {
  const cell = { col: 3, row: 4 };
  it('a tap in the grid is a tap on its cell; in a letterbox, the arrow toward that side', () => {
    expect(touchOutcome('tap', cell, 'up')).toEqual({ tap: cell });
    expect(touchOutcome('tap', null, 'left')).toEqual({ press: 'left' });
  });
  it('a swipe presses its direction, a long press back (never a tap), anything else nothing', () => {
    expect(touchOutcome('down', cell, 'up')).toEqual({ press: 'down' });
    expect(touchOutcome('long', cell, 'up')).toEqual({ press: 'back' });
    expect(touchOutcome('none', cell, 'up')).toBeNull();
  });
});

describe('letterboxSide', () => {
  // A 100×50 px grid drawn from (20, 10) at scale 1 (10×5 cells of 10×10).
  const fit = { scale: 1, offX: 20, offY: 10 };
  it.each([
    [50, 5, 'up'],
    [50, 70, 'down'],
    [5, 30, 'left'],
    [130, 30, 'right'],
  ] as const)('(%d, %d) is %s', (px, py, side) => {
    expect(letterboxSide(fit, 10, 5, 10, 10, px, py)).toBe(side);
  });
});

describe('the game\'s touch', () => {
  it('is the app\'s touch as the host\'s, so mods reach it through api.ui', () => {
    const touch: HostTouch = { setStrip() {}, active: () => true, stripPlaced: () => true };
    const game = createGame({ input: new InputMap(DEFAULT_BINDINGS), kv: null, account: newAccount(), seed: 1, touch });
    expect(game.host.touch).toBe(touch);
    expect(createGame({ input: new InputMap(DEFAULT_BINDINGS), kv: null, account: newAccount(), seed: 1 }).host.touch ?? null).toBeNull();
  });
});
