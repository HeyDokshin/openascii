/**
 * The balance bot: a headless player that drives real delves of the built-in `core` mod (a whole Simulation with the
 * mod loaded, the screens on a stack, keys pressed through the input map) and a plain hub routine between them.
 *
 * In a delve it fires every skill that is off cooldown and affordable while a monster stands within `skillRange`
 * columns (a heal-only skill only below `healBelow` of its life), drinks the potion below `potionBelow`, takes the
 * door whose kind comes first in `doors` at every fork, takes the first option a room's feature offers, and at the
 * stairs goes down unless the potion is empty and its life is below `leaveBelow` (or it has finished `stopAfter`).
 * Between delves (`hubVisit`) it wears the item of the highest item level for every slot, sells the rest, buys the
 * smith's wares that beat what it wears, improves the potion with what gold is left, and ranks its class's tree
 * round-robin (the rankable node of the lowest rank first, in tree order).
 *
 * No vitest import: `scripts/playtest.mjs` loads this module outside the test runner. Nothing here is a tuning number
 * of the game: the policy's thresholds are the bot's, and the game's numbers come from the loaded data and config.
 */

import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { Simulation } from '../../src/engine/sim';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';
import { loadMods } from '../../src/engine/mods/loader';
import { createModApi, createModHost, type Id, type RegistryView } from '../../src/sdk/index';
import { ScreenStack } from '../../src/ui/screens';
import type { Core } from '../../src/mods/core/core';
import { coreMod } from '../../src/mods/core/index';
import { SKILLS, type DelveState, type HeroSkills } from '../../src/mods/core/delve/components';
import { activeDelve, delveContext, type DelveContext, type DelveEnd } from '../../src/mods/core/delve/context';
import { endDelve } from '../../src/mods/core/delve/flow';
import { POTION_ACTION, SKILL_ACTIONS } from '../../src/mods/core/delve/skills';
import { EQUIP_SLOTS, HeroSaveDef, newHero, type HeroSave, type ItemInstance, type Rarity } from '../../src/mods/core/game/hero';
import { equip, type ItemBase } from '../../src/mods/core/game/items';
import { canRank, classTree, rankUp } from '../../src/mods/core/game/progression';
import { improvePotion, potionCost, rollStock, sell, sellPrice, stockPrice, buyStock, type VendorDef } from '../../src/mods/core/game/vendors';
import type { ClassDef, RoomKind } from '../../src/mods/core/game/defs';

export const CLASSES = ['core:warden', 'core:hexwright'] as const satisfies readonly Id[];
export const CRYPT = 'core:crypt' as Id;
const SMITH = 'core:smith' as Id;
const ALCHEMIST = 'core:alchemist' as Id;
const CURSED_CHEST = 'core:cursed_chest' as Id;
const TICKS_PER_SECOND = 60;

export interface BotPolicy {
  /** Drink the potion below this share of life. */
  potionBelow: number;
  /** Cast a heal-only skill below this share of life. */
  healBelow: number;
  /** At the stairs with no potion left and life below this share: return to the hub. */
  leaveBelow: number;
  /** Never return to the hub by choice (the delve ends only in death or `stopAfter`). */
  pushOn: boolean;
  /** A monster this many columns from the hero or closer: fire the skills (null: the hero's attack range, at least the engage range). */
  skillRange: number | null;
  /** Door kinds, most wanted first (a kind not listed comes last). */
  doors: readonly RoomKind[];
  /** Return to the hub at the stairs of this depth (Infinity: never by depth). */
  stopAfter: number;
}

export const DEFAULT_POLICY: Readonly<BotPolicy> = Object.freeze({
  potionBelow: 0.4,
  healBelow: 0.6,
  leaveBelow: 0.5,
  pushOn: false,
  skillRange: null,
  doors: Object.freeze(['treasure', 'fight', 'shrine', 'rest', 'elite', 'cursed'] as RoomKind[]),
  stopAfter: Infinity,
});

/** A delve gives up after this many ticks (four simulated hours: a bot stuck somewhere, not a long delve). */
export const MAX_DELVE_TICKS = TICKS_PER_SECOND * 60 * 60 * 4;

