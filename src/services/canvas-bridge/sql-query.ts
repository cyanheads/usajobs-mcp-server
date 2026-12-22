/**
 * @fileoverview Runs callers' SELECTs, a few at a time and each for a limited time.
 * @module services/canvas-bridge/sql-query
 */

import type { CanvasInstance, QueryResult } from '@cyanheads/mcp-ts-core/canvas';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import { Deadline } from '../usajobs/deadline.js';
import { readRows } from './result-size.js';
import { nameNotAllowed, queryTooHeavy, sqlBusy, toSqlError } from './sql-errors.js';
import { checkStatement } from './sql-guard.js';

/** The most rows a query can ask for. */
export const MAX_SQL_ROWS = 1000;

/** How long a query may run, and how long it may wait for its turn. */
const RUN_BUDGET_MS = 30_000;
const WAIT_BUDGET_MS = 20_000;

/**
 * A running query holds one of the four threads Node has for disk, DNS, and the engine. Four
 * heavy queries at once stopped all of those until the queries ended.
 */
const MAX_CONCURRENT = 2;
const MAX_WAITING = 100;

export interface SqlRows {
  /** The keys of `rows`, in the order of the SELECT. */
  columns: string[];
  rows: Record<string, unknown>[];
  /** Whether more rows matched than were asked for. */
  truncated: boolean;
}

export class SqlRunner {
  readonly #turns = createPacer({
    name: 'usajobs-sql',
    maxConcurrent: MAX_CONCURRENT,
    maxQueueDepth: MAX_WAITING,
  });

  /**
   * Runs one SELECT and returns up to `limit` of its rows, which is {@link MAX_SQL_ROWS} at most.
   *
   * @throws {McpError} One of `SqlReason`, or `DatabaseError` for a fault of the engine.
   */
  async run(
    canvas: CanvasInstance,
    sql: string,
    limit: number,
    caller: AbortSignal,
  ): Promise<SqlRows> {
    // A second clock, beside the one that interrupts a query. While it plans, the engine can't
    // be interrupted. The caller still gets an answer then, and the query keeps its turn until
    // the engine is done with it.
    using deadline = new Deadline(caller, WAIT_BUDGET_MS + RUN_BUDGET_MS);
    try {
      const result = await deadline.waitFor(
        this.#turns.run(() => runInterruptibly(canvas, sql, limit, caller), {
          maxWaitMs: WAIT_BUDGET_MS,
          signal: caller,
        }),
      );
      return {
        columns: toRowKeys(result),
        rows: result.rows,
        truncated: result.truncated ?? false,
      };
    } catch (error) {
      if (deadline.expired) throw outOfTime(error);
      if (error instanceof McpError && error.data?.reason === 'pacer_shed') {
        throw sqlBusy(error.data.retryAfter, error);
      }
      throw error;
    }
  }

  /** Turns away the queries that are still waiting. */
  dispose(): void {
    this.#turns.dispose();
  }
}

async function runInterruptibly(
  canvas: CanvasInstance,
  sql: string,
  limit: number,
  caller: AbortSignal,
): Promise<QueryResult> {
  using deadline = new Deadline(caller, RUN_BUDGET_MS);
  const { signal } = deadline;
  try {
    if (await checkStatement(canvas, sql, signal)) {
      return await readRows(canvas, sql, limit, signal);
    }
    // The canvas refuses what isn't one SELECT, and says why.
    return await canvas.query(sql, { denySystemCatalogs: true, rowLimit: limit, signal });
  } catch (error) {
    caller.throwIfAborted();
    throw deadline.expired ? outOfTime(error) : toSqlError(error, sql);
  }
}

function outOfTime(cause: unknown): McpError {
  return queryTooHeavy(`The query was stopped after ${RUN_BUDGET_MS / 1000} seconds.`, cause);
}

/**
 * The key of each column in the rows. The engine calls the second `title` `title:1`.
 *
 * @throws {McpError} `invalid_sql` when a column has no key of its own, because its values are
 * then missing from the rows.
 */
function toRowKeys({ columns, rows: [first] }: QueryResult): string[] {
  const seen = new Map<string, number>();
  const keys = columns.map((column) => {
    const repeats = seen.get(column) ?? 0;
    seen.set(column, repeats + 1);
    return repeats === 0 ? column : `${column}:${repeats}`;
  });
  const lost =
    first && keys.find((key, index) => !Object.hasOwn(first, key) || keys.indexOf(key) < index);
  if (lost === undefined) return keys;
  throw nameNotAllowed(lost);
}
