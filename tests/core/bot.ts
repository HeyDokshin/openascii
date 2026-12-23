/**
 * The balance bot: a headless player that drives real delves of the built-in `core` mod (a whole Simulation with the
 * mod loaded, the screens on a stack, keys pressed through the input map) and a plain hub routine between them.
 *
 * In a delve it fires every skill that is off cooldown and affordable while a monster stands within `skillRange`
 * columns (a heal-only skill only below `healBelow` of its life), drinks the potion below `potionBelow` — each after
 * its policy's reaction (`POLICIES`: `sharp` at once, `casual` after half a second to a second, `hands_off` never) —, takes the
 * door whose kind comes first in `doors` at every fork, takes the first option a room's feature offers (`forks` and
 * `offers` say otherwise: the game's best ones), and at the stairs goes down unless the potion is empty and its life is below `leaveBelow` (or it has finished `stopAfter`).
 * Its hero's auto flags are all on with `auto` (the game then casts and drinks by its own rules) and all off without.
 * Between delves (`hubVisit`) it wears the item of the highest item level for every slot, sells the rest, buys from
 * the Mentor what it can afford (2×, then auto-use, then 3×), buys the
 * smith's wares that beat what it wears, improves the potion with what gold is left, ranks its class's tree
 * round-robin (the rankable node of the lowest rank first, in tree order; the Sworn Companion node like any other),
 * and buys companion ranks with Oath Marks: the cheapest affordable line first (ties: vigour, arms, ability), one
 * rank per line a visit.
 *
 * No vitest import: `scripts/playtest.mjs` loads this module outside the test runner. Nothing here is a tuning number
 * of the game: the policy's thresholds are the bot's, and the game's numbers come from the loaded data and config.
 */

import { decode, encode } from '../../src/engine/save/codec';
import { createSlot, newAccount, type AccountSave } from '../../src/engine/save/schema';
import { Simulation } from '../../src/engine/sim';
import { DEFAULT_BINDINGS, InputMap } from '../../src/engine/input';
import { loadMods } from '../../src/engine/mods/loader';
import { createModApi, createModHost, createRng, type Id, type RegistryView } from '../../src/sdk/index';
import { ScreenStack } from '../../src/ui/screens';
import type { Core } from '../../src/mods/core/core';
import { coreMod } from '../../src/mods/core/index';
import { SKILLS, type HeroSkills } from '../../src/mods/core/delve/components';
import { activeDelve, delveContext, type DelveContext, type DelveEnd } from '../../src/mods/core/delve/context';
import { endDelve } from '../../src/mods/core/delve/flow';
import { POTION_ACTION, SKILL_ACTIONS } from '../../src/mods/core/delve/skills';
import { EQUIP_SLOTS, HeroSaveDef, newHero, type HeroSave, type ItemInstance, type Rarity } from '../../src/mods/core/game/hero';
import { equip, type ItemBase } from '../../src/mods/core/game/items';
import { allAuto } from '../../src/mods/core/game/autoUse';
import { CONVENIENCES, buyConvenience, ownsAll, ownsNone, type Convenience, type Owned } from '../../src/mods/core/game/conveniences';
import { bestDoor, bestOffer } from '../../src/mods/core/game/doors';
import type { RoomFeatureDef } from '../../src/mods/core/game/features';
import { blessingLeft, doorHero } from '../../src/mods/core/delve/features';
import { retryDungeon } from '../../src/mods/core/game/portal';
import { COMPANION_LINES, OATH_MARK, buyRank, canBuyRank, rankCost, recruitFromTree, type CompanionDef, type CompanionLine } from '../../src/mods/core/game/companion';
import { canRank, classTree, rankUp } from '../../src/mods/core/game/progression';
import { improvePotion, potionCost, rollStock, sell, sellPrice, stockPrice, buyStock, type VendorDef } from '../../src/mods/core/game/vendors';
import type { ClassDef, RoomKind } from '../../src/mods/core/game/defs';
import { keysOnly } from './boot';

export { newHero };

export const CLASSES = ['core:warden', 'core:hexwright'] as const satisfies readonly Id[];
export const CRYPT = 'core:crypt' as Id;
/** The dungeons in the order they open: each by reaching depth 5 of the one before. */
export const DUNGEON_CHAIN = ['core:crypt', 'core:sunken_mine', 'core:thornwood_barrow', 'core:cinder_vault'] as const satisfies readonly Id[];
const SMITH = 'core:smith' as Id;
const ALCHEMIST = 'core:alchemist' as Id;
const CURSED_CHEST = 'core:cursed_chest' as Id;
const TICKS_PER_SECOND = 60;