export interface FloorReport {
  depth: number;
  /** Ticks from arriving on the floor to reaching its stairs. */
  ticks: number;
  /** The hero's level and the mean item level of what it wears (0: nothing) at the floor's stairs. */
  level: number;
  gearIlvl: number;
  /** The hero's share of life left at the stairs. */
  life: number;
}

export interface DelveReport {
  end: DelveEnd;
  startDepth: number;
  /** The deepest depth the hero stood on. */
  deepest: number;
  floors: FloorReport[];
  /** Who dealt the killing blow (an enemy or boss id), or '' when the hero lived. */
  killer: string;
  /** The kind of room the hero died in, or ''. */
  diedIn: RoomKind | '';
  /** Per room entered: the longest run of ticks in it with nothing pressed (no skill, potion or choice). */
  roomIdle: number[];
  /** Kinds of the rooms entered, in order. */
  rooms: RoomKind[];
  /** Bosses slain and kept, and the depths they fell on (in order). */
  bosses: Id[];
  bossDepths: number[];
  /** Damage the hero took, by who dealt it (an enemy or boss id; 'hazard' or 'unknown' otherwise). */
  taken: Record<string, number>;
  /** Levels gained while a boss was in the fight (each refills life and mana). */
  bossLevelUps: number;
  /** Whether the hero opened a cursed chest (and where it died, see `diedIn`). */
  openedCursed: boolean;
  /** Simulated ticks of the whole delve. */
  ticks: number;
  /** The hero after the delve (as written to its slot). */
  hero: HeroSave;
}

interface Booted {
  sim: Simulation;
  input: InputMap;
  stack: ScreenStack;
  core: Core;
  account: AccountSave;
}

/** A real Simulation with `core` loaded and one character (slot 0, class `cls`) holding `hero`; throws on any load problem. */
export function bootHero(cls: Id, hero: HeroSave, simSeed = 1): Booted {
  const account = newAccount();
  createSlot(account, 0, 'Bot', cls);
  account.slots[0]!.hero = encode(HeroSaveDef, hero);
  const input = new InputMap(DEFAULT_BINDINGS);
  const host = createModHost(account, input);
  const sim = new Simulation({ seed: simSeed });
  const stack = new ScreenStack(host.screens, { input, services: {} });
  host.stack = stack;
  const result = loadMods(sim, host, [coreMod], account);
  if (result.failed.length > 0 || result.dataErrors.length > 0) throw new Error(`core did not load: ${JSON.stringify([result.failed, result.dataErrors])}`);
  stack.push('core:title' as Id);
  return { sim, input, stack, core: { api: createModApi(sim, host, 'core') }, account };
}

const press = (input: InputMap, action: string): void => {
  const code = DEFAULT_BINDINGS[action]?.[0];
  if (code === undefined) throw new Error(`no key bound to "${action}"`);
  input.keyDown(code);
  input.keyUp(code);
};

/** One UI frame (the fork screen reads its keys here). */
function frame(b: Booted): void {
  b.stack.update(1 / TICKS_PER_SECOND);
  b.input.endTick();
  b.input.endFrame();
}

function step(b: Booted): void {
  b.sim.tick();
  b.input.endTick();
  b.input.endFrame();
}

/** Mean item level of what the hero wears (0 when nothing). */
export function gearIlvl(h: HeroSave): number {
  let n = 0;
  let sum = 0;
  for (const slot of EQUIP_SLOTS) {
    const it = h.equipped[slot];
    if (it === undefined) continue;
    n++;
    sum += it.ilvl;
  }
  return n === 0 ? 0 : sum / n;
}

/** The index of the option to take at a fork: the door of the most wanted kind. */
function pickDoor(s: DelveState, policy: BotPolicy): number {
  const doors = s.floor.rooms[s.room]!.doors;
  let best = 0;
  let bestRank = Infinity;
  for (let i = 0; i < doors.length; i++) {
    const r = policy.doors.indexOf(doors[i]!.label);
    const rank = r < 0 ? policy.doors.length : r;
    if (rank < bestRank) {
      bestRank = rank;
      best = i;
    }
  }
  return best;
}

