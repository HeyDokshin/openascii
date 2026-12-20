/** Core's entry: registers its content kinds, the sprite engine's defaults and its screens through the SDK. */

import { BUILTIN_EFFECTS, DEFAULT_TWEENS, type ModApi } from '@openascii/sdk';
import { createCore } from './core';
import { hubScreen } from './hub/hub';
import { registerMenus } from './screens/menus';
import { spriteFiles, watchSprites } from './sprites';

/** `dropIn` → `drop_in`: registry names are lowercase. */
const snakeCase = (name: string): string => name.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);

/**
 * The sprite engine's built-in draw effects and tween presets, as `core:<name>` entries other mods can add to; and,
 * with the dev server, edited sprite files re-read into the running game.
 */
function registerSpriteDefaults(api: ModApi): void {
  for (const [name, def] of Object.entries(BUILTIN_EFFECTS)) api.registries.add('sprite_effects', name, def);
  for (const [name, preset] of Object.entries(DEFAULT_TWEENS)) api.registries.add('tweens', snakeCase(name), preset);
  const texts = new Map(spriteFiles.map((f) => [f.path, f.text]));
  watchSprites((files) => {
    for (const f of files) {
      if (texts.get(f.path) === f.text) continue;
      texts.set(f.path, f.text);
      try {
        const problems = api.sprites.update(f.path, f.text);
        api.log.info(`${f.path} reloaded${problems.length > 0 ? ` with ${problems.length} problem(s)` : ''}`);
      } catch (err) {
        api.log.warn(`${f.path} could not be reloaded: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  });
}

export default function main(api: ModApi): void {
  const core = createCore(api);
  registerSpriteDefaults(api);
  registerMenus(core);
  api.ui.screen('hub', hubScreen(core));
}
