/**
 * @fileoverview Texts inside SQL that this server writes itself.
 * @module services/canvas-bridge/sql-text
 */

/** The text as a SQL literal. The engine reads a backslash in it as a backslash. */
export function quoteText(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}
