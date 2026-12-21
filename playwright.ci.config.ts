import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/**
 * The slow end-to-end checks (`npm run e2e:ci`, run on GitHub, not locally unless asked): the built single file
 * opened from `file://`, a longer scripted delve, and saves of earlier releases still loading. Same server and
 * browsers as `playwright.config.ts`.
 */
export default defineConfig({ ...base, testDir: 'e2e/ci', testIgnore: [] });