/** Whether a living monster stands within `range` columns of the hero. */
function foeNear(ctx: DelveContext, range: number): boolean {
  const ids = ctx.fighterQuery.ids;
  for (let k = 0; k < ids.length; k++) {
    const e = ids[k]!;
    if (ctx.units.get(e)!.team !== 1) continue;
    const f = ctx.fighters.get(e)!;
    if (f.life > 0 && f.aggro && f.heroGap <= range) return true;
  }
  return false;
}

/** What the bot presses this tick; whether it pressed anything. */
function act(b: Booted, ctx: DelveContext, policy: BotPolicy): boolean {
  const hf = ctx.fighters.get(ctx.hero);
  const k = b.core.api.world.entities.component<HeroSkills>(SKILLS).get(ctx.hero);
  if (hf === undefined || k === undefined || hf.life <= 0) return false;
  const share = hf.life / hf.maxLife;
  if (share < policy.potionBelow && k.potions > 0 && k.potionCooldown === 0) {
    press(b.input, POTION_ACTION);
    return true;
  }
  if (k.casting >= 0 || hf.stunTicks > 0) return false;
  const near = foeNear(ctx, policy.skillRange ?? Math.max(ctx.config().engageRange, ctx.heroAttack?.range ?? 0));
  for (let i = 0; i < k.slots.length; i++) {
    const slot = k.slots[i]!;
    if (slot.def === null || slot.cooldown > 0 || k.mana < slot.def.cost) continue;
    if (slot.healOnly ? share < policy.healBelow : near) {
      press(b.input, SKILL_ACTIONS[i]!);
      return true;
    }
  }
  return false;
}

export interface DelveOptions {
  cls: Id;
  hero: HeroSave;
  dungeon?: Id;
  depth?: number;
  seed: number;
  policy?: Partial<BotPolicy>;
}

