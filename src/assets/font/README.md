# Bundled font

- **File:** `jetbrains-mono-latin-400-normal.woff2`
- **Font:** JetBrains Mono, Regular (400), Latin subset (U+0000–00FF, general punctuation and a few symbols)
- **Source:** npm package `@fontsource/jetbrains-mono` 5.3.1 (`files/jetbrains-mono-latin-400-normal.woff2`), copied here so it is inlined into the build; no network download at runtime.
- **Licence:** SIL Open Font License 1.1, Copyright 2020 The JetBrains Mono Project Authors. Full text in [`OFL.txt`](./OFL.txt), which must stay next to the font.

The renderer loads it through the `FontFace` API under the family name `OpenASCII Mono`
(`src/render/gridRenderer.ts`). Code points outside the subset (for example `█░♣✦`) are
rasterised with the browser's `monospace` fallback font into the same atlas cell.
