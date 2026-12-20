/**
 * Core's sprite models (`sprites/*.sprite`), as a mod zip gives them: `{ path: 'sprites/<name>.sprite', text }`.
 * With the dev server, saving one of these files hands the new texts to the listener set by `watchSprites`
 * (core re-reads them into the running game, so the Bestiary shows the edit without a reload). In a build this
 * module only carries the texts.
 */

export interface SpriteSource {
  path: string;
  text: string;
}

const raw = import.meta.glob<string>('./sprites/*.sprite', { eager: true, query: '?raw', import: 'default' });

/** Core's sprite files, sorted by path. */
export const spriteFiles: readonly SpriteSource[] = Object.entries(raw)
  .map(([path, text]) => ({ path: path.slice('./'.length), text }))
  .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

type Listener = (files: readonly SpriteSource[]) => void;
const LISTENER = 'spriteListener';

/** With the dev server: `fn` gets core's sprite files again each time one is edited. Does nothing in a build. */
export function watchSprites(fn: Listener): void {
  if (import.meta.hot) import.meta.hot.data[LISTENER] = fn;
}

if (import.meta.hot) {
  // `hot.data` outlives each reloaded copy of this module, so the listener set by the first copy is found here.
  import.meta.hot.accept((next) => {
    const fn = import.meta.hot?.data[LISTENER] as Listener | undefined;
    const files = (next as { spriteFiles?: readonly SpriteSource[] } | undefined)?.spriteFiles;
    if (fn !== undefined && files !== undefined) fn(files);
  });
}
