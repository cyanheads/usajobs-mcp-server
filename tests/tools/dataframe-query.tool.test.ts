/**
 * @fileoverview Tests for `usajobs_dataframe_query`: how each kind of value reaches both surfaces,
 * the names of columns, pages and limits, what is said about a result, and every way it can fail.
 * @module tests/tools/dataframe-query.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it, vi } from 'vitest';
import {
  buildDataframeQueryTool,
  dataframeQueryTool,
} from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { renderSqlTable } from '@/mcp-server/tools/shared/sql-table.js';
import { type Caller, sqlErrorIn, useCanvas } from '../helpers/canvas.js';
import { until } from '../helpers/clock.js';
import { tablesIn } from '../helpers/markdown-table.js';
import { SECOND } from '../helpers/openings.js';
import { dataOf, plainText } from '../helpers/tool-result.js';
import { announcement } from '../helpers/usajobs-records.js';

const strictTool = buildDataframeQueryTool({ clampLimits: false });

type Data = z.infer<typeof dataframeQueryTool.output> & {
  cap?: number;
  notice?: string;
  retrieved_at?: string;
  shown?: number;
  source: string;
  truncated?: boolean;
};

const SOURCE =
  'USAJOBS (https://www.usajobs.gov), US Office of Personnel Management. Unofficial service, not endorsed by OPM.';
const NO_ROWS =
  'The query returned no rows. Check the WHERE values against usajobs_dataframe_describe.';

const textOf = ({ content }: Awaited<ReturnType<ReturnType<typeof useCanvas>['call']>>) =>
  content.map((part) => (part.type === 'text' ? part.text : '')).join('\n');

describe('over one dataset', () => {
  const canvas = useCanvas({ isShared: true });

  const call = async (
    input: Record<string, unknown>,
    caller?: Caller,
    tool = dataframeQueryTool,
  ) => {
    // The first call of the file stages it. The engine answers nothing without a dataset.
    if (!(await canvas.tables())?.length) await canvas.stage([announcement(), {}, {}]);
    return canvas.call(tool, input, caller);
  };
  const query = async (sql: string, input = {}) => dataOf<Data>(await call({ sql, ...input }));
  const failed = async (input: Record<string, unknown>, tool = dataframeQueryTool) =>
    sqlErrorIn(await call(input, {}, tool));
  const datasetName = async () => {
    await query('SELECT 1');
    const [table = ''] = (await canvas.tables()) ?? [];
    return table.replace(/_[a-z]+$/, '');
  };

  describe('a value', () => {
    it.each<[string, unknown, string]>([
      ['1::INTEGER', 1, '1'],
      ['61000.5::DOUBLE', 61000.5, '61000.5'],
      ['1.10::DECIMAL(5, 2)', '1.10', '1.10'],
      ['9007199254740993', '9007199254740993', '9007199254740993'],
      [
        '170141183460469231731687303715884105727',
        '170141183460469231731687303715884105727',
        '170141183460469231731687303715884105727',
      ],
      ['count(*)', '1', '1'],
      ["year(DATE '2026-12-14')", '2026', '2026'],
      ["'nan'::DOUBLE", 'NaN', 'NaN'],
      ["'-inf'::DOUBLE", '-Infinity', '-Infinity'],
      ['true', true, 'true'],
      ['false', false, 'false'],
      ['NULL', null, 'NULL'],
      ["''", '', ''],
      ["DATE '2024-02-29'", '2024-02-29', '2024-02-29'],
      [
        "TIMESTAMP '2024-02-29 13:14:15.123456'",
        '2024-02-29 13:14:15.123456',
        '2024-02-29 13:14:15.123456',
      ],
      ['[1, NULL, 3]', [1, null, 3], '[1,null,3]'],
      ['[]::INTEGER[]', [], '[]'],
      ["[['a|b'], ['c\\d']]", [['a|b'], ['c\\d']], '[["a|b"],["c\\\\d"]]'],
      [
        "{'grade': 9, 'dates': [DATE '2024-02-29'], 'pay': {'min': NULL}}",
        { grade: 9, dates: ['2024-02-29'], pay: { min: null } },
        '{"grade":9,"dates":["2024-02-29"],"pay":{"min":null}}',
      ],
      ["MAP {'vet': 2}", [{ key: 'vet', value: 2 }], '[{"key":"vet","value":2}]'],
      ["MAP {'__proto__': 2}", [{ key: '__proto__', value: 2 }], '[{"key":"__proto__","value":2}]'],
    ])('of %s is on both surfaces', async (expression, value, shown) => {
      const result = await call({ sql: `SELECT ${expression} AS v` });

      expect(dataOf<Data>(result)).toMatchObject({ columns: ['v'], rows: [{ v: value }] });
      expect(tablesIn(textOf(result))).toEqual([[['v'], [shown]]]);
    });

    it.each([
      ['a pipe', 'a|b'],
      ['backslashes', 'a\\b \\| \\\\ c\\'],
      ['Markdown', '**b** _i_ `c` ~~s~~ [l](https://www.example.com) ![i](x) # h'],
      ['HTML', '<b>b</b> <br> &amp; &#42; <!-- c -->'],
      ['the start of a list', '- one'],
      ['blanks at its ends', '  one  '],
      ['only blanks', '   '],
      ['the word for no value', 'NULL'],
      ['other kinds of line ends', 'one\u2028two\u2029three\u0085four'],
      ['an emoji', '🌊'],
    ])('with %s is shown as it is', async (_, value) => {
      const result = await call({ sql: `SELECT '${value.replaceAll("'", "''")}' AS v` });

      expect(dataOf<Data>(result).rows).toEqual([{ v: value }]);
      expect(tablesIn(textOf(result))).toEqual([[['v'], [value]]]);
    });

    it('with line breaks stays in its cell', async () => {
      const result = await call({ sql: "SELECT 'one\ntwo\r\nthree\rfour\n' AS v, 5 AS n" });

      expect(dataOf<Data>(result).rows).toEqual([{ v: 'one\ntwo\r\nthree\rfour\n', n: 5 }]);
      expect(tablesIn(textOf(result))).toEqual([
        [
          ['v', 'n'],
          ['one\ntwo\nthree\nfour\n', '5'],
        ],
      ]);
    });

    // As for a column of that name: the caller hears about a value that would be missing.
    it.each([
      "SELECT {'__proto__': 5, 'a': 1} AS v",
      'SELECT ROW(5, 1)::STRUCT("__proto__" INTEGER, a INTEGER) AS v',
      'SELECT v FROM (SELECT 5 AS "__proto__", 1 AS a) v',
      `SELECT struct_insert({'a': 1}, "__proto__" := 5) AS v`,
      'SELECT v FROM (VALUES (5, 1)) v("__proto__", a)',
      'WITH v("__proto__") AS (SELECT 5) SELECT v FROM v',
    ])('is not left out of a struct without a word: %s', async (sql) => {
      expect(await failed({ sql })).toMatchObject({
        message: `The rows can't hold a value called "__proto__". Give it another name.`,
        data: { reason: 'invalid_sql' },
      });
    });

    it('can be the text of that name', async () => {
      const sql = "SELECT ['__proto__'] AS v WHERE '__proto__' IN ('__proto__', 'a')";
      expect(dataOf<Data>(await call({ sql })).rows).toEqual([{ v: ['__proto__'] }]);
    });
  });

  describe('the columns', () => {
    it.each<[string, string, string[], Record<string, unknown>]>([
      ['in the order of the SELECT', "'z' AS b, 2 AS a", ['b', 'a'], { b: 'z', a: 2 }],
      [
        'even when they are numbers',
        '1 AS z, 2 AS "1", 3 AS "0"',
        ['z', '1', '0'],
        { z: 1, 1: 2, 0: 3 },
      ],
      [
        'numbered when a name repeats',
        '1 AS a, 2 AS a, 3 AS a',
        ['a', 'a:1', 'a:2'],
        { a: 1, 'a:1': 2, 'a:2': 3 },
      ],
      ['apart when only their case differs', '1 AS a, 2 AS "A"', ['a', 'A'], { a: 1, A: 2 }],
      ['under a name that objects have', '1 AS constructor', ['constructor'], { constructor: 1 }],
      [
        'with markup in the name',
        '1 AS "**n|m\\** <i>"',
        ['**n|m\\** <i>'],
        { '**n|m\\** <i>': 1 },
      ],
    ])('come %s', async (_, list, columns, row) => {
      const result = await call({ sql: `SELECT ${list}` });
      const data = dataOf<Data>(result);

      expect(data.columns).toEqual(columns);
      expect(data.rows).toEqual([row]);
      expect(tablesIn(textOf(result))).toEqual([
        [columns, columns.map((column) => String(row[column]))],
      ]);
    });

    it('can have a line break in the name', async () => {
      const result = await call({ sql: 'SELECT 1 AS "one\ntwo"' });

      expect(dataOf<Data>(result).columns).toEqual(['one\ntwo']);
      expect(tablesIn(textOf(result))).toEqual([[['one\ntwo'], ['1']]]);
    });

    it.each([
      ['__proto__', '1 AS "__proto__"'],
      ['__proto__', '1 AS a, 2 AS "__proto__"'],
      ['constructor:1', '1 AS constructor, 2 AS constructor'],
      ['a:1', '1 AS a, 2 AS a, 3 AS "a:1"'],
      ['a:1', '1 AS "a:1", 2 AS a, 3 AS a'],
    ])('are refused when a row cannot hold %s: %s', async (name, list) => {
      expect(await failed({ sql: `SELECT ${list}` })).toMatchObject({
        message: `The rows can't hold a value called "${name}". Give it another name.`,
        data: { reason: 'invalid_sql' },
      });
    });

    it('are named without a row, repeated ones too', async () => {
      const result = await call({ sql: 'SELECT 1 AS "a|b", 2 AS "a|b" WHERE false' });

      expect(dataOf<Data>(result)).toMatchObject({
        columns: ['a|b', 'a|b:1'],
        rows: [],
        row_count: 0,
      });
      expect(plainText(result)).toContain('**Columns:** a|b, a|b:1');
    });
  });

  describe('a page', () => {
    it('is 25 rows unless told otherwise, and says that there are more', async () => {
      const result = await call({ sql: 'SELECT n::INTEGER AS n FROM range(60) t(n)' });
      const data = dataOf<Data>(result);

      expect(data).toMatchObject({
        row_count: 25,
        truncated: true,
        shown: 25,
        cap: 25,
        notice:
          'More rows matched. Aggregate, raise limit up to 1000, or page with ORDER BY, LIMIT, and OFFSET.',
        source: SOURCE,
      });
      expect(data.rows).toEqual(Array.from({ length: 25 }, (_, n) => ({ n })));
      const text = plainText(result);
      expect(text).toContain('**Rows returned:** 25');
      expect(text).toContain(data.notice);
      expect(text).toContain(SOURCE);
      expect(tablesIn(textOf(result))[0]).toHaveLength(26);
    });

    it('says nothing when it holds all there is', async () => {
      const data = await query('FROM range(25)');

      expect(data.row_count).toBe(25);
      expect(Object.keys(data).sort()).toEqual(['columns', 'row_count', 'rows', 'source']);
    });

    it('says so when it is empty, as it is past the end', async () => {
      const paged = 'SELECT n::INTEGER AS n FROM range(5) t(n) ORDER BY n LIMIT 3 OFFSET';
      expect((await query(`${paged} 3`)).rows).toEqual([{ n: 3 }, { n: 4 }]);

      const result = await call({ sql: `${paged} 6` });

      expect(dataOf<Data>(result)).toEqual({
        columns: ['n'],
        rows: [],
        row_count: 0,
        source: SOURCE,
        notice: NO_ROWS,
      });
      expect(plainText(result)).toContain(NO_ROWS);
    });

    it.each([
      [1000, 1000, undefined],
      [999, 999, undefined],
      [1001, 1000, 'limit 1001 was reduced to 1000, the most one call returns.'],
      [50_000, 1000, 'limit 50000 was reduced to 1000, the most one call returns.'],
    ])('has at most 1,000 rows: limit %d', async (limit, rows, reduced) => {
      const { cap, notice, row_count } = await query('FROM range(1001)', { limit });

      expect({ cap, row_count }).toEqual({ cap: rows, row_count: rows });
      const more =
        rows < 1000
          ? 'More rows matched. Aggregate, raise limit up to 1000, or page with ORDER BY, LIMIT, and OFFSET.'
          : 'More rows matched. Aggregate, or page with ORDER BY, LIMIT, and OFFSET.';
      expect(notice).toBe(reduced === undefined ? more : `${reduced} ${more}`);
    });

    it('of a reduced limit says so when nothing is missing, and when nothing is there', async () => {
      const reduced = 'limit 2000 was reduced to 1000, the most one call returns.';

      expect((await query('SELECT 1', { limit: 2000 })).notice).toBe(reduced);
      expect((await query('SELECT 1 WHERE false', { limit: 2000 })).notice).toBe(
        `${reduced} ${NO_ROWS}`,
      );
    });

    it('takes a limit sent as text', async () => {
      expect((await query('FROM range(9)', { limit: '2' })).row_count).toBe(2);
    });

    it.each([0, -1, 2.5, 'many'])('is refused with a limit of %s', async (limit) => {
      expect((await failed({ sql: 'SELECT 1', limit })).code).toBe(JsonRpcErrorCode.InvalidParams);
    });

    it('is refused over the cap when the server is told to', async () => {
      expect(await failed({ sql: 'SELECT 1', limit: 1001 }, strictTool)).toMatchObject({
        code: JsonRpcErrorCode.InvalidParams,
        data: { issues: [{ path: ['limit'], maximum: 1000 }] },
      });
      const atCap = await call({ sql: 'FROM range(1001)', limit: 1000 }, {}, strictTool);
      expect(dataOf<Data>(atCap).row_count).toBe(1000);
    });

    it('advertises a maximum only when that holds', () => {
      const limitOf = (tool: typeof dataframeQueryTool) =>
        z.toJSONSchema(tool.input, { io: 'input' }).properties?.limit;
      expect(limitOf(dataframeQueryTool)).toMatchObject({ minimum: 1, default: 25 });
      expect(limitOf(dataframeQueryTool)).not.toHaveProperty('maximum');
      expect(limitOf(strictTool)).toMatchObject({ minimum: 1, maximum: 1000, default: 25 });
    });
  });

  it('gives the time of the data beside the rows of a dataset', async () => {
    const result = await call({ sql: `SELECT title FROM ${await datasetName()}_announcements` });

    expect(dataOf<Data>(result)).toMatchObject({
      row_count: 3,
      retrieved_at: '2026-12-22T16:58:30.000Z',
    });
    expect(plainText(result)).toContain('2026-12-22T16:58:30.000Z');
  });

  it('takes SQL of 10,000 characters and no more', async () => {
    const sql = (length: number) => `SELECT 1 AS n -- ${'x'.repeat(length - 17)}`;
    expect(sql(10_000)).toHaveLength(10_000);

    expect((await query(sql(10_000))).rows).toEqual([{ n: 1 }]);
    expect((await failed({ sql: sql(10_001) })).code).toBe(JsonRpcErrorCode.InvalidParams);
    expect((await failed({ sql: '' })).code).toBe(JsonRpcErrorCode.InvalidParams);
    expect((await failed({})).code).toBe(JsonRpcErrorCode.InvalidParams);
  });

  describe('a failure', () => {
    it.each([
      ['dataset_not_found', JsonRpcErrorCode.NotFound, 'FROM df_AAAAAAAAAA_paths'],
      ['invalid_sql', JsonRpcErrorCode.ValidationError, 'SELECT tide'],
      ['invalid_sql', JsonRpcErrorCode.ValidationError, 'SELECT FROM WHERE'],
      ['invalid_sql', JsonRpcErrorCode.ValidationError, "SELECT 'many'::INTEGER"],
      ['sql_not_allowed', JsonRpcErrorCode.ValidationError, 'DROP TABLE tides'],
      ['sql_not_allowed', JsonRpcErrorCode.ValidationError, 'SELECT 1; SELECT 2'],
      ['sql_not_allowed', JsonRpcErrorCode.ValidationError, "SELECT repeat('x', 5)"],
    ])('is %s, with a way on', async (reason, code, sql) => {
      expect(await failed({ sql })).toMatchObject({
        code,
        data: { reason, retryable: false, recovery: { hint: recoveryOf(reason) } },
      });
    });

    it.each([
      [
        'is larger than 10 MB',
        "SELECT string_agg('tide clerk', '') AS v FROM range(1100000)",
        'A result may hold 10 MB, and this one is larger.',
        'Select fewer columns, lower limit, or shorten long text, as in left(title, 200).',
      ],
      [
        'has more than 1,000 columns',
        `SELECT ${Array.from({ length: 1001 }, (_, n) => n).join()}`,
        'A result may have 1,000 columns, and this one has more.',
        'Name the columns you need.',
      ],
    ])(
      'is query_too_heavy when the result %s, with a way to make it fit',
      async (_, sql, message, hint) => {
        const result = await call({ sql });

        expect(sqlErrorIn(result)).toMatchObject({
          code: JsonRpcErrorCode.ValidationError,
          message: `${message} ${hint}`,
          data: { reason: 'query_too_heavy', retryable: false, recovery: { hint } },
        });
        // The message has the advice in it already.
        expect(plainText(result).split(hint)).toHaveLength(2);
      },
    );

    describe('of a PIVOT without its values', () => {
      const HINT =
        "A PIVOT has to list the values it makes columns of: PIVOT … ON status IN ('Job canceled', 'Job closed') USING count() GROUP BY open_year.";

      it.each([
        'PIVOT {t} ON status USING count(*)',
        'SELECT * FROM (PIVOT {t} ON status USING count(*) GROUP BY open_year)',
        'pivot_wider {t} ON status',
      ])('says to list them: %s', async (sql) => {
        const result = await call({
          sql: sql.replace('{t}', `${await datasetName()}_announcements`),
        });

        expect(sqlErrorIn(result)).toMatchObject({
          message: `Canvas query must be SELECT. ${HINT}`,
          data: { reason: 'sql_not_allowed', recovery: { hint: HINT } },
        });
        expect(plainText(result).split(HINT)).toHaveLength(2);
      });

      it('prints it as it can be sent, as every other replacement', async () => {
        const table = `${await datasetName()}_announcements`;
        for (const [sql, instead] of [
          [`PIVOT ${table} ON status USING count(*)`, 'USING count() GROUP BY open_year'],
          ["SELECT lpad('1', 2, '0')", "right(concat('00', x), 2)"],
          ["SELECT format('{}', 1)", "concat(round(x, 1), '%')"],
        ] as const) {
          // The text itself, whose Markdown escapes would be part of the SQL.
          expect(JSON.stringify((await call({ sql })).content)).toContain(instead);
        }
      });

      it('names a form that works', async () => {
        const form = HINT.slice(HINT.indexOf('PIVOT …'), -1);
        const { columns } = await query(
          form.replaceAll('…', `${await datasetName()}_announcements`),
        );
        expect(columns).toEqual(['open_year', 'Job canceled', 'Job closed']);
      });

      it('is not what a write gets that has the word in a text', async () => {
        const { message } = await failed({ sql: "CREATE TABLE tides AS SELECT 'PIVOT' AS word" });
        expect(message).not.toContain('has to list');
      });
    });

    it('names what is wrong, and gives no advice but its own', async () => {
      const { data, message } = await failed({ sql: 'SELECT tide_height FROM range(1)' });

      expect(message).toContain('tide_height');
      expect(Object.keys(data).sort()).toEqual(['reason', 'recovery', 'retryable']);
    });
  });
});

describe('with every turn taken', () => {
  const canvas = useCanvas();
  const ENDLESS = 'SELECT count(*) AS n FROM range(100000000000000) t(i) WHERE i % 7 = 3';

  it('is sql_busy, then query_too_heavy, each with a way on', async () => {
    await canvas.stage([{}]);
    const run = (sql: string) => canvas.call(dataframeQueryTool, { sql });
    const heavy = [run(ENDLESS), run(ENDLESS)];
    const waiting = run('SELECT 1');
    let turns = 3;
    await until(() => turns-- === 0);

    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(sqlErrorIn(await waiting)).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: {
        reason: 'sql_busy',
        retryAfter: 20,
        retryable: true,
        recovery: { hint: recoveryOf('sql_busy') },
      },
    });

    await vi.advanceTimersByTimeAsync(10 * SECOND);
    for (const result of await Promise.all(heavy)) {
      expect(sqlErrorIn(result)).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'query_too_heavy',
          retryable: false,
          recovery: { hint: recoveryOf('query_too_heavy') },
        },
      });
    }
  });

  it('ends for a caller who leaves', async () => {
    await canvas.stage([{}]);
    const owner = new AbortController();
    const answer = canvas.call(dataframeQueryTool, { sql: ENDLESS }, { signal: owner.signal });
    let turns = 3;
    await until(() => turns-- === 0);

    owner.abort();

    expect((await answer).structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
  });

  it('says that nothing is staged before anything is', async () => {
    const { data, message } = sqlErrorIn(
      await canvas.call(dataframeQueryTool, { sql: 'SELECT 1' }),
    );

    expect(message).toBe('There is no dataset to query.');
    expect(data.reason).toBe('dataset_not_found');
  });

  it('shows a value of a million characters whole', async () => {
    const title = 'tide|'.repeat(200_000);
    const { name } = await canvas.stage([{ positionTitle: title }]);

    const result = await canvas.call(dataframeQueryTool, {
      sql: `SELECT title FROM ${name}_announcements`,
    });

    expect(dataOf<Data>(result).rows[0]?.title === title).toBe(true);
    expect(textOf(result).split('tide\\|')).toHaveLength(200_001);
  });
});

it('shows a key that is only in a row after the columns', () => {
  expect(tablesIn(renderSqlTable(['b'], [{ a: 1, b: 2 }, { b: 3 }]))).toEqual([
    [
      ['b', 'a'],
      ['2', '1'],
      ['3', 'NULL'],
    ],
  ]);
});

/** What the tool declares for a reason. */
function recoveryOf(reason: string) {
  const declared = dataframeQueryTool.errors?.find((error) => error.reason === reason);
  if (!declared) throw new Error(`${reason} is not declared`);
  return declared.recovery;
}
