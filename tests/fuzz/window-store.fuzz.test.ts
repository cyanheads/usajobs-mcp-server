/**
 * @fileoverview Random calls for overlapping windows of the archive, which are cancelled, run out
 * of time, meet failures and refused tokens, and come back. Whatever happens on the way, a call
 * that is answered has every announcement of its windows, and no window has two readers.
 *
 * Each case is a seed, so one that fails can be run again by itself.
 * @module tests/fuzz/window-store.fuzz.test
 */

import { describe, expect, it, vi } from 'vitest';
import type { WindowQuery } from '@/services/windows/window-cache.js';
import { inSeries } from '../helpers/announcements.js';
import { resultOf } from '../helpers/clock.js';
import { MINUTE, SECOND } from '../helpers/openings.js';
import { text } from '../helpers/upstream.js';
import type { AnnouncementRecord } from '../helpers/usajobs-records.js';
import {
  expectCancelled,
  numbersIn,
  numbersOf,
  postedIn,
  SCOPE,
  useWindows,
  watchReaders,
} from '../helpers/windows.js';

const { archive, read } = useWindows();

/** Windows that overlap in every way: another series, a date part, days, a whole department, and everything. */
const POOL: readonly WindowQuery[] = [
  SCOPE,
  { ...SCOPE, series: '0303' },
  { ...SCOPE, openedTo: '2023-12-29' },
  { ...SCOPE, openedFrom: '2025-12-25' },
  { ...SCOPE, openedFrom: '2026-12-21' },
  { ...SCOPE, openedFrom: '2026-12-22' },
  { departmentCode: 'QX', openedFrom: '2025-01-01', openedTo: '2026-12-22' },
  { openedFrom: '2025-01-01', openedTo: '2025-12-31' },
  { openedFrom: '2026-01-01', openedTo: '2026-12-22' },
  { series: '1360', openedTo: '2026-12-22', closesFrom: '2026-12-22' },
];

/** A generator of numbers from 0 up to 1, the same ones for the same seed (mulberry32). */
function randomFrom(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Worked out from the records themselves, without a request. */
const matches = (query: WindowQuery) => (record: AnnouncementRecord) =>
  record.positionOpenDate <= query.openedTo &&
  record.positionOpenDate >= (query.openedFrom ?? '') &&
  record.positionCloseDate >= (query.closesFrom ?? '') &&
  (!query.departmentCode || record.hiringDepartmentCode === query.departmentCode) &&
  (!query.series || (record.jobcategories ?? []).some(({ series }) => series === query.series));

describe('calls at random', () => {
  it.each(Array.from({ length: 24 }, (_, index) => index + 1))('of seed %i', async (seed) => {
    const random = randomFrom(seed);
    const upTo = (most: number) => Math.floor(random() * most);
    const isOneIn = (many: number) => random() * many < 1;

    archive.records = [
      ...postedIn(SCOPE, upTo(2500)),
      ...postedIn(SCOPE, upTo(1200), { first: 10_001, ...inSeries('0303', '1360') }),
      ...postedIn(SCOPE, upTo(1800), { first: 20_001, positionOpenDate: '2026-12-22' }),
      ...postedIn(SCOPE, upTo(600), { first: 30_001, positionCloseDate: '2026-12-01' }),
      ...postedIn(SCOPE, upTo(900), { first: 40_001, hiringDepartmentCode: 'ZP' }),
    ];
    const readers = watchReaders(archive, () => 200 + upTo(12 * SECOND));
    let mostUnderWay = 0;
    archive.instead = () => {
      mostUnderWay = Math.max(mostUnderWay, archive.inFlight.length);
      if (isOneIn(60)) archive.forgetTokens();
      return isOneIn(40) ? text('Internal error', { status: 500 }) : undefined;
    };

    /** Makes a call again and again until it is answered or cancelled. */
    async function persist(queries: WindowQuery[]): Promise<'answered' | 'cancelled'> {
      const owner = new AbortController();
      const left = new Error('The client went away');
      await new Promise((resolve) => setTimeout(resolve, 1 + upTo(20 * SECOND)));
      if (isOneIn(3)) setTimeout(() => owner.abort(left), 1 + upTo(30 * SECOND));
      for (let attempt = 0; attempt < 40; attempt++) {
        const outcome = await read(queries, { budgetMs: (10 + upTo(40)) * SECOND, owner });
        if (outcome.answer) {
          const wanted = archive.records.filter((record) =>
            queries.some((query) => matches(query)(record)),
          );
          expect(numbersIn(outcome)).toEqual(numbersOf(wanted));
          expect(outcome.answer.skipped).toBe(0);
          expect(outcome.progress.complete).toBe(true);
          expect(outcome.progress.pagesRead).toBe(outcome.progress.pagesTotal);
          return 'answered';
        }
        if (owner.signal.aborted) {
          expectCancelled(outcome.error, left);
          return 'cancelled';
        }
        // Now and then long enough for what was read to expire.
        const pauseMs = isOneIn(8) ? 16 * MINUTE : 1 + upTo(5 * SECOND);
        await new Promise((resolve) => setTimeout(resolve, pauseMs));
      }
      throw new Error('It never came to an end');
    }

    const calls = Array.from({ length: 6 }, () => {
      const queries = POOL.filter(() => isOneIn(3));
      return persist(queries.length > 0 ? queries : [SCOPE]);
    });
    const endings = await resultOf(Promise.all(calls));

    expect(endings).toContain('answered');
    expect(readers.mostAtOnce).toBe(1);
    expect(mostUnderWay).toBeLessThanOrEqual(4);
    // Nobody is left waiting, so nothing is under way.
    expect(archive.inFlight).toEqual([]);
    expect(vi.getTimerCount()).toBeLessThanOrEqual(endings.length);
  });
});
