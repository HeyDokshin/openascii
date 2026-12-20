import type { GridBuffer, Id, World } from '@openascii/sdk';
import { runEntity, type Core } from './context';
import type { BiomeDef } from './defs';
import { xpForLevel } from './xp';

const HUD_ROW = 0;
const XP_ROW = 1;
const HUD_FG = 0xe0e0e0;
const HP_FG = 0xd04848;
const XP_FG = 0x58b0e0;
const BAR_EMPTY_FG = 0x505050;
const BAR_WIDTH = 10;
const BAR_FULL = 0x2588; // █
const BAR_EMPTY = 0x2591; // ░
const SEPARATOR = 0x2500; // ─
const SEPARATOR_FG = 0x505050;
const CHARGE_FULL = '●';
const CHARGE_EMPTY = '○';

/** Writes `s` one UTF-16 unit per cell (the HUD uses BMP characters only); does not allocate. */
function writeText(g: GridBuffer, x: number, y: number, s: string, fg: number): void {
  for (let i = 0; i < s.length; i++) g.set(x + i, y, s.charCodeAt(i), fg);
}

/** A BAR_WIDTH-cell bar, `frac` (0..1) of it full. */
function writeBar(g: GridBuffer, x: number, y: number, frac: number, fg: number): void {
  const full = Math.round(Math.min(1, Math.max(0, frac)) * BAR_WIDTH);
  for (let i = 0; i < BAR_WIDTH; i++) g.set(x + i, y, i < full ? BAR_FULL : BAR_EMPTY, i < full ? fg : BAR_EMPTY_FG);
}

/**
 * `core:draw`: while a run exists (ended ones too), redraws the HUD — row 0 `HP <bar> hp  LV n  ✦ coins`
 * with the biome's `name pct%` right-aligned, row 1 the xp bar and dash charges — the field
 * separator and every `pos` + `glyph` entity, the hero last. Strings are rebuilt only when their values change.
 */
export function drawSystem(c: Core): (w: World) => void {
  let statusText = '';
  let lastHp = NaN;
  let lastLevel = -1;
  let lastCoins = -1;
  let biomeText = '';
  let lastBiome = '';
  let lastPct = -1;
  let dashText = '';
  let lastCharges = -1;
  let lastMax = -1;

  return (w) => {
    const runE = runEntity(c);
    if (runE === 0) return;
    const cfg = c.cfg();
    const g = w.grid;
    g.clear();
    const run = c.run.get(runE)!;
    const hero = run.hero;

    const h = c.hero.get(hero);
    const health = c.health.get(hero);
    if (h !== undefined && health !== undefined) {
      const hp = Math.max(0, Math.ceil(health.hp));
      const coins = Math.floor(run.coins);
      if (hp !== lastHp || run.level !== lastLevel || coins !== lastCoins) {
        lastHp = hp;
        lastLevel = run.level;
        lastCoins = coins;
        statusText = ` ${hp}  LV ${run.level}  ✦ ${coins}`;
      }
      writeText(g, 1, HUD_ROW, 'HP ', HUD_FG);
      writeBar(g, 4, HUD_ROW, health.hp / w.stats(hero).get('core:max_hp' as Id), HP_FG);
      writeText(g, 4 + BAR_WIDTH, HUD_ROW, statusText, HUD_FG);

      writeText(g, 1, XP_ROW, 'XP ', HUD_FG);
      writeBar(g, 4, XP_ROW, run.xp / xpForLevel(run.level, cfg), XP_FG);
      if (h.dashCharges !== lastCharges || cfg.dashCharges !== lastMax) {
        lastCharges = h.dashCharges;
        lastMax = cfg.dashCharges;
        dashText = `Dash ${CHARGE_FULL.repeat(h.dashCharges)}${CHARGE_EMPTY.repeat(Math.max(0, lastMax - h.dashCharges))}`;
      }
      writeText(g, g.cols - 1 - dashText.length, XP_ROW, dashText, HUD_FG);
    }

    const biome = w.registries.get<BiomeDef>('biomes', run.biome);
    if (biome !== undefined) {
      const pct = Math.floor(Math.min(1, run.distance / biome.length) * 100);
      if (pct !== lastPct || biome.name !== lastBiome) {
        lastPct = pct;
        lastBiome = biome.name;
        biomeText = `${biome.name} ${pct}%`;
      }
      writeText(g, g.cols - 1 - biomeText.length, HUD_ROW, biomeText, HUD_FG);
    }

    const sepRow = cfg.fieldTop - 1;
    if (sepRow > XP_ROW) for (let x = 0; x < g.cols; x++) g.set(x, sepRow, SEPARATOR, SEPARATOR_FG);

    const mid = Math.floor(cfg.laneHeight / 2);
    const ids = c.drawn.ids;
    for (let i = 0; i < ids.length; i++) {
      const e = ids[i]!;
      if (e === hero) continue;
      const pos = c.pos.get(e)!;
      const gl = c.glyph.get(e)!;
      g.set(Math.round(pos.x), cfg.fieldTop + pos.lane * cfg.laneHeight + mid, gl.ch, gl.fg);
    }
    const heroPos = c.pos.get(hero);
    const heroGlyph = c.glyph.get(hero);
    if (heroPos !== undefined && heroGlyph !== undefined)
      g.set(Math.round(heroPos.x), cfg.fieldTop + heroPos.lane * cfg.laneHeight + mid, heroGlyph.ch, heroGlyph.fg);
  };
}
