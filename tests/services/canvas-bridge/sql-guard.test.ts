/**
 * @fileoverview Tests for the functions a query may not call: each of them, wherever and however
 * it is written, and what stays allowed beside them. Every size here is small on purpose.
 * @module tests/services/canvas-bridge/sql-guard.test
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { useCanvas } from '../../helpers/canvas.js';

const canvas = useCanvas({ isShared: true });

let dataset: string;
beforeAll(async () => {
  dataset = (await canvas.stage([{ positionTitle: 'Tide Clerk' }, {}])).name;
});

const query = (sql: string) =>
  canvas.bridge.query(sql.replaceAll('{t}', dataset), 100, canvas.context());
const refusal = (sql: string) =>
  query(sql).then(
    () => {
      throw new Error('The query was answered');
    },
    ({ data, message }) => ({ message, reason: data?.reason }),
  );

const OUT_OF_PROPORTION = 'because a result here has to stay in proportion to the data';
const LONG_TEXTS = 'because it is meant for short texts';
const IDLE = 'because it only waits';

describe('a refused function', () => {
  it.each([
    ['approx_top_k', '(1, 3)', OUT_OF_PROPORTION],
    ['array_resize', '([1, 2], 3)', OUT_OF_PROPORTION],
    ['bitstring', "('101', 8)", OUT_OF_PROPORTION],
    ['bitstring_agg', '(1, 0, 8)', OUT_OF_PROPORTION],
    ['combine_aggr', '(sum(1) EXPORT_STATE, 2)', OUT_OF_PROPORTION],
    ['damerau_levenshtein', "('tide', 'tied')", LONG_TEXTS],
    ['editdist3', "('tide', 'tied')", LONG_TEXTS],
    ['format', "('{:>5}', 'x')", OUT_OF_PROPORTION],
    ['generate_series', '(1, 3)', OUT_OF_PROPORTION],
    ['json_pretty', "('[1]')", OUT_OF_PROPORTION],
    ['levenshtein', "('tide', 'tied')", LONG_TEXTS],
    ['list_resize', '([1, 2], 3)', OUT_OF_PROPORTION],
    ['lpad', "('x', 5, '-')", OUT_OF_PROPORTION],
    ['pg_sleep', '(0)', IDLE],
    ['printf', "('%5d', 1)", OUT_OF_PROPORTION],
    ['range', '(3)', OUT_OF_PROPORTION],
    ['repeat', "('x', 5)", OUT_OF_PROPORTION],
    ['rpad', "('x', 5, '-')", OUT_OF_PROPORTION],
    ['sleep_ms', '(0)', IDLE],
    ['variant_bytes_to_variant', "('\\x01\\x00\\x00\\x00'::BLOB)", OUT_OF_PROPORTION],
    ['json_serialize_plan', "('SELECT 1')", 'because it returns how a query would run, not data'],
    ['query', "('SELECT 1')", 'because it runs SQL from a string'],
    [
      'to_aggregate_state',
      "(1, 'sum', ['INTEGER'])",
      'because it takes the name of a function from a string',
    ],
  ])('is %s, also in quotes, in capitals, and beside a comment', async (name, args, why) => {
    for (const spelled of [name, `"${name.toUpperCase()}"`, `${name.toUpperCase()} /* 1 */ `]) {
      const from = name === 'query' ? 'SELECT * FROM' : 'SELECT';
      const { message, reason } = await refusal(`${from} ${spelled}${args}`);

      expect(reason).toBe('sql_not_allowed');
      expect(message).toContain(`${name}() is refused here, ${why}.`);
    }
  });

  it('is equi_width_bins', async () => {
    expect(await refusal('SELECT equi_width_bins(0, 10, 5, false)')).toMatchObject({
      reason: 'sql_not_allowed',
      message: expect.stringContaining('equi_width_bins()'),
    });
  });

  it.each([
    "SELECT 'x'.repeat(5)",
    "SELECT main.repeat('x', 5)",
    `SELECT system."main"."repeat"('x', 5)`,
    "VALUES (repeat('x', 5))",
    "FROM repeat('x', 5)",
    "SELECT upper(lower(repeat('x', 5)))",
    "SELECT [1, len(repeat('x', 5))]",
    "SELECT {'a': repeat('x', 5)}",
    "SELECT CASE WHEN true THEN 'x' ELSE repeat('x', 5) END",
    "SELECT list_transform([1], lambda n: repeat('x', n))",
    "SELECT list_transform([1], n -> repeat('x', n))",
    "SELECT [repeat('x', n) FOR n IN [1, 2]]",
    "SELECT (SELECT repeat('x', 5))",
    "SELECT 1 WHERE EXISTS (SELECT repeat('x', 5))",
    "WITH a AS (SELECT repeat('x', 5)) SELECT 1",
    "SELECT 1 UNION ALL SELECT len(repeat('x', 5))",
    'SELECT title FROM {t}_announcements WHERE title = repeat(title, 1)',
    'SELECT count(*) FROM {t}_announcements GROUP BY repeat(title, 2)',
    'SELECT count(*) FROM {t}_announcements HAVING max(repeat(title, 2)) > title',
    'SELECT title FROM {t}_announcements ORDER BY repeat(title, 2)',
    'SELECT title FROM {t}_announcements LIMIT len(repeat(title, 2))',
    'SELECT count(*) OVER (PARTITION BY repeat(title, 2)) FROM {t}_announcements',
    'SELECT count(*) FILTER (repeat(title, 2) <> title) FROM {t}_announcements',
    'SELECT * REPLACE (repeat(title, 2) AS title) FROM {t}_announcements',
    'SELECT a.title FROM {t}_announcements a JOIN {t}_announcements b ON repeat(a.title, 2) = b.title',
    "FROM (PIVOT {t}_announcements ON pay_plan IN ('GS') USING max(repeat(title, 2)))",
    "DESCRIBE SELECT repeat('x', 5)",
    "SUMMARIZE SELECT repeat('x', 5) AS x",
    "SELECT repeat('x', 5);",
  ])('is found wherever it is: %s', async (sql) => {
    expect(await refusal(sql)).toEqual({
      message: `repeat() is refused here, ${OUT_OF_PROPORTION}.`,
      reason: 'sql_not_allowed',
    });
  });

  it.each([
    [
      'jaro_winkler_similarity(…) compares two texts as well.',
      ['damerau_levenshtein', 'editdist3', 'levenshtein'],
    ],
    ['Count with GROUP BY, and take the first with ORDER BY and LIMIT.', ['approx_top_k']],
    [
      "concat(round(x, 1), '%') makes the same text, and strftime(…) formats a date.",
      ['format', 'printf'],
    ],
    ["right(concat('00', x), 2) pads a short text.", ['lpad']],
    ["left(concat(x, '  '), 2) pads a short text.", ['rpad']],
  ])('comes with what works instead: %s', async (instead, names) => {
    for (const name of names) {
      const { message } = await refusal(`SELECT ${name}('tide', 'tied')`);
      expect(message.endsWith(`. ${instead}`)).toBe(true);
    }
  });

  it('has replacements that work', async () => {
    const { rows } = await query(
      "SELECT concat(round(12.345, 1), '%') AS share, right(concat('00', '9'), 2) AS month, left(concat('9', '  '), 2) AS wide, strftime(DATE '2026-03-01', '%Y-%m') AS day",
    );
    expect(rows).toEqual([{ share: '12.3%', month: '09', wide: '9 ', day: '2026-03' }]);
  });

  it('leaves the other comparisons of two texts', async () => {
    const { rows } = await query(
      "SELECT jaro_winkler_similarity('tide', 'tide') AS a, jaro_similarity('tide', 'tide') AS b, jaccard('tide', 'tide') AS c, hamming('tide', 'tied') AS d, mismatches('tide', 'tied') AS e",
    );
    expect(rows).toEqual([{ a: 1, b: 1, c: 1, d: '2', e: '2' }]);
  });

  it('is only refused as a call, not as a name or a text', async () => {
    const { columns, rows } = await query(
      `SELECT 'repeat(1)' AS repeat, "range", 'lpad' AS "query" FROM (SELECT 7 AS "range") -- format()`,
    );

    expect(columns).toEqual(['repeat', 'range', 'query']);
    expect(rows).toEqual([{ repeat: 'repeat(1)', range: 7, query: 'lpad' }]);
  });
});

describe('range and generate_series', () => {
  it.each([
    ['FROM range(3)', [{ range: '0' }, { range: '1' }, { range: '2' }]],
    ['SELECT n FROM "RANGE"(1, 6, 2) t(n)', [{ n: '1' }, { n: '3' }, { n: '5' }]],
    ['SELECT sum(n) AS total FROM main.generate_series(1, 4) t(n)', [{ total: '10' }]],
    [
      "SELECT d::DATE AS d FROM generate_series(DATE '2026-11-01', DATE '2026-12-01', INTERVAL 1 MONTH) t(d)",
      [{ d: '2026-11-01' }, { d: '2026-12-01' }],
    ],
    ['SELECT (SELECT max(n) FROM range(3) t(n)) AS top', [{ top: '2' }]],
    ['SELECT count(*) AS n FROM {t}_announcements, range(3)', [{ n: '6' }]],
  ])('give rows in FROM: %s', async (sql, rows) => {
    expect((await query(sql)).rows).toEqual(rows);
  });

  it.each([
    ['range', 'SELECT len(range(3))'],
    ['range', 'SELECT unnest(range(3))'],
    ['range', 'FROM unnest(range(3))'],
    ['range', 'FROM range(len(range(3)))'],
    ['range', 'SELECT n FROM range(3) t(n) WHERE n IN range(2)'],
    ['generate_series', 'FROM range(len(generate_series(1, 3)))'],
    ['generate_series', 'SELECT [n FOR n IN generate_series(1, 3)]'],
  ])('are refused anywhere else, with the way it works: %s in %s', async (name, sql) => {
    expect(await refusal(sql)).toEqual({
      message: `${name}() is refused here, ${OUT_OF_PROPORTION}. It works in FROM: SELECT … FROM ${name}(…).`,
      reason: 'sql_not_allowed',
    });
  });
});

describe('histogram', () => {
  it.each([
    'FROM histogram({t}_announcements, open_year)',
    'SELECT * FROM "HISTOGRAM"({t}_announcements, open_year, bin_count := 3)',
    'SELECT 1 WHERE EXISTS (FROM main.histogram({t}_announcements, title))',
    'FROM histogram_values({t}_announcements, open_year)',
    "FROM histogram_values({t}_announcements, open_year, technique := 'equi-width')",
  ])('is refused in FROM, with the way it works: %s', async (sql) => {
    const name = sql.includes('_values') ? 'histogram_values' : 'histogram';
    expect(await refusal(sql)).toEqual({
      message: `${name}() is refused here, ${OUT_OF_PROPORTION}. histogram(…) works in the SELECT list, where it counts each value.`,
      reason: 'sql_not_allowed',
    });
  });

  it.each([
    'SELECT histogram(length(title)) AS v FROM {t}_announcements',
    "SELECT list_aggr(list(length(title)), 'histogram') AS v FROM {t}_announcements",
    'SELECT list_histogram(list(length(title))) AS v FROM {t}_announcements',
  ])('counts values in the SELECT list: %s', async (sql) => {
    const [row] = (await query(sql)).rows;
    expect(row?.v).toContainEqual({ key: '10', value: '1' });
  });
});

describe('an aggregate named in a text', () => {
  const CALLS = ['aggregate', 'array_aggr', 'array_aggregate', 'list_aggr', 'list_aggregate'];

  it.each(CALLS)('is refused as it is by itself: %s', async (call) => {
    for (const sql of [
      `SELECT ${call}([1, 2], 'approx_top_k', 1)`,
      `SELECT "${call.toUpperCase()}"([1, 2], 'Approx_Top_K', 1)`,
      `SELECT [1, 2].${call}($$approx_top_k$$, 1)`,
      `SELECT main.${call}(l, 'approx_top_k', 1) FROM (SELECT [1, 2] AS l)`,
      `SELECT l.${call}('approx_top_k', 1) FROM (SELECT [1, 2] AS l)`,
    ]) {
      expect(await refusal(sql)).toEqual({
        message: `approx_top_k() is refused here, ${OUT_OF_PROPORTION}. Count with GROUP BY, and take the first with ORDER BY and LIMIT.`,
        reason: 'sql_not_allowed',
      });
    }
    expect(await refusal(`SELECT ${call}([1, 2], 'bitstring_agg', 0, 8)`)).toMatchObject({
      message: `bitstring_agg() is refused here, ${OUT_OF_PROPORTION}.`,
    });
  });

  it.each([
    "SELECT list_aggr([1, 2], 'approx_' || 'top_k', 1)",
    "SELECT list_aggr([1, 2], lower('SUM'))",
    "SELECT list_aggr([1, 2], 'sum'::VARCHAR)",
    "SELECT list_aggr([1, 2], (SELECT 'sum'))",
    "SELECT l.list_aggr('approx_' || 'top_k', 1) FROM (SELECT [1, 2] AS l)",
    "SELECT main.list_aggr(l, 'approx_' || 'top_k', 1) FROM (SELECT [1, 2] AS l)",
  ])('has to be there to read: %s', async (sql) => {
    expect(await refusal(sql)).toEqual({
      message:
        "list_aggr() is refused here unless the name of its aggregate is a plain text, as in list_aggr(x, 'sum').",
      reason: 'sql_not_allowed',
    });
  });

  it.each<[string, unknown]>([
    ["list_aggr([1, 2], 'sum')", '3'],
    ["[1, 2].list_aggr('sum')", '3'],
    ["list_aggregate(['a', 'b'], 'string_agg', ' or ')", 'a or b'],
    ["array_aggr([3, 1, 2], 'quantile_disc', 0.5)", 2],
    ['list_sum([1, 2])', '3'],
    ["aggregate(['approx_top_k'], 'max')", 'approx_top_k'],
  ])('is allowed otherwise: %s', async (expression, value) => {
    expect((await query(`SELECT ${expression} AS v`)).rows).toEqual([{ v: value }]);
  });
});

it.each([
  ['DELETE', 'DELETE FROM {t}_paths RETURNING *'],
  ['INSERT', "INSERT INTO {t}_paths VALUES ('1', 'x', 'y') RETURNING *"],
  ['UPDATE', "UPDATE {t}_paths SET label = 'x' RETURNING *"],
  ['COPY', "COPY {t}_paths TO 'paths.csv'"],
])('refuses a WITH that holds %s, used or not', async (word, write) => {
  for (const sql of [`WITH a AS (${write}) FROM a`, `WITH a AS (${write}) SELECT 1`]) {
    expect(await refusal(sql)).toEqual({
      message: `${word} is refused here, because a query may only read.`,
      reason: 'sql_not_allowed',
    });
  }
  expect((await query("SELECT count(*) AS n FROM {t}_paths WHERE label = 'x'")).rows).toEqual([
    { n: '0' },
  ]);
});

describe('groupings', () => {
  const grouped = (columns: number, ways = 'CUBE') =>
    `SELECT count(*) AS n FROM (SELECT ${Array.from({ length: columns }, (_, n) => `${n} AS g${n}`).join()}) GROUP BY ${ways}(${Array.from({ length: columns }, (_, n) => `g${n}`).join()})`;

  it('are 64 at most', async () => {
    expect((await query(grouped(6))).rows).toHaveLength(64);
    expect((await query(grouped(12, 'ROLLUP'))).rows).toHaveLength(13);

    expect(await refusal(grouped(7))).toEqual({
      message:
        'A query may group in 64 ways, and this one has more. Name the ones you need with GROUPING SETS.',
      reason: 'sql_not_allowed',
    });
  });

  it('count in all parts of a query together', async () => {
    const twice = (columns: number) => `${grouped(columns)} UNION ALL ${grouped(columns)}`;

    expect((await query(twice(5))).rows).toHaveLength(64);
    expect((await refusal(twice(6))).reason).toBe('sql_not_allowed');
  });
});

describe('a statement', () => {
  it.each([
    ['a semicolon at its end', 'SELECT 1 AS a;'],
    ['comments and blank lines', '-- one\n\n/* two */ SELECT 1 AS a -- three'],
    ['a quote in a comment', "SELECT 1 AS a -- it's the tide's"],
    ['many parentheses', `SELECT ${'('.repeat(400)}1${')'.repeat(400)} AS a`],
    ['many subqueries', `${'FROM ('.repeat(100)}SELECT 1 AS a${')'.repeat(100)}`],
  ])('may have %s', async (_, sql) => {
    expect((await query(sql)).rows).toEqual([{ a: 1 }]);
  });

  it('keeps the quotes, backslashes, and line breaks of its texts', async () => {
    expect((await query("SELECT 'it''s' AS a, 'b\\n' AS b, 'c\r\nd' AS c")).rows).toEqual([
      { a: "it's", b: 'b\\n', c: 'c\r\nd' },
    ]);
  });

  it.each([
    ['nothing in it', '   ', 'sql_not_allowed'],
    ['a first word that is none of SQL', 'SELEC 1', 'sql_not_allowed'],
    ['a value missing', 'SELECT 1 +', 'invalid_sql'],
    ['an open comment', 'SELECT 1 /* one', 'invalid_sql'],
    ['too many parentheses', `SELECT ${'('.repeat(3000)}1${')'.repeat(3000)}`, 'invalid_sql'],
    ['a parameter', 'SELECT $1', 'sql_not_allowed'],
  ])('is refused with %s', async (_, sql, reason) => {
    expect((await refusal(sql)).reason).toBe(reason);
  });

  // The engine reads no further than the character, so the message is about SQL that was cut there.
  it('with a NUL in it is refused in words about what was sent', async () => {
    const { message, reason } = await refusal("SELECT 'a\0b' AS a");

    expect(reason).toBe('invalid_sql');
    expect(message).not.toContain('json_serialize_sql');
  });
});