/** Plays one delve with the bot's policy; the hero comes back as its slot holds it after the delve. */
export function playDelve(opts: DelveOptions): DelveReport {
  const policy: BotPolicy = { ...DEFAULT_POLICY, ...opts.policy };
  const b = bootHero(opts.cls, opts.hero);
  const api = b.core.api;
  const ctx = delveContext(b.core);
  const floors: FloorReport[] = [];
  const roomIdle: number[] = [];
  const rooms: RoomKind[] = [];
  let floorStart = 0;
  let roomKind: RoomKind | '' = '';
  let roomMax = 0;
  let idle = 0;
  let killer = '';
  let diedIn: RoomKind | '' = '';
  let end: DelveEnd | null = null;
  let deepest = 0;
  let bossUp = false;
  let bossLevelUps = 0;
  let openedCursed = false;
  const taken: Record<string, number> = {};
  const closeRoom = (): void => {
    if (roomKind !== '') roomIdle.push(roomMax);
    roomMax = 0;
    idle = 0;
  };
  api.events.on('core:room_entered', (p) => {
    closeRoom();
    roomKind = (p as { kind: RoomKind }).kind;
    rooms.push(roomKind);
  });
  api.events.on('core:floor_done', (p) => {
    const depth = (p as { depth: number }).depth;
    const h = ctx.heroSave;
    const hf = ctx.fighters.get(ctx.hero);
    floors.push({ depth, ticks: b.sim.tickCount - floorStart, level: h?.level ?? 0, gearIlvl: h === null ? 0 : gearIlvl(h), life: hf === undefined ? 0 : hf.life / hf.maxLife });
  });
  api.events.on('core:hero_died', (p) => {
    const by = (p as { by: number }).by;
    killer = ctx.fighters.get(by)?.def ?? (by === 0 ? 'unknown' : 'hazard');
    diedIn = roomKind;
  });
  api.events.on('core:hit', (p) => {
    const hit = p as { src: number; dst: number; amount: number };
    if (hit.dst !== ctx.hero || hit.src === ctx.hero) return;
    const who = ctx.fighters.get(hit.src)?.def ?? (hit.src === 0 ? 'unknown' : 'hazard');
    taken[who] = (taken[who] ?? 0) + hit.amount;
  });
  api.events.on('core:boss_spawned', () => {
    bossUp = true;
  });
  const bossDepths: number[] = [];
  api.events.on('core:boss_killed', (p) => {
    bossUp = false;
    const s = activeDelve(ctx);
    if ((p as { won: boolean }).won && s !== undefined) bossDepths.push(s.depth);
  });
  api.events.on('core:level_up', (p) => {
    if (bossUp) bossLevelUps += (p as { levels: number }).levels;
  });
  api.events.on('core:delve_end', (p) => {
    end = structuredClone(p as DelveEnd);
  });

  b.stack.push('core:hub' as Id);
  api.events.emit('core:start_delve', { dungeon: opts.dungeon ?? CRYPT, depth: opts.depth ?? 1, seed: opts.seed });
  const startDepth = opts.depth ?? 1;
  floorStart = b.sim.tickCount;
  for (let t = 0; end === null && t < MAX_DELVE_TICKS; t++) {
    const s = activeDelve(ctx);
    if (s === undefined) break;
    deepest = Math.max(deepest, s.depth);
    if (s.phase === 'fork' || s.phase === 'stairs' || s.phase === 'offer') {
      let choice = 0;
      if (s.phase === 'fork') choice = pickDoor(s, policy);
      else if (s.phase === 'stairs') {
        const hf = ctx.fighters.get(ctx.hero)!;
        const k = api.world.entities.component<HeroSkills>(SKILLS).get(ctx.hero)!;
        const spent = k.potions === 0 && hf.life / hf.maxLife < policy.leaveBelow;
        const leave = s.depth >= policy.stopAfter || (!policy.pushOn && spent);
        choice = leave ? 1 : 0;
        if (!leave) floorStart = b.sim.tickCount;
      }
      if (s.phase === 'offer' && s.feature === CURSED_CHEST) openedCursed = true;
      ctx.choiceCursor = choice;
      press(b.input, 'confirm');
      frame(b);
      idle = 0;
      continue;
    }
    const pressed = act(b, ctx, policy);
    step(b);
    idle = pressed ? 0 : idle + 1;
    if (idle > roomMax) roomMax = idle;
  }
  closeRoom();
  if (end === null) {
    // Stuck (or out of time): abandon it, so the report still says how it ended.
    if (activeDelve(ctx) !== undefined) endDelve(b.core, 'closed');
  }
  const finished = end as DelveEnd | null;
  if (finished === null) throw new Error(`delve seed ${opts.seed} did not end within ${MAX_DELVE_TICKS} ticks`);
  const hero = decode(HeroSaveDef, b.account.slots[0]!.hero);
  return { end: finished, startDepth, deepest, floors, killer, diedIn, roomIdle, rooms, bosses: finished.bosses, bossDepths, bossLevelUps, openedCursed, taken, ticks: finished.ticks, hero };
}

// ---------------------------------------------------------------------------------------------------------------
// The hub

const RARITY_RANK: Readonly<Record<Rarity, number>> = Object.freeze({ common: 0, magic: 1, rare: 2, unique: 3 });

/** Whether `a` beats `b` for the bot: higher item level, then rarer. */
const beats = (a: ItemInstance, b: ItemInstance | undefined): boolean =>
  a !== b &&
  (b === undefined || a.ilvl > b.ilvl || (a.ilvl === b.ilvl && RARITY_RANK[a.rarity] > RARITY_RANK[b.rarity]));

/**
 * The worn item `it` would replace (rings: the weaker ring, moved to `ring1` where `equip` puts a ring); `it` itself
 * when the bot will not wear it.
 */
function rival(h: HeroSave, it: ItemInstance, regs: RegistryView, ranged: boolean): ItemInstance | undefined {
  const base = regs.get<ItemBase>('items', it.base);
  if (base === undefined) return undefined;
  // An off-hand would take a two-handed weapon off: the bot keeps the weapon (never trades back and forth).
  if (base.slot === 'offhand') {
    const weapon = h.equipped.weapon;
    if (weapon !== undefined && regs.get<ItemBase>('items', weapon.base)?.twoHanded === true) return it;
  }
  // A weapon that would change how the class fights (a bow for a sword arm, a blade for a caster) is not worn.
  if (base.weapon !== undefined && (base.weapon.projectile !== undefined) !== ranged) return it;
  if (base.slot !== 'ring') return h.equipped[base.slot];
  const r1 = h.equipped.ring1;
  const r2 = h.equipped.ring2;
  if (r1 === undefined || r2 === undefined) return undefined;
  if (beats(r1, r2)) {
    h.equipped.ring1 = r2;
    h.equipped.ring2 = r1;
  }
  return h.equipped.ring1;
}

