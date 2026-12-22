/**
 * @fileoverview This server's own environment variables. They are read twice: once before
 * `createApp()`, for what the tool list depends on, and once in `setup()`, where a bad value
 * can still be reported through the framework's startup banner.
 * @module config/server-config
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig, resetConfig } from '@cyanheads/mcp-ts-core/config';

const ServerConfigSchema = z.object({
  cacheDir: z
    .string()
    .optional()
    .describe('Keep the copy of open announcements here, not in the user cache directory.'),
  clampLimits: z
    .stringbool()
    .default(true)
    .describe('Serve a limit above the cap at the cap, instead of rejecting it.'),
  dataframeDrop: z
    .stringbool()
    .default(false)
    .describe('Offer the tool that drops a staged dataset before it expires.'),
});

export type ServerConfig = z.infer<typeof ServerConfigSchema>;

const ENV_VARS = {
  cacheDir: 'USAJOBS_CACHE_DIR',
  clampLimits: 'USAJOBS_CLAMP_LIMITS',
  dataframeDrop: 'USAJOBS_DATAFRAME_DROP_ENABLED',
} as const satisfies Record<keyof ServerConfig, string>;

/** The framework's variable for its SQL canvas: `duckdb` or `none`. */
const CANVAS_VAR = 'CANVAS_PROVIDER_TYPE';

/** An invalid value reads as the default here, and stops startup in {@link getServerConfig}. */
const ToolGatesSchema = z.object({
  canvasProvider: z.string().optional(),
  clampLimits: ServerConfigSchema.shape.clampLimits.catch(true),
  dataframeDrop: ServerConfigSchema.shape.dataframeDrop.catch(false),
});

/** The settings that shape the tool list and its schemas. */
export interface ToolGates extends Pick<ServerConfig, 'clampLimits' | 'dataframeDrop'> {
  /** Whether history results are staged as SQL tables. */
  canvas: boolean;
}

/**
 * Reads the settings that tool definitions are built from. Safe before `createApp()`: it loads
 * `.env` and never throws.
 *
 * SQL is on unless it was turned off. The framework's own default is the other way round, so
 * this also sets its variable where nobody has.
 */
export function readToolGates(): ToolGates {
  const { canvasProvider, ...gates } = parseEnvConfig(ToolGatesSchema, {
    ...ENV_VARS,
    canvasProvider: CANVAS_VAR,
  });
  if (canvasProvider === undefined) {
    process.env[CANVAS_VAR] = 'duckdb';
    resetConfig();
  }
  return { ...gates, canvas: canvasProvider !== 'none' };
}

/**
 * Reads every setting. Call it in `setup()`, where the error becomes the startup banner.
 *
 * @throws {McpError} `ConfigurationError` naming each invalid variable.
 */
export function getServerConfig(): ServerConfig {
  return parseEnvConfig(ServerConfigSchema, ENV_VARS);
}
