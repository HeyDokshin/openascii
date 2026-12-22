/**
 * The best door of a fork and the best option of a room's offer. Pure: the fork screen's starting cursor and its
 * countdown and the balance bot call the same functions. The order and the thresholds are settings (`config.ts`).
 */

export interface DoorConfig {
  /** Door kinds, most wanted first; a kind not listed comes last. */
  doorOrder: readonly string[];
  /** A rest is needed below this share of life, or with fewer potion charges than this. */
  rest: { lifeBelow: number; chargesBelow: number };
}

export const DOOR_DEFAULTS: Readonly<DoorConfig> = Object.freeze({
  doorOrder: Object.freeze(['stairs', 'treasure', 'shrine', 'rest', 'elite', 'fight']),
  rest: Object.freeze({ lifeBelow: 0.6, chargesBelow: 1 }),
});

/** What of the hero decides a door. */
export interface DoorHero {
  /** Life as a share of the most. */
  lifeShare: number;
  /** Potion charges left. */
  charges: number;
}

export const needsRest = (h: DoorHero, cfg: DoorConfig): boolean => h.lifeShare < cfg.rest.lifeBelow || h.charges < cfg.rest.chargesBelow;

/**
 * A door's rank, lower is better: its kind's place in the order. A rest that is not needed comes right after `fight`
 * (after every listed kind without one); when it is needed, `fight` and `elite` swap if the elites came first.
 */
function doorRank(kind: string, needed: boolean, cfg: DoorConfig): number {
  const order = cfg.doorOrder;
  const at = order.indexOf(kind);
  if (at < 0) return order.length + 1;
  if (kind === 'rest' && !needed) {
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

/**
 * The index of the best option of an offer, in the list as the choice screen shows it: the first marked `auto`, else
 * Pass by when there is one (`options.length`; an unmarked option that may be refused is not worth its price), else
 * the first.
 */
export function bestOffer(options: readonly { auto?: boolean }[], pass: boolean): number {
  for (let i = 0; i < options.length; i++) if (options[i]!.auto === true) return i;
  return pass ? options.length : 0;
}
