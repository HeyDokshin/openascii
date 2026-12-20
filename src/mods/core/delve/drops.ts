/**
 * What lies on the floor of the room the hero is in: gold, materials and items dropped by the slain (and anything
 * else `dropLoot` places), in a fixed pool allocated once per simulation. Each is drawn as one glyph on the floor
 * line (gold, a material's icon, an item's icon in its rarity's colour), over the backdrop and behind every sprite.
 * Drawing allocates nothing. Nothing here is saved: what is not picked up when the room is left is gone.
 */

import type { Backdrop, ClipRect, GridBuffer, Id } from '@openascii/sdk';
import type { ItemInstance } from '../game/hero';
import { SCENE_ROWS } from './backdrop';

/** Drops lying at once; past it a drop is picked up at once if it can be (else it is lost with a notice). */
export const FLOOR_DROPS = 64;

export interface FloorDrop {
  active: boolean;
  /** Order of dropping: what dropped first is picked up first. */
  seq: number;
  /** World column. */
  x: number;
  kind: 'gold' | 'material' | 'item';
  /** The material or the item's base; '' for gold. */
  id: Id | '';
  amount: number;
  item: ItemInstance | null;
  glyph: number;
  fg: number;
  /** The player was told it does not fit in the bag. */
  told: boolean;
  /** Scratch of `collectLoot`. */
  pass: number;
}

export class FloorLoot implements Backdrop {
  readonly drops: FloorDrop[] = [];
  private seq = 0;

  constructor() {
    for (let i = 0; i < FLOOR_DROPS; i++)
      this.drops.push({ active: false, seq: 0, x: 0, kind: 'gold', id: '', amount: 0, item: null, glyph: 0, fg: 0, told: false, pass: 0 });
  }

  /** A free drop, marked active and next in order, or null when the floor is full. */
  take(): FloorDrop | null {
    for (const d of this.drops) {
      if (d.active) continue;
      d.active = true;
      d.seq = this.seq++;
      d.told = false;
      return d;
    }
    return null;
  }

  release(d: FloorDrop): void {
    d.active = false;
    d.item = null;
  }

  clear(): void {
    for (const d of this.drops) this.release(d);
  }

  draw(g: GridBuffer, camX: number, clip: ClipRect): void {
    const y = SCENE_ROWS.floor;
    if (y < clip.y0 || y >= clip.y1) return;
    for (let i = 0; i < this.drops.length; i++) {
      const d = this.drops[i]!;
      if (!d.active) continue;
      const sx = Math.round(d.x) - camX;
      if (sx >= clip.x0 && sx < clip.x1) g.set(sx, y, d.glyph, d.fg);
    }
  }
}
