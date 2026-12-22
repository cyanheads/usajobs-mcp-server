/**
 * @fileoverview The tool list handed to `createApp()`. A tool whose gate is off stays in it as
 * disabled: clients don't see it, and the HTTP landing page says what would turn it on.
 * @module mcp-server/tools/definitions/index
 */

import { type DisabledMetadata, disabledTool } from '@cyanheads/mcp-ts-core/tools';
import type { ToolGates } from '../../../config/server-config.js';
import { dataframeDescribeTool } from './dataframe-describe.tool.js';
import { dataframeDropTool } from './dataframe-drop.tool.js';
import { buildDataframeQueryTool } from './dataframe-query.tool.js';
import { getAnnouncementTool } from './get-announcement.tool.js';
import { buildListReferenceTool } from './list-reference.tool.js';
import { buildSearchHistoryTool } from './search-history.tool.js';
import { buildSearchOpeningsTool } from './search-openings.tool.js';

const NO_CANVAS: DisabledMetadata = {
  reason: 'SQL over history results is turned off in this deployment.',
  hint: 'CANVAS_PROVIDER_TYPE=duckdb',
};

const NO_DROP: DisabledMetadata = {
  reason: 'Dropping datasets is turned off in this deployment. They expire within six hours.',
  hint: 'USAJOBS_DATAFRAME_DROP_ENABLED=true',
};

/** Every tool, in the order clients list them. */
export function buildToolDefinitions(gates: ToolGates) {
  const { canvas, dataframeDrop } = gates;
  const queryTool = buildDataframeQueryTool(gates);
  return [
    buildSearchOpeningsTool(gates),
    getAnnouncementTool,
    buildSearchHistoryTool(gates),
    buildListReferenceTool(gates),
    canvas ? dataframeDescribeTool : disabledTool(dataframeDescribeTool, NO_CANVAS),
    canvas ? queryTool : disabledTool(queryTool, NO_CANVAS),
    canvas && dataframeDrop
      ? dataframeDropTool
      : disabledTool(dataframeDropTool, canvas ? NO_DROP : NO_CANVAS),
  ];
}