export interface HubReport {
  sold: number;
  bought: number;
  spent: number;
  earned: number;
  potions: number;
  ranks: number;
}

/** The bot's visit to the town between delves (see the module notes). Changes `hero`. */
export function hubVisit(cls: Id, hero: HeroSave): HubReport {
  const b = bootHero(cls, hero);
  const api = b.core.api;
  const regs = api.world.registries;
  const cfg = delveContext(b.core).config();
  const ranged = regs.get<ClassDef>('classes', cls)?.attack.projectile !== undefined;
  const report: HubReport = { sold: 0, bought: 0, spent: 0, earned: 0, potions: 0, ranks: 0 };
  // Wear the best of the bag.
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < hero.bag.length; i++) {
      const it = hero.bag[i];
      if (it === null || it === undefined || !beats(it, rival(hero, it, regs, ranged))) continue;
      if (equip(hero, i, regs).ok) changed = true;
    }
  }
  const smith = regs.get<VendorDef>('vendors', SMITH);
  const sellSvc = smith?.services.find((s) => s.type === 'sell');
  // Sell the rest.
  if (sellSvc !== undefined && sellSvc.type === 'sell')
    for (let i = 0; i < hero.bag.length; i++) {
      const it = hero.bag[i];
      if (it === null || it === undefined) continue;
      const price = sellPrice(it, sellSvc.share, cfg.economy);
      if (sell(hero, { kind: 'bag', cell: i }, price).ok) {
        report.sold++;
        report.earned += price;
      }
    }
  // Buy what beats what is worn.
  if (smith?.stock !== undefined) {
    const stock = rollStock(SMITH, smith.stock, hero, { regs, slot: 0, rarityWeights: cfg.loot.rarity });
    for (let i = 0; i < stock.length; i++) {
      const it = stock[i];
      if (it === null || it === undefined || !beats(it, rival(hero, it, regs, ranged))) continue;
      const price = stockPrice(it, smith.stock, cfg.economy);
      const r = buyStock(hero, SMITH, i, stock, price);
      if (!r.ok) continue;
      report.bought++;
      report.spent += price;
      equip(hero, r.cell, regs);
      // What it replaced is sold at once.
      const old = hero.bag[r.cell];
      if (old !== null && old !== undefined && sellSvc?.type === 'sell') {
        const p = sellPrice(old, sellSvc.share, cfg.economy);
        if (sell(hero, { kind: 'bag', cell: r.cell }, p).ok) {
          report.sold++;
          report.earned += p;
        }
      }
    }
  }
  // The potion, cheapest improvement first, while gold lasts.
  const alchemist = regs.get<VendorDef>('vendors', ALCHEMIST);
  const potionSvcs = (alchemist?.services ?? []).flatMap((s) => (s.type === 'potion' ? [s] : []));
  for (;;) {
    let best: (typeof potionSvcs)[number] | undefined;
    for (const s of potionSvcs) {
      const at = s.field === 'heal' ? hero.potion.heal : hero.potion.charges;
      if (at + s.step > s.max + 1e-9) continue;
      if (best === undefined || potionCost(hero, s) < potionCost(hero, best)) best = s;
    }
    if (best === undefined) break;
    const price = potionCost(hero, best);
    if (!improvePotion(hero, best).ok) break;
    report.potions++;
    report.spent += price;
  }
  // The tree, round-robin.
  const tree = classTree(regs, cls);
  for (;;) {
    let pick: Id | undefined;
    let low = Infinity;
    for (const n of tree.nodes) {
      if (canRank(hero, tree, n.id, cfg.progression) !== null) continue;
      const r = hero.tree[n.id] ?? 0;
      if (typeof r === 'number' && r < low) {
        low = r;
        pick = n.id;
      }
    }
    if (pick === undefined || rankUp(hero, tree, pick, cfg.progression) !== null) break;
    report.ranks++;
  }
  return report;
}

// ---------------------------------------------------------------------------------------------------------------
// Runs

