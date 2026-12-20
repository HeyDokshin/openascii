import { describe, expect, it } from 'vitest';
import { DEFAULT_BINDINGS } from '../../src/engine/input';
import { coreMod } from '../../src/mods/core/index';
import { formFields } from '../../src/mods/core/screens/schemaForm';
import { bootCore } from './boot';
import type { Id } from '../../src/sdk/index';

const lang = coreMod.lang!;
const en = lang.en!;
const placeholders = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();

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

    it(`${locale}: every key it adds names something that exists (an action, a config field or a data entry's text)`, () => {
      const b = bootCore(1);
      const registries = b.world.registries;
      const config = new Set(formFields(b.host.configSchemas.get('core')!).map((f) => ('path' in f ? f.path.join('.') : null)));
      const groups = ['rarityFactor', 'reward'];
      const stale: string[] = [];
      for (const key of Object.keys(table)) {
        if (key in en) continue;
        const [head, ...rest] = key.split('.');
        const tail = rest.join('.');
        if (head === 'action') {
          if (!(tail in DEFAULT_BINDINGS)) stale.push(key);
        } else if (head === 'config') {
          if (!config.has(tail) && !groups.includes(tail)) stale.push(key);
        } else {
          const field = rest.pop()!;
          const name = rest.join('.');
          if (head === 'trees') {
            const [tree, node] = name.split('/');
            const def = registries.get<{ nodes: { id: string; name: string; desc: string }[] }>('trees', `core:${tree}` as Id);
            if (def?.nodes.find((n) => n.id === node) === undefined || !['name', 'desc'].includes(field)) stale.push(key);
          } else if (head === 'weapons') {
            if (registries.get('weapons', `core:${name}` as Id) === undefined || field !== 'name') stale.push(key);
          } else {
            const def = registries.get<Record<string, unknown>>(head!, `core:${name}` as Id);
            if (typeof def?.[field] !== 'string') stale.push(key);
          }
        }
      }
      expect(stale).toEqual([]);
    });
  }

  it('the run HUD follows the language, also when it changes mid-run', () => {
    const b = bootCore(1, [], 'core:run' as Id, { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } } });
    b.sim.events.emit('core:start_run', { classId: 'core:wanderer', seed: 1 });
    b.step(2);
    const ru = b.screen().split('\n');
    expect(ru[0]).toMatch(/^ ОЗ █+ 100 {2}УР 1 {2}✦ 0 .* Топь 0% $/);
    expect(ru[1]).toContain('Рывок ●●');
    b.host.i18n.setLocale('en');
    b.step(1);
    const en = b.screen().split('\n');
    expect(en[0]).toMatch(/^ HP █+ 100 {2}LV 1 {2}✦ 0 .* The Mire 0% $/);
    expect(en[1]).toContain('Dash ●●');
  });
});
