/**
 * UI strings by locale. Every mod adds tables (its `lang/<locale>.json`); a table's key `k` is stored as
 * `<modId>.k`, and a key written `ns:k` as `ns.k`, so a mod can translate or reword another mod's string.
 * Later tables override earlier ones. Lookups try the current locale, then `FALLBACK_LOCALE`; a key found
 * in neither is returned as is. Pure: no DOM.
 */

export const FALLBACK_LOCALE = 'en';

export type I18nVars = Readonly<Record<string, string | number>>;

interface Layer {
  locale: string;
  modId: string;
  strings: Map<string, string>;
}

const PLACEHOLDER = /\{([A-Za-z0-9_]+)\}/g;

/** `s` with each `{name}` replaced by `vars.name`; placeholders without a value stay. */
function interpolate(s: string, vars: I18nVars | undefined): string {
  if (vars === undefined) return s;
  return s.replace(PLACEHOLDER, (whole, name: string) => (Object.hasOwn(vars, name) ? String(vars[name]) : whole));
}

/** Key `k` as mod `modId` writes it (in its tables, or to `api.t`) as a full key: `ns:k` → `ns.k`, otherwise `modId.k`. */
export function qualifyKey(modId: string, key: string): string {
  const colon = key.indexOf(':');
  return colon > 0 ? `${key.slice(0, colon)}.${key.slice(colon + 1)}` : `${modId}.${key}`;
}

export class I18n {
  private readonly layers: Layer[] = [];
  /** locale → full key → string, every layer of that locale merged in order. */
  private readonly merged = new Map<string, Map<string, string>>();
  private current = FALLBACK_LOCALE;
  private rev = 0;

  /** The current locale. */
  get locale(): string {
    return this.current;
  }

  /** Changes whenever the locale or the strings change: text cached from `t` is stale when it differs. */
  get revision(): number {
    return this.rev;
  }

  /** Adds `modId`'s strings for `locale`; they override any already added for the same keys. */
  add(locale: string, modId: string, table: Readonly<Record<string, string>>): void {
    const strings = new Map<string, string>();
    for (const [k, v] of Object.entries(table)) if (typeof v === 'string') strings.set(qualifyKey(modId, k), v);
    this.layers.push({ locale, modId, strings });
    let into = this.merged.get(locale);
    if (into === undefined) this.merged.set(locale, (into = new Map()));
    for (const [k, v] of strings) into.set(k, v);
    this.rev++;
  }

  /** Drops every table `modId` added (strings it overrode show again). */
  remove(modId: string): void {
    const before = this.layers.length;
    for (let i = this.layers.length - 1; i >= 0; i--) if (this.layers[i]!.modId === modId) this.layers.splice(i, 1);
    if (this.layers.length === before) return;
    this.merged.clear();
    for (const l of this.layers) {
      let into = this.merged.get(l.locale);
      if (into === undefined) this.merged.set(l.locale, (into = new Map()));
      for (const [k, v] of l.strings) into.set(k, v);
    }
    this.rev++;
  }

  setLocale(locale: string): void {
    if (locale === this.current) return;
    this.current = locale;
    this.rev++;
  }

  /** The fallback locale, then every other locale with strings, sorted. */
  locales(): string[] {
    const rest = [...this.merged.keys()].filter((l) => l !== FALLBACK_LOCALE).sort();
    return [FALLBACK_LOCALE, ...rest];
  }

  /** `key` (`modid.key`) in the current locale, else the fallback locale, with `vars` filled in; else undefined. */
  find(key: string, vars?: I18nVars): string | undefined {
    const s = this.merged.get(this.current)?.get(key) ?? this.merged.get(FALLBACK_LOCALE)?.get(key);
    return s === undefined ? undefined : interpolate(s, vars);
  }

  /** Like `find`, but a missing key is returned as is. */
  t(key: string, vars?: I18nVars): string {
    return this.find(key, vars) ?? key;
  }

  /** `key` in `locale` only (no fallback, no placeholders filled), e.g. a language's name for itself. */
  lookup(locale: string, key: string): string | undefined {
    return this.merged.get(locale)?.get(key);
  }
}
