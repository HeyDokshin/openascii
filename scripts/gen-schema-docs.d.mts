/** Types of `gen-schema-docs.mjs` for the tests. */

import type { z } from 'zod';

export const SCHEMA_BEGIN: string;
export const SCHEMA_END: string;

export interface DocumentedKind {
  kind: string;
  owner: string;
  schema: z.ZodType | null;
  fn?: string;
  /** How a script adds a function kind's entries (default `api.registries.add`). */
  register?: string;
  /** Shown instead of a listing, for kinds whose entries do not come from data files or `api.registries.add`. */
  note?: string;
}

export function renderSchemaDocs(kinds: readonly DocumentedKind[], named: ReadonlyMap<z.ZodType, string>): string;
export function replaceSection(doc: string, section: string): string;