export interface BotPolicy {
  /** Whether it fires skills at all, and drinks the potion at all. */
  skills: boolean;
  potion: boolean;
  /**
   * Seconds between something to press appearing (a skill ready with a foe near, life below a threshold) and the key
   * being pressed, drawn evenly from `[min, max]` for each press; null presses on the tick it appears.
   */
  reaction: { readonly min: number; readonly max: number } | null;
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
  /** How it takes a fork: by its own list `doors`, as the game's best door (`game/doors.ts`), or always the first. */
  forks: 'list' | 'best' | 'first';
  /** Door kinds, most wanted first (a kind not listed comes last), for `forks: 'list'`. */
  doors: readonly RoomKind[];
  /** How it answers a room's feature: the first option, or the game's best one (`game/doors.ts`; a cursed chest is passed by). */
  offers: 'first' | 'best';
  /** Return to the hub at the stairs of this depth (Infinity: never by depth). */
  stopAfter: number;
  /** The hero's auto flags for the delve: all on (skills and the potion use themselves), or all off. */
  auto: boolean;
}

/** The casual player's reaction, in seconds: half a second to a second before each key. */
export const CASUAL_REACTION = Object.freeze({ min: 0.5, max: 1 });

const SHARP: Readonly<BotPolicy> = Object.freeze({
  skills: true,
  potion: true,
  reaction: null,
  potionBelow: 0.4,
  healBelow: 0.6,
  leaveBelow: 0.5,
  pushOn: false,
  skillRange: null,
  forks: 'list',
  doors: Object.freeze(['treasure', 'fight', 'shrine', 'rest', 'elite', 'cursed'] as RoomKind[]),
  offers: 'first',
  stopAfter: Infinity,
  auto: false,
});

/**
 * The bot's players. `sharp` presses on the tick something becomes useful; `casual` (the reference for the balance
 * targets) reacts after `CASUAL_REACTION`; both play with auto-use off, as measured before it existed. `hands_off`
 * presses no skill and no potion and leaves them to auto-use (every flag on), and only chooses (doors, stairs,
 * features) as the others do. `auto_doors` and `first_door` are `casual` but for the doors: the best one, and always
 * the first (the comparison for it). `unattended` is nobody at the keys at all, with auto-use bought: every choice is
 * the one its countdown takes (the best door, the best offer, down at the stairs); `first_delve` is the same player's
 * first delve, before anything is bought: nothing casts or drinks either (play it with `ownsNone()`).
 */
export const POLICIES = Object.freeze({
  sharp: SHARP,
  casual: Object.freeze({ ...SHARP, reaction: CASUAL_REACTION }),
  hands_off: Object.freeze({ ...SHARP, skills: false, potion: false, auto: true }),
  auto_doors: Object.freeze({ ...SHARP, reaction: CASUAL_REACTION, forks: 'best' }),
  first_door: Object.freeze({ ...SHARP, reaction: CASUAL_REACTION, forks: 'first' }),
  unattended: Object.freeze({ ...SHARP, skills: false, potion: false, auto: true, forks: 'best', offers: 'best', pushOn: true }),
  first_delve: Object.freeze({ ...SHARP, skills: false, potion: false, forks: 'best', offers: 'best', pushOn: true }),
}) satisfies Readonly<Record<string, Readonly<BotPolicy>>>;
export type PolicyName = keyof typeof POLICIES;
/** The policy the balance targets are measured with. */
export const REFERENCE_POLICY: PolicyName = 'casual';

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

