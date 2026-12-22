/**
 * @fileoverview Tests of SQL that need more of the engine than a unit test has time for: a query
 * that can't be interrupted, and everything the engine offers that could list its tables.
 * @module tests/integration/canvas-engine.int.test
 */

import type { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import { DuckDBInstance } from '@duckdb/node-api';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dataframeQueryTool } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { useCanvas } from '../helpers/canvas.js';
import { track, until } from '../helpers/clock.js';
import { SECOND } from '../helpers/openings.js';

describe('a query that the engine is still planning', () => {
  const canvas = useCanvas();

  /** Compares long texts while it is planned, which takes the engine a good part of a second. */
  const STUBBORN = `SELECT list_sum(list_transform([${Array.from({ length: 20 }, (_, n) => n).join()}], lambda n: levenshtein('${'ab'.repeat(1000)}' || n, '${'ba'.repeat(1000)}'))) AS n`;

  it('is given up after 50 seconds, and keeps its turn until the engine is done', async () => {
    await canvas.stage([{}]);
    const instance = await canvas.service.acquireShared(canvas.context(), { create: false });
    const sent = vi.spyOn(Object.getPrototypeOf(instance) as CanvasInstance, 'query');
    const send = (sql: string) => track(canvas.bridge.query(sql, 5, canvas.context()));

    const queries = [send(STUBBORN), send(STUBBORN)];
    await until(() => sent.mock.calls.filter(([sql]) => sql === STUBBORN).length === 2);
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
