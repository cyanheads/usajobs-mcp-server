/**
 * @fileoverview `usajobs_dataframe_drop`: drops one staged dataset before it expires. Off
 * unless the operator turns it on, since expiry does the same without being asked.
 * @module mcp-server/tools/definitions/dataframe-drop.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { requireCanvasBridge } from '../../../services/canvas-bridge/canvas-bridge.js';

export const dataframeDropTool = tool('usajobs_dataframe_drop', {
  description:
    'Drop the tables a usajobs_search_history call staged. They expire within six hours anyway, so this is only for clearing them sooner.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  sourceUrl:
    'https://github.com/cyanheads/usajobs-mcp-server/blob/main/src/mcp-server/tools/definitions/dataframe-drop.tool.ts',

  input: z.object({
    dataset: z
      .string()
      .max(100)
      .describe(
        'Name of the dataset, from the response of usajobs_search_history. The name of one of its tables drops the whole dataset too.',
      ),
  }),

  output: z.object({
    dataset: z
      .string()
      .describe('Name of the dataset that was dropped, or without one, the name that was given.'),
    dropped: z
      .boolean()
      .describe('Whether a dataset was dropped. False when there was none by that name.'),
  }),

  async handler({ dataset }, ctx) {
    const dropped = await requireCanvasBridge().drop(dataset, ctx);
    return { dataset: dropped ?? dataset, dropped: dropped !== undefined };
  },

  format({ dataset, dropped }) {
    const outcome = dropped ? 'dropped' : 'not found, so nothing was dropped';
    return [{ type: 'text', text: `Dataset ${escapeMarkdownInline(dataset)}: ${outcome}.` }];
  },
});
