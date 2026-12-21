import { describe, expect, it } from 'vitest';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';

describe('InputMap', () => {
  it('pressed is true only on the frame of keyDown', () => {
    const m = new InputMap({ confirm: ['Enter'] });
    m.keyDown('Enter');
    expect(m.pressed('confirm')).toBe(true);
    expect(m.held('confirm')).toBe(true);
    m.endFrame();
    expect(m.pressed('confirm')).toBe(false);
    expect(m.held('confirm')).toBe(true);
    m.keyUp('Enter');
    expect(m.held('confirm')).toBe(false);
  });

  it('OS key repeat does not re-trigger pressed', () => {
    const m = new InputMap({ confirm: ['Enter'] });
    m.keyDown('Enter');
    m.endFrame();
    m.keyDown('Enter');
    expect(m.pressed('confirm')).toBe(false);
  });

  it('two codes bound to one action', () => {
    const m = new InputMap({ up: ['ArrowUp', 'KeyW'] });
    m.keyDown('KeyW');
    expect(m.pressed('up')).toBe(true);
    m.keyDown('ArrowUp');
    m.keyUp('KeyW');
    expect(m.held('up')).toBe(true);
    m.keyUp('ArrowUp');
    expect(m.held('up')).toBe(false);
  });

  it('no key is bound by default to two actions, apart from Escape (back and pause)', () => {
    const owners = new Map<string, string[]>();
    for (const [action, codes] of Object.entries(DEFAULT_BINDINGS)) for (const code of codes) owners.set(code, [...(owners.get(code) ?? []), action]);
    const shared = [...owners].filter(([, actions]) => actions.length > 1);
    expect(shared).toEqual([['Escape', ['back', 'pause']]]);
  });

  it('one code can drive several actions', () => {
    const m = new InputMap({ back: ['Escape'], pause: ['Escape'] });
    m.keyDown('Escape');
    expect(m.pressed('back') && m.pressed('pause')).toBe(true);
  });

  it('ignores unknown codes and unknown actions', () => {
    const m = new InputMap({ up: ['ArrowUp'] });
    m.keyDown('F13');
    m.keyUp('F13');
    expect(m.held('nope')).toBe(false);
    expect(m.pressed('nope')).toBe(false);
  });

  it('rebind takes effect', () => {
    const m = new InputMap({ up: ['ArrowUp'] });
    m.rebind('up', ['KeyI']);
    m.keyDown('ArrowUp');
    expect(m.held('up')).toBe(false);
    m.keyDown('KeyI');
    expect(m.held('up')).toBe(true);
  });

  it('rebind while a key is held keeps state consistent', () => {
    const m = new InputMap({ up: ['ArrowUp'] });
    m.keyDown('ArrowUp');
    m.rebind('up', ['KeyI']);
    expect(m.held('up')).toBe(false);
    m.keyUp('ArrowUp');
    m.keyDown('KeyI');
    expect(m.held('up')).toBe(true);
  });

  it('releaseAll clears held keys', () => {
    const m = new InputMap({ up: ['ArrowUp'] });
    m.keyDown('ArrowUp');
    m.releaseAll();
    expect(m.held('up')).toBe(false);
  });

  it('has the default bindings', () => {
    expect(DEFAULT_BINDINGS).toEqual({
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
    });
  });

  it('text channel: textInput accumulates; consumeText returns and clears; endFrame clears', () => {
    const m = new InputMap({});
    m.textInput('A');
    m.textInput('d');
    m.textInput('\b');
    expect(m.consumeText()).toBe('Ad\b');
    expect(m.consumeText()).toBe('');
    m.textInput('x');
    m.endFrame();
    expect(m.consumeText()).toBe('');
  });

  it('consumeKey returns the last key pressed this frame, bound or not, once', () => {
    const m = new InputMap({ up: ['ArrowUp'] });
    expect(m.consumeKey()).toBeNull();
    m.keyDown('KeyQ');
    expect(m.consumeKey()).toBe('KeyQ');
    expect(m.consumeKey()).toBeNull();
    m.keyDown('ArrowUp');
    m.endFrame();
    expect(m.consumeKey()).toBeNull();
    m.keyUp('ArrowUp');
    m.keyDown('ArrowUp');
    expect(m.consumeKey()).toBe('ArrowUp');
  });

  it('bindings() is a copy of the current bindings', () => {
    const m = new InputMap({ up: ['ArrowUp'], down: ['ArrowDown'] });
    m.rebind('up', ['KeyI']);
    const b = m.bindings();
    expect(b).toEqual({ up: ['KeyI'], down: ['ArrowDown'] });
    b.up!.push('KeyZ');
    expect(m.bindings().up).toEqual(['KeyI']);
  });

  describe('frame and tick channels', () => {
    it('a press is seen by the frame channel until endFrame and by the tick channel until endTick, independently', () => {
      const m = new InputMap({ up: ['ArrowUp'] });
      m.keyDown('ArrowUp');
      m.keyUp('ArrowUp');
      expect(m.pressed('up')).toBe(true);
      expect(m.pressedTick('up')).toBe(true);
      m.endFrame();
      expect(m.pressed('up')).toBe(false);
      expect(m.pressedTick('up')).toBe(true);
      m.endTick();
      expect(m.pressedTick('up')).toBe(false);
    });

    it('endTick leaves the frame channel alone', () => {
      const m = new InputMap({ up: ['ArrowUp'] });
      m.keyDown('ArrowUp');
      m.endTick();
      expect(m.pressedTick('up')).toBe(false);
      expect(m.pressed('up')).toBe(true);
    });

    it('OS key repeat does not re-trigger pressedTick; releaseAll clears both channels', () => {
      const m = new InputMap({ up: ['ArrowUp'] });
      m.keyDown('ArrowUp');
      m.endTick();
      m.keyDown('ArrowUp');
      expect(m.pressedTick('up')).toBe(false);
      m.keyUp('ArrowUp');
      m.keyDown('ArrowUp');
      m.releaseAll();
      expect(m.pressedTick('up')).toBe(false);
      expect(m.pressed('up')).toBe(false);
    });
  });
});

