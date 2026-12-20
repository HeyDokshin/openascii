import { defineConfig, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';

/**
 * Puts the entry chunk inside `index.html`, so the build is one self-contained file that also runs when
 * opened from `file://` (browsers refuse module scripts loaded from `file://` URLs; an inline one runs).
 * Fonts are already inlined (`?inline`); the build fails if any other file would be emitted beside it.
 */
function singleFile(): Plugin {
  return {
    name: 'openascii:single-file',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const html = bundle['index.html'];
      if (html === undefined || html.type !== 'asset' || typeof html.source !== 'string') throw new Error('single-file: index.html was not emitted');
      const tag = /<script type="module" crossorigin src="\.\/([^"]+)"><\/script>/g;
      // A replacer function: `$` sequences in the code are not replacement patterns.
      html.source = html.source.replace(tag, (whole, file: string) => {
        const chunk = bundle[file];
        if (chunk === undefined || chunk.type !== 'chunk') throw new Error(`single-file: ${whole} names no emitted chunk`);
        // An inline script ends at the first `</script`; `<!--` would change how the browser finds that end.
        if (chunk.code.includes('<!--')) throw new Error(`single-file: ${file} contains "<!--" and cannot be inlined safely`);
        delete bundle[file];
        return `<script type="module">${chunk.code.replace(/<\/script/gi, '<\\/script')}</script>`;
      });
      const left = Object.keys(bundle).filter((f) => f !== 'index.html');
      if (left.length > 0) throw new Error(`single-file: these files were not inlined: ${left.join(', ')}`);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [singleFile()],
  // One chunk and no preload links: the polyfill would have nothing to do.
  build: { modulePreload: { polyfill: false } },
  resolve: {
    alias: { '@openascii/sdk': fileURLToPath(new URL('./src/sdk/index.ts', import.meta.url)) },
  },
});
