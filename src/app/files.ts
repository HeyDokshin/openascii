/** The player's files in the browser: a download to save, a file picker to open (slot export/import). */

import type { HostFiles } from '../sdk/index';

/** Larger files are refused: an exported character is a few kilobytes. */
export const MAX_OPEN_BYTES = 1024 * 1024;

export function browserFiles(doc: Document): HostFiles {
  /** Answers the open request still waiting, if any. */
  let pending: (() => void) | null = null;
  return {
    save(name, text) {
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const a = doc.createElement('a');
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      doc.body.append(a);
      a.click();
      a.remove();
      // Revoked after the click has started the download.
      setTimeout(() => URL.revokeObjectURL(url), 0);
    },
    open() {
      // A picker the player dismissed may never send `cancel`; a new request answers the old one with null.
      pending?.();
      return new Promise((resolve, reject) => {
        const input = doc.createElement('input');
        const settle = (): void => {
          if (pending === cancel) pending = null;
        };
        const cancel = (): void => {
          settle();
          resolve(null);
        };
        pending = cancel;
        input.type = 'file';
        input.accept = '.json,application/json';
        input.addEventListener('cancel', cancel);
        input.addEventListener('change', () => {
          settle();
          const file = input.files?.[0];
          if (file === undefined) resolve(null);
          else if (file.size > MAX_OPEN_BYTES) reject(new Error(`${file.name} is larger than ${MAX_OPEN_BYTES / 1024} KB`));
          else file.text().then(resolve, reject);
        });
        input.click();
      });
    },
  };
}
