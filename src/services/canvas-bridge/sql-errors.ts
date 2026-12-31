/**
 * @fileoverview What can go wrong with a caller's SQL, sorted by what the caller can do about
 * it. The SQL gate and the engine have over a dozen reasons between them. A tool that runs SQL
 * declares the five in {@link SqlReason}.
 * @module services/canvas-bridge/sql-errors
 */

import { DUCKDB_ERROR_REASONS, SQL_GATE_REASONS } from '@cyanheads/mcp-ts-core/canvas';
import {
  McpError,
  notFound,
  serviceUnavailable,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { hideOtherDatasets } from './dataset-name.js';

export type SqlReason =
  'dataset_not_found' | 'invalid_sql' | 'sql_not_allowed' | 'query_too_heavy' | 'sql_busy';

const REJECTIONS: ReadonlyMap<unknown, 'invalid_sql' | 'sql_not_allowed'> = new Map([
  [SQL_GATE_REASONS.invalidSql, 'invalid_sql'],
  [DUCKDB_ERROR_REASONS.sqlParseError, 'invalid_sql'],
  [DUCKDB_ERROR_REASONS.sqlExecutionError, 'invalid_sql'],
  [SQL_GATE_REASONS.nonSelectStatement, 'sql_not_allowed'],
  [SQL_GATE_REASONS.multiStatement, 'sql_not_allowed'],
  [SQL_GATE_REASONS.deniedFunction, 'sql_not_allowed'],
  [SQL_GATE_REASONS.deniedFunctionInPlan, 'sql_not_allowed'],
  [SQL_GATE_REASONS.planOperatorNotAllowed, 'sql_not_allowed'],
  [SQL_GATE_REASONS.systemCatalogAccess, 'sql_not_allowed'],
  [DUCKDB_ERROR_REASONS.sqlReadOnly, 'sql_not_allowed'],
]);

/** An engine message can repeat the whole statement. */
const MAX_MESSAGE_LENGTH = 500;

/**
 * The line of the SQL an engine message is about, with marks under the place. The engine puts it
 * last, so what looks the same further up is a value that the message quotes.
 */
const EXCERPT = /\nLINE \d+: [^\n]*\n *\^+$/;

/** Without GROUP BY, a PIVOT gives a row for each announcement. */
const PIVOT_HINT =
  "A PIVOT has to list the values it makes columns of: PIVOT … ON status IN ('Job canceled', 'Job closed') USING count() GROUP BY open_year.";

/**
 * The error for the caller, from what the canvas threw. Rejections keep the words of the gate
 * or the engine, without the piece of SQL the engine adds. A fault that is neither the caller's
 * nor a lack of memory comes back as it was.
 */
export function toSqlError(error: unknown, sql: string): unknown {
  if (!(error instanceof McpError)) return error;
  const reason = error.data?.reason;
  if (reason === 'missing_table' || reason === 'canvas_not_found') {
    return datasetNotFound(error.data?.tableName, error);
  }
  if (reason === DUCKDB_ERROR_REASONS.queryOutOfMemory) {
    return queryTooHeavy('The query ran out of memory.', error);
  }
  const rejection = REJECTIONS.get(reason);
  if (rejection === undefined) return error;
  if (isPivotWithoutValues(error)) {
    return validationError(
      `${error.message} ${PIVOT_HINT}`,
      { reason: rejection, recovery: { hint: PIVOT_HINT } },
      { cause: error },
    );
  }
  return validationError(
    shorten(hideOtherDatasets(error.message.replace(EXCERPT, '').trimEnd(), sql)),
    { reason: rejection },
    { cause: error },
  );
}

/**
 * Whether the gate refused a PIVOT that doesn't list its values, which is two statements to the
 * engine. The gate tells it from other statements by the hint alone.
 */
function isPivotWithoutValues({ data }: McpError): boolean {
  return JSON.stringify(data?.recovery ?? null).includes('PIVOT');
}

/** The SQL names a table that isn't there, or nothing is staged at all. */
export function datasetNotFound(tableName?: unknown, cause?: unknown): McpError {
  const data = { reason: 'dataset_not_found' satisfies SqlReason };
  if (typeof tableName !== 'string') {
    return notFound('There is no dataset to query.', data, { cause });
  }
  const name = shorten(tableName);
  return notFound(`There is no table ${name}.`, data, { cause, literals: [name] });
}

export function invalidSql(message: string): McpError {
  return validationError(message, { reason: 'invalid_sql' satisfies SqlReason });
}

/** A column or a struct field whose values would be missing from the rows. */
export function nameNotAllowed(name: string): McpError {
  return invalidSql(`The rows can't hold a value called "${name}". Give it another name.`);
}

export function sqlNotAllowed(message: string): McpError {
  return validationError(message, { reason: 'sql_not_allowed' satisfies SqlReason });
}

export function queryTooHeavy(message: string, cause?: unknown): McpError {
  return validationError(message, { reason: 'query_too_heavy' satisfies SqlReason }, { cause });
}

/** The result is more than can be read. What makes it fit is not what makes a query faster. */
export function resultTooLarge(message: string, hint: string, cause?: unknown): McpError {
  return validationError(
    `${message} ${hint}`,
    { reason: 'query_too_heavy' satisfies SqlReason, recovery: { hint } },
    { cause },
  );
}

/** The query never started. `retryAfter` is in seconds. */
export function sqlBusy(retryAfter: unknown, cause: unknown): McpError {
  return serviceUnavailable(
    'Other queries are still running, and this one did not get its turn.',
    { reason: 'sql_busy' satisfies SqlReason, retryAfter },
    { cause },
  );
}

function shorten(message: string): string {
  if (message.length <= MAX_MESSAGE_LENGTH) return message;
  // The cut can fall inside a surrogate pair.
  return `${message.slice(0, MAX_MESSAGE_LENGTH - 1).toWellFormed()}…`;
}
