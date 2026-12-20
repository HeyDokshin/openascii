import type { Id } from '@openascii/sdk';

/** World position: x in cells (fractional while scrolling), lane index (0 = top). */
export interface Pos {
  x: number;
  lane: number;
}

export interface Hero {
  /** Ticks of the current dash left; 0 = not dashing. */
  dashLeft: number;
  dashCharges: number;
  /** Ticks until the next charge returns; 0 while charges are full. */
  dashCd: number;
  invulnerable: boolean;
  /** Ticks until a held up/down switches lane again. */
  laneCd: number;
}

export interface Glyph {
  /** Unicode code point. */
  ch: number;
  /** 0xRRGGBB. */
  fg: number;
}

export interface Health {
  hp: number;
}

/** Marker: moved left by the biome's scroll speed and destroyed once off screen. */
export type Scrolls = Record<string, never>;

/** The current run; held by a single entity so it lives in the simulation. */
export interface Run {
  biome: Id;
  classId: Id;
  seed: number;
  slot: number;
  /** Cells scrolled since the run started. */
  distance: number;
  hero: number;
}

export const makePos = (): Pos => ({ x: 0, lane: 0 });
export const resetPos = (p: Pos): void => {
  p.x = 0;
  p.lane = 0;
};

export const makeHero = (): Hero => ({ dashLeft: 0, dashCharges: 0, dashCd: 0, invulnerable: false, laneCd: 0 });
export const resetHero = (h: Hero): void => {
  h.dashLeft = 0;
  h.dashCharges = 0;
  h.dashCd = 0;
  h.invulnerable = false;
  h.laneCd = 0;
};

export const makeGlyph = (): Glyph => ({ ch: 32, fg: 0xffffff });
export const resetGlyph = (g: Glyph): void => {
  g.ch = 32;
  g.fg = 0xffffff;
};

export const makeHealth = (): Health => ({ hp: 0 });
export const resetHealth = (h: Health): void => {
  h.hp = 0;
};

export const makeScrolls = (): Scrolls => ({});
export const resetScrolls = (): void => {};

export const makeRun = (): Run => ({ biome: 'core:none' as Id, classId: 'core:none' as Id, seed: 0, slot: 0, distance: 0, hero: 0 });
export const resetRun = (r: Run): void => {
  r.biome = 'core:none' as Id;
  r.classId = 'core:none' as Id;
  r.seed = 0;
  r.slot = 0;
  r.distance = 0;
  r.hero = 0;
};
