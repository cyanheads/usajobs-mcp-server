/**
 * @fileoverview The rows of a SQL query as a Markdown table, every value in it.
 * @module mcp-server/tools/shared/sql-table
 */

import { markdown } from '@cyanheads/mcp-ts-core/utils';
import { tableCell } from './markdown-table.js';

/**
 * @param columns - The keys of the rows in the order to show them. A key that is only in a row
 * comes after them.
 */
export function renderSqlTable(
  columns: readonly string[],
  rows: readonly Readonly<Record<string, unknown>>[],
): string {
  const keys = [...new Set([...columns, ...rows.flatMap((row) => Object.keys(row))])];
  const header = keys.map(renderCell);
  // A table needs a row, and the columns are worth knowing without one.
  if (rows.length === 0) return `**Columns:** ${header.join(', ')}`;
  const cells = rows.map((row) => keys.map((key) => renderCell(row[key])));
  return markdown().table(header, cells).build().trimEnd();
}

function renderCell(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  return tableCell(typeof value === 'object' ? JSON.stringify(value) : String(value));
}