export interface CampaignReport {
  cls: Id;
  seed: number;
  /** The delve (from 1) in which the depth-`bossDepth` boss first fell, or null within `maxDelves`. */
  bossDelve: number | null;
  delves: DelveReport[];
  hubs: HubReport[];
  /** The hero after each hub visit (copies). */
  heroes: HeroSave[];
  /** Gold earned per simulated hour of delving: gold found and kept plus what sales brought. */
  goldPerHour: number;
}

/**
 * A hero from level 1 replayed delve after delve: each starts at the deepest depth it has unlocked (at most
 * `bossDepth`), and a hub visit comes between delves. Stops when the boss of `bossDepth` falls, or after `maxDelves`.
 */
export function campaign(cls: Id, seed: number, maxDelves: number, bossDepth: number, policy: Partial<BotPolicy> = {}): CampaignReport {
  let hero = newHero();
  const delves: DelveReport[] = [];
  const hubs: HubReport[] = [];
  const heroes: HeroSave[] = [];
  let bossDelve: number | null = null;
  let gold = 0;
  let ticks = 0;
  for (let i = 0; i < maxDelves; i++) {
    const depth = Math.min(bossDepth, hero.unlocked[CRYPT] ?? 1);
    const r = playDelve({ cls, hero, depth, seed: seed * 1009 + i, policy: { stopAfter: bossDepth, ...policy } });
    delves.push(r);
    gold += r.end.kept.gold;
    ticks += r.ticks;
    hero = r.hero;
    if (r.bossDepths.includes(bossDepth)) {
      bossDelve = i + 1;
      break;
    }
    const hub = hubVisit(cls, hero);
    hubs.push(hub);
    heroes.push(structuredClone(hero));
    gold += hub.earned;
  }
  return { cls, seed, bossDelve, delves, hubs, heroes, goldPerHour: ticks === 0 ? 0 : gold / (ticks / TICKS_PER_SECOND / 3600) };
}

/** A fresh level-1 hero, with nothing but its class, pushing on from depth 1 until it falls (or `maxDepth`'s stairs). */
export function freshRun(cls: Id, seed: number, maxDepth: number, policy: Partial<BotPolicy> = {}): DelveReport {
  return playDelve({ cls, hero: newHero(), depth: 1, seed, policy: { pushOn: true, stopAfter: maxDepth, ...policy } });
}

/**
 * The cursed-chest trial: `hero` (default a level-1 hero with nothing but its class) starts at `startDepth` (default `depth`), takes
 * every cursed-chest door it is offered and opens the chest, and goes no deeper than `depth`. Whether it opened one is in `openedCursed`,
 * whether it fell there in `diedIn`.
 */
export function cursedTrial(cls: Id, seed: number, depth: number, startDepth = depth, hero: HeroSave = newHero()): DelveReport {
  return playDelve({
    cls,
    hero: structuredClone(hero),
    depth: startDepth,
    seed,
    policy: { pushOn: true, stopAfter: depth, doors: ['cursed', ...DEFAULT_POLICY.doors.filter((k) => k !== 'cursed')] },
  });
}

export const median = (xs: readonly number[]): number => {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
export const mean = (xs: readonly number[]): number => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
export const seconds = (ticks: number): number => ticks / TICKS_PER_SECOND;

const quantile = (xs: readonly number[], q: number): number => {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * s.length)))]!;
};

/** Sums of records by key, largest first (rounded). */
const totals = (rs: readonly Record<string, number>[]): [string, number][] => {
  const m = new Map<string, number>();
  for (const r of rs) for (const [k, v] of Object.entries(r)) m.set(k, (m.get(k) ?? 0) + v);
  return [...m].map(([k, v]): [string, number] => [k, Math.round(v)]).sort((a, b) => b[1] - a[1]);
};

const tally = (xs: readonly string[]): [string, number][] => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]);
};

export interface DepthRow {
  depth: number;
  /** Seconds per floor at 1×: median, 10th and 90th percentile. */
  floorSeconds: number;
  p10: number;
  p90: number;
  /** Mean hero level and worn item level at the floor's stairs. */
  level: number;
  gearIlvl: number;
  /** Mean share of life left at the stairs. */
  life: number;
  floors: number;
}

