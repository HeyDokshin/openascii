/** Core's entry: registers its content kinds, the sprite engine's defaults and its screens through the SDK. */

import { BUILTIN_EFFECTS, DEFAULT_TWEENS, type ModApi, type World } from '@openascii/sdk';
import { createCore, type Core } from './core';
import { coreAis } from './delve/ai';
import { createCombat } from './delve/attack';
import { createBehaviours } from './delve/behaviours';
import { createBosses } from './delve/boss';
import { createCompanion } from './delve/companion';
import { applySpeed, delveContext } from './delve/context';
import { createFeatures } from './delve/features';
import { endDelve, flowSystem } from './delve/flow';
import { createLoot } from './delve/loot';
import { startDelve, type DelveRequest } from './delve/start';
import { createSkills } from './delve/skills';
import { registerProgressEffects } from './delve/progress';
import { registerStatusEffects } from './delve/status';
import { sceneSystem, walkSystem } from './delve/walk';
import { hubScreen } from './hub/hub';
import { companionScreen } from './hub/companion';
import { mentorScreen } from './hub/mentor';
import { portalScreen } from './hub/portal';
import { shopScreen } from './hub/shop';
import { stashScreen } from './hub/stash';
import { summaryScreen } from './hub/summary';
import { trainingScreen } from './hub/training';
import { bagScreen } from './screens/bag';
import { delveScreen } from './screens/delve';
import { forkScreen } from './screens/fork';
import { pauseScreen } from './screens/pause';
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

/**
 * System order: the hero walks, then the fight, then it picks up what it reached, then it uses the room's feature it
 * reached, then the room flow reacts, then the scene animates what all did.
 */
const ORDER = Object.freeze({ walk: 10, combat: 15, loot: 17, features: 19, flow: 20, scene: 90 });

/**
 * A delve system as registered: one that throws ends the delve in progress as `closed` (the hero keeps what was
 * banked; nothing half-done is written as won) and rethrows, so the error is reported. The app keeps a built-in
 * system that threw (`Simulation.onSystemError`), so the next delve has it.
 */
function guarded(c: Core, tick: (w: World) => void): (w: World) => void {
  return (w) => {
    try {
      tick(w);
    } catch (err) {
      try {
        endDelve(c, 'closed');
      } catch (e) {
        c.api.log.warn(`ending the delve after a failure failed too: ${e instanceof Error ? e.message : String(e)}`);
      }
      throw err;
    }
  };
}

/**
 * The delve: its screens, systems, the holds (`core:pause` / `core:resume`) and `core:start_delve`; the fight: core's
 * enemy behaviours (`ai`), on-hit effects, the combat system and the spawning of each room's monsters; the drops of the slain; the player's
 * skills, their effects and the potion; the hero's companion; room features and their handlers.
 */
function registerDelve(c: Core): void {
  const api = c.api;
  const ctx = delveContext(c);
  for (const [name, fn] of Object.entries(coreAis(ctx))) api.registries.add('ai', name, fn);
  registerStatusEffects(api);
  registerProgressEffects(api);
  const combat = createCombat(c);
  createSkills(c, combat);
  createCompanion(c, combat);
  combat.bosses = createBosses(c, combat);
  combat.behaviours = createBehaviours(c, combat);
  api.ui.screen('delve', delveScreen(c));
  api.ui.screen('fork', forkScreen(c));
  api.ui.screen('pause', pauseScreen(c));
  api.ui.screen('bag', bagScreen(c));
  api.systems.add('walk', ORDER.walk, guarded(c, walkSystem(c)));
  api.systems.add('combat', ORDER.combat, guarded(c, combat.system));
  api.events.on('core:room_entered', () => combat.roomEntered());
  api.systems.add('loot', ORDER.loot, guarded(c, createLoot(c)));
  api.systems.add('features', ORDER.features, guarded(c, createFeatures(c, combat)));
  api.systems.add('flow', ORDER.flow, guarded(c, flowSystem(c)));
  api.systems.add('scene', ORDER.scene, guarded(c, sceneSystem(c)));
  api.events.on('core:pause', () => {
    ctx.holds++;
    applySpeed(c, ctx);
  });
  api.events.on('core:resume', () => {
    ctx.holds = Math.max(0, ctx.holds - 1);
    applySpeed(c, ctx);
  });
  api.events.on('core:start_delve', (p: DelveRequest) => startDelve(c, p));
}

export default function main(api: ModApi): void {
  const core = createCore(api);
  registerSpriteDefaults(api);
  registerMenus(core);
  registerDelve(core);
  api.ui.screen('hub', hubScreen(core));
  api.ui.screen('mentor', mentorScreen(core));
  api.ui.screen('companion', companionScreen(core));
  api.ui.screen('training', trainingScreen(core));
  api.ui.screen('shop', shopScreen(core));
  api.ui.screen('stash', stashScreen(core));
  api.ui.screen('portal', portalScreen(core));
  api.ui.screen('summary', summaryScreen(core));
}
