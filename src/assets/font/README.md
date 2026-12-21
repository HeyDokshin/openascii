# Bundled font

- **File:** `dejavu-sans-mono-400-normal.woff2` (about 142 KB)
- **Font:** DejaVu Sans Mono, Book (regular), full glyph set (3322 code points), not subset. Its single file covers
  Latin, box drawing (U+2500–257F), block elements (U+2580–259F), card suits (U+2660–2667), arrows (U+2190–2193),
  stars and dingbats (U+2605, U+2726, …); coverage was checked against the font's cmap.
- **Source:** npm package `dejavu-fonts-ttf` 2.37.3 (`ttf/DejaVuSansMono.ttf`), converted losslessly from TTF to WOFF2
  (container change only, glyphs and name table untouched) so it is inlined into the build; no network download at runtime.
- **Licence:** Bitstream Vera / DejaVu licence (free to use, embed and redistribute; the notice must stay with the font).
  Full text in [`LICENSE.txt`](./LICENSE.txt), which must stay next to the font.

The renderer loads it through the `FontFace` API under the family name `OpenASCII Mono`
(`src/render/gridRenderer.ts`). Block Elements (U+2580–U+259F) are not taken from the font: the atlas draws them
procedurally (`src/render/blockElements.ts`, `src/render/atlas.ts`) so bars and fills are seamless on every OS.
Any code point the font lacks falls back to the browser's `monospace` font.
