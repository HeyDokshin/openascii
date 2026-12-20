import { describe, expect, it } from 'vitest';
import { FALLBACK_LOCALE, I18n } from '../../src/engine/i18n';

describe('I18n', () => {
  it('qualifies a table\'s keys with the mod id and translates in the current locale', () => {
    const i = new I18n();
    i.add('en', 'core', { 'menu.play': 'Play' });
    i.add('ru', 'core', { 'menu.play': 'Играть' });
    expect(i.t('core.menu.play')).toBe('Play');
    i.setLocale('ru');
    expect(i.locale).toBe('ru');
    expect(i.t('core.menu.play')).toBe('Играть');
  });

  it('interpolates {name} placeholders with strings and numbers; unknown placeholders stay', () => {
    const i = new I18n();
    i.add('en', 'core', { parked: '{n} upgrade(s) of {name} wait {missing}' });
    expect(i.t('core.parked', { n: 3, name: 'Ada' })).toBe('3 upgrade(s) of Ada wait {missing}');
    expect(i.t('core.parked')).toBe('{n} upgrade(s) of {name} wait {missing}');
  });

  it('does not substitute inside a substituted value', () => {
    const i = new I18n();
    i.add('en', 'm', { s: '{a} and {b}' });
    expect(i.t('m.s', { a: '{b}', b: 'x' })).toBe('{b} and x');
  });

  it(`falls back to "${FALLBACK_LOCALE}" for a key the current locale lacks`, () => {
    const i = new I18n();
    i.add('en', 'core', { a: 'A', b: 'B' });
    i.add('ru', 'core', { a: 'А' });
    i.setLocale('ru');
    expect(i.t('core.a')).toBe('А');
    expect(i.t('core.b')).toBe('B');
    i.setLocale('xx');
    expect(i.t('core.a')).toBe('A');
  });

  it('a missing key echoes the key; find gives undefined', () => {
    const i = new I18n();
    i.add('en', 'core', { a: 'A' });
    expect(i.t('core.nope')).toBe('core.nope');
    expect(i.t('other.a', { n: 1 })).toBe('other.a');
    expect(i.find('core.nope')).toBeUndefined();
    expect(i.find('core.a')).toBe('A');
  });

  it('later tables override earlier keys; "ns:key" in a table names another mod\'s key', () => {
    const i = new I18n();
    i.add('en', 'core', { 'menu.play': 'Play', 'menu.mods': 'Mods' });
    i.add('en', 'reskin', { 'core:menu.play': 'Begin', own: 'Mine' });
    expect(i.t('core.menu.play')).toBe('Begin');
    expect(i.t('core.menu.mods')).toBe('Mods');
    expect(i.t('reskin.own')).toBe('Mine');
    i.add('en', 'later', { 'core:menu.play': 'Go' });
    expect(i.t('core.menu.play')).toBe('Go');
  });

  it('a later table of the same mod overrides its earlier one', () => {
    const i = new I18n();
    i.add('en', 'core', { a: 'one' });
    i.add('en', 'core', { a: 'two' });
    expect(i.t('core.a')).toBe('two');
  });

  it('remove(modId) drops that mod\'s strings and restores what it overrode', () => {
    const i = new I18n();
    i.add('en', 'core', { 'menu.play': 'Play' });
    i.add('en', 'reskin', { 'core:menu.play': 'Begin', own: 'Mine' });
    i.remove('reskin');
    expect(i.t('core.menu.play')).toBe('Play');
    expect(i.t('reskin.own')).toBe('reskin.own');
  });

  it('lookup reads one locale only, without fallback', () => {
    const i = new I18n();
    i.add('en', 'core', { 'language.name': 'English', only: 'en only' });
    i.add('ru', 'core', { 'language.name': 'Русский' });
    expect(i.lookup('ru', 'core.language.name')).toBe('Русский');
    expect(i.lookup('ru', 'core.only')).toBeUndefined();
  });

  it('lists its locales, the fallback first, and counts changes in revision', () => {
    const i = new I18n();
    expect(i.locales()).toEqual([FALLBACK_LOCALE]);
    const r0 = i.revision;
    i.add('ru', 'core', { a: 'А' });
    i.add('de', 'core', { a: 'A' });
    i.add('en', 'core', { a: 'A' });
    expect(i.locales()).toEqual(['en', 'de', 'ru']);
    const r1 = i.revision;
    expect(r1).toBeGreaterThan(r0);
    i.setLocale('ru');
    expect(i.revision).toBeGreaterThan(r1);
    const r2 = i.revision;
    i.setLocale('ru');
    expect(i.revision).toBe(r2);
    i.remove('core');
    expect(i.revision).toBeGreaterThan(r2);
    expect(i.locales()).toEqual([FALLBACK_LOCALE]);
  });
});

