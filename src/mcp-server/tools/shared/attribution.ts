/**
 * @fileoverview The enrichment fields that say where a result came from and what was asked of it.
 * @module mcp-server/tools/shared/attribution
 */

import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';

/** The value of `source` in every response that carries data. */
export const SOURCE =
  'USAJOBS (https://www.usajobs.gov), US Office of Personnel Management. Unofficial service, not endorsed by OPM.';

export const sourceField = z.string().describe('Where the data comes from, to cite with it.');

export const appliedField = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]))
  .describe(
    'The filters and sort this result used, by parameter name, with defaults filled in and codes written beside their names.',
  );

export type Applied = z.infer<typeof appliedField>;

/** The `applied` value for a call, without the parameters that were not given. */
export function toApplied(values: Readonly<Record<string, Applied[string] | undefined>>): Applied {
  return Object.fromEntries(
    Object.entries(values).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])),
  );
}

/** The `applied` field in `content[]`, for a definition's `enrichmentTrailer.applied.render`. */
export function renderApplied(applied: Applied): string {
  const lines = Object.entries(applied).map(([name, value]) => {
    const shown = Array.isArray(value) ? value.join('; ') : String(value);
    return `- ${escapeMarkdownInline(name)}: ${escapeMarkdownInline(shown)}`;
  });
  return ['**Applied:**', ...(lines.length > 0 ? lines : ['- no filters'])].join('\n');
}

/** A code with its name, when the name is known: `2210 Information Technology Management`. */
export function codeWithName(code: string, name: string | undefined): string {
  return name === undefined ? code : `${code} ${name}`;
}
