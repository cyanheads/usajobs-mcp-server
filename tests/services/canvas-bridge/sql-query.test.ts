/**
 * @fileoverview Tests for running SQL: two queries at a time and the wait of the others, the time
 * limits, a caller who leaves, running out of memory, and what a caller is told of each.
 * @module tests/services/canvas-bridge/sql-query.test
 */

import type { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it, vi } from 'vitest';
import { disposeCanvasBridge } from '@/services/canvas-bridge/canvas-bridge.js';
import { runs, useCanvas } from '../../helpers/canvas.js';
import { type Tracked, track, until } from '../../helpers/clock.js';
import { SECOND } from '../../helpers/openings.js';

/** Counts for minutes unless it is stopped, and takes no memory for it. */
const ENDLESS = 'SELECT count(*) AS n FROM range(100000000000000) t(i) WHERE i % 7 = 3';

const LEFT = new Error('The caller left.');

describe('with the memory it needs', () => {
  const canvas = useCanvas();

  interface Query extends Tracked<Awaited<ReturnType<typeof canvas.bridge.query>>> {
    cancel(): void;
  }

  /** Sends SQL as a caller of its own, and lets it get as far as the engine or the line before it. */
  async function send(sql: string, limit = 5): Promise<Query> {
    const owner = new AbortController();
    const answer = canvas.bridge.query(sql, limit, canvas.context({ signal: owner.signal }));
    const query = Object.assign(track(answer), { cancel: () => owner.abort(LEFT) });
    // Nothing on the way there waits for anything but promises.
    let turns = 3;
    await until(() => turns-- === 0);
    return query;
  }
  /** Two endless queries, once the engine has both. Until then a cancellation has nothing to interrupt. */
  async function occupy(): Promise<[Query, Query]> {
    const instance = await canvas.service.acquireShared(canvas.context(), { create: false });
    const sent = vi.spyOn(Object.getPrototypeOf(instance) as CanvasInstance, 'query');
    const queries: [Query, Query] = [await send(ENDLESS), await send(ENDLESS)];
    await until(() => sent.mock.calls.filter(([sql]) => runs(sql, ENDLESS)).length === 2);
    sent.mockRestore();
    return queries;
  }
  const settled = (...queries: Query[]) =>
    until(() => queries.every(({ result }) => result !== undefined));
  const rowsOf = ({ result }: Query) =>
    result?.status === 'fulfilled' ? result.value.rows : result;
  const errorOf = ({ result }: Query) => (result?.status === 'rejected' ? result.reason : result);

  it('runs two queries at a time, and the next in line when one ends', async () => {
    await canvas.stage([{}]);
    const first = await send(ENDLESS);
    const second = await send(ENDLESS);
    const third = await send('SELECT 3 AS n');
    const fourth = await send('SELECT 4 AS n');
    await vi.advanceTimersByTimeAsync(19 * SECOND);
    expect([first, second, third, fourth].map(({ result }) => result)).toEqual(
      Array(4).fill(undefined),
    );

    second.cancel();
    await settled(third, fourth);

    expect(rowsOf(third)).toEqual([{ n: 3 }]);
    expect(rowsOf(fourth)).toEqual([{ n: 4 }]);
    expect(first.result).toBeUndefined();
    first.cancel();
    await settled(first);
  });

  it('turns a query away after 20 seconds in line, and stops a running one after 30', async () => {
    await canvas.stage([{}]);
    const running = await occupy();
    const waiting = await send('SELECT 1');

    await vi.advanceTimersByTimeAsync(20 * SECOND - 1);
    expect(waiting.result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(errorOf(waiting)).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: 'Other queries are still running, and this one did not get its turn.',
      data: { reason: 'sql_busy', retryAfter: 20 },
    });

    await vi.advanceTimersByTimeAsync(10 * SECOND - 1);
    expect(running.map(({ result }) => result)).toEqual([undefined, undefined]);
    await vi.advanceTimersByTimeAsync(1);
    await settled(...running);
    for (const query of running) {
      expect(errorOf(query)).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        message: 'The query was stopped after 30 seconds.',
        data: { reason: 'query_too_heavy' },
      });
    }
    expect((await canvas.bridge.query('SELECT 1 AS n', 5, canvas.context())).rows).toEqual([
      { n: 1 },
    ]);
  });

  it('gives a query that waited its whole 30 seconds as well', async () => {
    await canvas.stage([{}]);
    const running = [await send(ENDLESS), await send(ENDLESS)];
    await vi.advanceTimersByTimeAsync(11 * SECOND);
    const waiting = await send(ENDLESS);

    await vi.advanceTimersByTimeAsync(19 * SECOND);
    await settled(...running);
    await vi.advanceTimersByTimeAsync(30 * SECOND - 1);
    expect(waiting.result).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    await settled(waiting);
    expect(errorOf(waiting)).toMatchObject({ data: { reason: 'query_too_heavy' } });
  });

  it('turns a query away at once when a hundred wait already', async () => {
    await canvas.stage([{}]);
    const queries = [await send(ENDLESS), await send(ENDLESS)];
    const line = Array.from({ length: 100 }, () => send('SELECT 1'));
    queries.push(...(await Promise.all(line)));
    expect(queries.every(({ result }) => result === undefined)).toBe(true);

    const extra = await send('SELECT 1');

    expect(errorOf(extra)).toMatchObject({
      data: { reason: 'sql_busy', retryAfter: expect.any(Number) },
    });

    // The place of a caller who leaves is free at once.
    queries[50]?.cancel();
    queries.push(await send('SELECT 1'));
    expect(queries.at(-1)?.result).toBeUndefined();
    for (const query of queries) query.cancel();
    await settled(...queries);
  });

  describe('a caller who leaves', () => {
    it('ends the query for good, and gives up its turn', async () => {
      await canvas.stage([{}]);
      const queries = await occupy();

      for (const query of queries) query.cancel();
      await settled(...queries);

      expect(queries.map(errorOf)).toEqual([LEFT, LEFT]);
      const next = [await send('SELECT 1 AS n'), await send('SELECT 2 AS n')];
      await settled(...next);
      expect(next.map(rowsOf)).toEqual([[{ n: 1 }], [{ n: 2 }]]);
    });

    it('leaves the line as well, and the one behind moves up', async () => {
      await canvas.stage([{}]);
      const running = [await send(ENDLESS), await send(ENDLESS)];
      const leaving = await send('SELECT 1 AS n');
      const behind = await send('SELECT 2 AS n');

      leaving.cancel();
      await settled(leaving);
      expect(errorOf(leaving)).toBe(LEFT);
      expect(behind.result).toBeUndefined();

      running[0]?.cancel();
      await settled(behind);
      expect(rowsOf(behind)).toEqual([{ n: 2 }]);
      running[1]?.cancel();
      await settled(...running);
    });

    it('before the call has its error back untouched', async () => {
      await canvas.stage([{}]);
      const ctx = canvas.context({ signal: AbortSignal.abort(LEFT) });

      await expect(canvas.bridge.query('SELECT 1', 5, ctx)).rejects.toBe(LEFT);
    });
  });

  it('sends the line away when the server stops', async () => {
    await canvas.stage([{}]);
    const running = [await send(ENDLESS), await send(ENDLESS)];
    const waiting = await send('SELECT 1');

    disposeCanvasBridge();
    await settled(waiting);

    expect(errorOf(waiting)).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    for (const query of running) query.cancel();
    await settled(...running);
  });

  it('returns up to the limit, and says whether there was more', async () => {
    await canvas.stage([{}]);
    const read = async (rows: number, limit: number) => {
      const result = await canvas.bridge.query(`FROM range(${rows})`, limit, canvas.context());
      return [result.rows.length, result.truncated];
    };

    expect(await read(2, 3)).toEqual([2, false]);
    expect(await read(3, 3)).toEqual([3, false]);
    expect(await read(4, 3)).toEqual([3, true]);
    expect(await read(0, 3)).toEqual([0, false]);
  });

  describe('a message', () => {
    const messageOf = async (sql: string): Promise<string> => {
      await canvas.stage([{}]);
      const query = await send(sql);
      await settled(query);
      return errorOf(query).message;
    };

    it('keeps the advice of the engine, without the piece of SQL it points at', async () => {
      const { name } = await canvas.stage([{}]);
      expect(await messageOf(`SELECT\n  titel\nFROM ${name}_announcements`)).toMatch(
        /Referenced column "titel" not found in FROM clause!\nCandidate bindings: "title".*"$/,
      );
      expect(await messageOf('SELECT FROM WHERE')).toMatch(/syntax error at or near "WHERE"$/);
      expect(await messageOf("SELECT sum('a')")).toMatch(
        /"sum\(STRING_LITERAL\)"\. In order to select one, please add explicit type casts\.$/,
      );
    });

    it.each(['LINE 1: x', 'a\n\nLINE 1: x\n  ^', '\nLINE 1: x\n ^^'])(
      'keeps a value of the SQL that looks like such a piece: %j',
      async (value) => {
        expect(await messageOf(`SELECT '${value}'::INTEGER`)).toMatch(
          new RegExp(`Could not convert string '${value.replaceAll('^', '\\^')}' to INT32$`),
        );
      },
    );

    it('of up to 500 characters stays whole, and a longer one is cut', async () => {
      await canvas.stage([{}]);
      const short = await messageOf(`SELECT ${'x'.repeat(100)}`);
      expect(short).toContain('x'.repeat(100));
      expect(short.length).toBeLessThan(500);
      expect(short.endsWith('…')).toBe(false);

      const long = await messageOf(`SELECT ${'x'.repeat(2000)}`);
      expect(long).toHaveLength(500);
      expect(long.endsWith('xxx…')).toBe(true);
    });

    // Characters of two code units, first at even and then at odd places.
    it.each(['', 'x'])('is not cut inside a character: "%s"', async (before) => {
      const message = await messageOf(`SELECT "${before}${'🌊'.repeat(400)}"`);

      expect(message.length).toBeLessThanOrEqual(500);
      expect(message.isWellFormed()).toBe(true);
      expect(message.endsWith('…')).toBe(true);
    });

    it('about a table repeats no more than 500 characters of its name', async () => {
      const message = await messageOf(`FROM "${'x'.repeat(2000)}"`);

      expect(message).toBe(`There is no table ${'x'.repeat(499)}….`);
    });
  });

  it('passes on a fault that is neither the SQL nor its size', async () => {
    await canvas.stage([{}]);
    const query = await send('SELECT get_type(1)');
    await settled(query);

    const error = errorOf(query);
    expect(error).toMatchObject({ code: JsonRpcErrorCode.DatabaseError });
    expect(error.data?.reason).toBeUndefined();
  });
});

describe('with little memory', () => {
  const canvas = useCanvas({ settings: { defaultMemoryLimitMb: 64 } });

  it('says that a query ran out of it, and answers the next one', async () => {
    await canvas.stage([{}]);
    const query = (sql: string) => canvas.bridge.query(sql, 5, canvas.context());

    // Ten million numbers of eight bytes.
    await expect(query('SELECT len(list(i)) FROM range(10000000) t(i)')).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: 'The query ran out of memory.',
      data: { reason: 'query_too_heavy' },
    });

    expect((await query('SELECT 1 AS n')).rows).toEqual([{ n: 1 }]);
  });
});
