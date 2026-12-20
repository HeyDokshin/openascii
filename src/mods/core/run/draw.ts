import type { GridBuffer, Id, World } from '@openascii/sdk';
import { contentText, localized, t } from '../strings';
import { paletteColor, runEntity, type Core } from './context';
import type { BiomeDef, BossDef } from './defs';
import { xpForLevel } from './xp';

const HUD_ROW = 0;
const XP_ROW = 1;
const BOSS_ROW = 2;
const BOSS_BAR_WIDTH = 30;
const BOSS_NAME_FG = 0xf0d080;
const BOSS_HP_FG = 0xc04040;
const DEFAULT_BOSS_FG = 0xe06050;
const SPACE = 32;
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
const NO_PALETTE: Readonly<Record<string, number>> = Object.freeze({});

/** Writes `s` one UTF-16 unit per cell (the HUD uses BMP characters only); does not allocate. */
function writeText(g: GridBuffer, x: number, y: number, s: string, fg: number): void {
  for (let i = 0; i < s.length; i++) g.set(x + i, y, s.charCodeAt(i), fg);
}

/** A `width`-cell bar, `frac` (0..1) of it full. */
function writeBar(g: GridBuffer, x: number, y: number, frac: number, fg: number, width = BAR_WIDTH): void {
  const full = Math.round(Math.min(1, Math.max(0, frac)) * width);
  for (let i = 0; i < width; i++) g.set(x + i, y, i < full ? BAR_FULL : BAR_EMPTY, i < full ? fg : BAR_EMPTY_FG);
}

/** A boss def's art and name as code points, split once per def. */
interface BossArt {
  rows: number[][];
  name: number[];
}

/**
 * `core:draw`: while a run exists (ended ones too), redraws the HUD — row 0 `HP <bar> hp  LV n  ✦ coins` (labels in the player's language)
 * with the biome's `name pct%` (of its own distance) right-aligned, row 1 the xp bar and dash charges — the field
 * separator (row 2, where a living boss's name and hp bar go instead), every `pos` + `glyph` entity,
 * each boss's art from its lane's row down (spaces transparent), the hero last. Strings are rebuilt only when their values change.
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
  const arts = new Map<Id, BossArt>();
  const artOf = (id: Id, def: BossDef): BossArt => {
    let art = arts.get(id);
    if (art === undefined) {
      const name = contentText(c, 'bosses', id, 'name', def.name);
      art = { rows: def.glyphs.map((r) => [...r].map((ch) => ch.codePointAt(0)!)), name: [...name].map((ch) => ch.codePointAt(0)!) };
      arts.set(id, art);
    }
    return art;
  };

  let shownLabels: object | undefined;
  /** HUD labels; a new language also drops the split boss names. */
  const labels = localized(c, () => {
    arts.clear();
    return { hp: `${t(c, 'hud.hp')} `, xp: `${t(c, 'hud.xp')} `, level: t(c, 'hud.level'), dash: t(c, 'hud.dash') };
  });

  return (w) => {
    const runE = runEntity(c);
    if (runE === 0) return;
    const cfg = c.cfg();
    const g = w.grid;
    g.clear();
    const run = c.run.get(runE)!;
    const hero = run.hero;
    const label = labels();
    const relabel = label !== shownLabels;
    shownLabels = label;

    const h = c.hero.get(hero);
    const health = c.health.get(hero);
    if (h !== undefined && health !== undefined) {
      const hp = Math.max(0, Math.ceil(health.hp));
      const coins = Math.floor(run.coins);
      if (relabel || hp !== lastHp || run.level !== lastLevel || coins !== lastCoins) {
        lastHp = hp;
        lastLevel = run.level;
        lastCoins = coins;
        statusText = ` ${hp}  ${label.level} ${run.level}  ✦ ${coins}`;
      }
      const hpBar = 1 + label.hp.length;
      writeText(g, 1, HUD_ROW, label.hp, HUD_FG);
      writeBar(g, hpBar, HUD_ROW, health.hp / w.stats(hero).get('core:max_hp' as Id), HP_FG);
      writeText(g, hpBar + BAR_WIDTH, HUD_ROW, statusText, HUD_FG);

      const xpBar = 1 + label.xp.length;
      writeText(g, 1, XP_ROW, label.xp, HUD_FG);
      writeBar(g, xpBar, XP_ROW, run.xp / xpForLevel(run.level, cfg), XP_FG);
      if (relabel || h.dashCharges !== lastCharges || cfg.dashCharges !== lastMax) {
        lastCharges = h.dashCharges;
        lastMax = cfg.dashCharges;
        dashText = `${label.dash} ${CHARGE_FULL.repeat(h.dashCharges)}${CHARGE_EMPTY.repeat(Math.max(0, lastMax - h.dashCharges))}`;
      }
      writeText(g, g.cols - 1 - dashText.length, XP_ROW, dashText, HUD_FG);
    }

    const biome = w.registries.get<BiomeDef>('biomes', run.biome);
    if (biome !== undefined) {
      const pct = Math.floor(Math.min(1, run.biomeDistance / biome.length) * 100);
      if (relabel || pct !== lastPct || run.biome !== lastBiome) {
        lastPct = pct;
        lastBiome = run.biome;
        biomeText = `${contentText(c, 'biomes', run.biome, 'name', biome.name)} ${pct}%`;
      }
      writeText(g, g.cols - 1 - biomeText.length, HUD_ROW, biomeText, HUD_FG);
    }

    const sepRow = cfg.fieldTop - 1;
    if (sepRow > XP_ROW) for (let x = 0; x < g.cols; x++) g.set(x, sepRow, SEPARATOR, SEPARATOR_FG);

    const mid = Math.floor(cfg.laneHeight / 2);
    const bosses = c.bosses.ids;
    for (let i = 0; i < bosses.length; i++) {
      const e = bosses[i]!;
      const b = c.boss.get(e)!;
      const def = w.registries.get<BossDef>('bosses', b.def);
      if (def === undefined) continue;
      const art = artOf(b.def, def);
      const pos = c.pos.get(e)!;
      const fg = def.fg ?? paletteColor(biome?.palette ?? NO_PALETTE, 'boss', DEFAULT_BOSS_FG);
      const x0 = Math.round(pos.x);
      const y0 = cfg.fieldTop + pos.lane * cfg.laneHeight + mid;
      for (let r = 0; r < art.rows.length; r++) {
        const row = art.rows[r]!;
        for (let col = 0; col < row.length; col++) if (row[col] !== SPACE) g.set(x0 + col, y0 + r, row[col]!, fg);
      }
      if (e !== run.boss) continue;
      for (let x = 0; x < g.cols; x++) g.set(x, BOSS_ROW, SPACE);
      for (let k = 0; k < art.name.length; k++) g.set(1 + k, BOSS_ROW, art.name[k]!, BOSS_NAME_FG);
      writeBar(g, 2 + art.name.length, BOSS_ROW, c.health.get(e)!.hp / b.maxHp, BOSS_HP_FG, BOSS_BAR_WIDTH);
    }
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
