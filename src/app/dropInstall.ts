/**
 * Dropping a file anywhere on the page hands its bytes to `onZip` (the game opens the install dialog).
 * A file over the zip size cap is refused before it is read.
 */

import { ZIP_LIMITS } from '../engine/mods/zip';
import type { AppText } from './strings';

const MB = 1024 * 1024;
const hasFiles = (e: DragEvent): boolean => e.dataTransfer?.types.includes('Files') ?? false;

export function setupDropInstall(
  target: Window,
  onZip: (bytes: Uint8Array, file: string) => void,
  onRefused: (text: string) => void,
  text: AppText,
): void {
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
    if (files.length > 1) onRefused(text('install.one_at_a_time', { file: file.name }));
    if (file.size > ZIP_LIMITS.maxBytes) {
      onRefused(text('install.too_large', { file: file.name, mb: ZIP_LIMITS.maxBytes / MB }));
      return;
    }
    file.arrayBuffer().then(
      (buf) => onZip(new Uint8Array(buf), file.name),
      (err: unknown) => onRefused(text('install.read_failed', { file: file.name, why: err instanceof Error ? err.message : String(err) })),
    );
  });
}
