/**
 * Room features (`room_features`): what stands in a room besides its monsters — a shrine, a chest, a rest spot, the
 * stairs. Pure: the schemas and their bounds; what a feature does in a delve is `delve/features.ts`.
 *
 * A feature is a prop (`sprite`, `palette`) at `at` of the room's width. When the hero reaches it, one of:
 * - `offer`: the player picks one of these other features (or none of them, when the list has none that is loaded),
 *   and the chosen one's `use` runs here;
 * - `use` with `ask`: the player is asked whether to use it (`verb`) or pass by;
 * - `use`: it is used at once;
 * - neither: it is scenery and the hero walks past (the stairs of a stairs room are drawn with it).
 * A use runs a `feature_handlers` entry with `params` (core's are checked against their bounds when the data loads),
 * plays the prop's `actions.use` (it then holds `actions.after`), bursts `emitter`, and the hero stands there for
 * `seconds` (a rest heals over that time).
 */

import { EffectSpecSchema, IdSchema, RefSchema, z } from '@openascii/sdk';
import { ELITE_LIMITS, StatModSpecSchema } from './elites';

export const FEATURE_LIMITS = Object.freeze({
  /** Options one feature offers. */
  maxOptions: 3,
  /** Seconds the hero stands at a feature while it acts. */
  maxUseSeconds: 10,
  /** The longest a timed blessing or curse lasts (without `seconds` it lasts the rest of the delve). */
  maxBlessingSeconds: 600,
  /** Potion charges one blessing gives back. */
  maxPotions: 5,
  /** Effects one blessing puts on the hero. */
  maxEffects: 8,
  /** Draws of a chest's loot table. */
  maxLootRolls: 4,
  /** Enemies one feature lets loose (a cursed chest's guardians), whatever the room's data asks. */
  maxGuardians: 8,
});
const F = FEATURE_LIMITS;

/** `[min, max]` of whole numbers within `lo..hi`, `min <= max`. */
const span = (lo: number, hi: number) =>
  z.tuple([z.number().int().min(lo).max(hi), z.number().int().min(lo).max(hi)]).refine(([a, b]) => a <= b, 'must be [min, max] with min <= max');

/**
 * A blessing (or, with lowering changes, a curse) on the hero: stat changes for `seconds` (the rest of the delve
 * without it), potion charges given back (never above what the hero carries into a delve), effects applied to it.
 */
export const BlessParamsSchema = z.object({
  mods: z.array(StatModSpecSchema).max(ELITE_LIMITS.maxStatMods).default([]),
  seconds: z.number().min(1 / 60).max(F.maxBlessingSeconds).optional(),
  potions: z.number().int().min(0).max(F.maxPotions).default(0),
  effects: z.array(EffectSpecSchema).max(F.maxEffects).optional(),
});
export type BlessParams = z.infer<typeof BlessParamsSchema>;

/** The params of core's feature handlers (checked when feature data loads, read again by the handlers). */
export const FEATURE_HANDLER_PARAMS = {
  /** A blessing on the hero (see `BlessParamsSchema`). */
  'core:bless': BlessParamsSchema,
  /** Rolls loot table `loot` `rolls` times; what it gives spills out of the chest. */
  'core:chest': z.object({ loot: RefSchema, rolls: z.number().int().min(1).max(F.maxLootRolls).default(1) }),
  /**
   * Like `core:chest`, and lets loose the room's `guardians` as elites with `modifiers` modifiers each, and puts
   * `curse` on the hero.
   */
  'core:cursed_chest': z.object({
    loot: RefSchema,
    rolls: z.number().int().min(1).max(F.maxLootRolls).default(1),
    modifiers: span(1, ELITE_LIMITS.maxModifiers).default([1, 2]),
    curse: BlessParamsSchema.optional(),
  }),
  /** Gives back `life` and `mana` (shares of the most) over the feature's `seconds`. */
  'core:rest': z.object({ life: z.number().min(0).max(1).default(0), mana: z.number().min(0).max(1).default(0) }),
} as const;
export type FeatureHandlerId = keyof typeof FEATURE_HANDLER_PARAMS;

export const isCoreFeatureHandler = (id: string): id is FeatureHandlerId => Object.hasOwn(FEATURE_HANDLER_PARAMS, id);

export const RoomFeatureDefSchema = z
  .object({
    /** Shown over the prop and as the title of its choice. */
    name: z.string().min(1),
    /** One line shown with its choice. */
    desc: z.string().default(''),
    /** The best of the options it is one of, or of using it or passing by: the choice a countdown takes (`game/doors.ts`). */
    auto: z.boolean().optional(),
    /** The option that uses it, when the player is asked (`ask`); the language's own "Use" when absent. */
    verb: z.string().min(1).optional(),
    sprite: IdSchema,
    /** A palette name of the model or a `palettes` entry; the model's first when absent. */
    palette: z.string().min(1).optional(),
    /** Where it stands, as a fraction of the room's width (kept clear of the room's entrance and its doors). */
    at: z.number().min(0).max(1).default(0.6),
    /** The prop's action played when it is used, and the one it holds afterwards. */
    actions: z.object({ use: z.string().min(1).default('use'), after: z.string().min(1).default('idle') }).default({ use: 'use', after: 'idle' }),
    /** Particles that burst from it when it is used (an `emitters` entry). */
    emitter: IdSchema.optional(),
    /** Seconds the hero stands at it while it acts. */
    seconds: z.number().min(0).max(F.maxUseSeconds).default(1),
    /** What using it does: a `feature_handlers` entry and its params. */
    use: z.object({ handler: IdSchema, params: z.unknown().optional() }).optional(),
    /** Other features the player chooses between; the chosen one's `use` runs here. */
    offer: z.array(IdSchema).min(1).max(F.maxOptions).optional(),
    /** The player is asked first: use it (`verb`) or pass by. */
    ask: z.boolean().default(false),
  })
  .refine((f) => f.offer === undefined || f.use === undefined, 'a feature offers other features or has a use of its own, not both')
  .superRefine((f, ctx) => {
    const handler = f.use?.handler;
    if (handler === undefined || !isCoreFeatureHandler(handler)) return;
    const r = FEATURE_HANDLER_PARAMS[handler].safeParse(f.use!.params ?? {});
    if (!r.success) for (const issue of r.error.issues) ctx.addIssue({ code: 'custom', path: ['use', 'params', ...issue.path.map(String)], message: issue.message });
  });
export type RoomFeatureDef = z.infer<typeof RoomFeatureDefSchema>;
