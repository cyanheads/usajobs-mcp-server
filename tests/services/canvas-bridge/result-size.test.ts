/**
 * @fileoverview Tests for how much a result may hold: the limit itself, every type it has to
 * count, and that a result below it is the one the engine gives for the caller's own SQL.
 * @module tests/services/canvas-bridge/result-size.test
 */

import type { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import { DuckDBInstance } from '@duckdb/node-api';
import { beforeAll, describe, expect, it } from 'vitest';
import { useCanvas } from '../../helpers/canvas.js';

const canvas = useCanvas({ isShared: true });

let dataset: string;
let engine: CanvasInstance;
beforeAll(async () => {
  const titles = ['Tide Clerk', 'Lighthouse Keeper', 'Tide Clerk', 'Oyster Counter'];
  const staged = await canvas.stage(
    titles.map((positionTitle, index) => ({
      positionTitle,
      payScale: index === 3 ? 'WG' : 'GS',
      totalOpenings: index === 1 ? 'many' : '2',
    })),
  );
  dataset = staged.name;
  const instance = await canvas.service.acquireShared(canvas.context(), { create: false });
  if (!instance) throw new Error('There is no canvas');
  engine = instance;
});

const named = (sql: string) => sql.replaceAll('{t}', dataset);
const query = (sql: string, limit = 1000) =>
  canvas.bridge.query(named(sql), limit, canvas.context());
const errorOf = (sql: string, limit?: number) =>
  query(sql, limit).then(
    ({ rows }) => {
      throw new Error(`The query was answered with ${rows.length} rows`);
    },
    ({ data, message }) => ({ hint: data?.recovery?.hint, message, reason: data?.reason }),
  );

/** SQL for a text of this many of one character. */
const text = (length: number, character = "'a'") =>
  `(SELECT string_agg(${character}, '') FROM range(${length}))`;
/** The same value in every row. The engine makes it once. */
const rowsOf = (value: string, rows: number) =>
  `SELECT v FROM (SELECT ${value} AS v), range(${rows})`;

const TOO_LARGE = {
  hint: 'Select fewer columns, lower limit, or shorten long text, as in left(title, 200).',
  message:
    'A result may hold 10 MB, and this one is larger. Select fewer columns, lower limit, or shorten long text, as in left(title, 200).',
  reason: 'query_too_heavy',
};

describe('a result', () => {
  // Beside the text, the row and the value count for 16 bytes each, and so does the column's name.
  const FITS = 10_000_000 - 2 * 16 - 'v'.length;

  it('holds 10 MB and not a byte more', async () => {
    const { rows } = await query(`SELECT ${text(FITS)} AS v`);
    expect(String(rows[0]?.v)).toHaveLength(FITS);

    expect(await errorOf(`SELECT ${text(FITS + 1)} AS v`)).toEqual(TOO_LARGE);
  });

  it('counts bytes, not characters', async () => {
    expect((await query(`SELECT ${text(3_000_000, "'€'")} AS v`)).rows).toHaveLength(1);
    expect(await errorOf(`SELECT ${text(3_400_000, "'€'")} AS v`)).toEqual(TOO_LARGE);
  });

  it('counts all its rows together, so a smaller limit makes it fit', async () => {
    const sql = rowsOf(text(50_000), 300);
    expect(await errorOf(sql, 300)).toEqual(TOO_LARGE);

    const { rows, truncated } = await query(sql, 150);
    expect([rows.length, truncated]).toEqual([150, true]);
    expect(rows.every(({ v }) => String(v).length === 50_000)).toBe(true);
  });

  it('counts all its columns together', async () => {
    const wide = (columns: number) =>
      `SELECT ${Array(columns).fill('v').join()} FROM (SELECT ${text(1_000_000)} AS v)`;

    expect((await query(wide(9))).columns).toHaveLength(9);
    expect(await errorOf(wide(10))).toEqual(TOO_LARGE);
  });

  // That row is only read to know that there is one.
  it('leaves out the row after the last one asked for', async () => {
    const sql = `SELECT CASE i WHEN 0 THEN 'first' ELSE ${text(10_000_001)} END AS v FROM range(3) t(i) ORDER BY i`;

    expect(await query(sql, 1)).toMatchObject({ rows: [{ v: 'first' }], truncated: true });
    expect(await errorOf(sql, 2)).toEqual(TOO_LARGE);
  });

  // Each of these characters takes six in JSON.
  it('counts what its text comes to as JSON', async () => {
    expect((await query(`SELECT ${text(1_600_000, 'chr(1)')} AS v`)).rows).toHaveLength(1);
    expect(await errorOf(`SELECT ${text(1_700_000, 'chr(1)')} AS v`)).toEqual(TOO_LARGE);
  });

  it('counts the names of its columns in every row', async () => {
    const sql = `SELECT 1 AS "${'n'.repeat(20_000)}" FROM range(1000)`;

    expect((await query(sql, 400)).rows).toHaveLength(400);
    expect(await errorOf(sql, 600)).toEqual(TOO_LARGE);
  });

  it('has at most 1,000 columns', async () => {
    const wide = (columns: number) =>
      `SELECT ${Array.from({ length: columns }, (_, n) => `'${n}' AS c${n}`).join()}`;
    const { columns, rows } = await query(wide(1000));
    expect(columns).toHaveLength(1000);
    expect(rows[0]).toMatchObject({ c0: '0', c999: '999' });

    expect(await errorOf(wide(1001))).toEqual({
      hint: 'Name the columns you need.',
      message: 'A result may have 1,000 columns, and this one has more. Name the columns you need.',
      reason: 'query_too_heavy',
    });
  });

  it('may have 50 lists inside other lists', async () => {
    const nested = (depth: number, item: string) =>
      `SELECT ${'['.repeat(depth)}${item}${']'.repeat(depth)} AS v`;
    const fields = (count: number) =>
      `{${Array.from({ length: count }, (_, n) => `'f${n}': [${n}]`).join()}}`;
    const deep = await query(nested(51, "'tide'"));
    expect(JSON.stringify(deep.rows)).toBe(`[{"v":${'['.repeat(51)}"tide"${']'.repeat(51)}}]`);
    expect((await query(nested(1, fields(50)))).rows[0]?.v).toMatchObject([{ f0: [0], f49: [49] }]);
    expect(await errorOf(nested(8, text(10_000_000)))).toEqual(TOO_LARGE);

    for (const sql of [
      nested(52, '1'),
      nested(1, fields(51)),
      nested(1, `MAP {'k': ${fields(50)}}`),
    ]) {
      expect(await errorOf(sql)).toEqual({
        hint: 'Take them apart with flatten(…) or unnest(…).',
        message:
          'A result may have 50 lists inside other lists, and this one has more. Take them apart with flatten(…) or unnest(…).',
        reason: 'query_too_heavy',
      });
    }
  });

  // One value of each type, of about 120 KB: a hundred of them are too much, fifty are not.
  it.each([
    ['a text', text(120_000)],
    ['JSON', `('"' || ${text(120_000)} || '"')::JSON`],
    ['an ENUM', `'${'e'.repeat(120_000)}'::ENUM('${'e'.repeat(120_000)}', 'f')`],
    ['a BLOB', `unhex(${text(30_000, "'AA'")})`],
    ['a VARIANT', `{'a': [${text(60_000)}, ${text(60_000)}]}::VARIANT`],
    [
      'a VARIANT with a long name in it',
      `(SELECT list({'${'n'.repeat(1000)}': i}) FROM range(120) t(i))::VARIANT`,
    ],
    [
      'a GEOMETRY',
      `('LINESTRING(' || (SELECT string_agg(i || ' 1', ',') FROM range(1900) t(i)) || ')')::GEOMETRY`,
    ],
    ['a list of texts', `[${text(60_000)}, NULL, ${text(60_000)}]`],
    ['a list of lists', `[[${text(60_000)}], NULL, [NULL, ${text(60_000)}]]`],
    ['an array of texts', `[${text(60_000)}, ${text(60_000)}]::VARCHAR[2]`],
    ['a list of many numbers', '(SELECT list(i) FROM range(7500) t(i))'],
    ['a list of many empty texts', `(SELECT list('') FROM range(7500))`],
    ['a list of many lists', '(SELECT list([i]) FROM range(4000) t(i))'],
    ['a struct', `{'a': 1, 'b': ${text(120_000)}}`],
    ['a struct in a struct', `{'a': {'b"c': ${text(120_000)}}}`],
    ['a struct without names', `row(1, ${text(120_000)})`],
    ['a list of structs', `[{'a': ${text(60_000)}}, NULL, {'a': ${text(60_000)}}]`],
    ['arrays in arrays', `[[${text(60_000)}], [${text(60_000)}]]::VARCHAR[1][2]`],
    ['maps in a list', `[MAP {'a': ${text(60_000)}}, NULL, MAP {${text(60_000)}: 'b'}]`],
    ['a list of VARIANTs', `[${text(60_000)}::VARIANT, NULL, {'a': ${text(60_000)}}::VARIANT]`],
    ['a struct of lists', `{'a': [${text(60_000)}], 'b': [[${text(60_000)}]]}`],
    ['long names in a struct', `(SELECT list({'${'n'.repeat(1000)}': i}) FROM range(120) t(i))`],
    ['the keys of a map', `MAP {${text(120_000)}: 1}`],
    ['the values of a map', `MAP {'a': [${text(120_000)}]}`],
    ['a union', `union_value(k := ${text(120_000)})`],
    ['the second member of a union', `${text(120_000)}::UNION(n INTEGER, k VARCHAR)`],
  ])('counts %s', async (_, value) => {
    const sql = rowsOf(value, 100);
    expect(await errorOf(sql)).toEqual(TOO_LARGE);

    const fits = await query(sql, 50);
    const plain = await engine.query(sql, { rowLimit: 50 });
    expect(fits.rows).toHaveLength(50);
    expect(JSON.stringify(fits.rows) === JSON.stringify(plain.rows)).toBe(true);
  });

  // Making the text of one takes long, so few of them are read here.
  it('counts BIT strings', async () => {
    const bits = `${text(1_000_000, "'1'")}::BIT`;
    expect(String((await query(rowsOf(bits, 1))).rows[0]?.v)).toHaveLength(1_000_000);
    expect(await errorOf(rowsOf(bits, 10))).toEqual(TOO_LARGE);
  });

  it('counts numbers of any length', async () => {
    const digits = (rows: number) => rowsOf(`('9' || ${text(20_000, "'1'")})::BIGNUM`, rows);

    expect((await query(digits(20))).rows[19]?.v).toHaveLength(20_001);
    expect(await errorOf(digits(600))).toEqual(TOO_LARGE);
  });

  // The type says nothing about what is in it, so nothing could count it.
  it.each([
    'SELECT sum(1) EXPORT_STATE AS v',
    "SELECT 1 AS a, {'b': [string_agg('a', '') EXPORT_STATE]} AS c",
  ])('may not have the state of an aggregate in it: %s', async (sql) => {
    expect(await errorOf(sql)).toMatchObject({
      message:
        'The state of an aggregate is refused here, because nothing tells its size. Leave out EXPORT_STATE, or take finalize(…) of it.',
      reason: 'sql_not_allowed',
    });
    expect((await query('SELECT finalize(sum(2) EXPORT_STATE) AS v')).rows).toEqual([{ v: '2' }]);
  });

  /** A type that is new to this list has to be looked at in `sizeOf()`, which takes what it doesn't know for a short value. */
  it('counts every type the engine has', async () => {
    const connection = await (await DuckDBInstance.create(':memory:')).connect();
    const types = await connection.runAndReadAll(
      'SELECT DISTINCT logical_type FROM duckdb_types() ORDER BY 1',
    );
    connection.closeSync();

    const short =
      'BIGINT, BOOLEAN, DATE, DECIMAL, DOUBLE, FLOAT, HUGEINT, INTEGER, INTERVAL, NULL, SMALLINT, TIME, TIME WITH TIME ZONE, TIMESTAMP, TIMESTAMP WITH TIME ZONE, TIMESTAMPTZ_NS, TIMESTAMP_MS, TIMESTAMP_NS, TIMESTAMP_S, TIME_NS, TINYINT, TYPE, UBIGINT, UHUGEINT, UINTEGER, USMALLINT, UTINYINT, UUID';
    const counted =
      'ARRAY, BIGNUM, BIT, BLOB, ENUM, GEOMETRY, LIST, MAP, STRUCT, TUPLE, UNION, VARCHAR, VARIANT';
    expect(types.getRowsJson().flat()).toEqual(
      `${short}, ${counted}`.split(', ').sort((a, b) => (a < b ? -1 : 1)),
    );
  });
});

describe('a result that fits', () => {
  it.each([
    'FROM {t}_announcements',
    'SELECT * FROM {t}_announcements;',
    'SELECT title FROM {t}_announcements -- the end',
    'SELECT title FROM {t}_announcements; -- the end',
    '/* one */ SELECT title /* two */ FROM {t}_announcements /* three */ ;;',
    "SELECT 'it''s' AS a, ';--' AS b, $$c')$$ AS c",
    'VALUES (1, NULL), (2, [3])',
    'TABLE {t}_paths',
    '(SELECT title FROM {t}_announcements) ORDER BY title LIMIT 2',
    'WITH a AS (SELECT title FROM {t}_announcements) SELECT count(*), title FROM a GROUP BY title ORDER BY ALL',
    'WITH RECURSIVE a AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM a WHERE n < 5) FROM a',
    'SELECT 1 AS n UNION ALL SELECT 3 UNION SELECT 2 ORDER BY n DESC',
    'SELECT title FROM {t}_announcements INTERSECT SELECT title FROM {t}_announcements ORDER BY 1',
    'SELECT * FROM {t}_announcements a JOIN {t}_paths b USING (control_number) ORDER BY a.control_number',
    'SELECT * FROM {t}_announcements a, {t}_announcements b ORDER BY a.control_number, b.control_number',
    'SELECT title, title, 1, 1, 1 + 1, count(*) OVER () FROM {t}_announcements',
    'SELECT 1 AS a, 2 AS a, 3 AS a_1, 4 AS "c0", 5 AS "n", 6 AS "size", 7 AS "say ""a"""',
    "PIVOT {t}_announcements ON pay_plan IN ('GS', 'WG') USING count(*) GROUP BY title ORDER BY title",
    'UNPIVOT (SELECT title, agency FROM {t}_announcements) ON title, agency ORDER BY ALL',
    'DESCRIBE {t}_announcements',
    'DESCRIBE SELECT 1 AS a, [2] AS b',
    'SUMMARIZE SELECT title FROM {t}_announcements',
    'SHOW {t}_paths',
    "SELECT unnest({'a': 1, 'b': 'x'})",
    "SELECT NULL AS a, NULL::INTEGER[] AS b, NULL::STRUCT(a INTEGER, b VARCHAR[]) AS c, MAP {} AS d, [] AS e, ROW() AS f, {'a': 1}::VARIANT AS g",
    'SELECT title FROM {t}_announcements WHERE false',
    'SELECT DISTINCT ON (title) title, control_number FROM {t}_announcements ORDER BY title, control_number',
    'SELECT title FROM {t}_announcements QUALIFY row_number() OVER (PARTITION BY title ORDER BY control_number) = 1 ORDER BY title',
    // Rows that compare as equal keep the order the engine gives them.
    'SELECT i, i % 13 AS g FROM range(5000) t(i) ORDER BY g',
    'SELECT i FROM range(5000) t(i) ORDER BY i % 7 DESC',
  ])('is what the engine makes of the SQL: %s', async (sql) => {
    for (const limit of [1, 3, 1000]) {
      const result = await query(sql, limit);
      const plain = await engine.query(named(sql), { rowLimit: limit });

      expect(result.rows).toEqual(plain.rows);
      expect(Object.keys(result.rows[0] ?? {})).toEqual(Object.keys(plain.rows[0] ?? {}));
      expect(result.columns).toHaveLength(plain.columns.length);
      expect(result.truncated).toBe(plain.truncated ?? false);
    }
  });

  // The engine would never come to the end of this.
  it('is read no further than its limit', async () => {
    expect((await query('FROM range(100000000000000)', 3)).rows).toHaveLength(3);
  });
});

describe('SQL that fails', () => {
  /** The engine's own message, without the line of SQL it points at. */
  const plainError = (sql: string) =>
    engine.query(named(sql), { denySystemCatalogs: true, rowLimit: 5 }).then(
      () => {
        throw new Error('The engine answered it');
      },
      ({ message }: Error) => message.replace(/\nLINE \d+: [^\n]*\n *\^+$/, '').trimEnd(),
    );

  it.each([
    ['invalid_sql', 'SELECT tide'],
    ['invalid_sql', 'SELECT titel FROM {t}_announcements'],
    ['invalid_sql', 'SELECT 1 +'],
    ['invalid_sql', 'SELECT 1) AS a, (SELECT 2'],
    ['invalid_sql', 'SELECT 1 /* one'],
    ['invalid_sql', "SELECT 'many'::INTEGER"],
    ['invalid_sql', 'SELECT title::INTEGER FROM {t}_announcements'],
    ['invalid_sql', 'SELECT nothing(1)'],
    ['invalid_sql', "SELECT error('A result may hold 5 MB')"],
    ['invalid_sql', 'SELECT (SELECT 1 UNION ALL SELECT 2)'],
    ['invalid_sql', 'SELECT 1 UNION SELECT 1, 2'],
    ['sql_not_allowed', 'DROP TABLE {t}_paths'],
    ['sql_not_allowed', 'SELECT 1; SELECT 2'],
    ['sql_not_allowed', 'EXPLAIN SELECT 1'],
    ['sql_not_allowed', 'PIVOT {t}_announcements ON pay_plan'],
    ['sql_not_allowed', 'SHOW TABLES'],
    ['sql_not_allowed', 'SELECT $1'],
    ['sql_not_allowed', "FROM 'tides.csv'"],
    ['sql_not_allowed', "FROM read_csv('tides.csv')"],
    ['sql_not_allowed', "SELECT current_setting('threads')"],
    ['sql_not_allowed', 'FROM duckdb_tables()'],
    ['sql_not_allowed', 'SELECT n FROM {t}_announcements a, range(a.open_year) t(n)'],
  ])('is %s in the words it has without a limit: %s', async (reason, sql) => {
    const { message, reason: given } = await errorOf(sql);

    expect(given).toBe(reason);
    expect(message).toBe(await plainError(sql));
  });
});
