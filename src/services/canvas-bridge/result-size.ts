/**
 * @fileoverview Keeps the result of a caller's SQL to a size that a call can return. The engine
 * adds up the size of the rows as it makes them, and ends the query when it is too much, before
 * any of them is read.
 * @module services/canvas-bridge/result-size
 */

import { z } from '@cyanheads/mcp-ts-core';
import {
  type CanvasInstance,
  type QueryResult,
  quoteIdentifier,
} from '@cyanheads/mcp-ts-core/canvas';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { nameNotAllowed, resultTooLarge, sqlNotAllowed } from './sql-errors.js';
import { quoteText } from './sql-text.js';

/** The most a result may hold. A thousand rows of every announcement column come to about 1 MB. */
const MAX_BYTES = 10_000_000;

/** Far more than all the staged tables have together. */
const MAX_COLUMNS = 1000;

/** Keeps the SQL that measures a row short. */
const MAX_INNER_LISTS = 50;
const LISTS: ReadonlySet<string> = new Set(['ARRAY', 'LIST', 'MAP']);

/** What a value counts for beside its text: about what a number or a date takes as JSON. */
const VALUE_BYTES = 16;

/** What the engine's error says when it ended a query for its size. */
const SIZE_ERROR = 'The result is too large to read.';

/** A type, as the engine's parser reads its name. */
const typeSchema = z.object({
  /** The name of a column, a struct's field, or a union's member. */
  alias: z.string(),
  /** What it is made of. The labels of an ENUM and the length of an array are in here as well. */
  get children(): z.ZodDefault<z.ZodArray<typeof typeSchema>> {
    return z.array(typeSchema).default([]);
  },
  type_name: z.string().default(''),
});
type Type = z.infer<typeof typeSchema>;

/** A parsed `SELECT NULL::…, NULL::…`. Without statements when the engine couldn't read it. */
const typesSchema = z.object({
  statements: z
    .tuple([
      z.object({
        node: z.object({ select_list: z.array(z.object({ type_expr: typeSchema })) }),
      }),
    ])
    .optional(),
});

/** What the values at one place of a row come to. */
interface Size {
  /** The bytes that each of them takes, whatever it is. */
  readonly fixed: number;
  /** SQL for the bytes of what is in lists inside them, for all of them together. */
  readonly inLists: readonly string[];
  /** SQL for the bytes of the text of one of them. NULL when there is no value. */
  readonly text: readonly string[];
}

/** One place in a row: a column, the items of a list, or a field of either. */
interface Place {
  /** SQL for a list of all the values there. In no list, SQL for the value. */
  readonly all: string;
  readonly inList: boolean;
  /** SQL for one value, inside a function that goes through `all`. In no list, the same as `all`. */
  readonly one: string;
}

/**
 * Runs one SELECT and reads up to `limit` of its rows. The rows, their order, and the names of
 * the columns are those of the SQL by itself.
 *
 * @throws {McpError} `query_too_heavy` when the result is too large, `sql_not_allowed` when
 * nothing can tell its size, and the canvas's own errors.
 */
export async function readRows(
  canvas: CanvasInstance,
  sql: string,
  limit: number,
  signal: AbortSignal,
): Promise<QueryResult> {
  const columns = await readColumns(canvas, sql, signal);
  let result: QueryResult;
  try {
    result = await canvas.query(withLimits(sql, columns, limit), {
      denySystemCatalogs: true,
      rowLimit: limit,
      signal,
    });
  } catch (error) {
    if (error instanceof McpError && error.message.endsWith(SIZE_ERROR)) throw tooLarge(error);
    throw error;
  }
  // A character can take six bytes as JSON, which the engine has no cheap way to count.
  if (Buffer.byteLength(JSON.stringify(result.rows)) > MAX_BYTES) throw tooLarge();
  return { ...result, columns: rowKeys(columns, result.rows[0]) };
}

/**
 * The canvas has already numbered repeated names, so a generated key and a literal alias
 * can look identical. Start with the aliases from DESCRIBE to identify the lost key.
 *
 * @throws {McpError} `invalid_sql` if any column's value would be missing from the rows.
 */
