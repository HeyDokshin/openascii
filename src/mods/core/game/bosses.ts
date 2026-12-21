/**
 * Bosses (`bosses`): the creature at the end of every `bossEvery`-th floor. Pure: no world access.
 *
 * A boss is a creature like an enemy (model, life, speed, xp, its plain attack, defences, all at depth 1 and grown
 * by the dungeon's `scaling`) whose fight is a list of **phases**. The first phase starts the fight (its `below` is
 * 1); each next one begins once the boss's life falls to `below` of its maximum or lower. A phase may change how the
 * boss moves (`ai`, an `ai` entry), its plain attack (`attack`), the damage of its blows and its pace (`damage`,
 * `speed`, multipliers of its own), its colours (`palette`), its stats (`enrage`: stat changes held while the phase
 * lasts), and it has its own **moves**: timed patterns built from `boss_moves` entries — core's `core:slam`,
 * `core:sweep`, `core:barrage`, `core:spit` and `core:summon`, or a script mod's — each started every `every`
 * seconds (the first `first` seconds into the phase) and winding up for `windup` seconds while the boss plays its
 * `action`. A phase's `summon` is a shorthand for a `core:summon` move: `count` ordinary enemies of `enemies` every
 * `every` seconds.
 *
 * Mod data is untrusted: phases, moves, summons, durations and multipliers are bounded here (`BOSS_LIMITS`), core's
 * moves' params too (`BOSS_MOVE_PARAMS`), so nothing yields Infinity or NaN, floods the room or never ends. A mod's
 * own move's params are its handler's to read; the handler's spawns are bounded by the delve (`delve/boss.ts`).
 */

import { EffectSpecSchema, IdSchema, RefSchema, z, type Id, type Rng, type Tag } from '@openascii/sdk';
import { COMBAT_LIMITS, ColorSchema, EnemyAttackSchema, StatValuesSchema } from './defs';
import { StatModSpecSchema } from './elites';

export const BOSS_LIMITS = Object.freeze({
  maxPhases: 5,
  /** Moves of one phase (its `summon` is one more). */
  maxMoves: 4,
  /** Seconds between two starts of one move, and before its first start in a phase. */
  minEvery: 1,
  maxEvery: 60,
  /** Seconds a move winds up (its telegraph). */
  minWindup: 0.1,
  maxWindup: COMBAT_LIMITS.maxWarn,
  /** A move's damage: a multiple of the boss's plain blow. */
  maxDamage: 10,
  /** A phase's damage and pace multipliers. */
  minMul: 0.1,
  maxMul: 10,
  /** Enemies one summon brings, and a boss's summoned enemies alive at once. */
  maxSummon: 4,
  maxAdds: 6,
  /** Hazards or projectiles of one move. */
  maxShots: 5,
  /** Columns between a barrage's marks; seconds between their strikes. */
  maxSpacing: COMBAT_LIMITS.maxHazardWidth,
  maxStagger: 2,
  /** Stat changes of one phase's enrage. */
  maxEnrage: 8,
  /** Hazards, projectiles and summons one call of a move's handler may make (a script's included). */
  maxSpawnsPerCall: 8,
});
const B = BOSS_LIMITS;

const seconds = (lo: number, hi: number) => z.number().min(lo).max(hi);
const mul = z.number().min(B.minMul).max(B.maxMul).default(1);

/** What every damaging move shares: `damage` times the boss's blow, as `type` when given; `cast` on whom it damages. */
const blow = {
  damage: z.number().min(0).max(B.maxDamage),
  type: IdSchema.optional(),
  cast: z.array(EffectSpecSchema).max(COMBAT_LIMITS.maxEffects).optional(),
};
const width = z.number().int().min(1).max(COMBAT_LIMITS.maxHazardWidth);

/** Core's moves and their params, refused out of bounds when boss data loads. */
export const BOSS_MOVE_PARAMS = {
  /** A mark under the hero across `width` columns; it strikes when the wind-up ends. */
  'core:slam': z.object({ ...blow, width }),
  /** A mark before the boss across `width` columns from its front; it strikes when the wind-up ends. */
  'core:sweep': z.object({ ...blow, width }),
  /** `count` marks centred on the hero, `spacing` columns apart; the first strikes when the wind-up ends, each next `stagger` s later. */
  'core:barrage': z.object({
    ...blow,
    width,
    count: z.number().int().min(2).max(B.maxShots),
    spacing: z.number().int().min(0).max(B.maxSpacing).default(4),
    stagger: z.number().min(0).max(B.maxStagger).default(0.25),
  }),
  /** `count` projectiles of model `sprite` loosed at the hero when the wind-up ends, at `speed` columns per second. */
  'core:spit': z.object({
    ...blow,
    sprite: IdSchema,
    palette: z.string().min(1).optional(),
    speed: z.number().min(1).max(COMBAT_LIMITS.maxProjectileSpeed),
    count: z.number().int().min(1).max(B.maxShots).default(1),
  }),
  /** `count` ordinary enemies of `enemies` (an id or a tag) rise beside the boss when the wind-up ends. */
  'core:summon': z.object({ enemies: RefSchema, count: z.number().int().min(1).max(B.maxSummon) }),
} as const;
export type BossMoveId = keyof typeof BOSS_MOVE_PARAMS;
export const isCoreBossMove = (id: string): id is BossMoveId => Object.hasOwn(BOSS_MOVE_PARAMS, id);

/** The id of the move a phase's `summon` stands for. */
export const SUMMON_MOVE = 'core:summon' as Id;
/** Seconds a phase's `summon` winds up. */
export const SUMMON_WINDUP = 1;

