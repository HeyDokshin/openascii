/** The app's own text (save errors, notices, install refusals) in the player's language: `lang/<locale>.json`, keys `$app.<key>`. */

import type { I18n, I18nVars } from '../sdk/index';
import en from './lang/en.json';
import ru from './lang/ru.json';

export type AppKey = keyof typeof en;

/** The app's strings by locale; added to the host's I18n under `$app`, which no mod id can be. */
export const APP_STRINGS: Readonly<Record<string, Readonly<Record<AppKey, string>>>> = { en, ru };

export const APP_STRINGS_ID = '$app';

/** Translates an app string with `i18n`. */
export type AppText = (key: AppKey, vars?: I18nVars) => string;

export const appText =
  (i18n: I18n): AppText =>
  (key, vars) =>
    i18n.t(`${APP_STRINGS_ID}.${key}`, vars);

/** Adds the app's strings to `i18n`; mods' language files cannot change its install refusals (`install.*`). */
export function addAppStrings(i18n: I18n): void {
  for (const [locale, table] of Object.entries(APP_STRINGS)) i18n.add(locale, APP_STRINGS_ID, table);
  i18n.protect(APP_STRINGS_ID, `${APP_STRINGS_ID}.install.`);
}
