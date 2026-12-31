#!/usr/bin/env node
/**
 * @fileoverview usajobs-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { getServerConfig, readToolGates } from '@/config/server-config.js';
import { buildInstructions } from '@/mcp-server/server-instructions.js';
import { buildToolDefinitions } from '@/mcp-server/tools/definitions/index.js';
import { disposeCanvasBridge, initCanvasBridge } from '@/services/canvas-bridge/canvas-bridge.js';
import {
  disposeOpeningsSnapshot,
  initOpeningsSnapshot,
} from '@/services/openings/openings-snapshot.js';
import { disposeTextStore, initTextStore } from '@/services/openings/text-store.js';
import { disposeCodeLists, initCodeLists } from '@/services/reference/code-lists.js';
import { disposeUsajobsClient, initUsajobsClient } from '@/services/usajobs/usajobs-client.js';
import { disposeWindowStore, initWindowStore } from '@/services/windows/window-store.js';

const gates = readToolGates();

await createApp({
  name: 'usajobs-mcp-server',
  title: 'usajobs-mcp-server',
  instructions: buildInstructions(gates),
  tools: buildToolDefinitions(gates),
  skills: 'skills',
  // No tool asks the caller for input mid-call, so any instance can serve any request.
  sessionMode: 'stateless',
  // Sends nothing unless the user turns usage reports on.
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  setup(core) {
    // Stops startup on a bad value, which the gates above read as the default.
    const { cacheDir } = getServerConfig();
    const client = initUsajobsClient(core.config.mcpServerVersion);
    initCodeLists(client);
    initWindowStore(client);
    initTextStore(client);
    initOpeningsSnapshot(client, cacheDir).start(core.config.mcpTransportType);
    initCanvasBridge(core.canvas, core.config.canvas.defaultRowLimit);
  },
  async teardown() {
    disposeCanvasBridge();
    // The client last: what the others are loading waits in its queue.
    await disposeOpeningsSnapshot();
    await disposeCodeLists();
    disposeWindowStore();
    disposeTextStore();
    disposeUsajobsClient();
  },
});