export interface ForkReport {
  doors: RoomKind[];
  lifeShare: number;
  manaShare: number;
  choice: number;
  entered: RoomKind | '';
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
  /** Bosses slain and kept; each boss slain in this delve with its depth and the hero's level as it fell. */
  bosses: Id[];
  bossKills: { depth: number; level: number }[];
  /** Bosses that entered the fight. */
  bossFights: number;
  /** Keys pressed (skills and potion), and the ticks of reaction before each. */
  presses: number;
  /** Skills the hero cast (`core:skill_cast`), pressed or used by themselves. */
  casts: number;
  reactions: number[];
  /** Damage the hero took, by who dealt it (an enemy or boss id; 'hazard' or 'unknown' otherwise). */
  taken: Record<string, number>;
  /** Levels gained while a boss was in the fight (each refills life and mana). */
  bossLevelUps: number;
  /** Whether the hero opened a cursed chest (and where it died, see `diedIn`). */
  openedCursed: boolean;
  /** Simulated ticks of the whole delve. */
  ticks: number;
  /** Every fork: its doors, the hero's state there, the door taken and the kind of room entered through it. */
  forks: ForkReport[];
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

/**
 * A real Simulation with `core` loaded and one character (slot 0, class `cls`) holding `hero` with every auto flag on
 * (`auto`) or off, owning `owned` (everything, unless a run asks for less: what a hero has bought is the hub's to
 * track, not a limit on how the bot measures); throws on any load problem.
 */
export function bootHero(cls: Id, hero: HeroSave, simSeed = 1, auto = false, owned: Owned = ownsAll()): Booted {
  const account = newAccount();
  createSlot(account, 0, 'Bot', cls);
  account.slots[0]!.hero = encode(HeroSaveDef, { ...(auto ? { ...hero, auto: allAuto() } : keysOnly(hero)), conveniences: owned });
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

/** The index of the door to take at a fork, by the policy (`lifeShare` and `manaShare` are the hero's there). */
function pickDoor(ctx: DelveContext, doors: readonly { label: RoomKind }[], policy: BotPolicy, lifeShare: number, manaShare: number): number {
  if (policy.forks === 'first') return 0;
  if (policy.forks === 'best') return bestDoor(doors.map((d) => ({ kind: d.label })), { lifeShare, manaShare }, ctx.config());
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

/** The key the bot would press this tick (a skill or the potion), or null. */
function wanted(b: Booted, ctx: DelveContext, policy: BotPolicy): string | null {
  const hf = ctx.fighters.get(ctx.hero);
  const k = b.core.api.world.entities.component<HeroSkills>(SKILLS).get(ctx.hero);
  if (hf === undefined || k === undefined || hf.life <= 0) return null;
  const share = hf.life / hf.maxLife;
  if (policy.potion && share < policy.potionBelow && k.potions > 0 && k.potionCooldown === 0) return POTION_ACTION;
  if (!policy.skills || k.casting >= 0 || hf.stunTicks > 0) return null;
  const near = foeNear(ctx, policy.skillRange ?? Math.max(ctx.config().engageRange, ctx.heroAttack?.range ?? 0));
  for (let i = 0; i < k.slots.length; i++) {
    const slot = k.slots[i]!;
    if (slot.def === null || slot.cooldown > 0 || k.mana < slot.def.cost) continue;
    if (slot.healOnly ? share < policy.healBelow : near) return SKILL_ACTIONS[i]!;
  }
  return null;
}

export interface DelveOptions {
  cls: Id;
  hero: HeroSave;
  dungeon?: Id;
  depth?: number;
  seed: number;
  policy?: Partial<BotPolicy>;
  /** What the hero is lent for the delve (default everything; `ownsNone()` for a delve without purchases). */
  owned?: Owned;
}

/** Plays one delve with the bot's policy; the hero comes back as its slot holds it after the delve. */
export function playDelve(opts: DelveOptions): DelveReport {
  const policy: BotPolicy = { ...POLICIES[REFERENCE_POLICY], ...opts.policy };
  const reactionRng = createRng(opts.seed).fork('bot_reaction');
  const drawReaction = (): number =>
    policy.reaction === null ? 0 : Math.round((policy.reaction.min + reactionRng.next() * (policy.reaction.max - policy.reaction.min)) * TICKS_PER_SECOND);
  /** Ticks left before the wanted key is pressed (-1: nothing wanted yet), and the reaction drawn for it. */
  let waitLeft = -1;
  let waited = 0;
  let presses = 0;
  const reactions: number[] = [];
  const b = bootHero(opts.cls, opts.hero, 1, policy.auto, opts.owned);
  const api = b.core.api;
  const ctx = delveContext(b.core);
  let casts = 0;
  api.events.on('core:skill_cast', () => {
    casts++;
  });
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
  const forks: ForkReport[] = [];
  api.events.on('core:room_entered', (p) => {
    closeRoom();
    roomKind = (p as { kind: RoomKind }).kind;
    const fork = forks[forks.length - 1];
    if (fork !== undefined && fork.entered === '') fork.entered = roomKind;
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
  let bossFights = 0;
  api.events.on('core:boss_spawned', () => {
    bossUp = true;
    bossFights++;
  });
  const bossKills: { depth: number; level: number }[] = [];
  api.events.on('core:boss_killed', (p) => {
    bossUp = false;
    const s = activeDelve(ctx);
    if ((p as { won: boolean }).won && s !== undefined) bossKills.push({ depth: s.depth, level: ctx.heroSave?.level ?? 0 });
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
      if (s.phase === 'fork') {
        const doors = s.floor.rooms[s.room]!.doors;
        const { lifeShare, manaShare } = doorHero(b.core, ctx, { lifeShare: 1, manaShare: 1 });
        choice = pickDoor(ctx, doors, policy, lifeShare, manaShare);
        forks.push({ doors: doors.map((d) => d.label), lifeShare, manaShare, choice, entered: '' });
      } else if (s.phase === 'stairs') {
        const hf = ctx.fighters.get(ctx.hero)!;
        const k = api.world.entities.component<HeroSkills>(SKILLS).get(ctx.hero)!;
        const spent = k.potions === 0 && hf.life / hf.maxLife < policy.leaveBelow;
        const leave = s.depth >= policy.stopAfter || (!policy.pushOn && spent);
        choice = leave ? 1 : 0;
        if (!leave) floorStart = b.sim.tickCount;
      }
      if (s.phase === 'offer' && policy.offers === 'best')
        choice = bestOffer(ctx.offer.options.map((id) => ({ auto: api.world.registries.get<RoomFeatureDef>('room_features', id)?.auto === true, left: blessingLeft(ctx, id) })), ctx.offer.pass);
      if (s.phase === 'offer' && s.feature === CURSED_CHEST && choice === 0) openedCursed = true;
      ctx.choiceCursor = choice;
      press(b.input, 'confirm');
      frame(b);
      idle = 0;
      continue;
    }
    const key = wanted(b, ctx, policy);
    let pressed = false;
    if (key === null) waitLeft = -1;
    else {
      if (waitLeft < 0) waitLeft = waited = drawReaction();
      if (waitLeft === 0) {
        press(b.input, key);
        pressed = true;
        presses++;
        reactions.push(waited);
        waitLeft = -1;
      } else waitLeft--;
    }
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
  // The hero keeps what it had bought, whatever it was lent for the delve.
  const hero = { ...decode(HeroSaveDef, b.account.slots[0]!.hero), conveniences: { ...opts.hero.conveniences } };
  return { end: finished, startDepth, deepest, floors, killer, diedIn, roomIdle, rooms, bosses: finished.bosses, bossKills, bossFights, presses, casts, reactions, bossLevelUps, openedCursed, taken, ticks: finished.ticks, forks, hero };
}

// ---------------------------------------------------------------------------------------------------------------
// The hub

const RARITY_RANK: Readonly<Record<Rarity, number>> = Object.freeze({ common: 0, magic: 1, rare: 2, unique: 3 });

/** Whether `a` beats `b` for the bot: higher item level, then rarer. */
const beats = (a: ItemInstance, b: ItemInstance | undefined): boolean =>
  a !== b &&
  (b === undefined || a.ilvl > b.ilvl || (a.ilvl === b.ilvl && RARITY_RANK[a.rarity] > RARITY_RANK[b.rarity]));

/** The worn item `it` would replace (rings: the weaker of two worn rings); `it` itself when the bot will not wear it. Changes nothing. */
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
  return beats(r1, r2) ? r2 : r1;
}

/**
 * Wears bag cell `cell`. `equip` puts a ring in `ring1` when both are worn, so the weaker ring is moved there first:
 * the ring that goes back to the bag is the one `rival` named. Whether it was worn.
 */
function wear(h: HeroSave, cell: number, regs: RegistryView): boolean {
  const it = h.bag[cell];
  const r1 = h.equipped.ring1;
  const r2 = h.equipped.ring2;
  if (it !== null && it !== undefined && regs.get<ItemBase>('items', it.base)?.slot === 'ring' && r1 !== undefined && r2 !== undefined && beats(r1, r2)) {
    h.equipped.ring1 = r2;
    h.equipped.ring2 = r1;
  }
  return equip(h, cell, regs).ok;
}

export interface HubReport {
  sold: number;
  bought: number;
  /** Items sold that were bought in the same visit (the bot never does this; kept as a check). */
  soldBought: number;
  spent: number;
  earned: number;
  /** What it bought from the Mentor. */
  learned: Convenience[];
  potions: number;
  ranks: number;
  /** Companion ranks bought. */
  companionRanks: number;
}

/** The order the bot buys the Mentor's conveniences in. */
const MENTOR_ORDER: readonly Convenience[] = ['speed2', 'autoUse', 'speed3'];

/** The bot's visit to the town between delves (see the module notes). Changes `hero`. */
export function hubVisit(cls: Id, hero: HeroSave): HubReport {
  const b = bootHero(cls, hero);
  const api = b.core.api;
  const regs = api.world.registries;
  const cfg = delveContext(b.core).config();
  const ranged = regs.get<ClassDef>('classes', cls)?.attack.projectile !== undefined;
  const report: HubReport = { sold: 0, bought: 0, soldBought: 0, spent: 0, earned: 0, potions: 0, ranks: 0, companionRanks: 0, learned: [] };
  const bought = new Set<ItemInstance>();
  // Wear the best of the bag.
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < hero.bag.length; i++) {
      const it = hero.bag[i];
      if (it === null || it === undefined || !beats(it, rival(hero, it, regs, ranged))) continue;
      if (wear(hero, i, regs)) changed = true;
    }
  }
  const smith = regs.get<VendorDef>('vendors', SMITH);
  const sellSvc = smith?.services.find((s) => s.type === 'sell');
  /** Sells every bag item not bought in this visit. */
  const sellRest = (): void => {
    if (sellSvc === undefined || sellSvc.type !== 'sell') return;
    for (let i = 0; i < hero.bag.length; i++) {
      const it = hero.bag[i];
      if (it === null || it === undefined || bought.has(it)) continue;
      const price = sellPrice(it, sellSvc.share, cfg.economy);
      if (sell(hero, { kind: 'bag', cell: i }, price).ok) {
        report.sold++;
        report.earned += price;
      }
    }
  };
  sellRest();
  // The conveniences first, as soon as the gold is there: the order a player would miss them in.
  for (const what of MENTOR_ORDER) {
    if (buyConvenience(hero, what, cfg.conveniences) !== null) continue;
    report.learned.push(what);
    report.spent += cfg.conveniences[what];
  }
  // Buy what beats what is worn, and wear it.
  if (smith?.stock !== undefined) {
    const stock = rollStock(SMITH, smith.stock, hero, { regs, slot: 0, rarityWeights: cfg.loot.rarity });
    for (let i = 0; i < stock.length; i++) {
      const it = stock[i];
      if (it === null || it === undefined || !beats(it, rival(hero, it, regs, ranged))) continue;
      const price = stockPrice(it, smith.stock, cfg.economy);
      const r = buyStock(hero, SMITH, i, stock, price);
      if (!r.ok) continue;
      bought.add(hero.bag[r.cell]!);
      report.bought++;
      report.spent += price;
      wear(hero, r.cell, regs);
    }
    // What the wares replaced goes to the smith; a ware that could not be worn stays in the bag.
    sellRest();
  }
  for (const it of bought) if (!hero.bag.includes(it) && !Object.values(hero.equipped).includes(it)) report.soldBought++;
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
  // The companion: sworn once its node is taken (as the game does when the hero is loaded), then its ranks.
  recruitFromTree(hero, tree);
  const mate = hero.companion.id === null ? undefined : regs.get<CompanionDef>('companions', hero.companion.id);
  const boughtLines = new Set<CompanionLine>();
  for (;;) {
    let line: CompanionLine | undefined;
    let low = Infinity;
    for (const l of COMPANION_LINES) {
      if (boughtLines.has(l) || canBuyRank(hero, mate, l) !== null) continue;
      const cost = rankCost(mate!, l, Math.floor(hero.companion[l]));
      if (cost < low) {
        low = cost;
        line = l;
      }
    }
    if (line === undefined || buyRank(hero, mate, line) !== null) break;
    boughtLines.add(line);
    report.companionRanks++;
  }
  return report;
}

/** The companion the sworn node of `cls`'s tree grants (its definition), or undefined. */
export function classCompanion(cls: Id): CompanionDef | undefined {
  const regs = bootHero(cls, newHero()).core.api.world.registries;
  for (const n of classTree(regs, cls).nodes) if (n.grants.companion !== undefined) return regs.get<CompanionDef>('companions', n.grants.companion);
  return undefined;
}

/** Oath Marks every rank of every line of `def` costs together, from none. */
export function allRanksCost(def: CompanionDef): number {
  let total = 0;
  for (const l of COMPANION_LINES) for (let r = 0; r < def.ranks[l].max; r++) total += rankCost(def, l, r);
  return total;
}

/** Oath Marks a delve brought home. */
export const keptMarks = (d: DelveReport): number => d.end.kept.materials[OATH_MARK] ?? 0;
/** Oath Marks the hero holds. */
export const marksOf = (h: HeroSave): number => h.materials[OATH_MARK] ?? 0;
/** Companion ranks the hero holds, over the three lines. */
const companionRanks = (h: HeroSave): number => h.companion.vigour + h.companion.arms + h.companion.ability;

// ---------------------------------------------------------------------------------------------------------------
// Runs

export interface CampaignReport {
  cls: Id;
  seed: number;
  /** The delve (from 1) in which the depth-`bossDepth` boss first fell, or null within `maxDelves`; the hero's level as it fell. */
  bossDelve: number | null;
  levelAtKill: number | null;
  delves: DelveReport[];
  /** The hub visits between delves (none after the delve the boss fell in: that one is `bossHub`). */
  hubs: HubReport[];
  /** The hero after each hub visit (copies). */
  heroes: HeroSave[];
  /** Gold earned per simulated hour of delving: gold found and kept plus what sales brought. */
  goldPerHour: number;
  /** The hub visit after the delve the boss fell in, and the hero after it (null when it never fell). */
  bossHub: HubReport | null;
  afterBoss: HeroSave | null;
  /** Whether the hero held a companion rank after `bossHub`: its first rank was affordable by then. */
  firstRankAtBoss: boolean;
}

/** Seeds of the delves in one dungeon of a chain: `seed × SEED_STRIDE + dungeon × DUNGEON_SEED_STRIDE + delve`, apart for up to 250 delves a dungeon. */
const SEED_STRIDE = 1009;
const DUNGEON_SEED_STRIDE = 250;

/**
 * `hero` replayed delve after delve in `dungeon`: each starts at the deepest depth it has unlocked there (at most
 * `bossDepth`), and a hub visit comes between delves and after the one the boss of `bossDepth` fell in. Stops when
 * that boss falls, or after `maxDelves`. Delve `i` plays seed `seedBase + i`.
 */
export function dungeonCampaign(cls: Id, hero: HeroSave, dungeon: Id, seed: number, seedBase: number, maxDelves: number, bossDepth: number, policy: Partial<BotPolicy> = {}): CampaignReport {
  const delves: DelveReport[] = [];
  const hubs: HubReport[] = [];
  const heroes: HeroSave[] = [];
  let bossDelve: number | null = null;
  let levelAtKill: number | null = null;
  let bossHub: HubReport | null = null;
  let afterBoss: HeroSave | null = null;
  let gold = 0;
  let ticks = 0;
  for (let i = 0; i < maxDelves; i++) {
    const depth = Math.min(bossDepth, hero.unlocked[dungeon] ?? 1);
    const r = playDelve({ cls, hero, dungeon, depth, seed: seedBase + i, policy: { ...policy, stopAfter: bossDepth } });
    delves.push(r);
    gold += r.end.kept.gold;
    ticks += r.ticks;
    // The report keeps the hero as the delve left it; the hub changes a copy.
    hero = structuredClone(r.hero);
    const kill = r.bossKills.find((k) => k.depth === bossDepth);
    const hub = hubVisit(cls, hero);
    gold += hub.earned;
    if (kill !== undefined) {
      levelAtKill = kill.level;
      bossDelve = i + 1;
      bossHub = hub;
      afterBoss = structuredClone(hero);
      break;
    }
    hubs.push(hub);
    heroes.push(structuredClone(hero));
  }
  return {
    cls,
    seed,
    bossDelve,
    levelAtKill,
    delves,
    hubs,
    heroes,
    goldPerHour: ticks === 0 ? 0 : gold / (ticks / TICKS_PER_SECOND / 3600),
    bossHub,
    afterBoss,
    firstRankAtBoss: afterBoss !== null && companionRanks(afterBoss) > 0,
  };
}

/**
 * A hero from level 1 replayed delve after delve in the crypt: each starts at the deepest depth it has unlocked (at
 * most `bossDepth`), and a hub visit comes between delves. Stops when the boss of `bossDepth` falls (one more hub
 * visit after it), or after `maxDelves`.
 */
export function campaign(cls: Id, seed: number, maxDelves: number, bossDepth: number, policy: Partial<BotPolicy> = {}): CampaignReport {
  return dungeonCampaign(cls, newHero(), CRYPT, seed, seed * SEED_STRIDE, maxDelves, bossDepth, policy);
}

export interface ChainDungeon {
  dungeon: Id;
  /** Whether its first delve cleared depth 1. */
  entryCleared: boolean;
  /** The delve (from 1, in this dungeon) its depth-`bossDepth` boss first fell in, or null. */
  bossDelve: number | null;
  /** Oath Marks the hero held after that delve (0 when the boss never fell). */
  marksAtFirstBoss: number;
  /** Its delves, and the hero after the hub visit that followed its boss (null when it never fell). */
  delves: DelveReport[];
  afterBoss: HeroSave | null;
  /** Gold found and kept plus sales per simulated hour in it. */
  goldPerHour: number;
}

export interface ChainReport {
  cls: Id;
  seed: number;
  perDungeon: ChainDungeon[];
  /** Whether the hero held a companion rank after the hub visit that followed the crypt's boss. */
  firstRankAtBoss: boolean;
}

/**
 * A hero from level 1 through `DUNGEON_CHAIN`: the crypt as `campaign` plays it until its depth-`bossDepth` boss
 * falls, then each next dungeon from depth 1, until that dungeon's boss falls (then the next) or `maxDelvesEach`
 * delves pass in it (then the chain ends). The crypt's delves play the same seeds as `campaign`'s.
 */
export function chainCampaign(cls: Id, seed: number, maxDelvesEach: number, bossDepth: number, policy: Partial<BotPolicy> = {}): ChainReport {
  let hero = newHero();
  const perDungeon: ChainDungeon[] = [];
  let firstRankAtBoss = false;
  for (let k = 0; k < DUNGEON_CHAIN.length; k++) {
    const dungeon = DUNGEON_CHAIN[k]!;
    const run = dungeonCampaign(cls, hero, dungeon, seed, seed * SEED_STRIDE + k * DUNGEON_SEED_STRIDE, maxDelvesEach, bossDepth, policy);
    const killed = run.bossDelve === null ? undefined : run.delves[run.bossDelve - 1];
    perDungeon.push({
      dungeon,
      entryCleared: run.delves[0]?.floors.some((f) => f.depth === 1) ?? false,
      bossDelve: run.bossDelve,
      marksAtFirstBoss: killed === undefined ? 0 : marksOf(killed.hero),
      delves: run.delves,
      afterBoss: run.afterBoss,
      goldPerHour: run.goldPerHour,
    });
    if (k === 0) firstRankAtBoss = run.firstRankAtBoss;
    if (run.afterBoss === null) break;
    hero = structuredClone(run.afterBoss);
  }
  return { cls, seed, perDungeon, firstRankAtBoss };
}

/** The delve (from 1) after whose hub visit the hero first owned something of the Mentor's, auto-use, and all of it (null: not in this run). */
export interface OwnedAfter {
  first: number | null;
  autoUse: number | null;
  all: number | null;
}

export function ownedAfter(run: CampaignReport): OwnedAfter {
  const heroes = run.afterBoss === null ? run.heroes : [...run.heroes, run.afterBoss];
  const when = (has: (o: Owned) => boolean): number | null => {
    const i = heroes.findIndex((h) => has(h.conveniences));
    return i < 0 ? null : i + 1;
  };
  return { first: when((o) => CONVENIENCES.some((k) => o[k])), autoUse: when((o) => o.autoUse), all: when((o) => CONVENIENCES.every((k) => o[k])) };
}

/** What a door policy is worth: the delves of these runs that reached the stairs of `depth`, as a share, and the mean deepest depth. */
export function survival(delves: readonly DelveReport[], depth: number): { share: number; meanDeepest: number } {
  return { share: delves.filter((d) => d.floors.some((f) => f.depth === depth)).length / delves.length, meanDeepest: mean(delves.map((d) => d.deepest)) };
}

/** One delve of a hero nobody watches. */
export interface RetryReport {
  dungeon: Id;
  deepest: number;
  reason: DelveEnd['reason'];
  level: number;
}

/**
 * A hero nobody watches: `hero` starts at depth 1 of `dungeon`, falls, and goes back in at depth 1 of the dungeon the
 * game sends it to (`retryDungeon`), `delves` times. With `hub` it visits the town between them (a player who looks in
 * now and then), without it wears nothing it finds and ranks nothing.
 */
export function unattendedRun(cls: Id, seed: number, delves: number, hub: boolean, hero: HeroSave = newHero(), dungeon: Id = CRYPT): RetryReport[] {
  const regs = bootHero(cls, newHero()).core.api.world.registries;
  const out: RetryReport[] = [];
  let h = structuredClone(hero);
  for (let i = 0; i < delves; i++) {
    const r = playDelve({ cls, hero: h, dungeon, depth: 1, seed: seed * SEED_STRIDE + i, policy: POLICIES.unattended });
    out.push({ dungeon, deepest: r.deepest, reason: r.end.reason, level: r.hero.level });
    h = structuredClone(r.hero);
    if (hub) hubVisit(cls, h);
    dungeon = retryDungeon(regs, h, dungeon);
  }
  return out;
}

/** The first delve a player really has, nobody at the keys: a new hero who owns nothing, on depth 1 of the crypt. */
export function firstDelve(cls: Id, seed: number): DelveReport {
  return playDelve({ cls, hero: newHero(), seed, policy: { ...POLICIES.first_delve, stopAfter: 1 }, owned: ownsNone() });
}

/** A fresh level-1 hero, with nothing but its class, pushing on from depth 1 of `dungeon` until it falls (or `maxDepth`'s stairs). */
export function freshRun(cls: Id, seed: number, maxDepth: number, policy: Partial<BotPolicy> = {}, dungeon: Id = CRYPT): DelveReport {
  return playDelve({ cls, hero: newHero(), dungeon, depth: 1, seed, policy: { ...policy, pushOn: true, stopAfter: maxDepth } });
}

/**
 * The cursed-chest trial: `hero` (default a level-1 hero with nothing but its class) starts at `startDepth` (default `depth`), takes
 * every cursed-chest door it is offered and opens the chest, and goes no deeper than `depth`. Whether it opened one is in `openedCursed`,
 * whether it fell there in `diedIn`.
 */
export function cursedTrial(cls: Id, seed: number, depth: number, startDepth = depth, hero: HeroSave = newHero(), policy: Partial<BotPolicy> = {}): DelveReport {
  return playDelve({
    cls,
    hero: structuredClone(hero),
    depth: startDepth,
    seed,
    policy: { ...policy, pushOn: true, stopAfter: depth, doors: ['cursed', ...SHARP.doors.filter((k) => k !== 'cursed')] },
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
    /** Oath Marks kept per delve (median), and the share of runs whose hero held a companion rank after the hub visit that followed the boss. */
    marksPerDelve: number;
    firstRankAffordableAtFirstBoss: number;
  };
  /** Cursed-chest trials: chests opened, and falls in their rooms. */
  cursed: { n: number; opened: number; died: number };
  byDepth: DepthRow[];
  /** Per room, the longest stretch with nothing pressed, in seconds: mean and 90th percentile over every room. */
  idleMean: number;
  idleP90: number;
  /** Minutes from depth 1 to the stairs of `bossDepth`: the sum of the per-depth median floor times (NaN when a depth has none). */
  toBossMinutes: number;
}

/** What the runs of one class measured. A campaign that never killed the boss counts as `maxDelves + 1` in the median. */
/** Per depth, what the floors of these delves measured. */
function depthRows(all: readonly DelveReport[]): DepthRow[] {
  const byDepth = new Map<number, FloorReport[]>();
  for (const d of all) for (const f of d.floors) (byDepth.get(f.depth) ?? byDepth.set(f.depth, []).get(f.depth)!).push(f);
  return [...byDepth.keys()]
    .sort((a, b) => a - b)
    .map((depth) => {
      const fs = byDepth.get(depth)!;
      const secs = fs.map((f) => seconds(f.ticks));
      return { depth, floorSeconds: median(secs), p10: quantile(secs, 0.1), p90: quantile(secs, 0.9), level: mean(fs.map((f) => f.level)), gearIlvl: mean(fs.map((f) => f.gearIlvl)), life: mean(fs.map((f) => f.life)), floors: fs.length };
    });
}

export function summarize(fresh: readonly DelveReport[], runs: readonly CampaignReport[], bossDepth: number, cursed: readonly DelveReport[] = []): Summary {
  const all = [...fresh, ...runs.flatMap((r) => r.delves)];
  const rows = depthRows(all);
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
      bossFights: sum(all.map((d) => d.bossFights)),
      levelAtKill: mean(runs.flatMap((r) => (r.levelAtKill === null ? [] : [r.levelAtKill]))),
      marksPerDelve: median(campaignDelves.map(keptMarks)),
      firstRankAffordableAtFirstBoss: runs.length === 0 ? NaN : runs.filter((r) => r.firstRankAtBoss).length / runs.length,
    },
    cursed: { n: cursed.length, opened: cursed.filter((d) => d.openedCursed).length, died: cursed.filter((d) => died(d) && d.diedIn === 'cursed').length },
    byDepth: rows,
    toBossMinutes: sum(Array.from({ length: bossDepth }, (_, i) => rows.find((r) => r.depth === i + 1)?.floorSeconds ?? NaN)) / 60,
    idleMean: mean(idle),
    idleP90: quantile(idle, 0.9),
  };
}

export interface ChainRow {
  dungeon: Id;
  /** Runs that entered it, and of all runs, those whose first delve in it cleared depth 1 (a run that never entered it counts as not). */
  reached: number;
  entryCleared: number;
  /** The hero entering it (mean level and worn item level). */
  entryLevel: number;
  entryIlvl: number;
  /** The delve its boss first fell in, median over all runs (never, or never entered: `maxDelvesEach + 1`). */
  medianBossDelve: number;
  noBoss: number;
  /** Median seconds of its floors, and per depth. */
  floorSeconds: number;
  byDepth: DepthRow[];
  /** Oath Marks kept per delve in it (median), and per simulated hour in it. */
  marksPerDelve: number;
  marksPerHour: number;
  /** Marks held when its boss first fell (median over runs that killed it). */
  marksAtFirstBoss: number;
  delves: number;
  deaths: number;
  deathDepths: [string, number][];
  killers: [string, number][];
  /** Levels gained during its boss fights, over its boss fights. */
  bossLevelUps: number;
  bossFights: number;
}

export interface ChainSummary {
  n: number;
  rows: ChainRow[];
  /** Oath Marks kept per delve over every delve of every run (median and mean), and per simulated hour of all of them. */
  marksPerDelve: number;
  marksMean: number;
  marksPerHour: number;
  /** Share of runs whose hero held a companion rank after the hub visit that followed the crypt's boss. */
  firstRankAtBoss: number;
  /** Delves played before the hub visit that bought the first companion rank (median over runs that bought one), and runs that bought none. */
  delvesToFirstRank: number;
  noRank: number;
  /** Companion ranks held at the end of each run (median). */
  ranksAtEnd: number;
}

/** What chained runs of one class measured. */
export function summarizeChain(runs: readonly ChainReport[], maxDelvesEach: number): ChainSummary {
  const hours = (ds: readonly DelveReport[]): number => sum(ds.map((d) => d.ticks)) / TICKS_PER_SECOND / 3600;
  const perHour = (ds: readonly DelveReport[]): number => (ds.length === 0 ? NaN : sum(ds.map(keptMarks)) / hours(ds));
  const rows: ChainRow[] = DUNGEON_CHAIN.map((dungeon, k) => {
    const entries = runs.flatMap((r) => r.perDungeon.filter((d) => d.dungeon === dungeon));
    const ds = entries.flatMap((e) => e.delves);
    // The chain enters a dungeon past the boss of the one before, with the hero of that hub visit.
    const entering = runs.flatMap((r) => (r.perDungeon[k] === undefined ? [] : [k === 0 ? newHero() : r.perDungeon[k - 1]!.afterBoss!]));
    const killed = entries.filter((e) => e.bossDelve !== null);
    return {
      dungeon,
      reached: entries.length,
      entryCleared: entries.filter((e) => e.entryCleared).length,
      entryLevel: mean(entering.map((h) => h.level)),
      entryIlvl: mean(entering.map(gearIlvl)),
      medianBossDelve: median(runs.map((r) => r.perDungeon[k]?.bossDelve ?? maxDelvesEach + 1)),
      noBoss: runs.length - killed.length,
      floorSeconds: median(ds.flatMap((d) => d.floors.map((f) => seconds(f.ticks)))),
      byDepth: depthRows(ds),
      marksPerDelve: median(ds.map(keptMarks)),
      marksPerHour: perHour(ds),
      marksAtFirstBoss: median(killed.map((e) => e.marksAtFirstBoss)),
      delves: ds.length,
      deaths: ds.filter((d) => d.end.reason === 'died').length,
      deathDepths: tally(ds.filter((d) => d.end.reason === 'died').map((d) => `depth ${d.end.depth}`)),
      killers: tally(ds.filter((d) => d.end.reason === 'died').map((d) => d.killer)),
      bossLevelUps: sum(ds.map((d) => d.bossLevelUps)),
      bossFights: sum(ds.map((d) => d.bossFights)),
    };
  });
  const all = runs.flatMap((r) => r.perDungeon.flatMap((d) => d.delves));
  const firstRank = runs.map((r) => r.perDungeon.flatMap((d) => d.delves).findIndex((d) => companionRanks(d.hero) > 0));
  const last = (r: ChainReport): HeroSave | undefined => {
    const e = r.perDungeon[r.perDungeon.length - 1];
    return e?.afterBoss ?? e?.delves[e.delves.length - 1]?.hero;
  };
  return {
    n: runs.length,
    rows,
    marksPerDelve: median(all.map(keptMarks)),
    marksMean: mean(all.map(keptMarks)),
    marksPerHour: perHour(all),
    firstRankAtBoss: runs.length === 0 ? NaN : runs.filter((r) => r.firstRankAtBoss).length / runs.length,
    delvesToFirstRank: median(firstRank.filter((i) => i >= 0)),
    noRank: firstRank.filter((i) => i < 0).length,
    ranksAtEnd: median(runs.map((r) => {
      const h = last(r);
      return h === undefined ? 0 : companionRanks(h);
    })),
  };
}
