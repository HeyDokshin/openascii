import type { GridBuffer, World } from '@openascii/sdk';
import { runEntity, type Core } from './context';

const HUD_ROW = 0;
const HUD_FG = 0xe0e0e0;
const SEPARATOR = 0x2500; // ─
const SEPARATOR_FG = 0x505050;
const CHARGE_FULL = '●';
const CHARGE_EMPTY = '○';

/** Writes `s` one UTF-16 unit per cell (the HUD uses BMP characters only); does not allocate. */
function writeText(g: GridBuffer, x: number, y: number, s: string, fg: number): void {
  for (let i = 0; i < s.length; i++) g.set(x + i, y, s.charCodeAt(i), fg);
}

/** `core:draw`: while a run is active, redraws the HUD, the field separator and every `pos` + `glyph` entity. */
export function drawSystem(c: Core): (w: World) => void {
  let hudText = '';
  let lastHp = NaN;
  let lastCharges = -1;
  let lastMax = -1;

  return (w) => {
    const runE = runEntity(c);
    if (runE === 0) return;
    const cfg = c.cfg();
    const g = w.grid;
    g.clear();

    const hero = c.run.get(runE)!.hero;
    const h = c.hero.get(hero);
    const health = c.health.get(hero);
    if (h !== undefined && health !== undefined) {
      const hp = Math.ceil(health.hp);
      if (hp !== lastHp || h.dashCharges !== lastCharges || cfg.dashCharges !== lastMax) {
        lastHp = hp;
        lastCharges = h.dashCharges;
        lastMax = cfg.dashCharges;
        hudText = `HP ${hp}  Dash ${CHARGE_FULL.repeat(h.dashCharges)}${CHARGE_EMPTY.repeat(Math.max(0, lastMax - h.dashCharges))}`;
      }
      writeText(g, 1, HUD_ROW, hudText, HUD_FG);
    }

    const sepRow = cfg.fieldTop - 1;
    if (sepRow > HUD_ROW) for (let x = 0; x < g.cols; x++) g.set(x, sepRow, SEPARATOR, SEPARATOR_FG);

    const mid = Math.floor(cfg.laneHeight / 2);
    const ids = c.drawn.ids;
    for (let i = 0; i < ids.length; i++) {
      const e = ids[i]!;
      const pos = c.pos.get(e)!;
      const gl = c.glyph.get(e)!;
      g.set(Math.round(pos.x), cfg.fieldTop + pos.lane * cfg.laneHeight + mid, gl.ch, gl.fg);
    }
  };
}
