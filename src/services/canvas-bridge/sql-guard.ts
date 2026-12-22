/**
 * @fileoverview Refuses the few functions that a canvas with many callers can't afford, beyond
 * those the framework's SQL gate refuses. It reads the engine's parse of the statement, so
 * quotes, case, and comments around a name make no difference.
 * @module services/canvas-bridge/sql-guard
 */

import type { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import { invalidSql, nameNotAllowed, sqlNotAllowed } from './sql-errors.js';

/**
 * One argument sets the size of what these build; for `format` and `printf` it is in the format
 * text. A short query could ask for any amount of memory, and every other query would wait.
 */
const UNBOUNDED = 'because nothing limits the size of what it builds';

const REFUSALS: ReadonlyMap<unknown, string> = new Map([
  ['array_resize', UNBOUNDED],
  ['bitstring', UNBOUNDED],
  ['equi_width_bins', UNBOUNDED],
  ['generate_series', UNBOUNDED],
  ['list_resize', UNBOUNDED],
  ['lpad', UNBOUNDED],
  ['range', UNBOUNDED],
  ['repeat', UNBOUNDED],
  ['rpad', UNBOUNDED],
  ['format', UNBOUNDED],
  ['printf', UNBOUNDED],
  ['json_serialize_plan', 'because it returns how a query would run, not data'],
  // The statement in its argument is only text here, so the functions above could hide in it.
  ['query', 'because it runs SQL from a string'],
]);

/** In FROM these give rows a batch at a time, which the deadline and the row limit do stop. */
const ROW_SOURCES: ReadonlySet<unknown> = new Set(['generate_series', 'range']);

/** Setting this on an object does nothing, so a row or a struct would come back without it. */
const LOST_NAME = '__proto__';

/**
 * Checks a caller's SQL before it runs. Anything the engine can't parse as a SELECT passes,
 * because the canvas's gate refuses that itself and says why.
 *
 * @throws {McpError} `sql_not_allowed`, naming the function, or `invalid_sql`.
 */
export async function assertAllowed(
  canvas: CanvasInstance,
  sql: string,
  signal: AbortSignal,
): Promise<void> {
  // The engine would read no further, and report an error about SQL the caller didn't send.
  if (sql.includes('\0')) throw invalidSql('The SQL has a NUL character in it.');

  const literal = `'${sql.replaceAll("'", "''")}'`;
  const { rows } = await canvas.query(`SELECT json_serialize_sql(${literal})::VARCHAR AS tree`, {
    signal,
  });
  for (const { inFrom, node } of nodesOf(JSON.parse(String(rows[0]?.tree)))) {
    if (Object.entries(node).some(isLostName)) throw nameNotAllowed(LOST_NAME);

    const { function_name: name } = node;
    const reason = REFUSALS.get(name);
    if (reason === undefined || (inFrom && ROW_SOURCES.has(name))) continue;
    const advice = ROW_SOURCES.has(name) ? ` It works in FROM: SELECT … FROM ${name}(…).` : '';
    throw sqlNotAllowed(`${name}() is refused here, ${reason}.${advice}`);
  }
}

/** Whether an entry of a node is that name. The text of a constant can be anything. */
function isLostName([key, value]: readonly [string, unknown]): boolean {
  return value === LOST_NAME && key !== 'text';
}

/** Every object in the parse tree, and whether it is the function that a FROM reads. */
function* nodesOf(
  tree: unknown,
): Generator<{ inFrom: boolean; node: Readonly<Record<string, unknown>> }> {
  const waiting = [{ inFrom: false, value: tree }];
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    const { inFrom, value } = next;
    if (typeof value !== 'object' || value === null) continue;
    const node = value as Readonly<Record<string, unknown>>;
    yield { inFrom, node };
    for (const [key, child] of Object.entries(node)) {
      waiting.push({ inFrom: node.type === 'TABLE_FUNCTION' && key === 'function', value: child });
    }
  }
}
