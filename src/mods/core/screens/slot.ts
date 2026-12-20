/** A character slot as core's menus describe it: its class's name and its hero's level and gold. */

import type { SlotSave } from '@openascii/sdk';
import type { Core } from '../core';
import { delveContext } from '../delve/context';
import type { ClassDef } from '../game/defs';
import { readHero } from '../game/hero';
import { clampLevel } from '../game/progression';
import { contentText, t } from '../strings';

/** The slot's class in the player's language, or undefined when its class is not loaded. */
export function className(c: Core, slot: SlotSave): string | undefined {
  const cls = c.api.registries.get<ClassDef>('classes', slot.classId);
  return cls === undefined ? undefined : contentText(c, 'classes', slot.classId, 'name', cls.name);
}

/**
 * "Level 3   Gold 120" for the slot's hero, or a line saying it cannot be read. The level is shown as the hub shows it
 * (a hand-edited one pulled into range). Decodes the hero: not for per-frame use.
 */
export function heroLine(c: Core, slot: SlotSave): string {
  const hero = readHero(slot.hero);
  return hero === null ? t(c, 'slot.unreadable') : t(c, 'slot.hero', { level: clampLevel(hero.level, delveContext(c).config().progression), gold: hero.gold });
}
