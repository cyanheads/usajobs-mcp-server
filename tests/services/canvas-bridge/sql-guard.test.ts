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

const UNBOUNDED = 'because nothing limits the size of what it builds';

describe('a refused function', () => {
  it.each([
    ['array_resize', '([1, 2], 3)', UNBOUNDED],
    ['bitstring', "('101', 8)", UNBOUNDED],
    ['format', "('{:>5}', 'x')", UNBOUNDED],
    ['generate_series', '(1, 3)', UNBOUNDED],
    ['list_resize', '([1, 2], 3)', UNBOUNDED],
    ['lpad', "('x', 5, '-')", UNBOUNDED],
    ['printf', "('%5d', 1)", UNBOUNDED],
    ['range', '(3)', UNBOUNDED],
    ['repeat', "('x', 5)", UNBOUNDED],
    ['rpad', "('x', 5, '-')", UNBOUNDED],
    ['json_serialize_plan', "('SELECT 1')", 'because it returns how a query would run, not data'],
    ['query', "('SELECT 1')", 'because it runs SQL from a string'],
  ])('is %s, also in quotes, in capitals, and beside a comment', async (name, args, why) => {
    for (const spelled of [name, `"${name.toUpperCase()}"`, `${name.toUpperCase()} /* 1 */ `]) {
      const from = name === 'query' ? 'SELECT * FROM' : 'SELECT';
      const { message, reason } = await refusal(`${from} ${spelled}${args}`);

      expect(reason).toBe('sql_not_allowed');
      expect(message).toContain(`${name}() is refused here, ${why}.`);
    }
  });

  // Its third argument sets how many numbers one value holds. The engine doesn't count them against its memory limit.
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
      message: `repeat() is refused here, ${UNBOUNDED}.`,
      reason: 'sql_not_allowed',
    });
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
      message: `${name}() is refused here, ${UNBOUNDED}. It works in FROM: SELECT … FROM ${name}(…).`,
      reason: 'sql_not_allowed',
    });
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
