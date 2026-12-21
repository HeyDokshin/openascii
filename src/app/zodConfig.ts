/**
 * The schema library set up before anything uses it (imported first by `main.ts`): no compiled fast path. The page's
 * content security policy forbids `eval`, so the library would only probe `new Function` once, be refused and fall
 * back; the probe alone is reported as a `script-src` violation. Told not to compile, it never probes.
 */

import { z } from 'zod';

z.config({ jitless: true });
