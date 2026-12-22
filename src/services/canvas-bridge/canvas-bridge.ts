/**
 * @fileoverview The results of history searches as SQL tables. A tenant's datasets share one
 * canvas, each under a name that only the caller who staged it is given. Without authentication
 * every HTTP caller is the same tenant.
 * @module services/canvas-bridge/canvas-bridge
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { CanvasInstance, DataCanvas } from '@cyanheads/mcp-ts-core/canvas';
import { configurationError } from '@cyanheads/mcp-ts-core/errors';
import type { Applied } from '../../mcp-server/tools/shared/attribution.js';
import type { Announcement } from '../announcements/announcement.js';
import { messageOf } from '../message-of.js';
import type { CodeNames } from '../reference/code-names.js';
import { namesDataset, newDatasetName, toDatasetName } from './dataset-name.js';
import {
  createTables,
  DATASET_TTL_MS,
  type Dataset,
  dropDataset,
  dropTables,
  forgetDatasets,
  listDatasets,
  makeRoom,
  saveDataset,
} from './dataset-store.js';
import { datasetNotFound } from './sql-errors.js';
import { MAX_SQL_ROWS, type SqlRows, SqlRunner } from './sql-query.js';

export interface HistoryResult {
  names: CodeNames;
  /** ISO 8601, UTC: when the oldest page behind it was read. */
  retrievedAt: string;
  /** Every match, not one page. */
  rows: readonly Announcement[];
  /** The call's `applied`, kept with the dataset for describe. */
  scope: Applied;
}

/** What the caller of a history search is told about its dataset. */
export type StagedDataset = Pick<Dataset, 'expiresAt' | 'name' | 'tables'>;

export interface SqlResult extends SqlRows {
  /** When the oldest of the datasets it names was read from USAJOBS. */
  retrievedAt: string | undefined;
}

export class CanvasBridge {
  readonly #canvas: DataCanvas;
  readonly #runner = new SqlRunner();

  constructor(canvas: DataCanvas) {
    this.#canvas = canvas;
  }

  /** Undefined when staging failed, which is logged. Only the caller's own cancellation is thrown. */
  async stage(result: HistoryResult, ctx: Context): Promise<StagedDataset | undefined> {
    const name = newDatasetName();
    let canvas: CanvasInstance | undefined;
    try {
      canvas = await this.#canvas.acquireShared(ctx, { onReplace: () => forgetDatasets(ctx) });
      const tables = await createTables(canvas, name, result, ctx.signal);
      await makeRoom(canvas, tables, ctx);
      const now = Date.now();
      const expiresAt = new Date(now + DATASET_TTL_MS).toISOString();
      // Last, so that nobody finds a dataset before it is whole.
      await saveDataset(
        {
          canvasId: canvas.canvasId,
          createdAt: new Date(now).toISOString(),
          expiresAt,
          name,
          retrievedAt: result.retrievedAt,
          scope: result.scope,
          tables,
        },
        ctx,
      );
      return { expiresAt, name, tables };
    } catch (error) {
      // What can't be dropped here goes when its six hours are over.
      if (canvas) await dropTables(canvas, name).catch(() => undefined);
      ctx.signal.throwIfAborted();
      ctx.log.warning('A history result could not be staged as SQL tables.', {
        error: messageOf(error),
        announcements: result.rows.length,
      });
      return;
    }
  }

  /** The dataset by its name or the name of one of its tables. Undefined says nothing about why. */
  async describe(name: string, ctx: Context): Promise<Dataset | undefined> {
    return (await this.#find(name, ctx))?.dataset;
  }

  /**
   * Drops the dataset by its name or the name of one of its tables, and returns its name.
   * Undefined when there is none.
   */
  async drop(name: string, ctx: Context): Promise<string | undefined> {
    const found = await this.#find(name, ctx);
    if (!found) return;
    await dropDataset(found.canvas, found.dataset, ctx);
    return found.dataset.name;
  }

  /**
   * Runs one SELECT over the staged tables and returns up to `limit` of its rows.
   *
   * @throws {McpError} One of `SqlReason`, or `DatabaseError` for a fault of the engine.
   */
  async query(sql: string, limit: number, ctx: Context): Promise<SqlResult> {
    const canvas = await this.#liveCanvas(ctx);
    if (!canvas) throw datasetNotFound();
    const datasets = await listDatasets(canvas, ctx);
    const result = await this.#runner.run(canvas, sql, limit, ctx.signal);
    const [retrievedAt] = datasets
      .filter(({ name }) => namesDataset(sql, name))
      .map((dataset) => dataset.retrievedAt)
      .sort();
    return { ...result, retrievedAt };
  }

  /** Turns away waiting queries. The canvas is the framework's to close. */
  dispose(): void {
    this.#runner.dispose();
  }

  async #find(text: string, ctx: Context) {
    const name = toDatasetName(text);
    const canvas = await this.#liveCanvas(ctx);
    if (!canvas) return;
    const datasets = await listDatasets(canvas, ctx);
    const dataset = datasets.find((candidate) => candidate.name === name);
    return dataset && { canvas, dataset };
  }

  /** The tenant's canvas, if there is one. Only staging creates it. */
  #liveCanvas(ctx: Context): Promise<CanvasInstance | undefined> {
    return this.#canvas.acquireShared(ctx, {
      create: false,
      onReplace: () => forgetDatasets(ctx),
    });
  }
}

let bridge: CanvasBridge | undefined;

/**
 * @param canvas - The framework's canvas, which is undefined when SQL is turned off.
 * @param rowLimit - The most rows the canvas gives a query, a setting of the framework.
 * @throws {McpError} `ConfigurationError` when the tools could ask for more than that.
 */
export function initCanvasBridge(canvas: DataCanvas | undefined, rowLimit: number): void {
  if (canvas && rowLimit < MAX_SQL_ROWS) {
    throw configurationError(
      `CANVAS_DEFAULT_ROW_LIMIT is ${rowLimit}, but a SQL query here can ask for ${MAX_SQL_ROWS} rows. Set it to ${MAX_SQL_ROWS} or more, or leave it unset.`,
    );
  }
  bridge = canvas && new CanvasBridge(canvas);
}

/** The bridge, or undefined when SQL is turned off. */
export function getCanvasBridge(): CanvasBridge | undefined {
  return bridge;
}

/** The bridge, for the tools that are listed only when SQL is turned on. */
export function requireCanvasBridge(): CanvasBridge {
  if (!bridge) throw new Error('CanvasBridge is not initialized. Call initCanvasBridge() first.');
  return bridge;
}

export function disposeCanvasBridge(): void {
  bridge?.dispose();
  bridge = undefined;
}
