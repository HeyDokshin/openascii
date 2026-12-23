/**
 * Touch gestures: what one finger's press was, from how far it moved (CSS px) and how long it lasted (ms). A press
 * that barely moved (`tapPx`) is a tap, or a long press once it lasted `longMs` (never both); one that moved `swipePx`
 * or more is a swipe along its dominant axis (a tie counts as horizontal); anything between is a tap too, however long
 * it lasted: a finger on glass slides a little, and a press that does nothing reads as a button that is broken. DOM-free.
 */

export const GESTURE = Object.freeze({ tapPx: 12, swipePx: 30, longMs: 450 });

export type Gesture = 'tap' | 'long' | 'up' | 'down' | 'left' | 'right' | 'none';

export function classifyGesture(dx: number, dy: number, ms: number, cfg: { readonly tapPx: number; readonly swipePx: number; readonly longMs: number } = GESTURE): Gesture {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(ms)) return 'none';
  const moved = Math.hypot(dx, dy);
  if (moved <= cfg.tapPx) return ms >= cfg.longMs ? 'long' : 'tap';
  if (moved < cfg.swipePx) return 'tap';
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'down' : 'up';
}
