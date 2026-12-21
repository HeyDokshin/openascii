import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: { '@openascii/sdk': fileURLToPath(new URL('./src/sdk/index.ts', import.meta.url)) },
  },
  // `tests/ci/` holds the slow checks run on GitHub (`npm run test:ci`, `vitest.ci.config.ts`).
  test: { include: ['tests/**/*.test.ts'], exclude: ['tests/ci/**', 'node_modules/**'] },
});
