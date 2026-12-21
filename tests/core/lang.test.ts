import { describe, expect, it } from 'vitest';
import { DEFAULT_BINDINGS } from '../../src/engine/input';
import { coreMod } from '../../src/mods/core/index';
import { createSlot } from '../../src/engine/save/schema';
import { bootCore } from './boot';
import type { Id } from '../../src/sdk/index';

const lang = coreMod.lang!;
const en = lang.en!;
/** The names a string fills in, plain (`{n}`) and plural (`{n|one:…|other:…}`), each once. */
const placeholders = (s: string): string[] => [...new Set([...s.matchAll(/\{(\w+)(?:\|[^{}]*)?\}/g)].map((m) => m[1]!))].sort();
/** The plural forms of each plural in a string. */
const pluralForms = (s: string): string[][] => [...s.matchAll(/\{\w+((?:\|[a-z]+:[^|{}]*)+)\}/g)].map((m) => [...m[1]!.matchAll(/\|([a-z]+):/g)].map((f) => f[1]!));

describe("core's language files", () => {
  it('ships English and Russian', () => {
    expect(Object.keys(lang).sort()).toEqual(['en', 'ru']);
  });

  for (const [locale, table] of Object.entries(lang)) {
    if (locale === 'en') continue;

    it(`${locale} has every English key, with the same placeholders`, () => {
      const missing = Object.keys(en).filter((k) => !(k in table));
      expect(missing).toEqual([]);
      const differ = Object.keys(en).filter((k) => placeholders(en[k]!).join() !== placeholders(table[k]!).join());
      expect(differ).toEqual([]);
    });

    it(`${locale}: every key it adds names something that exists (an action or a data entry's text)`, () => {
      const b = bootCore(1);
      const registries = b.world.registries;
      const stale: string[] = [];
      for (const key of Object.keys(table)) {
        if (key in en) continue;
        const [head, ...rest] = key.split('.');
        if (head === 'action') {
          if (!(rest.join('.') in DEFAULT_BINDINGS)) stale.push(key);
        } else if (head === 'skill_nodes') {
          // A node of a skill tree: `skill_nodes.<name>.<field>` (nodes live inside their tree's entry).
          const [name, field] = rest;
          const node = registries
            .ids('skill_trees')
            .flatMap((id) => registries.get<{ nodes: Record<string, unknown>[] }>('skill_trees', id)!.nodes)
            .find((n) => n.id === `core:${name}`);
          if (typeof node?.[field!] !== 'string') stale.push(key);
        } else {
          const field = rest.pop()!;
          const def = registries.get<Record<string, unknown>>(head!, `core:${rest.join('.')}` as Id);
          if (typeof def?.[field] !== 'string') stale.push(key);
        }
      }
      expect(stale).toEqual([]);
    });
  }

  it('every plural names an "other" form; a Russian one also its one, few and many forms', () => {
    const bad: string[] = [];
    for (const [locale, table] of Object.entries(lang))
      for (const [key, s] of Object.entries(table)) {
        for (const forms of pluralForms(s)) {
          const need = locale === 'ru' ? ['one', 'few', 'many', 'other'] : ['other'];
          if (!need.every((f) => forms.includes(f))) bad.push(`${locale} ${key}`);
        }
      }
    expect(bad).toEqual([]);
  });

  it('the hub follows the language, also when it changes while the hub is open', () => {
    const b = bootCore(1, [], 'core:title' as Id, { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } } });
    createSlot(b.account, 0, 'Ада', 'core:warden' as Id);
    b.stack.push('core:hub' as Id);
    const ru = b.screen();
    expect(ru).toContain('Ада, Страж, уровень 1');
    expect(ru).toContain('Портал');
    expect(ru).toContain('Esc меню');
    b.host.i18n.setLocale('en');
    const en = b.screen();
    expect(en).toContain('Ада the Warden, level 1');
    expect(en).toContain('Portal');
    expect(en).toContain('Esc menu');
  });
});
