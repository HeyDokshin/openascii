/**
 * Registers core's menu screens (title, main menu, play, characters, class select, mods, the mod install dialog,
 * the Bestiary, settings, credits) and its main-menu entries: Play 10, Characters 20, Mods 40, Bestiary 45,
 * Settings 50, Credits 60. Play needs an active character whose class is loaded, or no characters at all (it then
 * opens Characters).
 */

import type { Core } from '../core';
import { bestiaryScreen } from './bestiary';
import { charactersScreen } from './characters';
import { classSelectScreen } from './classSelect';
import { creditsScreen } from './credits';
import { t } from '../strings';
import {
  BESTIARY_SCREEN,
  CHARACTERS_SCREEN,
  CREDITS_SCREEN,
  MODS_SCREEN,
  PLAY_SCREEN,
  SETTINGS_SCREEN,
} from './ids';
import { hasNoSlots, mainMenuScreen, playScreen, playableSlot } from './mainMenu';
import { modInstallScreen } from './modInstall';
import { modsScreen } from './mods';
import { settingsScreen } from './settings';
import { titleScreen } from './title';

export function registerMenus(c: Core): void {
  const ui = c.api.ui;
  ui.screen('title', titleScreen(c));
  ui.screen('main_menu', mainMenuScreen(c));
  ui.screen('play', playScreen(c));
  ui.screen('characters', charactersScreen(c));
  ui.screen('class_select', classSelectScreen(c));
  ui.screen('mods', modsScreen(c));
  ui.screen('mod_install', modInstallScreen(c));
  // The install dialog's text (the script-trust warning above all) must not be changed by the mods it installs,
  // nor the Mods screen's status and kind labels.
  for (const prefix of ['install.', 'mods.status_', 'mods.builtin', 'mods.script', 'mods.data', 'bestiary.preview_note']) c.api.lang.protect(prefix);
  ui.screen('bestiary', bestiaryScreen(c));
  ui.screen('settings', settingsScreen(c));
  ui.screen('credits', creditsScreen(c));
  const playable = (): boolean => playableSlot(c) !== null;
  ui.menuEntry({ label: () => t(c, 'menu.play'), screen: PLAY_SCREEN, order: 10, enabled: () => playable() || hasNoSlots(c) });
  ui.menuEntry({ label: () => t(c, 'menu.characters'), screen: CHARACTERS_SCREEN, order: 20 });
  ui.menuEntry({ label: () => t(c, 'menu.mods'), screen: MODS_SCREEN, order: 40 });
  ui.menuEntry({ label: () => t(c, 'menu.bestiary'), screen: BESTIARY_SCREEN, order: 45 });
  ui.menuEntry({ label: () => t(c, 'menu.settings'), screen: SETTINGS_SCREEN, order: 50 });
  ui.menuEntry({ label: () => t(c, 'menu.credits'), screen: CREDITS_SCREEN, order: 60 });
}
