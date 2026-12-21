/**
 * UI strings by locale. Every mod adds tables (its `lang/<locale>.json`); a table's key `k` is stored as
 * `<modId>.k`, and a key written `ns:k` as `ns.k`, so a mod can translate or reword another mod's string.
 * Later tables override earlier ones, except for protected keys (`protect`): only their owner's tables set
 * those, whatever the locale. Lookups try the current locale, then `FALLBACK_LOCALE`; a key found in neither
 * is returned as is. Pure: no DOM.
 */

export const FALLBACK_LOCALE = 'en';

/** A locale name a mod may ship strings for (`lang/<locale>.json`): `en`, `pt-BR`, `zh-Hant-TW`. */
export const LOCALE_PATTERN = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

export type I18nVars = Readonly<Record<string, string | number>>;

interface Layer {
  locale: string;
  modId: string;
  /** Full key → string, as the table gave it (protected keys are skipped when merging). */
  strings: Map<string, string>;
}

interface Protection {
  owner: string;
  prefix: string;
}

/** `{name}`, or a plural `{name|one:…|few:…|other:…}` (forms by `Intl.PluralRules` category). */
const PLACEHOLDER = /\{([A-Za-z0-9_]+)((?:\|[a-z]+:[^|{}]*)+)?\}/g;
const PLURAL_FORM = /\|([a-z]+):([^|{}]*)/g;

/** Plural rules per locale, made once each (an unknown locale uses the fallback's). */
const pluralRules = new Map<string, Intl.PluralRules>();
function pluralCategory(locale: string, n: number): string {
  let rules = pluralRules.get(locale);
  if (rules === undefined) {
    try {
      rules = new Intl.PluralRules(locale);
    } catch {
      rules = new Intl.PluralRules(FALLBACK_LOCALE);
    }
    pluralRules.set(locale, rules);
  }
  return rules.select(n);
}

/**
 * `s` with each `{name}` replaced by `vars.name`, and each `{name|one:…|other:…}` by the form of `vars.name`'s plural
 * category in `locale` (`one`, `two`, `few`, `many`, `other`; `other` when the string lacks that form). Placeholders
 * without a value, and plurals whose value is not a number, stay as written.
 */
function interpolate(s: string, vars: I18nVars | undefined, locale: string): string {
  if (vars === undefined) return s;
  return s.replace(PLACEHOLDER, (whole, name: string, forms: string | undefined) => {
    if (!Object.hasOwn(vars, name)) return whole;
    const v = vars[name]!;
    if (forms === undefined) return String(v);
    if (typeof v !== 'number') return whole;
    const cat = pluralCategory(locale, v);
    let other: string | undefined;
    for (const m of forms.matchAll(PLURAL_FORM)) {
      if (m[1] === cat) return m[2]!;
      if (m[1] === 'other') other = m[2];
    }
    return other ?? whole;
  });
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
  private readonly protections: Protection[] = [];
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

  /**
   * Adds `modId`'s strings for `locale`; they override any already added for the same keys, except keys another
   * owner protects. Returns the keys of `table` (as written) that were ignored for that reason.
   */
  add(locale: string, modId: string, table: Readonly<Record<string, string>>): string[] {
    const strings = new Map<string, string>();
    const ignored: string[] = [];
    for (const [k, v] of Object.entries(table)) {
      if (typeof v !== 'string') continue;
      const key = qualifyKey(modId, k);
      strings.set(key, v);
      if (this.isProtected(key, modId)) ignored.push(k);
    }
    const layer: Layer = { locale, modId, strings };
    this.layers.push(layer);
    this.merge(layer);
    this.rev++;
    return ignored;
  }

  /**
   * Makes the full keys starting with `prefix` (e.g. `core.install.`) `owner`'s: tables of any other mod no
   * longer set them, in any locale (a locale `owner` has no string for falls back to `owner`'s own). Applies
   * to tables already added too, and stays when mods are removed.
   */
  protect(owner: string, prefix: string): void {
    this.protections.push({ owner, prefix });
    this.rebuild();
    this.rev++;
  }

  /** Drops every table `modId` added (strings it overrode show again). Protections stay. */
  remove(modId: string): void {
    const before = this.layers.length;
    for (let i = this.layers.length - 1; i >= 0; i--) if (this.layers[i]!.modId === modId) this.layers.splice(i, 1);
    if (this.layers.length === before) return;
    this.rebuild();
    this.rev++;
  }

  private isProtected(key: string, modId: string): boolean {
    for (const p of this.protections) if (p.owner !== modId && key.startsWith(p.prefix)) return true;
    return false;
  }

  private merge(layer: Layer): void {
    let into = this.merged.get(layer.locale);
    if (into === undefined) this.merged.set(layer.locale, (into = new Map()));
    for (const [k, v] of layer.strings) if (!this.isProtected(k, layer.modId)) into.set(k, v);
  }

  private rebuild(): void {
    this.merged.clear();
    for (const l of this.layers) this.merge(l);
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

  /**
   * `key` (`modid.key`) in the current locale, else the fallback locale, with `vars` filled in (plurals by the rule of
   * the locale the string came from); else undefined.
   */
  find(key: string, vars?: I18nVars): string | undefined {
    const own = this.merged.get(this.current)?.get(key);
    if (own !== undefined) return interpolate(own, vars, this.current);
    const s = this.merged.get(FALLBACK_LOCALE)?.get(key);
    return s === undefined ? undefined : interpolate(s, vars, FALLBACK_LOCALE);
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
