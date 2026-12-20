/** Taking in-run upgrades, synergies, weapon evolutions, and the level-up queue. */

import type { Id, World } from '@openascii/sdk';
import type { Upgrades } from './components';
import { activeRun, coreOf, warnOnce, type Core } from './context';
import type { SynergyDef, UpgradeDef, WeaponDef } from './defs';
import { applyFrom, heal } from './effects';
import { coreOfferArsenal, ownsRef, rollOffers } from './offers';

/** Screen id of the level-up picker. */
export const LEVEL_UP_SCREEN = 'core:level_up' as Id;
const LUCK = 'core:luck' as Id;
const MAX_HP = 'core:max_hp' as Id;
const NO_SLOTS: readonly { id: Id; level: number }[] = Object.freeze([]);

/** The hero's owned upgrades as id → stacks. */
export function ownedMap(u: Upgrades): Map<Id, number> {
  const m = new Map<Id, number>();
  for (let i = 0; i < u.ids.length; i++) m.set(u.ids[i]!, u.stacks[i]!);
  return m;
}

/**
 * The hero takes one more stack of upgrade `id`: its effects apply with `stacks` = the new total
 * (stat modifiers sourced `upgrade:<id>`), then synergies and weapon evolutions are re-evaluated
 * and hp is capped at the (possibly lower) max hp.
 * Unknown ids are ignored with a warning.
 */
export function takeUpgrade(w: World, hero: number, id: Id): void {
  const c = coreOf(w);
  const def = w.registries.get<UpgradeDef>('upgrades', id);
  if (def === undefined) {
    warnOnce(c, `upgrade:${id}`, `unknown upgrade "${id}" ignored`);
    return;
  }
  const u = c.upgrades.get(hero) ?? c.upgrades.add(hero);
  let i = u.ids.indexOf(id);
  if (i < 0) {
    i = u.ids.length;
    u.ids.push(id);
    u.stacks.push(0);
  }
  const stacks = ++u.stacks[i]!;
  applyFrom(c, `upgrade:${id}`, hero, def.effects, stacks);
  evaluateSynergies(c, w, hero, u);
  evaluateEvolutions(c, w, hero);
  const health = c.health.get(hero);
  if (health !== undefined) health.hp = Math.min(health.hp, w.stats(hero).get(MAX_HP));
}

/** Applies, once each, every synergy whose tag is carried by at least `threshold` distinct owned upgrades. */
function evaluateSynergies(c: Core, w: World, hero: number, u: Upgrades): void {
  for (const sid of w.registries.ids('synergies')) {
    if (u.synergies.includes(sid)) continue;
    const syn = w.registries.get<SynergyDef>('synergies', sid)!;
    let n = 0;
    for (let i = 0; i < u.ids.length; i++) if (u.stacks[i]! > 0 && c.upgradePool.get(u.ids[i]!)?.tags.includes(syn.tag)) n++;
    if (n < syn.threshold) continue;
    u.synergies.push(sid);
    applyFrom(c, `synergy:${sid}`, hero, syn.effects, 1);
    w.events.emit('core:synergy_activated', { id: sid });
  }
}

/**
 * Every owned weapon at max level (`levels.length + 1`) whose `evolvesTo.requires` the hero owns is
 * replaced by its evolution at level 1 (just removed if that is already owned); emits `core:weapon_evolved`.
 */
export function evaluateEvolutions(c: Core, w: World, hero: number): void {
  const arsenal = c.arsenal.get(hero);
  const u = c.upgrades.get(hero);
  if (arsenal === undefined || u === undefined) return;
  const slots = arsenal.slots;
  let owned: Map<Id, number> | undefined;
  for (let s = 0; s < slots.length; s++) {
    const slot = slots[s]!;
    const def = w.registries.get<WeaponDef>('weapons', slot.id);
    const evo = def?.evolvesTo;
    if (def === undefined || evo === undefined || slot.level <= def.levels.length) continue;
    if (w.registries.get<WeaponDef>('weapons', evo.id) === undefined) {
      warnOnce(c, `evolve:${slot.id}`, `weapon "${slot.id}" evolves into unknown weapon "${evo.id}"; not evolved`);
      continue;
    }
    owned ??= ownedMap(u);
    if (!ownsRef(c.upgradePool, owned, evo.requires)) continue;
    const from = slot.id;
    if (slots.some((o) => o.id === evo.id)) slots.splice(s--, 1);
    else {
      slot.id = evo.id;
      slot.level = 1;
      slot.cd = 0;
    }
    w.events.emit('core:weapon_evolved', { from, to: evo.id });
  }
}

/**
 * `core:levelup`: while level-ups are pending, the run is being played and no level-up screen is open
 * (`run.levelUpOpen`), rolls `offerCount` offers from
 * the run's `'offers'` Rng and opens the level-up screen (which pauses the run). With nothing to offer,
 * the level-up heals `emptyOfferHealPct` of max hp instead.
 */
export function levelUpSystem(c: Core): (w: World) => void {
  return (w) => {
    const run = activeRun(c);
    if (run === undefined || run.pendingLevelUps <= 0 || run.levelUpOpen || c.levelUpBlocked) return;
    const hero = run.hero;
    const u = c.upgrades.get(hero) ?? c.upgrades.add(hero);
    const cfg = c.cfg();
    const stats = w.stats(hero);
    const arsenal = coreOfferArsenal(w, c.arsenal.get(hero)?.slots ?? NO_SLOTS);
    const offers = rollOffers(c.upgradePool, ownedMap(u), c.offersRng, cfg.offerCount, stats.get(LUCK), cfg, arsenal);
    if (offers.length === 0) {
      heal(c, w, hero, cfg.emptyOfferHealPct * stats.get(MAX_HP));
      run.pendingLevelUps--;
      return;
    }
    if (!c.api.ui.push(LEVEL_UP_SCREEN, { offers })) c.levelUpBlocked = true;
  };
}
