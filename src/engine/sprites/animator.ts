/**
 * Per-sprite animation state machine. Advances in simulation ticks, so it is
 * deterministic and pauses with the game. Imports only `./model`.
 */
import { LOOPING_ACTIONS, type SpriteAction, type SpriteModel } from './model';

/** Default priorities, higher wins; a model's own `priority` lines override them. Names not listed count as 1. */
export const ACTION_PRIORITY: Readonly<Record<string, number>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, number>, { die: 4, hurt: 3, attack: 2, cast: 2, walk: 1, idle: 0 }),
);

const UNKNOWN_PRIORITY = 1;
const IDLE = 'idle';
const DIE = 'die';
/** Frames one tick may advance; a huge `fps × speed` loses the surplus instead of costing a loop pass per frame. */
export const MAX_FRAMES_PER_TICK = 16;

export interface AnimState {
  /**
   * The action playing. After `play` of a one-shot the model lacks it is that requested name (with
   * `done` set); a missing looping action (`idle`, `walk`) is shown as `idle`.
   */
  action: string;
  frame: number;
  /**
   * Playback credit toward the next frame, in `fps × speed` units per tick; a frame
   * ends when it reaches `tickHz`. Carrying the remainder keeps timing exact (no drift).
   * Negative while the current frame's events have not fired yet.
   */
  ticksInFrame: number;
  /** Playback speed scale; 0, NaN and infinities pause. */
  speed: number;
  queued: string | null;
  /** Action played when a one-shot ends with nothing queued. */
  fallback: string;
  /**
   * A non-looping action with nothing to go to has finished and holds its last frame. `die` is
   * final: it never hands over to a queued action or fallback and only `play(..., { force })` leaves it.
   */
  done: boolean;
}

const ENTRY_PENDING = -1;

export function newAnimState(): AnimState {
  return { action: IDLE, frame: 0, ticksInFrame: ENTRY_PENDING, speed: 1, queued: null, fallback: IDLE, done: false };
}

/** The model's own priority for `name`, else the default table, else 1. */
function priorityOf(m: SpriteModel, name: string): number {
  return m.priority.get(name) ?? ACTION_PRIORITY[name] ?? UNKNOWN_PRIORITY;
}

/** The named action, or `idle`, or undefined when the model has neither. */
function resolve(m: SpriteModel, name: string): SpriteAction | undefined {
  return m.actions.get(name) ?? m.actions.get(IDLE);
}

/** Switches to `n` at frame 0, keeping the playback credit. */
function enter(s: AnimState, n: SpriteAction): void {
  s.action = n.name;
  s.frame = 0;
  s.queued = null;
  s.fallback = IDLE;
  s.done = false;
}

/**
 * Starts `action`. Returns false when refused: a lower priority than what is playing (unless
 * `force`), the state is in `die` (unless `force`; `die` requested again is refused, not restarted),
 * or the model has neither the action nor `idle`. Priority is judged by the requested name, so a
 * model without `die` still accepts it: the state records `die` as finished at once (`done`), the
 * frames shown being `idle`'s, and callers waiting for `die`/`hurt` to end proceed. A missing
 * `idle` or `walk` simply plays `idle`. Asking for the action already playing keeps it running (so
 * `walk` may be requested every tick) but still applies a given `fallback`; `force` restarts it.
 */
export function play(s: AnimState, m: SpriteModel, action: string, opts?: { force?: boolean; fallback?: string }): boolean {
  const resolved = resolve(m, action);
  if (resolved === undefined) return false;
  const a = m.actions.get(action);
  const shown = a !== undefined ? action : LOOPING_ACTIONS.has(action) ? IDLE : action;
  if (opts?.force !== true) {
    if (s.action === DIE) return false;
    if (shown === s.action && !s.done) {
      if (opts?.fallback !== undefined) s.fallback = opts.fallback;
      return true;
    }
    if (priorityOf(m, action) < priorityOf(m, s.action)) return false;
  }
  if (a !== undefined || LOOPING_ACTIONS.has(action)) {
    enter(s, a ?? resolved);
    s.ticksInFrame = ENTRY_PENDING;
  } else {
    s.action = action;
    s.frame = 0;
    s.ticksInFrame = 0;
    s.queued = null;
    s.fallback = IDLE;
    s.done = true;
  }
  if (opts?.fallback !== undefined) s.fallback = opts.fallback;
  return true;
}

/** Plays `action` next: when the current one-shot ends, or the current loop finishes its cycle. No effect while in `die`. */
export function queue(s: AnimState, action: string): void {
  if (s.action === DIE) return;
  s.queued = action;
}

function fire(a: SpriteAction, frame: number, onEvent: (name: string) => void): void {
  const events = a.frames[frame]?.events;
  if (events === undefined) return;
  for (let i = 0; i < events.length; i++) onEvent(events[i]!);
}

/**
 * Advances one simulation tick. Allocation-free. When the model passed in lacks the current action
 * (a swapped model, or a one-shot `play` recorded by name) the state moves on to its queued action or
 * fallback, `idle` by default; a missing `die` counts as finished.
 */
export function stepAnim(s: AnimState, m: SpriteModel, tickHz: number, onEvent: (name: string) => void): void {
  if (!(tickHz > 0)) return;
  let a: SpriteAction | undefined = m.actions.get(s.action);
  if (a === undefined) {
    if (s.action === DIE) {
      s.done = true;
      return;
    }
    a = resolve(m, s.queued !== null ? s.queued : s.fallback);
    if (a === undefined) {
      s.done = true;
      return;
    }
    enter(s, a);
    s.ticksInFrame = ENTRY_PENDING;
  } else if (s.done) return;
  if (a.frames.length === 0) return;
  if (s.frame >= a.frames.length) s.frame = a.frames.length - 1;
  if (s.ticksInFrame < 0) {
    s.ticksInFrame = 0;
    fire(a, s.frame, onEvent);
  }
  if (!(a.fps > 0) || !(s.speed > 0) || !Number.isFinite(s.speed)) return;
  s.ticksInFrame += a.fps * s.speed;
  for (let passes = 0; s.ticksInFrame >= tickHz; passes++) {
    if (passes === MAX_FRAMES_PER_TICK) {
      s.ticksInFrame = 0;
      return;
    }
    s.ticksInFrame -= tickHz;
    if (s.frame + 1 < a.frames.length) {
      s.frame++;
      fire(a, s.frame, onEvent);
      continue;
    }
    // The action's last frame has ended.
    if (a.name === DIE) {
      s.done = true;
      s.ticksInFrame = 0;
      return;
    }
    if (a.loop && s.queued === null) {
      s.frame = 0;
      fire(a, 0, onEvent);
      continue;
    }
    const n: SpriteAction | undefined = resolve(m, s.queued !== null ? s.queued : s.fallback);
    if (n === undefined || (n.name === a.name && !a.loop && s.queued === null)) {
      s.done = true;
      s.ticksInFrame = 0;
      return;
    }
    enter(s, n);
    a = n;
    if (a.frames.length === 0) return;
    fire(a, 0, onEvent);
    if (!(a.fps > 0)) {
      s.ticksInFrame = 0;
      return;
    }
  }
}
