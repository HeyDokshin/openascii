import { describe, expect, it } from 'vitest';
import { DEFAULT_BINDINGS } from '../../src/engine/input';
import { coreMod } from '../../src/mods/core/index';
import { createSlot } from '../../src/engine/save/schema';
import { bootCore } from './boot';
import type { Id } from '../../src/sdk/index';
import { addAppStrings, appText, type AppKey } from '../../src/app/strings';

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
          // `<kind>.<name>.<field>`, or a field nested in the entry: `companions.<name>.ability.name`.
          const [name, ...path] = rest;
          let at: unknown = registries.get(head!, `core:${name}` as Id);
          for (const step of path) at = typeof at === 'object' && at !== null ? (at as Record<string, unknown>)[step] : undefined;
          if (typeof at !== 'string') stale.push(key);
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

describe('every notice fits the bottom row', () => {
  /** Cells a notice may use: the row (80) less a leading space and a spare cell. */
  const NOTICE_CELLS = 78;
  /**
   * Worst-case arguments: counts and levels in the hundreds; free text (names, files, reasons) at a typical length —
   * longer text is cut at the row's end, so each template keeps what the player must read before its free text.
   */
  const ARGS = { n: 999, level: 999, kb: 999, mb: 999, name: 'Xxxxxxxxxxxxxxxx', item: 'Xxxxxxxxxxxxxxxxxxxxxxxx', post: 'Xxxxxxxxxxxx', id: 'xxxxxx:xxxxxxxxxx', key: 'Backspace', action: 'Xxxxxxxxxxxx', label: 'Xxxxxxxxxxxx', file: 'xxxxxxxxxxxx.zip', mods: 'xxxxxxxx, xxxxxxxx', system: 'xxxx:xxxxxxx', screen: 'xxxx:xxxxxxx', why: 'xxxxxxxxxxxxxxxxxxxxxxxx' };
  /** Core's keys shown with `api.ui.notice` (see the callers in `src/mods/core`). */
  const CORE = [
    'hub.no_class', 'hub.unreadable', 'hub.post_closed', 'tree.refunded', 'tree.set_aside', 'tree.slots_cleared', 'items.parked', 'items.invalid', 'items.no_room',
    'stash.no_room', 'items.restored', 'loot.lost', 'loot.bag_full', 'delve.no_dungeon', 'boss.fell_together', 'delve.level_notice', 'delve.level_up_notice',
    'settings.not_allowed', 'settings.would_unbind', 'mods.remove_failed', 'menu.open_failed', 'classes.create_failed', 'chars.exported', 'chars.export_failed',
    'chars.import_failed', 'chars.imported_parked', 'chars.imported', 'chars.import_empty',
  ];
  /** The app's keys shown on the notice line (`src/app`). */
  const APP = [
    'save_failed', 'no_storage', 'backup_failed', 'not_loaded', 'mods_failed', 'mods_disabled', 'mods_off', 'screen_error', 'error', 'install.unreadable', 'install.builtin_id',
    'install.no_storage', 'install.no_dialog', 'install.one_at_a_time', 'install.too_large', 'install.read_failed', 'system_error', 'mod_unloaded', 'renderer_failed',
    'install.sprite_too_large', 'install.one_sprite_at_a_time',
  ];

  for (const locale of ['en', 'ru']) {
    it(`${locale}: each, with worst-case arguments, takes at most ${NOTICE_CELLS} cells`, () => {
      const b = bootCore(1, [], 'core:title' as Id, { $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: locale } } });
      addAppStrings(b.host.i18n);
      const text = appText(b.host.i18n);
      const long: string[] = [];
      const check = (key: string, s: string): void => {
        if (s === key || s.endsWith(key)) long.push(`${key}: missing`);
        else if ([...s].length > NOTICE_CELLS) long.push(`${key} (${[...s].length}): ${s}`);
      };
      for (const key of CORE) check(key, b.core.api.t(key, ARGS));
      for (const key of APP) check(key, text(key as AppKey, ARGS));
      expect(long).toEqual([]);
    });
  }
});
