/**
 * Reading a character's hero for play (the hub, the bag screen from the hub, a delve starting). `readHero`, then:
 * a checkpoint left by a delve that was closed is resolved (`resolveStaleCheckpoint`); the hero's items are fitted to
 * the content loaded now (`reconcileHeroItems`: items of a mod that is not loaded are set aside whole into the slot's
 * `parked`, items set aside before whose mod is back return), and so is the account's stash. The player is told how
 * many items were set aside — apart, those whose mod is not loaded (back with it), those that cannot be read as stored
 * (kept, not usable) and those without a bag cell (back when there is one) — and how many came back. When anything
 * changed what is stored, the hero is written back at the current version and a save is asked for.
 */

import { encode, type SlotSave } from '@openascii/sdk';
import type { Core } from '../core';
import { resolveStaleCheckpoint } from '../delve/flow';
import { HeroSaveDef, readHero, type HeroSave } from '../game/hero';
import { reconcileHeroItems, reconcileStash } from '../game/parking';
import { t } from '../strings';

/** The hero of `slot`, ready to play (written back when that changed it), or null when it cannot be read. */
export function loadSlotHero(c: Core, slot: SlotSave): HeroSave | null {
  const api = c.api;
  const hero = readHero(slot.hero);
  if (hero === null) return null;
  resolveStaleCheckpoint(c, hero);
  const regs = api.world.registries;
  const items = reconcileHeroItems(hero, slot.parked, regs);
  const stash = reconcileStash(api.account.stash(), regs);
  // Each notice promises only what brings its items back.
  const parked = items.parked + stash.parked;
  const invalid = items.invalid + stash.invalid;
  const restored = items.restored + stash.restored;
  if (parked > 0) api.ui.notice(t(c, 'items.parked', { n: parked }));
  if (invalid > 0) api.ui.notice(t(c, 'items.invalid', { n: invalid }));
  if (items.noRoom > 0) api.ui.notice(t(c, 'items.no_room', { n: items.noRoom }));
  if (restored > 0) api.ui.notice(t(c, 'items.restored', { n: restored }));
  const stored = encode(HeroSaveDef, hero);
  if (items.changed || stash.changed || JSON.stringify(stored) !== JSON.stringify(slot.hero)) {
    // A copy: the hero returned is played and changed; storage holds it as now.
    slot.hero = encode(HeroSaveDef, structuredClone(hero));
    api.account.requestSave();
  }
  return hero;
}
