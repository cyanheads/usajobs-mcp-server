/**
 * @fileoverview Refuses functions whose result isn't in proportion to the staged data, and a few
 * that no query over it needs. It reads the engine's parse of the statement, so quotes, case, and
 * comments around a name make no difference.
 * @module services/canvas-bridge/sql-guard
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import { invalidSql, nameNotAllowed, sqlNotAllowed } from './sql-errors.js';
import { quoteText } from './sql-text.js';

interface Refusal {
  /** A whole sentence about what works in its place. */
  readonly instead?: string;
  /** The one place where it is refused. Unset, it is refused everywhere. */
  readonly only?: 'in FROM' | 'outside FROM';
  readonly why: string;
}

/** An argument sets the size of what these build. For `format` and `printf` it is in the format text. */
const OUT_OF_PROPORTION = 'because a result here has to stay in proportion to the data';

/**
 * Agents reach for these out of habit, to round a share or pad a month, so each says what does the
 * same. With `concat` and not `||`, which Markdown escapes would break.
 */
const FORMATTED: Refusal = {
  why: OUT_OF_PROPORTION,
  instead: "concat(round(x, 1), '%') makes the same text, and strftime(…) formats a date.",
};
const padded = (example: string): Refusal => ({
  why: OUT_OF_PROPORTION,
  instead: `${example} pads a short text.`,
});

const LONG_TEXTS: Refusal = {
  why: 'because it is meant for short texts',
  instead: 'jaro_winkler_similarity(…) compares two texts as well.',
};
const IDLE: Refusal = { why: 'because it only waits' };
/** In FROM these give rows a batch at a time, within the deadline and the row limit. */
const rowSource = (name: string): Refusal => ({
  why: OUT_OF_PROPORTION,
  only: 'outside FROM',
  instead: `It works in FROM: SELECT … FROM ${name}(…).`,
});
/** In FROM these are macros of the engine, which call functions that are refused here. */
const HISTOGRAM_TABLE: Refusal = {
  why: OUT_OF_PROPORTION,
  only: 'in FROM',
  instead: 'histogram(…) works in the SELECT list, where it counts each value.',
};

const REFUSALS: ReadonlyMap<unknown, Refusal> = new Map<string, Refusal>([
  [
    'approx_top_k',
    {
      why: OUT_OF_PROPORTION,
      instead: 'Count with GROUP BY, and take the first with ORDER BY and LIMIT.',
    },
  ],
  ['array_resize', { why: OUT_OF_PROPORTION }],
  ['bitstring', { why: OUT_OF_PROPORTION }],
  ['bitstring_agg', { why: OUT_OF_PROPORTION }],
  ['combine_aggr', { why: OUT_OF_PROPORTION }],
  ['equi_width_bins', { why: OUT_OF_PROPORTION }],
  ['format', FORMATTED],
  ['generate_series', rowSource('generate_series')],
  ['histogram', HISTOGRAM_TABLE],
  ['histogram_values', HISTOGRAM_TABLE],
  ['json_pretty', { why: OUT_OF_PROPORTION }],
  ['list_resize', { why: OUT_OF_PROPORTION }],
  ['lpad', padded("right(concat('00', x), 2)")],
  ['printf', FORMATTED],
  ['range', rowSource('range')],
  ['repeat', { why: OUT_OF_PROPORTION }],
  ['rpad', padded("left(concat(x, '  '), 2)")],
  ['variant_bytes_to_variant', { why: OUT_OF_PROPORTION }],

  ['damerau_levenshtein', LONG_TEXTS],
  ['editdist3', LONG_TEXTS],
  ['levenshtein', LONG_TEXTS],

  ['pg_sleep', IDLE],
  ['sleep_ms', IDLE],

  ['json_serialize_plan', { why: 'because it returns how a query would run, not data' }],
  // The statement in its argument is only text here, so the functions above could hide in it.
  ['query', { why: 'because it runs SQL from a string' }],
  ['to_aggregate_state', { why: 'because it takes the name of a function from a string' }],
]);

