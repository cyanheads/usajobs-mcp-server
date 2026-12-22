/**
 * @fileoverview What a caught value says, for a log record.
 * @module services/message-of
 */

/** An error's message, or anything else thrown as text. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