function rowKeys(columns: Type[], first: QueryResult['rows'][number] | undefined): string[] {
  const seen = new Map<string, number>();
  const assigned = new Set<string>();
  return columns.map(({ alias }) => {
    const repeats = seen.get(alias) ?? 0;
    seen.set(alias, repeats + 1);
    const key = repeats === 0 ? alias : `${alias}:${repeats}`;
    if (first && (!Object.hasOwn(first, key) || assigned.has(key))) throw nameNotAllowed(key);
    assigned.add(key);
    return key;
  });
}

function tooLarge(cause?: unknown): McpError {
  return resultTooLarge(
    'A result may hold 10 MB, and this one is larger.',
    'Select fewer columns, lower limit, or shorten long text, as in left(title, 200).',
    cause,
  );
}

/**
 * The columns of the result, without running the SQL. What is wrong with it comes up here, in the
 * words the canvas has for the SQL by itself.
 */
async function readColumns(
  canvas: CanvasInstance,
  sql: string,
  signal: AbortSignal,
): Promise<Type[]> {
  const { rows, truncated } = await canvas.query(`DESCRIBE ${sql}`, {
    denySystemCatalogs: true,
    rowLimit: MAX_COLUMNS,
    signal,
  });
  if (truncated) {
    throw resultTooLarge(
      'A result may have 1,000 columns, and this one has more.',
      'Name the columns you need.',
    );
  }
  const columns = rows.map(({ column_name, column_type }) => ({
    alias: String(column_name),
    children: [],
    type_name: String(column_type),
  }));

  // The engine reads the names of the types that are made of others.
  const composed = columns.filter(({ type_name }) => !/^[\w ]+$/.test(type_name));
  if (composed.length === 0) return columns;
  const select = `SELECT ${composed.map(({ type_name }) => `NULL::${type_name}`).join(', ')}`;
  const { rows: trees } = await canvas.query(
    `SELECT json_serialize_sql(${quoteText(select)})::VARCHAR AS tree`,
    { signal },
  );
  const { statements } = typesSchema.parse(JSON.parse(String(trees[0]?.tree)));
  if (!statements) {
    throw sqlNotAllowed('A column has a type that is refused here. Cast it to VARCHAR.');
  }
  const types = statements[0].node.select_list;
  if (types.reduce((sum, { type_expr }) => sum + countInnerLists(type_expr), 0) > MAX_INNER_LISTS) {
    throw resultTooLarge(
      `A result may have ${MAX_INNER_LISTS} lists inside other lists, and this one has more.`,
      'Take them apart with flatten(…) or unnest(…).',
    );
  }
  return columns.map((column) => {
    const type = types[composed.indexOf(column)]?.type_expr;
    return type ? { ...type, alias: column.alias } : column;
  });
}

/** How many places of a type hold a list that is in another list. */
function countInnerLists({ children, type_name }: Type, inList = false): number {
  const isList = LISTS.has(type_name.toUpperCase());
  return children.reduce(
    (sum, child) => sum + countInnerLists(child, inList || isList),
    isList && inList ? 1 : 0,
  );
}

/**
 * The SQL inside a SELECT that ends in an error once the rows so far are larger than a result may
 * be. A running total needs one row at a time, so nothing is held back for it, and the rows stay
 * in their order. A LIMIT right around the SQL would let the engine sort in another way, and rows
 * that compare as equal would change places.
 *
 * One row more than `limit` is read, to know that there is one. It comes without its values,
 * which nobody asked for.
 */
function withLimits(sql: string, columns: readonly Type[], limit: number): string {
  const ids = columns.map((_, index) => `c${index}`);
  const values = columns.map(
    ({ alias }, index) => `CASE WHEN n <= ${limit} THEN c${index} END AS ${quoteIdentifier(alias)}`,
  );
  const { fixed, inLists, text } = sizeOfFields(columns, (_, index) => ({
    all: `c${index}`,
    inList: false,
    one: `c${index}`,
  }));
  // As a text for query(), the SQL may end in a semicolon or a comment.
  return `SELECT ${values.join(', ')} FROM (SELECT *, row_number() OVER () AS n, sum(list_sum([${[fixed, ...text, ...inLists].join(', ')}])) OVER (ROWS UNBOUNDED PRECEDING) AS size FROM query(${quoteText(sql)}) AS page(${ids.join(', ')})) WHERE CASE WHEN n > ${limit} OR size <= ${MAX_BYTES} THEN true ELSE error(${quoteText(SIZE_ERROR)}) END LIMIT ${limit + 1}`;
}

