import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;

/**
 * End-to-end tests (`npm run e2e`) against the production build, served by `vite preview`. The game is read through
 * `window.__openascii` (`?debug`). The slow checks in `e2e/ci/` (the build from `file://`, a longer delve, older saves)
 * run only with `npm run e2e:ci` (`playwright.ci.config.ts`), on GitHub.
 */
export default defineConfig({
  testDir: 'e2e',
  testIgnore: 'ci/**',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}/`,
    viewport: { width: 1280, height: 720 },
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 720 } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 720 } } },
  ],
  webServer: {
    // Built first, so the file:// test opens the same build.
    command: `npm run build && npx vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
