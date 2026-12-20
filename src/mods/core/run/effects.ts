/**
 * Core's effect handlers, usable from any mod's data (`{ effect, params }`):
 *
 * - `core:stat_mod {stat, op, value}`: adds one modifier per application (two stacks = two modifiers).
 * - `core:grant_weapon {id}`: adds the weapon at level 1 unless already owned.
 * - `core:weapon_level {id} | {tag}`: +1 level to that owned weapon / every owned weapon carrying the tag.
 * - `core:heal {amount: n | {pct}}`: heals a flat amount or a fraction of max hp, capped at max hp.
 * - `core:on_event {event, effects}`: for the rest of the run, applies `effects` to the hero whenever `event` fires.
 */

import { EffectSpecSchema, IdSchema, TagSchema, z, type EffectSpec, type Id, type World } from '@openascii/sdk';
import { runEntity, warnOnce, type Core } from './context';
import type { WeaponDef } from './defs';
import { evaluateEvolutions } from './upgrades';

const MAX_HP = 'core:max_hp' as Id;

const StatModParams = z.object({ stat: IdSchema, op: z.enum(['flat', 'add_pct', 'mul']), value: z.number().finite() });
const GrantWeaponParams = z.object({ id: IdSchema });
const WeaponLevelParams = z.union([z.object({ id: IdSchema }), z.object({ tag: TagSchema })]);
const HealParams = z.object({ amount: z.union([z.number().finite().min(0), z.object({ pct: z.number().finite().min(0) })]) });
const OnEventParams = z.object({ event: z.string().min(1), effects: z.array(EffectSpecSchema) });

/** Applies `specs` to `target` with `core:stat_mod` modifiers sourced `source`. */
export function applyFrom(c: Core, source: string, target: number, specs: readonly EffectSpec[], stacks: number): void {
  const prev = c.effectSource;
  c.effectSource = source;
  try {
    c.api.effects.apply(target, specs, stacks);
  } finally {
    c.effectSource = prev;
  }
}

/** Heals `target` by `amount`, capped at its max hp. */
export function heal(c: Core, w: World, target: number, amount: number): void {
  const health = c.health.get(target);
  if (health === undefined) return;
  const max = w.stats(target).get(MAX_HP);
  if (health.hp < max) health.hp = Math.min(max, health.hp + amount);
}

/** Raises `slot` one level, applying the weapon's `levels[level - 1]`; no-op at max level. */
function levelUp(c: Core, w: World, target: number, slot: { id: Id; level: number }): void {
  const def = w.registries.get<WeaponDef>('weapons', slot.id);
  if (def === undefined || slot.level > def.levels.length) return;
  const effects = def.levels[slot.level - 1]!;
  slot.level++;
  applyFrom(c, `weapon:${slot.id}`, target, effects, 1);
}

let depth = 0;
/** Event chains deeper than this (a trigger whose effects emit its own event) are cut off. */
const MAX_TRIGGER_DEPTH = 8;

function fireTriggers(c: Core, event: string): void {
  const runE = runEntity(c);
  if (runE === 0 || depth >= MAX_TRIGGER_DEPTH) return;
  const run = c.run.get(runE)!;
  if (run.ended) return;
  const u = c.upgrades.get(run.hero);
  if (u === undefined) return;
  const triggers = u.triggers;
  depth++;
  try {
    for (let i = 0, n = triggers.length; i < n; i++) {
      const t = triggers[i]!;
      if (t.event === event) applyFrom(c, t.source, run.hero, t.effects, 1);
    }
  } finally {
    depth--;
  }
}

export function registerEffects(c: Core): void {
  const api = c.api;
  api.effects.register('stat_mod', (w, target, params) => {
    const p = StatModParams.parse(params);
    w.stats(target).add({ stat: p.stat, op: p.op, value: p.value, source: c.effectSource });
  });

  api.effects.register('grant_weapon', (w, target, params) => {
    const { id } = GrantWeaponParams.parse(params);
    const arsenal = c.arsenal.get(target);
    if (arsenal === undefined) return;
    if (w.registries.get<WeaponDef>('weapons', id) === undefined) {
      warnOnce(c, `weapon:${id}`, `core:grant_weapon: unknown weapon "${id}" skipped`);
      return;
    }
    if (arsenal.slots.some((s) => s.id === id)) return;
    arsenal.slots.push({ id, level: 1, cd: 0 });
  });

  api.effects.register('weapon_level', (w, target, params) => {
    const p = WeaponLevelParams.parse(params);
    const arsenal = c.arsenal.get(target);
    if (arsenal === undefined) return;
    const matching = w.registries.resolve('weapons', 'id' in p ? p.id : p.tag);
    for (const slot of arsenal.slots) if (matching.includes(slot.id)) levelUp(c, w, target, slot);
    evaluateEvolutions(c, w, target);
  });

  api.effects.register('heal', (w, target, params) => {
    const { amount } = HealParams.parse(params);
    heal(c, w, target, typeof amount === 'number' ? amount : amount.pct * w.stats(target).get(MAX_HP));
  });

  api.effects.register('on_event', (_w, target, params) => {
    const p = OnEventParams.parse(params);
    const u = c.upgrades.get(target);
    if (u === undefined) return;
    u.triggers.push({ event: p.event, effects: p.effects, source: c.effectSource });
    if (!c.triggerEvents.has(p.event)) {
      c.triggerEvents.add(p.event);
      api.events.on(p.event, () => fireTriggers(c, p.event));
    }
  });
}
