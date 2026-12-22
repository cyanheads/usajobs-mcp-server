/**
 * @fileoverview Tests of SQL that need more of the engine than a unit test has time for: a query
 * that is still being planned when its time is up, and everything the engine offers that could
 * list its tables.
 * @module tests/integration/canvas-engine.int.test
 */

import type { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import { DuckDBInstance } from '@duckdb/node-api';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dataframeQueryTool } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { runs, useCanvas } from '../helpers/canvas.js';
import { track, until } from '../helpers/clock.js';
import { SECOND } from '../helpers/openings.js';

describe('a query that the engine is still planning', () => {
  const canvas = useCanvas();

  /** Takes the engine longer to plan than the clock of this test takes to move on. */
  const STUBBORN = `SELECT ${sumOver('a', sumOver('b', sumOver('c', 'a * b % (c + 1)')))} AS n`;
  function sumOver(name: string, term: string): string {
    return `list_sum(list_transform([${Array.from({ length: 300 }, (_, n) => n).join()}], lambda ${name}: ${term}))`;
  }

  it('is given up after 50 seconds, and keeps its turn until the engine is done', async () => {
    await canvas.stage([{}]);
    const instance = await canvas.service.acquireShared(canvas.context(), { create: false });
    const sent = vi.spyOn(Object.getPrototypeOf(instance) as CanvasInstance, 'query');
    const send = (sql: string) => track(canvas.bridge.query(sql, 5, canvas.context()));

    const queries = [send(STUBBORN), send(STUBBORN)];
    await until(() => sent.mock.calls.filter(([sql]) => runs(sql, STUBBORN)).length === 2);
    await vi.advanceTimersByTimeAsync(30 * SECOND);
    expect(queries.map(({ result }) => result)).toEqual([undefined, undefined]);

    await vi.advanceTimersByTimeAsync(20 * SECOND);
    for (const { result } of queries) {
      expect(result).toMatchObject({ reason: { data: { reason: 'query_too_heavy' } } });
    }
    const next = send('SELECT 1 AS n');
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(next.result).toMatchObject({ reason: { data: { reason: 'sql_busy' } } });

    // The clock stands still, so this one waits as long as the engine takes.
    expect((await canvas.bridge.query('SELECT 1 AS n', 5, canvas.context())).rows).toEqual([
      { n: 1 },
    ]);
  });
});

describe('what the engine offers', () => {
  const PARTS = 4;
  const canvas = useCanvas({ isShared: true });
  let sources: string[];
  let theirs: string;

  beforeAll(async () => {
    theirs = (await canvas.stage([{ positionTitle: 'Lighthouse Keeper' }])).name;
    const near = `${theirs.slice(0, -1)}${theirs.endsWith('A') ? 'B' : 'A'}_paths`;
    const engine = await (await DuckDBInstance.create(':memory:')).connect();
    const read = async (sql: string) =>
      (await engine.runAndReadAll(sql)).getRowsJson() as [string, string][];
    const functions = await read(
      "SELECT DISTINCT function_name, '' FROM duckdb_functions() WHERE function_type IN ('table', 'table_macro', 'pragma') ORDER BY 1",
    );
    const views = await read(
      'SELECT DISTINCT schema_name, view_name FROM duckdb_views() WHERE internal ORDER BY ALL',
    );
    engine.closeSync();
    sources = [
      ...functions.flatMap(([name]) => [`"${name}"()`, `"${name}"('${near}')`]),
      ...views.map(([schema, view]) => `"${schema}"."${view}"`),
    ];
  });

  it.each(Array.from({ length: PARTS }, (_, part) => part + 1))(
    'gives no rows and no names away in FROM, part %d of 4',
    async (part) => {
      const mine = sources.filter((_, index) => index % PARTS === part - 1);
      expect(mine.length).toBeGreaterThan(40);

      const answers = await Promise.all(
        mine.map(async (source) => {
          const answer = await canvas.call(dataframeQueryTool, { sql: `FROM ${source}` });
          const text = JSON.stringify(answer).toUpperCase();
          return { source, isRefused: answer.isError, isSilent: !text.includes(theirs.slice(3)) };
        }),
      );

      expect(answers.filter(({ isRefused, isSilent }) => !(isRefused && isSilent))).toEqual([]);
    },
  );
});

describe('the engine', () => {
  const canvas = useCanvas();

  it('has no macro that calls a refused function, but those that are refused themselves', async () => {
    const engine = await (await DuckDBInstance.create(':memory:')).connect();
    const rows = await engine.runAndReadAll(
      `WITH macros AS (
       SELECT function_name AS name, CASE function_type WHEN 'macro' THEN 'SELECT ' ELSE '' END || macro_definition AS body
       FROM duckdb_functions() WHERE macro_definition IS NOT NULL
     )
     SELECT DISTINCT name, unnest(regexp_extract_all(json_serialize_sql(body)::VARCHAR, '"function_name":"([^"]+)"', 1)) FROM macros ORDER BY ALL`,
    );
    engine.closeSync();
    const calls = rows.getRowsJson() as [macro: string, called: string][];
    expect(calls.length).toBeGreaterThan(100);

    await canvas.stage([{}]);
    const refused = new Set<string>();
    for (const name of new Set(calls.flat())) {
      // Quoted, because some are operators.
      for (const sql of [`SELECT "${name}"()`, `FROM "${name}"()`]) {
        const { message } = await canvas.bridge.query(sql, 1, canvas.context()).then(
          () => ({ message: '' }),
          (error: Error) => error,
        );
        if (message.startsWith(`${name}() is refused here`)) refused.add(name);
      }
    }

    expect(refused.size).toBeGreaterThan(5);
    // The one that is left counts the places of a list that is there already.
    expect(calls.filter(([macro, called]) => refused.has(called) && !refused.has(macro))).toEqual([
      ['generate_subscripts', 'generate_series'],
    ]);
  });
});
