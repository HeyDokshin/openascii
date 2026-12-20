/** Core's entry: registers the run's config, content kinds, components, behaviours, systems and events through the SDK. */

import { BUILTIN_EFFECTS, DEFAULT_TWEENS, IdSchema, z, type ModApi } from '@openascii/sdk';
import { behaviorsSystem, laneChaser, march, shooter } from './run/behaviors';
import { biomeSystem } from './run/biome';
import { bossSystem, laneVolley, summon } from './run/boss';
import { collideSystem, projectilesSystem, weaponsSystem } from './run/combat';
import { createCore, currentRun } from './run/context';
import { drawSystem } from './run/draw';
import { registerEffects } from './run/effects';
import { heroSystem } from './run/hero';
import { pickupsSystem } from './run/pickups';
import { scrollSystem } from './run/scroll';
import { spawnSystem } from './run/spawn';
import { StartRunOptsSchema, startRun } from './run/start';
import { RunResultSchema, applyRunResult, metaReward } from './run/summary';
import { LEVEL_UP_SCREEN, levelUpSystem, takeUpgrade } from './run/upgrades';
import { xpSystem } from './run/xp';
import { levelUpScreen } from './screens/levelUp';
import { PAUSE_SCREEN, pauseKeySystem, pauseScreen } from './screens/pause';
import { runScreen } from './screens/run';
import { SUMMARY_SCREEN, summaryScreen } from './screens/summary';
import { registerMenus } from './screens/menus';
import { spriteFiles, watchSprites } from './sprites';

const TakeUpgradeSchema = z.object({ id: IdSchema });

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
  api.registries.add('behaviors', 'march', march);
  api.registries.add('behaviors', 'lane_chaser', laneChaser(core));
  api.registries.add('behaviors', 'shooter', shooter(core));
  api.registries.add('behaviors', 'lane_volley', laneVolley(core));
  api.registries.add('behaviors', 'summon', summon(core));
  api.systems.add('pause_key', 50, pauseKeySystem(core));
  api.systems.add('input', 100, heroSystem(core));
  api.systems.add('spawn', 150, spawnSystem(core));
  api.systems.add('biome', 160, biomeSystem(core));
  api.systems.add('scroll', 200, scrollSystem(core));
  api.systems.add('behaviors', 250, behaviorsSystem(core));
  api.systems.add('weapons', 300, weaponsSystem(core));
  api.systems.add('projectiles', 350, projectilesSystem(core));
  api.systems.add('collide', 400, collideSystem(core));
  api.systems.add('boss', 420, bossSystem(core));
  api.systems.add('pickups', 450, pickupsSystem(core));
  api.systems.add('xp', 500, xpSystem(core));
  api.systems.add('levelup', 550, levelUpSystem(core));
  const draw = drawSystem(core);
  api.systems.add('draw', 900, draw);
  registerEffects(core);
  api.ui.screen('run', runScreen(core, draw));
  api.ui.screen(LEVEL_UP_SCREEN, levelUpScreen(core));
  api.ui.screen(PAUSE_SCREEN, pauseScreen(core));
  api.ui.screen(SUMMARY_SCREEN, summaryScreen(core));
  registerMenus(core);
  api.events.on('core:level_up', () => {
    const run = currentRun(core);
    if (run !== undefined) run.pendingLevelUps++;
  });
  api.events.on('core:pause', () => {
    const run = currentRun(core);
    if (run !== undefined) run.paused++;
  });
  api.events.on('core:resume', () => {
    const run = currentRun(core);
    if (run !== undefined && run.paused > 0) run.paused--;
  });
  // A run that cannot start (bad options, a class or run from a removed mod) is reported to the player.
  api.events.on('core:start_run', (opts) => {
    try {
      startRun(api.world, StartRunOptsSchema.parse(opts));
    } catch (err) {
      const why = err instanceof z.ZodError ? api.t('run.invalid_options') : err instanceof Error ? err.message : String(err);
      api.log.warn(`core:start_run failed: ${why}`);
      api.ui.notice(api.t('run.start_failed', { why }));
    }
  });
  // A finished run pays its meta-currency into the slot it was started for (if any) and shows the summary.
  api.events.on('core:run_ended', (payload) => {
    const parsed = RunResultSchema.safeParse(payload);
    if (!parsed.success) {
      api.log.warn(`core:run_ended ignored: malformed result (${parsed.error.issues.map((i) => i.path.join('.')).join(', ')})`);
      return;
    }
    const result = parsed.data;
    const reward = metaReward(result, core.cfg().reward);
    const index = currentRun(core)?.slot ?? -1;
    const slot = index >= 0 ? (api.account.slots()[index] ?? null) : null;
    if (slot !== null) {
      applyRunResult(slot, result, reward);
      api.account.requestSave();
    }
    api.ui.push(SUMMARY_SCREEN, { result, reward, applied: slot !== null });
  });
  // Public: script mods grant upgrades with `core:take_upgrade { id }`.
  api.events.on('core:take_upgrade', (p) => {
    const parsed = TakeUpgradeSchema.safeParse(p);
    const run = currentRun(core);
    if (!parsed.success) api.log.warn('core:take_upgrade needs { id: "<namespace:name>" }; ignored');
    else if (run === undefined || run.ended) api.log.warn(`core:take_upgrade "${parsed.data.id}": no run in progress; ignored`);
    else takeUpgrade(api.world, run.hero, parsed.data.id);
  });
}
