/**
 * @fileoverview Lists of records as Markdown tables, for the `content[]` of tools that count.
 * @module mcp-server/tools/shared/markdown-table
 */

import { escapeMarkdownInline, markdown } from '@cyanheads/mcp-ts-core/utils';

/** Text escaped for a table cell. A line break of any kind would end the row, so it is a `<br>`. */
export function tableCell(text: string): string {
  return text
    .split(/\r\n|\r|\n/)
    .map(escapeMarkdownInline)
    .join('<br>');
}

/** What a column shows of each record, by its heading. An undefined value leaves the cell blank. */
export type Columns<T> = Readonly<Record<string, (row: T) => string | number | undefined>>;

/** A titled table, or the title with "none" when there are no records. */
export function renderTable<T>(title: string, rows: readonly T[], columns: Columns<T>): string {
  if (rows.length === 0) return `**${title}:** none`;
  const cells = rows.map((row) =>
    Object.values(columns).map((show) => tableCell(String(show(row) ?? ''))),
  );
  return `**${title}**\n\n${markdown().table(Object.keys(columns), cells).build().trimEnd()}`;
}
