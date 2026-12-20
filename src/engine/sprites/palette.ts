/** Colour palettes for sprite models: data-file schema and per-role resolution. */

import { z } from 'zod';
import type { SpriteModel } from './model';

/** `data/palettes/*.json`: colours by role name, so one model serves several creatures. */
export const PaletteDefSchema = z.object({
  roles: z.record(z.string(), z.string().regex(/^#[0-9a-fA-F]{6}$/, 'expected #rrggbb')),
});
export type PaletteDef = z.infer<typeof PaletteDefSchema>;

/**
 * Colours by role index (0xRRGGBB). Starts from the model palette called `named`, or its first
 * palette when that is absent or unknown; `def` then overrides roles by name. Roles the
 * definition does not mention keep that base colour; names the model does not have are ignored.
 */
export function resolvePalette(m: SpriteModel, named: string | undefined, def: PaletteDef | undefined): Uint32Array {
  const base = (named !== undefined ? m.palettes.find((p) => p.name === named) : undefined) ?? m.palettes[0];
  const out = new Uint32Array(m.roles.length);
  if (base) out.set(base.colors.subarray(0, out.length));
  if (def) {
    for (let i = 0; i < m.roles.length; i++) {
      const hex = Object.hasOwn(def.roles, m.roles[i]!.name) ? def.roles[m.roles[i]!.name] : undefined;
      if (hex !== undefined) out[i] = parseInt(hex.slice(1), 16);
    }
  }
  return out;
}
