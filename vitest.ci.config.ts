import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

/** The slow unit-level checks (`npm run test:ci`, run on GitHub after `npm run build`): `tests/ci/` only. */
export default defineConfig({
  resolve: {
    alias: { '@openascii/sdk': fileURLToPath(new URL('./src/sdk/index.ts', import.meta.url)) },
  },
  test: { include: ['tests/ci/**/*.test.ts'] },
});
