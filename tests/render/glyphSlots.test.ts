import { describe, expect, it } from 'vitest';
import { GlyphSlots } from '../../src/render/glyphSlots';

/** Printable ASCII has fixed slots 0..94; the rest of a 16×32 atlas is shared by every other glyph. */
const CAPACITY = 512;
const FIXED = 95;
const QUESTION = '?'.charCodeAt(0) - 32;
const CYRILLIC = 0x0410;

describe('GlyphSlots', () => {
  it('gives printable ASCII its fixed slot and other glyphs the next free slot, once each', () => {
    const s = new GlyphSlots(CAPACITY);
    expect(s.acquire('A'.charCodeAt(0))).toEqual({ slot: 'A'.charCodeAt(0) - 32, fresh: false });
    expect(s.acquire(0x2500)).toEqual({ slot: FIXED, fresh: true });
    expect(s.acquire(0x2500)).toEqual({ slot: FIXED, fresh: false });
    expect(s.acquire(0x80).slot).toBe(QUESTION);
  });

  it('never runs out over a session: a glyph no cell shows any more gives its slot to a new one', () => {
    // A long session shows far more distinct glyphs than the atlas holds, a screenful at a time (the Bestiary,
    // a Russian bag full of item names, then a mod's dialog): each screen releases what the last one showed.
    const s = new GlyphSlots(CAPACITY);
    const screenful = 200;
    for (let screen = 0; screen < 10; screen++) {
      const slots: number[] = [];
      for (let k = 0; k < screenful; k++) {
        const { slot } = s.acquire(CYRILLIC + screen * screenful + k);
        expect(slot, `screen ${screen} glyph ${k}`).not.toBe(QUESTION);
        slots.push(slot);
      }
      expect(new Set(slots).size).toBe(screenful);
      for (const slot of slots) s.release(slot);
    }
  });

  it('never takes the slot of a glyph still on screen; only when every shared slot is shown does a new glyph read "?"', () => {
    const s = new GlyphSlots(CAPACITY);
    const shown = new Set<number>();
    for (let k = 0; k < CAPACITY - FIXED; k++) shown.add(s.acquire(CYRILLIC + k).slot);
    expect(shown.size).toBe(CAPACITY - FIXED);
    expect(s.acquire(0x3000).slot).toBe(QUESTION);
    // One glyph leaves the screen (its last cell is redrawn with something else): its slot is reused.
    const freed = s.acquire(CYRILLIC + 7).slot;
    s.release(freed); // the acquire above
    s.release(freed); // the cell that showed it
    const next = s.acquire(0x3000);
    expect(next).toEqual({ slot: freed, fresh: true });
    expect(s.acquire(CYRILLIC + 8).slot).not.toBe(freed);
  });

  it('counts every cell showing a glyph: the slot stays while one cell still shows it', () => {
    const s = new GlyphSlots(FIXED + 1);
    const a = s.acquire(CYRILLIC).slot;
    s.acquire(CYRILLIC);
    s.release(a);
    expect(s.acquire(CYRILLIC + 1).slot).toBe(QUESTION);
    s.release(a);
    expect(s.acquire(CYRILLIC + 1)).toEqual({ slot: a, fresh: true });
  });

  it('ignores releases of fixed slots and of slots it never gave out', () => {
    const s = new GlyphSlots(FIXED + 1);
    s.release(0);
    s.release(QUESTION);
    s.release(FIXED);
    expect(s.acquire(CYRILLIC)).toEqual({ slot: FIXED, fresh: true });
  });
});
