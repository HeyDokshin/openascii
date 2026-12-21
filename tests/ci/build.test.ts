/**
 * The production build (run `npm run build` first): one self-contained `dist/index.html` within its size budget.
 * Slow (it reads and gzips the whole build), so it runs on GitHub with `npm run test:ci`.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

const DIST = new URL('../../dist/', import.meta.url);
const KB = 1024;
/**
 * The budget: about a third above the build of 2026-12-21 (1.9 MB, 624 KB gzipped), so ordinary growth passes and a
 * bundled duplicate of a library or an inlined asset by mistake does not.
 */
const BUDGET = Object.freeze({ bytes: 2560 * KB, gzipped: 840 * KB });

describe('the production build', () => {
  it('is one file, dist/index.html, within its size budget', () => {
    expect(existsSync(DIST), 'run npm run build first').toBe(true);
    expect(readdirSync(DIST)).toEqual(['index.html']);
    const html = readFileSync(new URL('index.html', DIST));
    expect(html.length).toBeLessThan(BUDGET.bytes);
    expect(gzipSync(html).length).toBeLessThan(BUDGET.gzipped);
  });

  it('links no script or stylesheet beside it (everything is inline; e2e/ci/file.spec.ts checks nothing is read from disk)', () => {
    const html = readFileSync(new URL('index.html', DIST), 'utf8');
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/<link[^>]+href="(?!data:)/);
  });
});
