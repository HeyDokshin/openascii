import { createHash } from 'node:crypto';
import { defineConfig, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';

/**
 * Puts the entry chunk inside `index.html`, so the build is one self-contained file that also runs when
 * opened from `file://` (browsers refuse module scripts loaded from `file://` URLs; an inline one runs).
 * Fonts are already inlined (`?inline`); the build fails if any other file would be emitted beside it.
 */
/** The tag of `index.html` the policy goes after: a `<meta>` policy only binds what follows it. */
const CSP_ANCHOR = '<meta charset="UTF-8" />';

/**
 * The build's content security policy. Nothing is loaded from anywhere: the only scripts are the game's own inline
 * one (by its hash) and `blob:` modules, which is how an installed mod's script is imported; the font is a `data:`
 * URL; and `connect-src 'none'` refuses `fetch`, XHR, WebSocket and beacons, so neither the game nor a mod's script
 * can call out. It cannot stop a script from navigating the page away, so it narrows what a trusted mod can do
 * rather than sandboxing it. The dev server is not covered (it needs its own socket and module requests).
 */
function contentSecurityPolicy(scriptHashes: readonly string[]): string {
  return [
    "default-src 'none'",
    `script-src ${scriptHashes.join(' ')} blob:`,
    "style-src 'unsafe-inline'",
    'font-src data:',
    'img-src data: blob:',
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

function singleFile(): Plugin {
  return {
    name: 'openascii:single-file',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const html = bundle['index.html'];
      if (html === undefined || html.type !== 'asset' || typeof html.source !== 'string') throw new Error('single-file: index.html was not emitted');
      const hashes: string[] = [];
      const tag = /<script type="module" crossorigin src="\.\/([^"]+)"><\/script>/g;
      // A replacer function: `$` sequences in the code are not replacement patterns.
      html.source = html.source.replace(tag, (whole, file: string) => {
        const chunk = bundle[file];
        if (chunk === undefined || chunk.type !== 'chunk') throw new Error(`single-file: ${whole} names no emitted chunk`);
        // An inline script ends at the first `</script`; `<!--` would change how the browser finds that end.
        if (chunk.code.includes('<!--')) throw new Error(`single-file: ${file} contains "<!--" and cannot be inlined safely`);
        delete bundle[file];
        // The HTML parser rewrites two things inside a script: a NUL becomes U+FFFD and a carriage return a line feed.
        // The minifier writes `\0` in a string as a raw NUL, so it is put back as an escape (valid in strings, templates
        // and regular expressions alike); a raw carriage return has no such safe spelling everywhere, so it is refused.
        if (chunk.code.includes('\r')) throw new Error(`single-file: ${file} contains a carriage return and cannot be inlined as written`);
        const code = chunk.code.replace(/\0/g, '\\x00').replace(/<\/script/gi, '<\\/script');
        hashes.push(`'sha256-${createHash('sha256').update(code).digest('base64')}'`);
        return `<script type="module">${code}</script>`;
      });
      if (!html.source.includes(CSP_ANCHOR)) throw new Error('single-file: index.html has no <meta charset> to put the content security policy after');
      html.source = html.source.replace(CSP_ANCHOR, `${CSP_ANCHOR}\n    <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(hashes)}" />`);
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
