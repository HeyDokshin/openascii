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
