/**
 * @fileoverview The inputs that say how many rows a call gets: the `limit` every listing tool
 * shares, and any other such number. A page is exactly `limit` rows, fewer only at the end. A
 * number over the tool's cap is served at the cap and the response says so, unless the server was
 * told to reject it instead.
 * @module mcp-server/tools/shared/page-limit
 */

import { z } from '@cyanheads/mcp-ts-core';

const DEFAULT_LIMIT = 25;

/** How many rows a call gets, and a sentence for the notice when that is fewer than it asked for. */
export interface AppliedLimit {
  limit: number;
  notice?: string;
}

export interface RowCountOptions {
  /** The most rows one call returns. */
  cap: number;
  /** Whether a larger number is served at the cap. False puts the cap in the schema and rejects it. */
  clamp: boolean;
}

export interface PageLimitOptions extends RowCountOptions {
  /** What the tool lists, in the plural, for the description. */
  rows: string;
}

/** Builds the field for a number of rows, with the function that applies it. The notice calls it `param`. */
export function rowCount(param: string, { cap, clamp }: RowCountOptions) {
  const count = z.int().min(1);
  return {
    // `z.int()` advertises 9007199254740991 as the maximum, which reads as an invitation.
    field: clamp ? count.meta({ maximum: undefined }) : count.max(cap),
    apply(requested: number): AppliedLimit {
      if (requested <= cap) return { limit: requested };
      return {
        limit: cap,
        notice: `${param} ${requested} was reduced to ${cap}, the most one call returns.`,
      };
    },
  };
}

/** Builds the `limit` field for one tool, with the function that applies it. */
export function pageLimit({ rows, ...options }: PageLimitOptions) {
  const { apply, field } = rowCount('limit', options);
  return {
    apply,
    field: field
      .default(DEFAULT_LIMIT)
      .describe(`How many ${rows} to return, ${options.cap} at most.`),
  };
}
