import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: { '@openascii/sdk': fileURLToPath(new URL('./src/sdk/index.ts', import.meta.url)) },
  },
  // `tests/ci/` holds the slow checks run on GitHub (`npm run test:ci`, `vitest.ci.config.ts`).
  // The timeout allows for a CI runner several times slower than a desk machine: the longest test (a whole boss
  // floor played four ways) takes about 2 s here and took over 5 s there.
  test: { include: ['tests/**/*.test.ts'], exclude: ['tests/ci/**', 'node_modules/**'], testTimeout: 30_000 },
});
