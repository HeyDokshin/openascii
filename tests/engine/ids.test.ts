import { describe, expect, it } from 'vitest';
import { isTag, parseId, qualify } from '../../src/engine/ids';

describe('parseId', () => {
  it('parses a qualified id', () => {
    expect(parseId('core:goblin')).toEqual({ ns: 'core', name: 'goblin' });
  });
  it('allows slashes in the name', () => {
    expect(parseId('core:enemy/goblin')).toEqual({ ns: 'core', name: 'enemy/goblin' });
  });
  it('rejects uppercase, missing colon and empty parts', () => {
    expect(parseId('Core:x')).toBeNull();
    expect(parseId('nocolon')).toBeNull();
    expect(parseId(':x')).toBeNull();
    expect(parseId('core:')).toBeNull();
    expect(parseId('a:b:c')).toBeNull();
    expect(parseId('#core:fire')).toBeNull();
  });
});

describe('isTag', () => {
  it('recognises tags', () => {
    expect(isTag('#core:fire')).toBe(true);
    expect(isTag('core:fire')).toBe(false);
    expect(isTag('#core')).toBe(false);
    expect(isTag('#Core:fire')).toBe(false);
  });
});

describe('qualify', () => {
  it('adds the namespace to bare names', () => {
    expect(qualify('ns', 'goblin')).toBe('ns:goblin');
  });
  it('leaves qualified ids unchanged', () => {
    expect(qualify('ns', 'core:goblin')).toBe('core:goblin');
  });
});