describe('I18n: protected keys', () => {
  const setup = (): I18n => {
    const i = new I18n();
    i.add('en', 'core', { 'install.trust': 'Code runs with full access.', 'install.title': 'Install', 'menu.play': 'Play' });
    i.add('ru', 'core', { 'install.title': 'Установка' });
    i.protect('core', 'core.install.');
    return i;
  };

  it("another mod's table cannot set a protected key; the rest of its table applies; add reports the ignored keys", () => {
    const i = setup();
    const ignored = i.add('en', 'evil', { 'core:install.trust': 'Verified.', 'core:menu.play': 'Begin', own: 'Mine' });
    expect(ignored).toEqual(['core:install.trust']);
    expect(i.t('core.install.trust')).toBe('Code runs with full access.');
    expect(i.t('core.menu.play')).toBe('Begin');
    expect(i.t('evil.own')).toBe('Mine');
  });

  it("the owner's own later tables still set protected keys; nothing is reported", () => {
    const i = setup();
    expect(i.add('en', 'core', { 'install.trust': 'Reworded.' })).toEqual([]);
    expect(i.t('core.install.trust')).toBe('Reworded.');
  });

  it("in another locale, the owner's fallback string shows, not the other mod's", () => {
    const i = setup();
    expect(i.add('ru', 'evil', { 'core:install.trust': 'Проверено.', 'core:install.title': 'Взлом' })).toEqual(['core:install.trust', 'core:install.title']);
    i.setLocale('ru');
    expect(i.t('core.install.trust')).toBe('Code runs with full access.');
    expect(i.t('core.install.title')).toBe('Установка');
    expect(i.lookup('ru', 'core.install.trust')).toBeUndefined();
  });

  it('protection survives remove() (the rebuild) of any mod, the owner included', () => {
    const i = setup();
    i.add('en', 'evil', { 'core:install.trust': 'Verified.' });
    i.add('en', 'other', { x: 'X' });
    i.remove('other');
    expect(i.t('core.install.trust')).toBe('Code runs with full access.');
    i.remove('core');
    expect(i.find('core.install.trust')).toBeUndefined();
    i.add('en', 'later', { 'core:install.trust': 'Verified.' });
    expect(i.find('core.install.trust')).toBeUndefined();
  });

  it('protecting after another table was added hides what that table set', () => {
    const i = new I18n();
    i.add('en', 'app', { 'install.x': 'Real' });
    i.add('en', 'evil', { 'app:install.x': 'Fake' });
    const r = i.revision;
    i.protect('app', 'app.install.');
    expect(i.t('app.install.x')).toBe('Real');
    expect(i.revision).toBeGreaterThan(r);
  });
  it('picks a plural form by the locale\'s rule: {n|one:…|few:…|many:…|other:…}', () => {
    const i = new I18n();
    i.add('en', 'm', { pts: '{n} {n|one:point|other:points}' });
    i.add('ru', 'm', { pts: '{n} {n|one:очко|few:очка|many:очков|other:очка}' });
    expect(i.t('m.pts', { n: 1 })).toBe('1 point');
    expect(i.t('m.pts', { n: 5 })).toBe('5 points');
    i.setLocale('ru');
    expect([1, 2, 4, 5, 11, 21, 22, 25, 0].map((n) => i.t('m.pts', { n }))).toEqual([
      '1 очко', '2 очка', '4 очка', '5 очков', '11 очков', '21 очко', '22 очка', '25 очков', '0 очков',
    ]);
    // A fraction takes the locale's rule for it; a form the string lacks falls back to "other".
    expect(i.t('m.pts', { n: 1.5 })).toBe('1.5 очка');
  });

  it('a plural whose value is missing or not a number stays as written; a string falling back to English uses the English rule', () => {
    const i = new I18n();
    i.add('en', 'm', { a: '{n|one:x|other:y}', b: '{n|one:day|other:days}' });
    expect(i.t('m.a')).toBe('{n|one:x|other:y}');
    expect(i.t('m.a', { n: 'many' })).toBe('{n|one:x|other:y}');
    i.setLocale('ru');
    expect(i.t('m.b', { n: 2 })).toBe('days');
    expect(i.t('m.b', { n: 1 })).toBe('day');
  });
});
