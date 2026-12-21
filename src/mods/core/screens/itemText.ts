/**
 * Items as text in the player's language: names, and the lines of a description.
 *
 * Names follow one pattern per language, chosen so that no word has to agree with another (Russian nouns have gender
 * and case): a common item is its base's name; a unique its own; a magic or rare item is its base's name followed
 * by a suffix's "of …" phrase (`item.of`: "Barrow Blade of Embers", «Курганный клинок углей» — a genitive phrase
 * fits any noun) or, for a rare item and a magic one without a suffix, by its first prefix as a title in quotes
 * (`item.titled`: "Barrow Blade “Bonebiter”", «Курганный клинок «Костогрыз»»). Prefixes are named as titles (nouns)
 * and suffixes as "of …" phrases for that reason. Content text comes from the entry's mod (`<kind>.<name>.name`).
 */

import type { EffectSpec, Id } from '@openascii/sdk';
import type { Core } from '../core';
import type { DamageTypeDef } from '../game/defs';
import type { ItemInstance, Rarity } from '../game/hero';
import { itemModifiers, itemState, scaledValue, upgradeScale, type AffixDef, type ItemBase, type ModOp, type StatDelta, type UniqueDef } from '../game/items';
import { isShareStat } from '../game/stats';
import { LOOK, RARITY_FG } from '../look';
import { contentText, statName, t } from '../strings';

/** Shares are shown as percentages. */
const PERCENT = 100;
/** Numbers are shown to two decimals at most. */
const DECIMALS = 100;
const MINUS = '−';

/** The colour of an item's name and glyph. */
export const rarityFg = (r: Rarity): number => RARITY_FG[r];

const num = (v: number): string => String(Math.round(Math.abs(v) * DECIMALS) / DECIMALS);
const signed = (v: number): string => `${v < 0 ? MINUS : '+'}${num(v)}`;

/** One modifier as a line: "+12 Life", "+5% Critical chance", "+15% Physical damage", "×1.2 Armour". */
export function modText(c: Core, stat: Id, op: ModOp, value: number): string {
  const name = statName(c, stat);
  if (op === 'mul') return `×${num(value)} ${name}`;
  if (op === 'add_pct' || isShareStat(stat)) return `${signed(value * PERCENT)}% ${name}`;
  return `${signed(value)} ${name}`;
}

/** A comparison line: what changes, the same way (a `mul` as its share). */
export const deltaText = (c: Core, d: StatDelta): string => modText(c, d.stat, d.op === 'mul' ? 'add_pct' : d.op, d.delta);

/** The item's name in the player's language (see the pattern above), with its upgrade ("+2"); one whose base is not loaded is "Unknown item". */
export function itemName(c: Core, it: ItemInstance): string {
  const name = baseItemName(c, it);
  return it.upgrade > 0 ? t(c, 'item.plus', { name, n: it.upgrade }) : name;
}

function baseItemName(c: Core, it: ItemInstance): string {
  const regs = c.api.world.registries;
  const base = regs.get<ItemBase>('items', it.base);
  if (base === undefined) return t(c, 'item.unknown');
  if (it.unique !== undefined) {
    const u = regs.get<UniqueDef>('uniques', it.unique);
    if (u !== undefined) return contentText(c, 'uniques', it.unique, 'name', u.name);
  }
  const baseName = contentText(c, 'items', it.base, 'name', base.name);
  let prefix: string | undefined;
  let suffix: string | undefined;
  for (const a of it.affixes) {
    const def = regs.get<AffixDef>('affixes', a.id);
    if (def === undefined) continue;
    const name = contentText(c, 'affixes', a.id, 'name', def.name);
    if (def.kind === 'prefix') prefix ??= name;
    else suffix ??= name;
  }
  if (it.rarity === 'rare' && prefix !== undefined) return t(c, 'item.titled', { base: baseName, title: prefix });
  if (suffix !== undefined) return t(c, 'item.of', { base: baseName, suffix });
  if (prefix !== undefined) return t(c, 'item.titled', { base: baseName, title: prefix });
  return baseName;
}

/** A line of a description and its colour. */
export interface TextLine {
  text: string;
  fg: number;
}

const effectName = (c: Core, spec: EffectSpec): string => {
  const name = spec.effect.slice(spec.effect.indexOf(':') + 1);
  return c.api.lang.find(spec.effect.startsWith(`${c.api.modId}:`) ? `effect.${name}` : `${spec.effect.slice(0, spec.effect.indexOf(':'))}:effect.${name}`) ?? spec.effect;
};

/**
 * The description of `it` below its name: rarity, slot and level; a weapon's blow; its base's modifiers; its
 * unique's or affixes' (with their rolled values); on-hit effects; a unique's flavour. An item whose content is not
 * loaded says so instead.
 */
export function describeItem(c: Core, it: ItemInstance): TextLine[] {
  const regs = c.api.world.registries;
  const base = regs.get<ItemBase>('items', it.base);
  if (base === undefined || itemState(it, regs) !== 'ok') return [{ text: t(c, 'item.missing'), fg: LOOK.ash }];
  const out: TextLine[] = [];
  out.push({ text: t(c, 'item.kind', { rarity: t(c, `rarity.${it.rarity}`), slot: t(c, `slot.${base.slot}`), ilvl: it.ilvl }), fg: LOOK.ash });
  if (base.twoHanded) out.push({ text: t(c, 'item.two_handed'), fg: LOOK.ash });
  const w = base.weapon;
  const scale = upgradeScale(it);
  if (it.upgrade > 0) out.push({ text: t(c, 'item.upgraded', { n: it.upgrade }), fg: LOOK.torch });
  if (w !== undefined) {
    const type = regs.get<DamageTypeDef>('damage_types', w.type);
    const typeName = type === undefined ? w.type : contentText(c, 'damage_types', w.type, 'name', type.name);
    out.push({ text: t(c, 'item.damage', { min: num(w.damage[0] * scale), max: num(w.damage[1] * scale), type: typeName }), fg: LOOK.bone });
    out.push({ text: t(c, w.projectile !== undefined ? 'item.pace_ranged' : 'item.pace', { interval: num(w.interval), range: num(w.range) }), fg: LOOK.bone });
  }
  for (const m of base.implicit) out.push({ text: modText(c, m.stat, m.op, scaledValue(m.op, m.value, scale)), fg: LOOK.bone });
  const mods = itemModifiers(it, regs) ?? [];
  // The modifiers past the base's own (and its weapon's damage) are the unique's or the affixes'.
  const own = base.implicit.length + (w !== undefined ? 1 : 0);
  for (let i = own; i < mods.length; i++) out.push({ text: modText(c, mods[i]!.stat, mods[i]!.op, mods[i]!.value), fg: rarityFg(it.rarity === 'common' ? 'magic' : it.rarity) });
  const u = it.unique === undefined ? undefined : regs.get<UniqueDef>('uniques', it.unique);
  for (const spec of u?.onHit ?? []) out.push({ text: t(c, 'item.on_hit', { effect: effectName(c, spec) }), fg: rarityFg('unique') });
  if (u !== undefined && u.flavour !== '') out.push({ text: contentText(c, 'uniques', it.unique!, 'flavour', u.flavour), fg: LOOK.ash });
  return out;
}
