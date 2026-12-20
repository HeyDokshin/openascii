/**
 * `core:summary`: the opaque screen after a run ends — "RUN COMPLETE" or "YOU FELL", the biome reached,
 * distance, kills, coins, level and the meta-currency reward. Confirm emits `core:run_closed` and leaves
 * to the screen beneath the run screen; with none (the dev `?run` path) a new run starts instead.
 * Flags `run.summaryOpen` while shown.
 */

import { box, z, type Id, type Screen } from '@openascii/sdk';
import { currentRun, type Core } from '../run/context';
import type { BiomeDef } from '../run/defs';
import { RunResultSchema } from '../run/summary';
import { contentText, localized, t } from '../strings';
import { blank, codes, put } from './text';

export const SUMMARY_SCREEN = 'core:summary' as Id;
const RUN_SCREEN = 'core:run' as Id;
const BOX_W = 40;
const BOX_H = 15;
const LABEL_W = 10;
const WON_FG = 0x6fdc7a;
const LOST_FG = 0xd04848;
const FRAME_FG = 0xa0a0a0;
const LABEL_FG = 0x9a9a9a;
const VALUE_FG = 0xf0f0f0;
const REWARD_FG = 0xf2c94c;
const HINT_FG = 0x707070;

const ParamsSchema = z.object({
  result: RunResultSchema,
  reward: z.number(),
  /** Whether the reward went into a character slot. */
  applied: z.boolean(),
});

export function summaryScreen(c: Core): Omit<Screen, 'id'> {
  const inner = BOX_W - 4;
  const strings = localized(c, () => ({ hint: codes(t(c, 'summary.hint'), inner), unsaved: codes(t(c, 'summary.unsaved'), inner) }));
  let title: number[] = [];
  let titleFg = WON_FG;
  let labels: number[][] = [];
  let values: number[][] = [];
  let applied = true;
  let won = false;

  return {
    opaque: true,
    enter(_ctx, params) {
      const { result, reward, applied: a } = ParamsSchema.parse(params);
      applied = a;
      won = result.won;
      title = codes(t(c, result.won ? 'summary.won' : 'summary.lost'), inner);
      titleFg = result.won ? WON_FG : LOST_FG;
      const run = currentRun(c);
      const total = run?.biomes.length ?? 1;
      const biome = c.api.registries.get<BiomeDef>('biomes', result.biome);
      const biomeName = biome === undefined ? result.biome : contentText(c, 'biomes', result.biome, 'name', biome.name);
      const lines: [string, string][] = [
        [t(c, 'summary.biome'), `${biomeName} (${result.biomeIndex + 1}/${total})`],
        [t(c, 'summary.distance'), String(Math.floor(result.distance))],
        [t(c, 'summary.kills'), String(result.kills)],
        [t(c, 'summary.coins'), String(Math.floor(result.coins))],
        [t(c, 'summary.level'), String(result.level)],
        [t(c, 'summary.reward'), `+${reward} ✦`],
      ];
      labels = lines.map(([l]) => codes(l, LABEL_W));
      values = lines.map(([, v]) => codes(v, inner - LABEL_W));
      if (run !== undefined) run.summaryOpen = true;
    },
    update(ctx) {
      if (!ctx.input.pressed('confirm')) return;
      const run = currentRun(c);
      c.api.events.emit('core:run_closed', { won });
      ctx.stack.pop();
      if (ctx.stack.top() === RUN_SCREEN) ctx.stack.pop();
      if (ctx.stack.top() !== RUN_SCREEN || run === undefined) return;
      // Nothing beneath the run screen (the dev path): play again.
      c.api.events.emit('core:start_run', {
        classId: run.classId,
        seed: run.seed + 1,
        ...(run.slot >= 0 ? { slot: run.slot } : {}),
        ...(run.runDef === 'core:none' ? { biome: run.biomes[0] } : { run: run.runDef }),
      });
    },
    draw(_ctx, g) {
      const { hint, unsaved } = strings();
      const x = Math.floor((g.cols - BOX_W) / 2);
      const y = Math.floor((g.rows - BOX_H) / 2);
      blank(g, x, y, BOX_W, BOX_H);
      box(g, x, y, BOX_W, BOX_H, undefined, FRAME_FG);
      put(g, x + Math.floor((BOX_W - title.length) / 2), y + 2, title, titleFg);
      const last = labels.length - 1;
      for (let i = 0; i < labels.length; i++) {
        const row = y + 4 + i;
        put(g, x + 2, row, labels[i]!, LABEL_FG);
        put(g, x + 2 + LABEL_W, row, values[i]!, i === last ? REWARD_FG : VALUE_FG);
      }
      if (!applied) put(g, x + 2, y + 5 + labels.length, unsaved, HINT_FG);
      put(g, x + 2, y + BOX_H - 2, hint, HINT_FG);
    },
    exit() {
      const run = currentRun(c);
      if (run !== undefined) run.summaryOpen = false;
    },
  };
}