/** These take the name of an aggregate as a text. */
const AGGREGATE_CALLERS: ReadonlySet<unknown> = new Set([
  'aggregate',
  'array_aggr',
  'array_aggregate',
  'list_aggr',
  'list_aggregate',
]);

/** CUBE makes two to the power of its columns, so seven columns are too many. */
const MAX_GROUPINGS = 64;

/** The type of a node that changes data. A SELECT can have one in its WITH. */
const WRITE = /^([A-Z]+)_QUERY_NODE$/;

/** Setting this on an object does nothing, so a row or a struct would come back without it. */
const LOST_NAME = '__proto__';

/** What `json_serialize_sql` returns. There are no statements when it isn't all SELECT. */
const treeSchema = z.object({ statements: z.array(z.unknown()).default([]) });

const callSchema = z.object({
  arguments: z.array(
    z.object({
      expression: z.object({
        class: z.string(),
        literal: z.object({ kind: z.string(), text: z.string() }).optional(),
      }),
    }),
  ),
  /** The function's name comes last. */
  qualified_name: z.object({ path: z.array(z.string()) }),
});

/**
 * Checks a caller's SQL before it runs.
 *
 * @returns Whether it is one SELECT. The canvas's gate refuses anything else, and says why.
 * @throws {McpError} `sql_not_allowed`, naming the function, or `invalid_sql`.
 */
export async function checkStatement(
  canvas: CanvasInstance,
  sql: string,
  signal: AbortSignal,
): Promise<boolean> {
  // The engine would read no further, and report an error about SQL the caller didn't send.
  if (sql.includes('\0')) throw invalidSql('The SQL has a NUL character in it.');

  const { rows } = await canvas.query(
    `SELECT json_serialize_sql(${quoteText(sql)})::VARCHAR AS tree`,
    { signal },
  );
  const { statements } = treeSchema.parse(JSON.parse(String(rows[0]?.tree)));
  let groupings = 0;
  for (const { inFrom, node } of nodesOf(statements)) {
    if (Object.entries(node).some(isLostName)) throw nameNotAllowed(LOST_NAME);

    const write = WRITE.exec(String(node.type))?.[1];
    if (write) throw sqlNotAllowed(`${write} is refused here, because a query may only read.`);

    checkCall(node.function_name, inFrom);
    if (AGGREGATE_CALLERS.has(node.function_name)) checkNamedAggregate(node);

    if (Array.isArray(node.group_sets)) groupings += node.group_sets.length;
    if (groupings > MAX_GROUPINGS) {
      throw sqlNotAllowed(
        `A query may group in ${MAX_GROUPINGS} ways, and this one has more. Name the ones you need with GROUPING SETS.`,
      );
    }
  }
  return statements.length === 1;
}

function checkCall(name: unknown, inFrom: boolean): void {
  const refusal = REFUSALS.get(name);
  if (!refusal || refusal.only === (inFrom ? 'outside FROM' : 'in FROM')) return;
  const { instead, why } = refusal;
  throw sqlNotAllowed(
    `${name}() is refused here, ${why}.${instead === undefined ? '' : ` ${instead}`}`,
  );
}

/**
 * Checks the aggregate that a call names in a text. The engine takes any constant expression for
 * the name, so what isn't a plain text is refused.
 */
function checkNamedAggregate(node: unknown): void {
  const { arguments: args, qualified_name } = callSchema.parse(node);
  // What is before a dot can be a schema or the list itself, and the name comes second or first.
  const isDotted = qualified_name.path.length > 1;
  for (const { expression } of args.slice(isDotted ? 0 : 1, 2)) {
    if (expression.literal?.kind === 'STRING') {
      checkCall(expression.literal.text.toLowerCase(), false);
    } else if (!isDotted || !['COLUMN_REF', 'CONSTANT'].includes(expression.class)) {
      throw notPlainName(qualified_name.path.at(-1) ?? '');
    }
  }
}

function notPlainName(caller: string): McpError {
  const name = caller.toLowerCase();
  return sqlNotAllowed(
    `${name}() is refused here unless the name of its aggregate is a plain text, as in ${name}(x, 'sum').`,
  );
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
