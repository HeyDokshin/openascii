/**
 * `core:level_up`: an overlay over the paused run listing the rolled offers (name, rarity, description).
 * Up/down choose, confirm takes the highlighted upgrade; `back` does nothing — a pick is mandatory.
 * Pauses the run on enter (`core:pause`) and resumes it on exit (`core:resume`).
 */

import { box, z, type GridBuffer, type Id, type Screen } from '@openascii/sdk';
import { runEntity, type Core } from '../run/context';
import type { Rarity, UpgradeDef } from '../run/defs';
import { takeUpgrade } from '../run/upgrades';

const BOX_W = 52;
const RIGHT_MARGIN = 4;
const TITLE = 'Level up!';
const HINT = '↑/↓ choose   Enter take';
const FRAME_FG = 0xe0c060;
const NAME_FG = 0xf0f0f0;
const DESC_FG = 0x9a9a9a;
const HINT_FG = 0x707070;
const SPACE = 32;
const MARKER = '>'.codePointAt(0)!;
const RARITY_FG: Readonly<Record<Rarity, number>> = { common: 0xc0c0c0, rare: 0x58b0e0, epic: 0xc080f0 };

const ParamsSchema = z.object({ offers: z.array(z.string()).min(1) });

const codes = (s: string, max: number): number[] => [...s].slice(0, max).map((ch) => ch.codePointAt(0)!);

/** Writes pre-split code points; does not allocate. */
function put(g: GridBuffer, x: number, y: number, cps: readonly number[], fg: number): void {
  for (let i = 0; i < cps.length; i++) g.set(x + i, y, cps[i]!, fg);
}

export function levelUpScreen(c: Core): Omit<Screen, 'id'> {
  const inner = BOX_W - 4;
  const title = codes(` ${TITLE} `, inner);
  const hint = codes(HINT, inner);
  let offers: Id[] = [];
  let names: number[][] = [];
  let rarities: number[][] = [];
  let rarityFg: number[] = [];
  let descs: number[][] = [];
  let selected = 0;

  return {
    opaque: false,
    enter(_ctx, params) {
      offers = ParamsSchema.parse(params).offers as Id[];
      const defs = offers.map((id) => c.api.registries.get<UpgradeDef>('upgrades', id));
      rarities = defs.map((d) => codes(d?.rarity ?? '', inner));
      rarityFg = defs.map((d) => RARITY_FG[d?.rarity ?? 'common']);
      names = defs.map((d, i) => codes(d?.name ?? offers[i]!, inner - 3 - rarities[i]!.length));
      descs = defs.map((d) => codes(d?.desc ?? '', inner - 4));
      selected = 0;
      c.api.events.emit('core:pause');
    },
    update(ctx) {
      const n = offers.length;
      if (ctx.input.pressed('up')) selected = (selected + n - 1) % n;
      if (ctx.input.pressed('down')) selected = (selected + 1) % n;
      if (!ctx.input.pressed('confirm')) return;
      const runE = runEntity(c);
      if (runE !== 0) {
        const run = c.run.get(runE)!;
        takeUpgrade(c.api.world, run.hero, offers[selected]!);
        run.pendingLevelUps = Math.max(0, run.pendingLevelUps - 1);
      }
      ctx.stack.pop();
    },
    draw(_ctx, g) {
      const h = 4 + offers.length * 3;
      const x = g.cols - BOX_W - RIGHT_MARGIN;
      const y = Math.max(0, Math.floor((g.rows - h) / 2));
      for (let cy = y + 1; cy < y + h - 1; cy++) for (let cx = x + 1; cx < x + BOX_W - 1; cx++) g.set(cx, cy, SPACE);
      box(g, x, y, BOX_W, h, undefined, FRAME_FG);
      put(g, x + 2, y, title, FRAME_FG);
      for (let i = 0; i < offers.length; i++) {
        const row = y + 2 + i * 3;
        if (i === selected) g.set(x + 2, row, MARKER, FRAME_FG);
        put(g, x + 4, row, names[i]!, NAME_FG);
        put(g, x + BOX_W - 2 - rarities[i]!.length, row, rarities[i]!, rarityFg[i]!);
        put(g, x + 6, row + 1, descs[i]!, DESC_FG);
      }
      put(g, x + 2, y + h - 2, hint, HINT_FG);
    },
    exit() {
      c.api.events.emit('core:resume');
    },
  };
}
