/**
 * @fileoverview `usajobs_dataframe_describe`: the tables and columns of one staged dataset. It
 * has no listing of datasets, because over HTTP without authentication that would hand every
 * caller the names of everyone's.
 * @module mcp-server/tools/definitions/dataframe-describe.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { requireCanvasBridge } from '../../../services/canvas-bridge/canvas-bridge.js';
import { columnsOf } from '../../../services/canvas-bridge/dataset-tables.js';
import { appliedField, renderApplied, SOURCE, sourceField } from '../shared/attribution.js';
import { renderTable } from '../shared/markdown-table.js';

export const dataframeDescribeTool = tool('usajobs_dataframe_describe', {
  description:
    'List the tables a usajobs_search_history call staged, with columns, types, and row counts. Pass the dataset name from that response.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  sourceUrl:
    'https://github.com/cyanheads/usajobs-mcp-server/blob/main/src/mcp-server/tools/definitions/dataframe-describe.tool.ts',

  input: z.object({
    dataset: z
      .string()
      .max(100)
      .describe(
        'Name of the dataset, from the response of usajobs_search_history. The name of one of its tables works too.',
      ),
  }),

  output: z.object({
    dataset: z.string().describe('Name of the dataset.'),
    created_at: z.string().describe('When it was staged.'),
    expires_at: z
      .string()
      .describe(
        'When it is dropped at the latest. It goes earlier if newer datasets need the room.',
      ),
    retrieved_at: z
      .string()
      .describe(
        'When its announcements were read from USAJOBS. If they were read at different times, the earliest.',
      ),
    scope: appliedField.describe(
      'The filters of the search that staged it, by parameter name. The tables hold every announcement that matched.',
    ),
    tables: z
      .array(
        z
          .object({
            name: z.string().describe('Name to use in SQL.'),
            row_count: z.int().describe('How many rows it has.'),
            columns: z
              .array(
                z
                  .object({
                    name: z.string().describe('Name of the column.'),
                    type: z.string().describe('Its DuckDB type.'),
                    description: z.string().describe('What it holds.'),
                  })
                  .describe('One column.'),
              )
              .describe('Its columns, in order.'),
          })
          .describe('One table.'),
      )
      .describe('Its tables. They join on control_number.'),
  }),

  enrichment: { source: sourceField },

  errors: [
    {
      reason: 'dataset_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'There is no such dataset, or it is gone.',
      recovery:
        'Run usajobs_search_history again and use the dataset name it returns; datasets last six hours at most.',
      retryable: false,
    },
  ],

  async handler({ dataset: name }, ctx) {
    ctx.enrich({ source: SOURCE });
    const dataset = await requireCanvasBridge().describe(name, ctx);
    if (!dataset) throw ctx.fail('dataset_not_found', `There is no dataset "${name}".`);
    return {
      dataset: dataset.name,
      created_at: dataset.createdAt,
      expires_at: dataset.expiresAt,
      retrieved_at: dataset.retrievedAt,
      scope: dataset.scope,
      tables: dataset.tables.map(({ name: table, rows }) => ({
        name: table,
        row_count: rows,
        columns: columnsOf(table).map(({ description, name: column, type }) => ({
          name: column,
          type,
          description,
        })),
      })),
    };
  },

  format({ created_at, dataset, expires_at, retrieved_at, scope, tables }) {
    const text = [
      [
        `**Dataset:** \`${dataset}\``,
        `- Staged: ${created_at}`,
        `- Expires: ${expires_at}, or earlier`,
        `- Read from USAJOBS: ${retrieved_at}`,
      ].join('\n'),
      renderApplied(scope),
      ...tables.map(({ columns, name, row_count }) =>
        renderTable(`\`${name}\` (${row_count} rows)`, columns, {
          Column: (column) => column.name,
          Type: (column) => column.type,
          Description: (column) => column.description,
        }),
      ),
    ].join('\n\n');
    return [{ type: 'text', text }];
  },
});
