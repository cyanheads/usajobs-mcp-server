/**
 * @fileoverview The `limit` input every listing tool shares. A page is exactly that many rows,
 * fewer only at the end. A number over the tool's cap is served at the cap and the response
 * says so, unless the server was told to reject it instead.
 * @module mcp-server/tools/shared/page-limit
 */

import { z } from '@cyanheads/mcp-ts-core';

const DEFAULT_LIMIT = 25;

/** How many rows a call gets, and a sentence for the notice when that is fewer than it asked for. */
export interface AppliedLimit {
  limit: number;
  notice?: string;
}

export interface PageLimitOptions {
  /** The most rows one call returns. */
  cap: number;
  /** Whether a larger number is served at the cap. False puts the cap in the schema and rejects it. */
  clamp: boolean;
  /** What the tool lists, in the plural, for the description. */
  rows: string;
}

/** Builds the `limit` field for one tool, with the function that applies it. */
export function pageLimit({ cap, clamp, rows }: PageLimitOptions) {
  const count = z.int().min(1);
  // `z.int()` advertises 9007199254740991 as the maximum, which reads as an invitation.
  const bounded = clamp ? count.meta({ maximum: undefined }) : count.max(cap);
  return {
    field: bounded.default(DEFAULT_LIMIT).describe(`How many ${rows} to return, ${cap} at most.`),
    apply(requested: number): AppliedLimit {
      if (requested <= cap) return { limit: requested };
      return {
        limit: cap,
        notice: `limit ${requested} was reduced to ${cap}, the most one call returns.`,
      };
    },
  };
}
