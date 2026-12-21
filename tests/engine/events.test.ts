import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../src/engine/events';

describe('EventBus', () => {
  it('delivers payloads and unsubscribes', () => {
    const bus = new EventBus();
    const fn = vi.fn();
    const off = bus.on('a', fn);
    bus.emit('a', 1);
    off();
    bus.emit('a', 2);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(1);
  });

  it('onEmit sees every event sent, listened to or not, before its listeners', () => {
    const bus = new EventBus();
    const seen: string[] = [];
    bus.onEmit = (type) => seen.push(`emit ${type}`);
    bus.on('a', () => seen.push('listener a'));
    bus.emit('a', 1);
    bus.emit('b');
    expect(seen).toEqual(['emit a', 'listener a', 'emit b']);
  });

  it('a throwing listener does not stop later ones and calls onError with its owner and the event', () => {
    const bus = new EventBus();
    const onError = vi.fn();
    bus.onError = onError;
    const later = vi.fn();
    const boom = new Error('boom');
    bus.on('a', () => { throw boom; }, 'badmod');
    bus.on('a', later, 'good');
    bus.emit('a');
    expect(later).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith('badmod', boom, 'a');
  });

  it('a throwing onError does not escape emit; the later listeners still run and both errors are logged', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bus = new EventBus();
    bus.onError = () => {
      throw new Error('handler broke');
    };
    const later = vi.fn();
    bus.on('a', () => { throw new Error('x'); }, 'bad');
    bus.on('a', later, 'good');
    expect(() => bus.emit('a')).not.toThrow();
    expect(later).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('console.errors when no onError is set', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bus = new EventBus();
    bus.on('a', () => { throw new Error('x'); });
    bus.emit('a');
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('removeOwner drops only that owner listeners', () => {
    const bus = new EventBus();
    const a = vi.fn(), b = vi.fn(), c = vi.fn();
    bus.on('x', a, 'm1');
    bus.on('x', b, 'm2');
    bus.on('y', c, 'm1');
    bus.removeOwner('m1');
    bus.emit('x');
    bus.emit('y');
    expect(a).not.toHaveBeenCalled();
    expect(c).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('unsubscribing during emit is safe and does not skip listeners', () => {
    const bus = new EventBus();
    const calls: string[] = [];
    let offA = () => {};
    offA = bus.on('x', () => { calls.push('a'); offA(); });
    bus.on('x', () => calls.push('b'));
    bus.emit('x');
    bus.emit('x');
    expect(calls).toEqual(['a', 'b', 'b']);
  });

  it('listeners added during emit run from the next emit', () => {
    const bus = new EventBus();
    const late = vi.fn();
    bus.on('x', () => { bus.on('x', late); });
    bus.emit('x');
    expect(late).not.toHaveBeenCalled();
  });

  it('emit with no listeners is a no-op', () => {
    expect(() => new EventBus().emit('none')).not.toThrow();
  });
});
