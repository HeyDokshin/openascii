import { describe, expect, it } from 'vitest';
import { ManifestError, parseManifest } from '../../../src/engine/mods/manifest';

const ok = { id: 'my_mod', name: 'My Mod', version: '1.0.0', sdk: '^0.1.0' };

describe('parseManifest', () => {
  it('accepts a minimal manifest and all optional fields', () => {
    expect(parseManifest(ok)).toEqual(ok);
    const full = {
      ...ok,
      dependencies: { core: '^0.1.0' },
      optionalDependencies: { other: '*' },
      loadAfter: ['third'],
      entry: 'main.js',
      description: 'd',
      author: 'a',
    };
    expect(parseManifest(full)).toEqual(full);
  });

  it('rejects id Bad-Id with a readable reason', () => {
    expect(() => parseManifest({ ...ok, id: 'Bad-Id' })).toThrow(ManifestError);
    expect(() => parseManifest({ ...ok, id: 'Bad-Id' })).toThrow(/id/);
  });

  it.each(['__proto__', 'constructor', 'prototype'])('rejects the object-key name %s as an id, dependency or loadAfter entry', (bad) => {
    expect(() => parseManifest({ ...ok, id: bad })).toThrow(/id:.*reserved/);
    expect(() => parseManifest(JSON.parse(`{"id":"my_mod","name":"n","version":"1.0.0","sdk":"*","dependencies":{"${bad}":"*"}}`))).toThrow(/dependencies/);
    expect(() => parseManifest({ ...ok, loadAfter: [bad] })).toThrow(/loadAfter/);
  });

  it('rejects non-semver version and unparsable sdk / dependency ranges', () => {
    expect(() => parseManifest({ ...ok, version: '1.0' })).toThrow(/version/);
    expect(() => parseManifest({ ...ok, sdk: 'latest' })).toThrow(/sdk/);
    expect(() => parseManifest({ ...ok, dependencies: { core: '>0.1' } })).toThrow(/dependencies/);
    expect(() => parseManifest({ ...ok, optionalDependencies: { core: 'x' } })).toThrow(/optionalDependencies/);
    expect(() => parseManifest({ ...ok, dependencies: { 'Bad-Id': '*' } })).toThrow(/dependencies/);
  });

  it('rejects missing fields, non-objects and self-dependency', () => {
    expect(() => parseManifest({ id: 'x' })).toThrow(ManifestError);
    expect(() => parseManifest(null)).toThrow(ManifestError);
    expect(() => parseManifest('mod')).toThrow(ManifestError);
    expect(() => parseManifest({ ...ok, dependencies: { my_mod: '*' } })).toThrow(/itself/);
  });
});
