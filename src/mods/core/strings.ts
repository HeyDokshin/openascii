/** Core's text in the player's language: its UI strings (`lang/<locale>.json`) and translations of its data's text. */

import type { I18nVars, Id } from '@openascii/sdk';
import type en from './lang/en.json';
import type { Core } from './core';
import { keyVars, keysRevision } from './screens/keys';

/** A key of core's UI strings (`lang/<locale>.json`; `en` has every key). */
export type CoreKey = keyof typeof en;

/**
 * Core's UI string `key` in the player's language, with `{name}` placeholders filled from `vars`, and `{k_<action>}`
 * ones with the label of that action's key now (`screens/keys.ts`).
 */
export const t = (c: Core, key: CoreKey, vars?: I18nVars): string => c.api.t(key, vars === undefined ? keyVars(c) : { ...keyVars(c), ...vars });

/**
 * Changes whenever text built with `t` may read differently: the language or the loaded strings changed
 * (`api.lang.revision()`), or a key was rebound (`keysRevision()`). Both only grow, so their sum changes with either.
 */
export const textRevision = (c: Core): number => c.api.lang.revision() + keysRevision();

/**
 * A value built from translated text (e.g. pre-split code points), built on first use and again only
 * after the language, the loaded strings or a key binding change (`textRevision`): call the getter from
 * `update`/`draw`, it does not allocate.
 */
export function localized<T>(c: Core, build: () => T): () => T {
  let revision = NaN;
  let value: T;
  return () => {
    const r = textRevision(c);
    if (r !== revision) {
      revision = r;
      value = build();
    }
    return value;
  };
}

/**
 * `field` of data entry `id` of `kind` in the player's language: the string with key `<kind>.<name>.<field>`
 * of the entry's mod (`core:classes.warden.name`) when a language file has one, else `text`, the data file's own.
 */
export function contentText(c: Core, kind: string, id: Id, field: string, text: string): string {
  const colon = id.indexOf(':');
  return c.api.lang.find(`${id.slice(0, colon)}:${kind}.${id.slice(colon + 1)}.${field}`) ?? text;
}

/** A stat id as a label: the `stat.<name>` string of its mod (`core:life` → core's `stat.life`), else the id. */
export function statName(c: Core, stat: Id): string {
  const colon = stat.indexOf(':');
  const ns = stat.slice(0, colon);
  const key = `stat.${stat.slice(colon + 1)}`;
  return c.api.lang.find(ns === c.api.modId ? key : `${ns}:${key}`) ?? stat;
}