describe('touch on the InputMap', () => {
  it('press is seen once on each channel and holds nothing', () => {
    const m = new InputMap(DEFAULT_BINDINGS);
    m.press('potion');
    expect(m.pressed('potion')).toBe(true);
    expect(m.pressedTick('potion')).toBe(true);
    expect(m.held('potion')).toBe(false);
    m.endFrame();
    expect(m.pressed('potion')).toBe(false);
    expect(m.pressedTick('potion')).toBe(true);
    m.endTick();
    expect(m.pressedTick('potion')).toBe(false);
    m.endFrame();
    expect(m.pressed('potion')).toBe(false);
  });

  it('a tap is returned once by consumeTap; peekTap leaves it', () => {
    const m = new InputMap(DEFAULT_BINDINGS);
    expect(m.consumeTap()).toBeNull();
    m.tap(4, 7);
    expect(m.peekTap()).toEqual({ col: 4, row: 7 });
    expect(m.consumeTap()).toEqual({ col: 4, row: 7 });
    expect(m.consumeTap()).toBeNull();
    expect(m.peekTap()).toBeNull();
  });

  it('of two taps in one frame only the latest is read', () => {
    const m = new InputMap(DEFAULT_BINDINGS);
    m.tap(1, 1);
    m.tap(9, 3);
    expect(m.consumeTap()).toEqual({ col: 9, row: 3 });
    expect(m.consumeTap()).toBeNull();
  });

  it('a tap nobody read becomes one confirm on the next frame, on the frame channel only', () => {
    const m = new InputMap(DEFAULT_BINDINGS);
    m.tap(2, 2);
    expect(m.pressed('confirm')).toBe(false);
    m.endFrame();
    expect(m.pressed('confirm')).toBe(true);
    expect(m.pressedTick('confirm')).toBe(false);
    expect(m.consumeTap()).toBeNull();
    m.endFrame();
    expect(m.pressed('confirm')).toBe(false);
  });

  it('a tap that was read gives no confirm', () => {
    const m = new InputMap(DEFAULT_BINDINGS);
    m.tap(2, 2);
    m.consumeTap();
    m.endFrame();
    expect(m.pressed('confirm')).toBe(false);
  });

  it('a tap and a key in the same frame: the key once and the tap once', () => {
    const m = new InputMap(DEFAULT_BINDINGS);
    m.tap(5, 5);
    m.keyDown('Digit1');
    m.keyUp('Digit1');
    expect(m.pressed('skill1')).toBe(true);
    expect(m.pressedTick('skill1')).toBe(true);
    expect(m.consumeTap()).toEqual({ col: 5, row: 5 });
    m.endTick();
    expect(m.pressedTick('skill1')).toBe(false);
    m.endFrame();
    expect(m.pressed('skill1')).toBe(false);
    expect(m.pressed('confirm')).toBe(false);
  });

  it('releaseAll forgets a tap', () => {
    const m = new InputMap(DEFAULT_BINDINGS);
    m.tap(1, 1);
    m.releaseAll();
    m.endFrame();
    expect(m.pressed('confirm')).toBe(false);
  });
});
