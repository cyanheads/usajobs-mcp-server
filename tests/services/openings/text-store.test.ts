/**
 * @fileoverview Shared text pages, cancellation, overlapping scopes and cache pressure.
 * @module tests/services/openings/text-store.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TextStore } from '@/services/openings/text-store.js';
import { Deadline } from '@/services/usajobs/deadline.js';
import { inSeries, toAnnouncement } from '../../helpers/announcements.js';
import { resultOf, track } from '../../helpers/clock.js';
import { MINUTE, useOpenings } from '../../helpers/openings.js';
import { ANNOUNCEMENT_TEXT, delayed, json, silence } from '../../helpers/upstream.js';
import { pageBody } from '../../helpers/usajobs-records.js';

const services = useOpenings();
const { upstream } = services;
const today = '2026-12-22';
const one = (usajobsControlNumber: number, series = '0610') =>
  toAnnouncement({ usajobsControlNumber, ...inSeries(series, '1360') });
const text = (usajobsControlNumber: number) => ({ usajobsControlNumber, duties: 'Rescue boats' });
const calls = () =>
  upstream.requests.map(({ request }) => new URL(request.url).searchParams.get('PositionSeries'));
let store: TextStore;

beforeEach(() => {
  store = new TextStore(services.client);
});
afterEach(() => store.dispose());

async function read(
  rows = [one(1), one(2)],
  series = ['0610'],
  owner = new AbortController(),
  budgetMs?: number,
) {
  using deadline = new Deadline(owner.signal, budgetMs);
  return await store.search(
    'rescue boat',
    series.map((code) => ({ series: code })),
    rows,
    today,
    { context: createMockContext(), deadline },
  );
}

describe('an in-flight text page', () => {
  it.each(['cancel', 'timeout'])(
    'serves the second waiter when the first leaves by %s',
    async (reason) => {
      upstream.serve(
        ANNOUNCEMENT_TEXT,
        (p) => !p.has('page'),
        delayed(
          1_000,
          json(pageBody([text(1)], { next: `${ANNOUNCEMENT_TEXT}?page=2`, totalCount: 2 })),
        ),
      );
      upstream.serve(
        ANNOUNCEMENT_TEXT,
        (p) => p.has('page'),
        delayed(5_000, json(pageBody([text(2)]))),
      );
      const owner = new AbortController();
      const first = track(read(undefined, undefined, owner, 3_000));
      await vi.advanceTimersByTimeAsync(2_000);
      const other = read();
      if (reason === 'cancel') owner.abort(new Error('left'));
      await vi.advanceTimersByTimeAsync(1_500);
      expect(first.result).toMatchObject(
        reason === 'cancel'
          ? { status: 'rejected', reason: owner.signal.reason }
          : { status: 'fulfilled', value: { state: 'loading', pagesRead: 1 } },
      );
      expect(await resultOf(other)).toMatchObject({
        state: 'ready',
        missing: 0,
        rows: [one(1), one(2)],
      });
      expect(calls()).toEqual(['0610', null]);
      expect(services.client.isServingCallers).toBe(false);
    },
  );

  it.each(['dispose', 'cancel'])('aborts the last pending request on %s', async (reason) => {
    upstream.serve(ANNOUNCEMENT_TEXT, () => true, silence);
    const a = new AbortController();
    const b = new AbortController();
    const readers = Promise.allSettled([
      read(undefined, undefined, a),
      read(undefined, undefined, b),
    ]);
    await vi.advanceTimersByTimeAsync(500);
    a.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(upstream.requests[0]?.request.signal.aborted).toBe(false);
    if (reason === 'dispose') store.dispose();
    else b.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(upstream.requests[0]?.request.signal.aborted).toBe(true);
    expect(await readers).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }]);
    expect(services.client.isServingCallers).toBe(false);
  });

  it('keeps a stalled first page distinct from a partially read scope', async () => {
    upstream.serve(ANNOUNCEMENT_TEXT, () => true, silence);
    await expect(resultOf(read())).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });
});

describe('text cache', () => {
  it('merges by control number across pairs and expires from arrival, not last use', async () => {
    upstream.serve(ANNOUNCEMENT_TEXT, () => true, json(pageBody([text(1), text(2)])));
    const result = await resultOf(read([one(1), one(2), one(1)], ['0610', '1360']));
    expect(result).toMatchObject({ rows: [one(1), one(2)], missing: 0 });
    await vi.advanceTimersByTimeAsync(14 * MINUTE);
    await resultOf(read());
    expect(calls()).toEqual(['0610', '1360']);
    await vi.advanceTimersByTimeAsync(MINUTE);
    await resultOf(read());
    expect(calls()).toEqual(['0610', '1360', '0610']);
  });

  it('holds active scopes while evicting the least recently used texts across callers', async () => {
    const rows = Array.from({ length: 1500 }, (_, i) => one(i + 1));
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      (p) => p.get('PositionSeries') === '0610',
      json(pageBody(rows.map((r) => text(Number(r.controlNumber))))),
    );
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      (p) => p.get('PositionSeries') === '1360',
      delayed(3_000, json(pageBody([text(1501)]))),
    );
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      (p) => p.get('PositionSeries') === '2210',
      json(pageBody([text(1502)])),
    );
    expect(await resultOf(read(rows))).toMatchObject({ state: 'ready', rows: { length: 1500 } });
    await resultOf(read([one(1)]));
    const pending = read([one(2), one(1501)], ['1360']);
    await vi.advanceTimersByTimeAsync(500);
    await resultOf(read([one(1502, '2210')], ['2210']));
    expect(await resultOf(pending)).toMatchObject({ missing: 0, rows: [one(2), one(1501)] });
    await resultOf(read([one(1), one(2)]));
    expect(calls()).toEqual(['0610', '1360', '2210']);
    await resultOf(read([one(3)]));
    expect(calls()).toEqual(['0610', '1360', '2210', '0610']);
  });

  it('reads two full scopes concurrently without discarding a page still needed by a caller', async () => {
    const a = Array.from({ length: 1000 }, (_, i) => one(i + 1));
    const b = Array.from({ length: 1000 }, (_, i) => one(i + 1001, '2210'));
    for (const [series, rows] of [
      ['0610', a],
      ['2210', b],
    ] as const) {
      upstream.serve(
        ANNOUNCEMENT_TEXT,
        (p) => p.get('PositionSeries') === series,
        (request) => {
          const last = new URL(request.url).searchParams.has('page');
          const data = rows
            .slice(last ? 500 : 0, last ? 1000 : 500)
            .map((r) => text(Number(r.controlNumber)));
          const more = last
            ? undefined
            : { next: `${ANNOUNCEMENT_TEXT}?PositionSeries=${series}&page=2`, totalCount: 1000 };
          return delayed(500, json(pageBody(data, more)))(request);
        },
      );
    }
    const both = await resultOf(Promise.all([read(a), read(b, ['2210'])]));
    for (const result of both)
      expect(result).toMatchObject({ state: 'ready', rows: { length: 1000 } });
    expect(calls()).toHaveLength(4);
    await resultOf(read(b, ['2210']));
    expect(calls()).toHaveLength(4);
    // Only the first 500 texts were evicted. The first page supplies them all.
    expect(await resultOf(read(a))).toMatchObject({ missing: 0, rows: { length: 1000 } });
    expect(calls()).toHaveLength(5);
  });
});