const MoveSchema = z.object({
  move: IdSchema,
  every: seconds(B.minEvery, B.maxEvery),
  /** Seconds into the phase before its first start; `every` when absent. */
  first: seconds(0, B.maxEvery).optional(),
  windup: seconds(B.minWindup, B.maxWindup).default(1),
  /** What the boss plays while it winds up. */
  action: z.enum(['attack', 'cast']).default('attack'),
  /** Columns between the boss and the hero at most for it to start (any distance when absent). */
  range: z.number().min(0).max(COMBAT_LIMITS.maxRange).optional(),
  params: z.unknown().optional(),
});
export type BossMove = z.infer<typeof MoveSchema>;

const PhaseSchema = z.object({
  /** It begins once the boss's life is at most this share of its maximum (the first phase: 1). */
  below: z.number().gt(0).max(1),
  ai: IdSchema.optional(),
  attack: EnemyAttackSchema.optional(),
  damage: mul,
  speed: mul,
  palette: z.string().min(1).optional(),
  moves: z.array(MoveSchema).max(B.maxMoves).default([]),
  summon: z
    .object({ enemies: RefSchema, count: z.number().int().min(1).max(B.maxSummon), every: seconds(B.minEvery, B.maxEvery), first: seconds(0, B.maxEvery).optional() })
    .optional(),
  enrage: z.array(StatModSpecSchema).max(B.maxEnrage).default([]),
});
export type BossPhase = z.infer<typeof PhaseSchema>;

export const BossDefSchema = z
  .object({
    name: z.string().min(1),
    sprite: IdSchema,
    /** A palette name of the model or a `palettes` entry; the model's first when absent. */
    palette: z.string().min(1).optional(),
    life: z.number().min(1).max(COMBAT_LIMITS.maxLife),
    speed: z.number().min(COMBAT_LIMITS.minSpeed).max(COMBAT_LIMITS.maxSpeed),
    xp: z.number().min(0).max(COMBAT_LIMITS.maxXp),
    /** Its plain attack, between moves (a phase may change it). */
    attack: EnemyAttackSchema,
    armour: z.number().min(0).max(COMBAT_LIMITS.maxArmour).optional(),
    resist: StatValuesSchema.optional(),
    hitEmitter: IdSchema.default('core:blood' as Id),
    phases: z.array(PhaseSchema).min(1).max(B.maxPhases),
    /** What it drops (besides every boss's guaranteed drop), and what it drops besides the first time a hero kills it. */
    loot: RefSchema,
    firstKill: RefSchema.optional(),
    /** The colour of its name on the life bar. */
    color: ColorSchema.optional(),
  })
  .superRefine((def, ctx) => {
    // Zod runs refinements on data that failed its shape too: check only what is there.
    if (!Array.isArray(def.phases) || def.phases.length === 0) return;
    if (def.phases[0]!.below !== 1) ctx.addIssue({ code: 'custom', path: ['phases', 0, 'below'], message: 'the first phase starts the fight: its below must be 1' });
    for (let i = 1; i < def.phases.length; i++)
      if (!(def.phases[i]!.below < def.phases[i - 1]!.below)) ctx.addIssue({ code: 'custom', path: ['phases', i, 'below'], message: 'each phase must begin lower than the one before' });
    def.phases.forEach((phase, i) =>
      (phase.moves ?? []).forEach((m, k) => {
        if (!isCoreBossMove(m.move)) return;
        const r = BOSS_MOVE_PARAMS[m.move].safeParse(m.params ?? {});
        if (!r.success)
          for (const issue of r.error.issues) ctx.addIssue({ code: 'custom', path: ['phases', i, 'moves', k, 'params', ...issue.path.map(String)], message: issue.message });
        else if (m.move === 'core:barrage') {
          // The marks strike in sequence; one that would be warned about for longer than any warning allows would be
          // cut short and land with the one before it.
          const p = r.data as z.infer<(typeof BOSS_MOVE_PARAMS)['core:barrage']>;
          if (m.windup + (p.count - 1) * p.stagger > COMBAT_LIMITS.maxWarn)
            ctx.addIssue({ code: 'custom', path: ['phases', i, 'moves', k, 'params', 'stagger'], message: `the last mark of the barrage would strike later than ${COMBAT_LIMITS.maxWarn} s after it starts: shorten the windup, the stagger or the count` });
        }
      }),
    );
  });
export type BossDef = z.infer<typeof BossDefSchema>;

/**
 * The phase a boss is in once its life is `share` of its maximum, from phase `from`: every later phase whose `below`
 * it has reached, in order, never back. A boss at no life (or a share that is not a number) passes none: a killing
 * blow ends the fight, it does not change its phase.
 */
export function phaseAfter(phases: readonly { below: number }[], from: number, share: number): number {
  if (!(share > 0)) return from;
  let p = from;
  while (p + 1 < phases.length && share <= phases[p + 1]!.below) p++;
  return p;
}

/** The boss (an id or a tag) a dungeon names for its floor `depth`: its `bosses` in order, round again; none off boss floors. */
export function bossOfFloor(dungeon: { bossEvery: number; bosses: readonly (Id | Tag)[] }, depth: number): Id | Tag | undefined {
  const every = dungeon.bossEvery;
  if (!(every > 0) || !Number.isInteger(every) || depth % every !== 0 || dungeon.bosses.length === 0) return undefined;
  const n = depth / every;
  return dungeon.bosses[(n - 1) % dungeon.bosses.length];
}

/** One of `ids` (a tag's bosses), drawn from `rng`; undefined for none. */
export function pickBoss(ids: readonly Id[], rng: Rng): Id | undefined {
  return ids.length === 0 ? undefined : ids[rng.int(ids.length)];
}
