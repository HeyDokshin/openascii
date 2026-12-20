import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: { '@openascii/sdk': fileURLToPath(new URL('./src/sdk/index.ts', import.meta.url)) },
  },
});
