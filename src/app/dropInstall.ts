/**
 * Dropping a file anywhere on the page: a `.sprite` file goes, as text, to `onSprite` (the game previews it in the
 * Bestiary; it is never installed or kept); anything else goes, as bytes, to `onZip` (the game opens the install
 * dialog). A file over its size cap (`SPRITE_LIMITS.maxBytes` for a sprite, `ZIP_LIMITS.maxBytes` for a zip) is
 * refused before it is read.
 */

import { ZIP_LIMITS } from '../engine/mods/zip';
import { SPRITE_LIMITS } from '../engine/sprites/model';
import type { AppText } from './strings';

const MB = 1024 * 1024;
const KB = 1024;
const SPRITE_FILE = /\.sprite$/i;
const hasFiles = (e: DragEvent): boolean => e.dataTransfer?.types.includes('Files') ?? false;

export interface DropHandlers {
  onZip(bytes: Uint8Array, file: string): void;
  onSprite(text: string, file: string): void;
  /** Why a dropped file is not used, in the player's language. */
  onRefused(text: string): void;
}

export function setupDropInstall(target: Window, on: DropHandlers, text: AppText): void {
  target.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'copy';
  });
  target.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    const files = e.dataTransfer!.files;
    const file = files[0];
    if (file === undefined) return;
    const failed = (err: unknown): void => on.onRefused(text('install.read_failed', { file: file.name, why: err instanceof Error ? err.message : String(err) }));
    const sprite = SPRITE_FILE.test(file.name);
    if (files.length > 1) on.onRefused(text(sprite ? 'install.one_sprite_at_a_time' : 'install.one_at_a_time', { file: file.name }));
    if (sprite) {
      if (file.size > SPRITE_LIMITS.maxBytes) {
        on.onRefused(text('install.sprite_too_large', { file: file.name, kb: SPRITE_LIMITS.maxBytes / KB }));
        return;
      }
      file.text().then((t) => on.onSprite(t, file.name), failed);
      return;
    }
    if (file.size > ZIP_LIMITS.maxBytes) {
      on.onRefused(text('install.too_large', { file: file.name, mb: ZIP_LIMITS.maxBytes / MB }));
      return;
    }
    file.arrayBuffer().then((buf) => on.onZip(new Uint8Array(buf), file.name), failed);
  });
}
