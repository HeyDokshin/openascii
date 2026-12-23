/**
 * The touch strip of a menu screen that has keys besides the arrows, confirm and back (`api.ui.touchStrip`): back, the
 * screen's own actions, the arrows, confirm. A screen sets it when it comes on top (`enter` and `resume`, so its texts
 * follow the language); every other screen gets the app's own menu strip.
 */

import type { TouchButton } from '@openascii/sdk';
import type { Core } from '../core';
import { t, type CoreKey } from '../strings';

export interface TouchAction {
  action: string;
  label: CoreKey;
}

export function menuStrip(c: Core, extra: readonly TouchAction[]): void {
  const buttons: TouchButton[] = [{ action: 'back', label: t(c, 'touch.back') }];
  for (const e of extra) buttons.push({ action: e.action, label: t(c, e.label) });
  buttons.push({ action: 'up', label: '▲' }, { action: 'left', label: '◀' }, { action: 'right', label: '▶' }, { action: 'down', label: '▼' });
  buttons.push({ action: 'confirm', label: t(c, 'touch.ok') });
  c.api.ui.touchStrip(buttons);
}
