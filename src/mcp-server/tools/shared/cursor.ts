/**
 * @fileoverview Page cursors. A cursor names the last row returned by its place in the sort, not
 * by a count, so the next page starts in the right spot even when the data was refreshed in
 * between. It also carries a hash of its query, since a place in one list means nothing in another.
 * @module mcp-server/tools/shared/cursor
 */

import { createHash } from 'node:crypto';
import { z } from '@cyanheads/mcp-ts-core';
import { blankAsUnset } from './input-edges.js';

const VERSION = 1;
const MAX_LENGTH = 512;
const HASH_LENGTH = 16;

const cursorSchema = z.strictObject({
  v: z.literal(VERSION),
  q: z.string().length(HASH_LENGTH),
  k: z.union([z.string(), z.number(), z.null()]),
  c: z.string().min(1),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});

/** The `cursor` input of every tool that pages. */
export const cursorField = blankAsUnset(z.string().max(MAX_LENGTH)).describe(
  'next_cursor from the page before, to get the page after it. Send the same filters again; limit can change.',
);

/** The `next_cursor` output of every tool that pages. */
export const nextCursorField = z
  .string()
  .optional()
  .describe('Send it as cursor to get the next page. Left out on the last page.');

/** `next_cursor` in `content[]`. */
export function renderNextCursor(cursor: string): string {
  return `Next page: cursor \`${cursor}\``;
}

/** The place of the last row returned. */
export interface CursorPosition {
  /** What settles ties in the sort: a control number, or a code. */
  c: string;
  /** The resolved start of a window, so that a default one doesn't move at midnight. */
  from?: string | undefined;
  /** The row's sort key, or null when it has none. */
  k: string | number | null;
  to?: string | undefined;
}

/** A cursor's position, or a sentence saying why it can't be used. */
export type DecodedCursor = { ok: true; position: CursorPosition } | { ok: false; problem: string };

/** What a query is made of, besides its page size: filters as resolved, before any date default. */
export type QueryParts = Readonly<
  Record<string, string | number | boolean | readonly string[] | null | undefined>
>;

/**
 * Identifies a query: the tool, and whatever decides which rows match and their order. The order
 * of the keys, and of the values in a list, makes no difference. Leave `limit` out, so that the
 * page size can change between pages.
 */
export function hashQuery(tool: string, parts: QueryParts): string {
  const canonical = Object.entries(parts)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, Array.isArray(value) ? [...value].sort() : value] as const)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash('sha256')
    .update(JSON.stringify([tool, canonical]))
    .digest('hex')
    .slice(0, HASH_LENGTH);
}

/** Writes the cursor for the page after the row at `position`. */
export function encodeCursor(query: string, position: CursorPosition): string {
  const { k, c, from, to } = position;
  return Buffer.from(JSON.stringify({ v: VERSION, q: query, k, c, from, to })).toString(
    'base64url',
  );
}

/** Reads a cursor a caller sent back with the query that `query` identifies. */
export function decodeCursor(cursor: string, query: string): DecodedCursor {
  const parsed = cursorSchema.safeParse(readJson(cursor));
  if (!parsed.success) return { ok: false, problem: 'This cursor cannot be read.' };
  const { q, k, c, from, to } = parsed.data;
  if (q !== query) return { ok: false, problem: 'This cursor was made by a different query.' };
  return { ok: true, position: { k, c, from, to } };
}

/** The decoded JSON, or `undefined` for text that was never a cursor. */
function readJson(cursor: string): unknown {
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString());
  } catch {
    return;
  }
}