export interface Summary {
  fresh: { n: number; clearedFirst: number; diedBeforeBoss: number; medianDeepest: number; deathDepths: [string, number][]; taken: [string, number][]; killers: [string, number][]; diedIn: [string, number][] };
  campaign: {
    n: number;
    medianBossDelve: number;
    noBoss: number;
    bossDelves: (number | null)[];
    goldPerHour: number;
    killers: [string, number][];
    deaths: number;
    delves: number;
    /** Levels gained during boss fights, over every delve that met a boss, and the hero's level when the boss first fell (mean). */
    bossLevelUps: number;
    bossFights: number;
    levelAtKill: number;
  };
  /** Cursed-chest trials: chests opened, and falls in their rooms. */
  cursed: { n: number; opened: number; died: number };
  byDepth: DepthRow[];
  /** Per room, the longest stretch with nothing pressed, in seconds: mean and 90th percentile over every room. */
  idleMean: number;
  idleP90: number;
}

/** What the runs of one class measured. A campaign that never killed the boss counts as `maxDelves + 1` in the median. */
export function summarize(fresh: readonly DelveReport[], runs: readonly CampaignReport[], bossDepth: number, cursed: readonly DelveReport[] = []): Summary {
  const all = [...fresh, ...runs.flatMap((r) => r.delves)];
  const byDepth = new Map<number, FloorReport[]>();
  for (const d of all) for (const f of d.floors) (byDepth.get(f.depth) ?? byDepth.set(f.depth, []).get(f.depth)!).push(f);
  const rows: DepthRow[] = [...byDepth.keys()]
    .sort((a, b) => a - b)
    .map((depth) => {
      const fs = byDepth.get(depth)!;
      const secs = fs.map((f) => seconds(f.ticks));
      return { depth, floorSeconds: median(secs), p10: quantile(secs, 0.1), p90: quantile(secs, 0.9), level: mean(fs.map((f) => f.level)), gearIlvl: mean(fs.map((f) => f.gearIlvl)), life: mean(fs.map((f) => f.life)), floors: fs.length };
    });
  const idle = all.flatMap((d) => d.roomIdle.map(seconds));
  const died = (d: DelveReport): boolean => d.end.reason === 'died';
  const maxDelves = Math.max(0, ...runs.map((r) => r.delves.length));
  const campaignDelves = runs.flatMap((r) => r.delves);
  return {
    fresh: {
      n: fresh.length,
      clearedFirst: fresh.filter((d) => d.floors.some((f) => f.depth === 1)).length,
      diedBeforeBoss: fresh.filter((d) => died(d) && d.end.depth < bossDepth).length,
      medianDeepest: median(fresh.map((d) => d.deepest)),
      deathDepths: tally(fresh.filter(died).map((d) => `depth ${d.end.depth}`)),
      killers: tally(fresh.filter(died).map((d) => d.killer)),
      diedIn: tally(fresh.filter(died).map((d) => d.diedIn)),
      taken: totals(fresh.map((d) => d.taken)),
    },
    campaign: {
      n: runs.length,
      medianBossDelve: median(runs.map((r) => r.bossDelve ?? maxDelves + 1)),
      noBoss: runs.filter((r) => r.bossDelve === null).length,
      bossDelves: runs.map((r) => r.bossDelve),
      goldPerHour: mean(runs.map((r) => r.goldPerHour)),
      killers: tally(campaignDelves.filter(died).map((d) => d.killer)),
      deaths: campaignDelves.filter(died).length,
      delves: campaignDelves.length,
      bossLevelUps: sum(all.map((d) => d.bossLevelUps)),
      bossFights: all.filter((d) => d.deepest >= bossDepth).length,
      levelAtKill: mean(runs.flatMap((r) => (r.bossDelve === null ? [] : [r.delves[r.bossDelve - 1]!.hero.level]))),
    },
    cursed: { n: cursed.length, opened: cursed.filter((d) => d.openedCursed).length, died: cursed.filter((d) => died(d) && d.diedIn === 'cursed').length },
    byDepth: rows,
    idleMean: mean(idle),
    idleP90: quantile(idle, 0.9),
  };
}
