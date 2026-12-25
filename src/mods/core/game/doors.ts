/**
 * The best door of a fork and the best option of a room's offer. Pure: the fork screen's starting cursor and its
 * countdown and the balance bot call the same functions. The order and the thresholds are settings (`config.ts`).
 * A hero with half its life or half its mana left, or less, takes a rest whatever else the fork offers.
 */

export interface DoorConfig {
  /** Door kinds, most wanted first; a kind not listed comes last. */
  doorOrder: readonly string[];
  /** A rest is needed with this share of life or less, or this share of mana or less. */
  rest: { lifeAtMost: number; manaAtMost: number };
}

export const DOOR_DEFAULTS: Readonly<DoorConfig> = Object.freeze({
  doorOrder: Object.freeze(['stairs', 'treasure', 'shrine', 'rest', 'elite', 'fight']),
  rest: Object.freeze({ lifeAtMost: 0.5, manaAtMost: 0.5 }),
});

/** What of the hero decides a door. */
export interface DoorHero {
  /** Life as a share of the most. */
  lifeShare: number;
  /** Mana as a share of the most (1 for a hero that has none to spend). */
  manaShare: number;
}

export const needsRest = (h: DoorHero, cfg: DoorConfig): boolean => h.lifeShare <= cfg.rest.lifeAtMost || h.manaShare <= cfg.rest.manaAtMost;

/**
 * A door's rank, lower is better: its kind's place in the order. A rest that is needed comes before every other door,
 * and `fight` and `elite` swap if the elites came first; a rest that is not needed comes right after `fight` (after
 * every listed kind without one).
 */
function doorRank(kind: string, needed: boolean, cfg: DoorConfig): number {
  const order = cfg.doorOrder;
  if (kind === 'rest' && needed) return -1;
  const at = order.indexOf(kind);
  if (at < 0) return order.length + 1;
  if (kind === 'rest') {
    const fight = order.indexOf('fight');
    return fight < 0 ? order.length : fight + 0.5;
  }
  if (needed && (kind === 'fight' || kind === 'elite')) {
    const fight = order.indexOf('fight');
    const elite = order.indexOf('elite');
    if (elite >= 0 && elite < fight) return kind === 'fight' ? elite : fight;
  }
  return at;
}

/** The index of the best of a fork's doors; a tie keeps the fork's order. */
export function bestDoor(doors: readonly { kind: string }[], h: DoorHero, cfg: DoorConfig): number {
  const needed = needsRest(h, cfg);
  let best = 0;
  let bestRank = Infinity;
  for (let i = 0; i < doors.length; i++) {
    const rank = doorRank(doors[i]!.kind, needed, cfg);
    if (rank < bestRank) {
      bestRank = rank;
      best = i;
    }
  }
  return best;
}

/** An option of an offer, as `bestOffer` sees it. */
export interface OfferOption {
  /** Marked the best of its offer in its data. */
  auto?: boolean;
  /** Ticks the hero still holds what the option gives: 0 or absent when it holds none, `Infinity` for the rest of the delve. */
  left?: number;
}

/**
 * The index of the best option of an offer, in the list as the choice screen shows it. Asked whether to use one thing
 * (`pass`): the first marked `auto`, else Pass by (`options.length`; an unmarked option that may be refused is not
 * worth its price). Choosing between several: the one the hero holds the least of (what it does not hold at all
 * before what runs out soonest, before what lasts the delve), of equals the one marked `auto`, then the first.
 */
export function bestOffer(options: readonly OfferOption[], pass: boolean): number {
  if (pass) {
    for (let i = 0; i < options.length; i++) if (options[i]!.auto === true) return i;
    return options.length;
  }
  let best = 0;
  for (let i = 1; i < options.length; i++) {
    const a = options[i]!;
    const b = options[best]!;
    const left = (a.left ?? 0) - (b.left ?? 0);
    // Two that last the delve are equals (Infinity − Infinity is NaN).
    if (left < 0 || ((left === 0 || Number.isNaN(left)) && a.auto === true && b.auto !== true)) best = i;
  }
  return best;
}
