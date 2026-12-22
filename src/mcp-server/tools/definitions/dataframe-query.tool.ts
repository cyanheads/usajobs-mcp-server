/**
 * @fileoverview `usajobs_dataframe_query`: one SELECT over the tables of staged datasets.
 * @module mcp-server/tools/definitions/dataframe-query.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { ToolGates } from '../../../config/server-config.js';
import { requireCanvasBridge } from '../../../services/canvas-bridge/canvas-bridge.js';
import { MAX_SQL_ROWS } from '../../../services/canvas-bridge/sql-query.js';
import { SOURCE, sourceField } from '../shared/attribution.js';
import { pageLimit } from '../shared/page-limit.js';
import { renderSqlTable } from '../shared/sql-table.js';

const MAX_SQL_LENGTH = 10_000;

/** Builds the tool. Only the way it treats an oversized `limit` depends on the gates. */
export function buildDataframeQueryTool({ clampLimits }: Pick<ToolGates, 'clampLimits'>) {
  const pageSize = pageLimit({ cap: MAX_SQL_ROWS, clamp: clampLimits, rows: 'rows' });

  return tool('usajobs_dataframe_query', {
    description:
      'Run one read-only SQL SELECT (DuckDB) over tables staged by usajobs_search_history. Tables from separate history calls can be joined or combined. Call usajobs_dataframe_describe first for the columns.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    sourceUrl:
      'https://github.com/cyanheads/usajobs-mcp-server/blob/main/src/mcp-server/tools/definitions/dataframe-query.tool.ts',

    input: z.object({
      sql: z
        .string()
        .min(1)
        .max(MAX_SQL_LENGTH)
        .describe(
          "One SELECT, up to 10,000 characters. Name tables as usajobs_dataframe_describe lists them; a dataset's tables join on control_number.",
        ),
      limit: pageSize.field.describe(
        `How many rows to return, ${MAX_SQL_ROWS} at most, whatever LIMIT the SQL has. To read more, page in the SQL with ORDER BY, LIMIT, and OFFSET.`,
      ),
    }),

    output: z.object({
      columns: z
        .array(z.string())
        .describe(
          'The keys of rows, in the order of the SELECT. A name that repeats gets a number: title, title:1.',
        ),
      rows: z
        .array(z.record(z.string(), z.unknown()).describe('One row, by column.'))
        .describe(
          'The rows. Integer columns of the staged tables are numbers. COUNT, SUM of integers, year(), and decimals come as strings, which keeps them exact.',
        ),
      row_count: z.int().describe('How many rows were returned.'),
    }),

    enrichment: {
      source: sourceField,
      retrieved_at: z
        .string()
        .optional()
        .describe(
          'When the announcements were read from USAJOBS. With several datasets, the oldest.',
        ),
      truncated: z.boolean().optional().describe('True when more rows matched than were returned.'),
      shown: z.number().optional().describe('How many rows were returned, when more matched.'),
      cap: z.number().optional().describe('The limit that was applied, when more rows matched.'),
      notice: z.string().optional().describe('What to know about this result.'),
    },

    errors: [
      {
        reason: 'dataset_not_found',
        code: JsonRpcErrorCode.NotFound,
        when: 'The SQL names a table that is not there, or nothing is staged.',
        recovery:
          'Check the table name with usajobs_dataframe_describe; if the dataset is gone, run usajobs_search_history again. Datasets last six hours at most.',
        retryable: false,
        thrownBy: 'service',
      },
      {
        reason: 'invalid_sql',
        code: JsonRpcErrorCode.ValidationError,
        when: 'The SQL has a syntax error, an unknown column, or a value that does not convert.',
        recovery:
          'Fix what the message names; usajobs_dataframe_describe lists the columns, and TRY_CAST handles values that do not convert.',
        retryable: false,
        thrownBy: 'service',
      },
      {
        reason: 'sql_not_allowed',
        code: JsonRpcErrorCode.ValidationError,
        when: 'The SQL is not one SELECT, or uses a file, a setting, a system catalog, or a refused function.',
        recovery:
          'Send one SELECT over the staged tables, without what the message names: no writes, files, settings, or system catalogs.',
        retryable: false,
        thrownBy: 'service',
      },
      {
        reason: 'query_too_heavy',
        code: JsonRpcErrorCode.ValidationError,
        when: 'The query ran for 30 seconds or out of memory, or its result is larger than a call can return.',
        recovery:
          'Aggregate or filter before joining, and join on control_number, so that the query has fewer rows to go through.',
        retryable: false,
        thrownBy: 'service',
      },
      {
        reason: 'sql_busy',
        code: JsonRpcErrorCode.ServiceUnavailable,
        when: 'Other queries kept the SQL engine busy, and this one never started.',
        recovery: 'Wait about half a minute, then repeat the same call.',
        retryable: true,
        thrownBy: 'service',
      },
    ],

    async handler({ limit, sql }, ctx) {
      ctx.enrich({ source: SOURCE });
      const page = pageSize.apply(limit);
      const result = await requireCanvasBridge().query(sql, page.limit, ctx);
      const { columns, retrievedAt, rows, truncated } = result;
      ctx.enrich({
        ...(retrievedAt !== undefined && { retrieved_at: retrievedAt }),
        ...(truncated && { truncated, shown: rows.length, cap: page.limit }),
      });

      const notices = page.notice === undefined ? [] : [page.notice];
      if (truncated) {
        const more = page.limit < MAX_SQL_ROWS ? `raise limit up to ${MAX_SQL_ROWS}, ` : '';
        notices.push(
          `More rows matched. Aggregate, ${more}or page with ORDER BY, LIMIT, and OFFSET.`,
        );
      } else if (rows.length === 0) {
        notices.push(
          'The query returned no rows. Check the WHERE values against usajobs_dataframe_describe.',
        );
      }
      if (notices.length > 0) ctx.enrich.notice(notices.join(' '));

      return { columns, rows, row_count: rows.length };
    },

    format({ columns, row_count, rows }) {
      const text = `**Rows returned:** ${row_count}\n\n${renderSqlTable(columns, rows)}`;
      return [{ type: 'text', text }];
    },
  });
}

/** The tool as it is by default. `lint:mcp` checks exported definitions, not what builds them. */
export const dataframeQueryTool = buildDataframeQueryTool({ clampLimits: true });
