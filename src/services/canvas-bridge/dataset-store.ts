/**
 * @fileoverview A tenant's datasets on its canvas: the four tables of each, a record of it in
 * `ctx.state`, its expiry, and the ceiling on all of them together.
 * @module services/canvas-bridge/dataset-store
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import type { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { appliedField } from '../../mcp-server/tools/shared/attribution.js';
import type { HistoryResult } from './canvas-bridge.js';
import { DATASET_TABLES } from './dataset-tables.js';

/** How long a dataset lasts, however much it is used. */
export const DATASET_TTL_MS = 6 * 60 * 60_000;

/**
 * The canvas drops a table six hours after its last use, and it can be used until the dataset
 * expires. Until then a record has to be there, for the tables to be dropped by.
 */
const RECORD_TTL_SECONDS = (2 * DATASET_TTL_MS) / 1000;

/**
 * What a tenant's datasets may come to. A cached search costs no request to USAJOBS, so without
 * a ceiling one caller in a loop could fill the canvas, and then the disk it spills to. This
 * many rows take under 300 MB of the canvas's default 1 GB.
 */
const MAX_DATASETS = 200;
const MAX_ROWS = 2_000_000;

const RECORDS = 'dataset/';

const datasetSchema = z.object({
  /** The canvas its tables are on. A record can outlive that by a moment, when a new one replaces it. */
  canvasId: z.string(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  name: z.string(),
  retrievedAt: z.iso.datetime(),
  scope: appliedField,
  tables: z.array(z.object({ name: z.string(), rows: z.int() })),
});

/** What is kept about a dataset. Times are ISO 8601, UTC. */
export type Dataset = z.infer<typeof datasetSchema>;

/** Creates a dataset's tables, one after the other. If one fails, those before it stay. */
export async function createTables(
  canvas: CanvasInstance,
  name: string,
  result: HistoryResult,
  signal: AbortSignal,
): Promise<Dataset['tables']> {
  const tables: Dataset['tables'] = [];
  for (const { columns, suffix, toRows } of DATASET_TABLES) {
    const { rowCount, tableName } = await canvas.registerTable(
      `${name}_${suffix}`,
      toRows(result),
      {
        schema: columns.map(({ name, type }) => ({
          name,
          type,
          nullable: name !== 'control_number',
        })),
        signal,
        ttlMs: DATASET_TTL_MS,
      },
    );
    tables.push({ name: tableName, rows: rowCount });
  }
  return tables;
}

export async function dropTables(canvas: CanvasInstance, name: string): Promise<void> {
  await Promise.all(DATASET_TABLES.map(({ suffix }) => dropTable(canvas, `${name}_${suffix}`)));
}

async function dropTable(canvas: CanvasInstance, name: string): Promise<void> {
  try {
    await canvas.drop(name);
  } catch (error) {
    // Every call clears out what has expired, so another can get to a table first.
    if (!(error instanceof McpError) || error.data?.reason !== 'missing_table') throw error;
  }
}

export async function saveDataset(dataset: Dataset, ctx: Context): Promise<void> {
  await ctx.state.set(RECORDS + dataset.name, dataset, { ttl: RECORD_TTL_SECONDS });
}

/** The record goes first, so that no dataset is ever listed without its tables. */
export async function dropDataset(
  canvas: CanvasInstance,
  { name }: Dataset,
  ctx: Context,
): Promise<void> {
  await ctx.state.delete(RECORDS + name);
  await dropTables(canvas, name);
}

/** What is on this canvas, oldest first. Drops what has expired. */
export async function listDatasets(canvas: CanvasInstance, ctx: Context): Promise<Dataset[]> {
  const now = new Date().toISOString();
  const live: Dataset[] = [];
  for (const { value } of await listRecords(ctx)) {
    const dataset = datasetSchema.parse(value);
    if (dataset.canvasId === canvas.canvasId && dataset.expiresAt > now) live.push(dataset);
    else await dropDataset(canvas, dataset, ctx);
  }
  return live.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

/**
 * Drops the oldest datasets until one more fits. Searches that end at the same moment don't
 * count each other, so they can go over by their own rows until the next one.
 */
export async function makeRoom(
  canvas: CanvasInstance,
  tables: Dataset['tables'],
  ctx: Context,
): Promise<void> {
  const datasets = await listDatasets(canvas, ctx);
  let count = datasets.length + 1;
  let rows = datasets.reduce((sum, dataset) => sum + countRows(dataset.tables), countRows(tables));
  for (const oldest of datasets) {
    if (count <= MAX_DATASETS && rows <= MAX_ROWS) return;
    await dropDataset(canvas, oldest, ctx);
    count -= 1;
    rows -= countRows(oldest.tables);
  }
}

/** Clears the records of a canvas that is gone, and its tables with it. */
export async function forgetDatasets(ctx: Context): Promise<void> {
  const records = await listRecords(ctx);
  if (records.length > 0) await ctx.state.deleteMany(records.map(({ key }) => key));
}

function countRows(tables: Dataset['tables']): number {
  return tables.reduce((sum, { rows }) => sum + rows, 0);
}

async function listRecords(ctx: Context): Promise<{ key: string; value: unknown }[]> {
  const records: { key: string; value: unknown }[] = [];
  let cursor: string | undefined;
  do {
    const page = await ctx.state.list(RECORDS, cursor === undefined ? {} : { cursor });
    records.push(...page.items);
    cursor = page.cursor;
  } while (cursor !== undefined);
  return records;
}