/**
 * The size of the values at a place, told without writing them out. Every type that isn't here
 * has values of a fixed length. What is in lists is taken out of them one level at a time, so that
 * no function in that SQL is deep inside others.
 */
function sizeOf({ children, type_name }: Type, place: Place): Size {
  const { one } = place;
  const holds = (...text: string[]): Size => ({ fixed: VALUE_BYTES, inLists: [], text });
  switch (type_name.toUpperCase()) {
    case 'VARCHAR':
    case 'JSON':
    case 'ENUM':
      return holds(`strlen(${one}::VARCHAR)`);
    // As text, a byte is \xAA.
    case 'BLOB':
      return holds(`4 * octet_length(${one})`);
    case 'GEOMETRY':
      return holds(`4 * octet_length(st_aswkb(${one}))`);
    case 'BIT':
      return holds(`bit_length(${one})`);
    // A byte is worth 2.4 digits. Only a VARIANT tells how many bytes there are.
    case 'BIGNUM':
      return holds(`3 * octet_length(struct_values(${one}::VARIANT)[4])`);
    // The engine keeps the names in it, its items with the name of each that has one, its values,
    // and their bytes.
    case 'VARIANT':
      return holds(
        `${VALUE_BYTES} * len(struct_values(${one})[3])`,
        `octet_length(struct_values(${one})[4])`,
        `list_count(list_transform(struct_values(${one})[2], lambda i: i.keys_index)) * list_max(list_transform(struct_values(${one})[1], lambda k: strlen(k)))`,
      );
    case 'LIST':
    case 'ARRAY':
      return {
        ...holds(),
        inLists: children.slice(0, 1).flatMap((item) => sizeOfItems(item, place)),
      };
    case 'MAP': {
      const parts = children.map((part, index) => ({
        ...part,
        alias: index === 0 ? 'key' : 'value',
      }));
      const entry = { alias: '', children: parts, type_name: 'STRUCT' };
      const entries = inside(place, (map) => `map_entries(${map})`);
      return { ...holds(), inLists: sizeOfItems(entry, entries) };
    }
    case 'STRUCT':
    case 'TUPLE':
      return sizeOfFields(children, (_, index) =>
        inside(place, (struct) => `struct_extract_at(${struct}, ${index + 1})`),
      );
    case 'UNION':
      return sizeOfFields(children, ({ alias }) =>
        inside(place, (union) => `union_extract(${union}, ${quoteText(alias)})`),
      );
    case 'AGGREGATE_STATE':
      throw sqlNotAllowed(
        'The state of an aggregate is refused here, because nothing tells its size. Leave out EXPORT_STATE, or take finalize(…) of it.',
      );
    default:
      return holds();
  }
}

/** The size of what is in the lists at a place. */
function sizeOfItems(item: Type, { all: lists, inList }: Place): string[] {
  const all = inList ? `flatten(${lists})` : lists;
  const { fixed, inLists, text } = sizeOf(item, { all, inList: true, one: 'e' });
  const texts =
    text.length === 0
      ? []
      : [`list_sum(list_transform(${all}, lambda e: list_sum([${text.join(', ')}])))`];
  return [`${fixed} * len(${all})`, ...texts, ...inLists];
}

/** The size of a row, or of a struct in it, with the names of its fields. */
function sizeOfFields(
  fields: readonly Type[],
  placeOf: (field: Type, index: number) => Place,
): Size {
  const sizes = fields.map((field, index) => sizeOf(field, placeOf(field, index)));
  const names = fields.reduce((sum, { alias }) => sum + Buffer.byteLength(alias), 0);
  return {
    fixed: sizes.reduce((sum, { fixed }) => sum + fixed, VALUE_BYTES + names),
    inLists: sizes.flatMap(({ inLists }) => inLists),
    text: sizes.flatMap(({ text }) => text),
  };
}

/** The place of what `toSql` takes out of each value at a place. */
function inside({ all, inList, one }: Place, toSql: (value: string) => string): Place {
  return {
    all: inList ? `list_transform(${all}, lambda e: ${toSql('e')})` : toSql(all),
    inList,
    one: toSql(one),
  };
}
