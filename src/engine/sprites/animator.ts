/**
 * Per-sprite animation state machine. Advances in simulation ticks, so it is
 * deterministic and pauses with the game. Imports only `./model`.
 */
import type { SpriteAction, SpriteModel } from './model';

/** Higher wins. Names not listed count as 1. */
export const ACTION_PRIORITY: Readonly<Record<string, number>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, number>, { die: 4, hurt: 3, attack: 2, cast: 2, walk: 1, idle: 0 }),
);

const UNKNOWN_PRIORITY = 1;
const IDLE = 'idle';
const DIE = 'die';

export interface AnimState {
  action: string;
  frame: number;
  /**
   * Playback credit toward the next frame, in `fps × speed` units per tick; a frame
   * ends when it reaches `tickHz`. Carrying the remainder keeps timing exact (no drift).
   * Negative while the current frame's events have not fired yet.
   */
  ticksInFrame: number;
  /** Playback speed scale; 0 pauses. */
  speed: number;
  queued: string | null;
  /** Action played when a one-shot ends with nothing queued. */
  fallback: string;
  /** A non-looping action with nothing to go to has finished and holds its last frame. */
  done: boolean;
}

const ENTRY_PENDING = -1;

export function newAnimState(): AnimState {
  return { action: IDLE, frame: 0, ticksInFrame: ENTRY_PENDING, speed: 1, queued: null, fallback: IDLE, done: false };
}

function priorityOf(name: string): number {
  return ACTION_PRIORITY[name] ?? UNKNOWN_PRIORITY;
}

/** The named action, or `idle`, or undefined when the model has neither. */
function resolve(m: SpriteModel, name: string): SpriteAction | undefined {
  return m.actions.get(name) ?? m.actions.get(IDLE);
}

/**
 * Starts `action`. Returns false when refused: a lower priority than what is
 * playing (unless `force`), or the model has neither the action nor `idle`.
 * Asking for the action already playing keeps it running (so `walk` may be
 * requested every tick); `force` restarts it.
 */
export function play(s: AnimState, m: SpriteModel, action: string, opts?: { force?: boolean; fallback?: string }): boolean {
  const a = resolve(m, action);
  if (a === undefined) return false;
  if (opts?.force !== true) {
    if (a.name === s.action && !s.done) return true;
    if (priorityOf(a.name) < priorityOf(s.action)) return false;
  }
  s.action = a.name;
  s.frame = 0;
  s.ticksInFrame = ENTRY_PENDING;
  s.queued = null;
  s.fallback = opts?.fallback ?? IDLE;
  s.done = false;
  return true;
}

/** Plays `action` next: when the current one-shot ends, or the current loop finishes its cycle. */
export function queue(s: AnimState, action: string): void {
  s.queued = action;
}

function fire(a: SpriteAction, frame: number, onEvent: (name: string) => void): void {
  const events = a.frames[frame]?.events;
  if (events === undefined) return;
  for (let i = 0; i < events.length; i++) onEvent(events[i]!);
}

/** Advances one simulation tick. Allocation-free. */
export function stepAnim(s: AnimState, m: SpriteModel, tickHz: number, onEvent: (name: string) => void): void {
  if (s.done || !(tickHz > 0)) return;
  const first = resolve(m, s.action);
  if (first === undefined || first.frames.length === 0) return;
  let a: SpriteAction = first;
  if (s.frame >= a.frames.length) s.frame = a.frames.length - 1;
  if (s.ticksInFrame < 0) {
    s.ticksInFrame = 0;
    fire(a, s.frame, onEvent);
  }
  if (!(a.fps > 0) || !(s.speed > 0)) return;
  s.ticksInFrame += a.fps * s.speed;
  while (s.ticksInFrame >= tickHz) {
    s.ticksInFrame -= tickHz;
    if (s.frame + 1 < a.frames.length) {
      s.frame++;
      fire(a, s.frame, onEvent);
      continue;
    }
    // The action's last frame has ended.
    if (a.loop && s.queued === null) {
      s.frame = 0;
      fire(a, 0, onEvent);
      continue;
    }
    const next: string | undefined = s.queued !== null ? s.queued : a.name === DIE ? undefined : s.fallback;
    const n: SpriteAction | undefined = next === undefined ? undefined : resolve(m, next);
    if (n === undefined || (n.name === a.name && !a.loop && s.queued === null)) {
      s.done = true;
      s.ticksInFrame = 0;
      return;
    }
    s.action = n.name;
    s.frame = 0;
    s.queued = null;
    s.fallback = IDLE;
    a = n;
    if (a.frames.length === 0) return;
    fire(a, 0, onEvent);
    if (!(a.fps > 0)) {
      s.ticksInFrame = 0;
      return;
    }
  }
}
