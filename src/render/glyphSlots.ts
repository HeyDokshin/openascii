/**
 * Which glyph sits in which slot of the glyph atlas. Pure (no canvas, no three.js), so it is unit tested.
 *
 * Printable ASCII has fixed slots (0..94, slot 0 is space). Every other glyph takes a shared slot on first use and
 * keeps it while some grid cell shows it: the renderer `acquire`s a slot for each cell it draws and `release`s the
 * slot the cell showed before. Once every shared slot has been used, a new glyph takes the slot of the glyph no cell
 * has shown for the longest time, so a long session that sees far more distinct glyphs than the atlas holds (the
 * Bestiary, a bag of Russian item names, a mod's own symbols) keeps drawing them all. Only a single screen showing
 * more distinct glyphs than there are shared slots gets `?` for the rest.
 */

const FIRST_PRINTABLE = 32;
const LAST_PRINTABLE = 126;
/** Slots reserved for printable ASCII. */
export const FIXED_SLOTS = LAST_PRINTABLE - FIRST_PRINTABLE + 1;
export const QUESTION_SLOT = '?'.charCodeAt(0) - FIRST_PRINTABLE;

export function isRenderable(cp: number): boolean {
  if (!Number.isInteger(cp) || cp < FIRST_PRINTABLE || cp > 0x10ffff) return false;
  if (cp >= 0x7f && cp < 0xa0) return false; // C1 controls and DEL
  if (cp >= 0xd800 && cp <= 0xdfff) return false; // lone surrogates
  return true;
}

/** What `acquire` gives: the slot, and whether the glyph must be drawn into it now (it is new there). */
export interface SlotGrant {
  slot: number;
  fresh: boolean;
}

export class GlyphSlots {
  /** Code point → shared slot. */
  private readonly slotOf = new Map<number, number>();
  /** Per slot: its code point (-1 when free), how many cells show it, and when it was last let go by its last cell. */
  private readonly glyph: Int32Array;
  private readonly refs: Int32Array;
  private readonly idleSince: Float64Array;
  private next = FIXED_SLOTS;
  private clock = 0;
  /** Reused result (`acquire` runs for every cell the renderer redraws). */
  private readonly grant: SlotGrant = { slot: 0, fresh: false };

  constructor(readonly capacity: number) {
    this.glyph = new Int32Array(capacity).fill(-1);
    this.refs = new Int32Array(capacity);
    this.idleSince = new Float64Array(capacity);
  }

  /** The slot for `cp`, counted as shown by one more cell. The returned object is reused: read it at once. */
  acquire(cp: number): Readonly<SlotGrant> {
    const g = this.grant;
    g.fresh = false;
    if (cp >= FIRST_PRINTABLE && cp <= LAST_PRINTABLE) {
      g.slot = cp - FIRST_PRINTABLE;
      return g;
    }
    let slot = this.slotOf.get(cp);
    if (slot === undefined) {
      if (!isRenderable(cp)) {
        g.slot = QUESTION_SLOT;
        return g;
      }
      slot = this.take();
      if (slot < 0) {
        g.slot = QUESTION_SLOT;
        return g;
      }
      const old = this.glyph[slot]!;
      if (old >= 0) this.slotOf.delete(old);
      this.glyph[slot] = cp;
      this.slotOf.set(cp, slot);
      g.fresh = true;
    }
    this.refs[slot]!++;
    g.slot = slot;
    return g;
  }

  /** One cell that showed `slot` shows something else now. Fixed slots and slots never given out are ignored. */
  release(slot: number): void {
    if (slot < FIXED_SLOTS || slot >= this.capacity || this.refs[slot]! <= 0) return;
    if (--this.refs[slot]! === 0) this.idleSince[slot] = ++this.clock;
  }

  /** A free shared slot: an unused one, else the one idle longest; -1 when every shared slot is shown. */
  private take(): number {
    if (this.next < this.capacity) return this.next++;
    let best = -1;
    for (let s = FIXED_SLOTS; s < this.capacity; s++) {
      if (this.refs[s] === 0 && (best < 0 || this.idleSince[s]! < this.idleSince[best]!)) best = s;
    }
    return best;
  }
}
