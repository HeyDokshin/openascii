/**
 * Key labels as screens show them, from the player's bindings (`api.settings.bindings()`): a hint or a message names
 * an action's key with a `{k_<action>}` placeholder (`{k_confirm}` → "Enter"), which core's `t` fills from `keyVars`. An action's
 * label is the shortest name of its keys (the first on a tie): `delete` (Delete, X) shows "X", `up` (↑, W) "↑".
 * Screens build their text when it changes, not every frame: core's Settings bumps `keysRevision()` after a rebind,
 * and screens rebuild their text when `textRevision` (`strings.ts`: the language's revision and this one) changes.
 */

import type { Core } from '../core';

/** Key codes shown as short names. */
const KEY_NAMES: Readonly<Record<string, string>> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
  ShiftLeft: 'LShift',
  ShiftRight: 'RShift',
  ControlLeft: 'LCtrl',
  ControlRight: 'RCtrl',
  AltLeft: 'LAlt',
  AltRight: 'RAlt',
  Delete: 'Del',
  Backspace: 'Bksp',
  Period: '.',
  Comma: ',',
  Slash: '/',
  Minus: '-',
  Equal: '=',
};
/** Shown for an action without a key. */
const UNBOUND = '—';
/** The prefix of a key label's placeholder. */
const PREFIX = 'k_';

/** `KeyW` → "W", `Digit1` → "1", `ArrowUp` → "↑". */
export function keyName(code: string): string {
  return KEY_NAMES[code] ?? code.replace(/^Key|^Digit|^Numpad/, '');
}

/** The label of keys `codes`: the shortest name (the first on a tie), or "—" when there is none. */
export function keyLabel(codes: readonly string[]): string {
  let best: string | undefined;
  for (const code of codes) {
    const name = keyName(code);
    if (best === undefined || [...name].length < [...best].length) best = name;
  }
  return best ?? UNBOUND;
}

let revision = 0;

/** Changes whenever core's Settings changes a binding. */
export const keysRevision = (): number => revision;

/** Called by core's Settings after it rebinds keys. */
export function bindingsChanged(): void {
  revision++;
}

const cache = new WeakMap<object, { revision: number; vars: Readonly<Record<string, string>> }>();

/**
 * `{ k_<action>: label }` for every bound action (core's `t` fills them in every string). Built once per
 * `keysRevision()` and shared: do not change it.
 */
export function keyVars(c: Core): Readonly<Record<string, string>> {
  const hit = cache.get(c.api);
  if (hit !== undefined && hit.revision === revision) return hit.vars;
  const vars: Record<string, string> = {};
  for (const [action, codes] of Object.entries(c.api.settings.bindings())) vars[`${PREFIX}${action}`] = keyLabel(codes);
  cache.set(c.api, { revision, vars });
  return vars;
}

/** The label of `action`'s keys now. */
export const keyOf = (c: Core, action: string): string => keyLabel(c.api.settings.bindings()[action] ?? []);
