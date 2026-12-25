/**
 * @fileoverview Tests for one call that reads windows of the archive: how many requests it takes,
 * which it sends first, how a large window becomes date parts, how windows are merged, and what
 * the call can tell about how far it got.
 * @module tests/services/windows/window-store.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Deadline } from '@/services/usajobs/deadline.js';
import { isOutOfTime } from '@/services/usajobs/upstream-errors.js';
import { UsajobsClient } from '@/services/usajobs/usajobs-client.js';
import type { WindowQuery } from '@/services/windows/window-cache.js';
import {
  disposeWindowStore,
  getWindowStore,
  initWindowStore,
} from '@/services/windows/window-store.js';
import { inSeries } from '../../helpers/announcements.js';
import { errorOf, resultOf, track } from '../../helpers/clock.js';
import { NOON, SECOND } from '../../helpers/openings.js';
import { type AnnouncementRecord, sparseAnnouncement } from '../../helpers/usajobs-records.js';
import {
  daysAfter,
  daysIn,
  expectCancelled,
  numbersIn,
  numbersOf,
  pageName,
  postedIn,
  progressOf,
  SCOPE,
  useWindows,
} from '../../helpers/windows.js';

const { archive, hold, newPages, read } = useWindows();

describe('a window', () => {
  it('of up to 500 announcements takes one request', async () => {
    archive.records = postedIn(SCOPE, 500);

    const outcome = await resultOf(read([SCOPE]));

    expect(newPages()).toEqual(['1360 2023-01-01..2026-12-22 #1']);
    expect(outcome.totals).toEqual([500]);
    expect(numbersIn(outcome)).toEqual(numbersOf(archive.records));
    expect(outcome.progress).toEqual({
      advanced: true,
      complete: true,
      pagesRead: 1,
      pagesTotal: 1,
    });
  });

  it('is not asked for again by a repeated call', async () => {
    archive.records = postedIn(SCOPE, 700);
    const first = await resultOf(read([SCOPE]));
    newPages();

    const again = await resultOf(read([{ ...SCOPE }]));

    expect(newPages()).toEqual([]);
    expect(again.totals).toEqual([700]);
    expect(numbersIn(again)).toEqual(numbersIn(first));
    expect(again.answer?.readAt).toBe(first.answer?.readAt);
    // Everything was there already, so this call has nothing to show for itself.
    expect(again.progress).toEqual({
      advanced: false,
      complete: true,
      pagesRead: 2,
      pagesTotal: 2,
    });
  });

  it('with nothing in it is an answer', async () => {
    const outcome = await resultOf(read([SCOPE]));

    expect(outcome.totals).toEqual([0]);
    expect(outcome.answer).toEqual({ readAt: NOON, rows: [], skipped: 0 });
    expect(outcome.progress).toMatchObject({ complete: true, pagesRead: 1, pagesTotal: 1 });
    await resultOf(read([SCOPE]));
    expect(newPages()).toHaveLength(1);
  });

  it('has the age of its first page', async () => {
    archive.latency = () => 3 * SECOND;
    archive.records = postedIn(SCOPE, 1200);
    await vi.advanceTimersByTimeAsync(5 * SECOND);

    const outcome = await resultOf(read([SCOPE]));

    expect(Date.now()).toBe(NOON + 14 * SECOND);
    expect(outcome.answer?.readAt).toBe(NOON + 5 * SECOND);
  });

  it('tells apart every part of its query', async () => {
    const queries: WindowQuery[] = [
      { series: '1360', openedTo: '2026-12-22' },
      { series: '0303', openedTo: '2026-12-22' },
      { departmentCode: 'QX', openedTo: '2026-12-22' },
      { agencyCode: 'QX', openedTo: '2026-12-22' },
      { series: '1360', departmentCode: 'QX', openedTo: '2026-12-22' },
      { series: '1360', openedTo: '2026-12-21' },
      { series: '1360', openedFrom: '2026-12-22', openedTo: '2026-12-22' },
      { series: '1360', closesFrom: '2026-12-22', openedTo: '2026-12-22' },
    ];
    // Read one after another: a window taken for another would send nothing.
    for (const query of queries) {
      await resultOf(read([query]));
      expect(newPages()).toHaveLength(1);
    }
    expect(archive.requests.map(({ query }) => query)).toEqual([
      { PositionSeries: '1360', EndPositionOpenDate: '2026-12-22' },
      { PositionSeries: '0303', EndPositionOpenDate: '2026-12-22' },
      { HiringDepartmentCodes: 'QX', EndPositionOpenDate: '2026-12-22' },
      { HiringAgencyCodes: 'QX', EndPositionOpenDate: '2026-12-22' },
      {
        PositionSeries: '1360',
        HiringDepartmentCodes: 'QX',
        EndPositionOpenDate: '2026-12-22',
      },
      { PositionSeries: '1360', EndPositionOpenDate: '2026-12-21' },
      {
        PositionSeries: '1360',
        StartPositionOpenDate: '2026-12-22',
        EndPositionOpenDate: '2026-12-22',
      },
      {
        PositionSeries: '1360',
        StartPositionCloseDate: '2026-12-22',
        EndPositionOpenDate: '2026-12-22',
      },
    ]);
  });

  it('takes in what is posted while its pages are read', async () => {
    archive.latency = () => 5 * SECOND;
    const early = postedIn(SCOPE, 1200);
    const late = postedIn(SCOPE, 450, { first: 2001, positionOpenDate: '2026-12-22' });
    archive.records = early;
    const call = read([SCOPE]);
    await vi.advanceTimersByTimeAsync(7 * SECOND);
    archive.records = [...early, ...late];

    const outcome = await resultOf(call);

    // The total is of the moment it was measured, and one page more was needed.
    expect(outcome.totals).toEqual([1200]);
    expect(numbersIn(outcome)).toEqual(numbersOf(archive.records));
    expect(outcome.progress).toMatchObject({ complete: true, pagesRead: 4, pagesTotal: 4 });
    expect((await resultOf(read([SCOPE]))).totals).toEqual([1650]);
  });
});

describe('a window over 1,500', () => {
  beforeEachThin();

  it('stays whole at 1,500', async () => {
    archive.records = postedIn(SCOPE, 1500);

    await resultOf(read([SCOPE]));

    expect(newPages()).toEqual([
      '1360 2023-01-01..2026-12-22 #1',
      '1360 2023-01-01..2026-12-22 #2',
      '1360 2023-01-01..2026-12-22 #3',
    ]);
  });

  it('is read as four equal date parts at 1,501', async () => {
    archive.records = postedIn(SCOPE, 1501);

    const outcome = await resultOf(read([SCOPE]));

    expect(newPages()).toEqual([
      '1360 2023-01-01..2026-12-22 #1',
      '1360 2023-01-01..2023-12-29 #1',
      '1360 2023-12-30..2024-12-26 #1',
      '1360 2024-12-27..2025-12-24 #1',
      '1360 2025-12-25..2026-12-22 #1',
    ]);
    // The first page did count, though its rows are read again with the parts.
    expect(outcome.totals).toEqual([1501]);
    expect(outcome.progress).toEqual({
      advanced: true,
      complete: true,
      pagesRead: 5,
      pagesTotal: 5,
    });
  });

  it('keeps its scope in every part', async () => {
    const query = { departmentCode: 'QX', closesFrom: '2023-02-01', ...SCOPE };
    archive.records = postedIn(SCOPE, 1501);

    await resultOf(read([query]));

    expect(archive.requests).toHaveLength(5);
    for (const request of archive.requests) {
      expect(request.query).toMatchObject({
        HiringDepartmentCodes: 'QX',
        PositionSeries: '1360',
        StartPositionCloseDate: '2023-02-01',
      });
    }
  });

  it('does not split a part again, however large', async () => {
    const lastDay = { ...SCOPE, openedFrom: '2026-12-20' };
    archive.records = postedIn(lastDay, 2100);

    await resultOf(read([SCOPE]));

    expect(newPages()).toEqual([
      '1360 2023-01-01..2026-12-22 #1',
      '1360 2023-01-01..2023-12-29 #1',
      '1360 2023-12-30..2024-12-26 #1',
      '1360 2024-12-27..2025-12-24 #1',
      '1360 2025-12-25..2026-12-22 #1',
      '1360 2025-12-25..2026-12-22 #2',
      '1360 2025-12-25..2026-12-22 #3',
      '1360 2025-12-25..2026-12-22 #4',
      '1360 2025-12-25..2026-12-22 #5',
    ]);
  });

  it('stays whole without a beginning', async () => {
    const query = { series: '1360', openedTo: '2026-12-22', closesFrom: '2026-12-22' };
    archive.records = postedIn(query, 1501);

    await resultOf(read([query]));

    expect(newPages()).toEqual([
      '1360 ..2026-12-22 #1',
      '1360 ..2026-12-22 #2',
      '1360 ..2026-12-22 #3',
      '1360 ..2026-12-22 #4',
    ]);
  });

  it('takes one request of a call that only measures it, and keeps nothing but its total', async () => {
    archive.records = postedIn(SCOPE, 10_001);
    const reading = hold([SCOPE]);

    expect(await resultOf(reading.measure())).toEqual({ readAt: NOON, totals: [10_001] });

    expect(newPages()).toHaveLength(1);
    expect(reading.measured).toBe(1);
    // Its date parts take its place, and none of them has been asked for.
    expect(progressOf(reading)).toEqual({
      advanced: true,
      complete: false,
      pagesRead: 1,
      pagesTotal: undefined,
    });
  });

  it('leaves the other windows of the call as they are', async () => {
    const small = { ...SCOPE, series: '0303' };
    archive.records = [
      ...postedIn(SCOPE, 1501),
      ...postedIn(small, 600, { first: 5001, positionOpenDate: '2026-06-01' }),
    ];

    const outcome = await resultOf(read([small, SCOPE]));

    expect(outcome.totals).toEqual([600, 1501]);
    const pages = newPages();
    expect(pages.filter((page) => page.startsWith('0303'))).toEqual([
      '0303 2023-01-01..2026-12-22 #1',
      '0303 2023-01-01..2026-12-22 #2',
    ]);
    expect(pages).toHaveLength(7);
  });
});

describe('the date parts of a window', () => {
  // The start is chosen so that a leap day falls among the shorter ones.
  it.each([
    [1, 1],
    [2, 2],
    [3, 3],
    [4, 4],
    [5, 4],
    [6, 4],
    [7, 4],
    [365, 4],
    [366, 4],
  ])('of %i days share no day and miss none', async (days, parts) => {
    const query = {
      ...SCOPE,
      openedFrom: '2024-02-27',
      openedTo: daysAfter('2024-02-27', days - 1),
    };
    const inside = postedIn(query, 1501);
    archive.records = [
      ...inside,
      ...postedIn(query, 1, { first: 8001, positionOpenDate: '2024-02-26' }),
      ...postedIn(query, 1, { first: 8002, positionOpenDate: daysAfter(query.openedTo, 1) }),
    ];

    const outcome = await resultOf(read([query]));

    expect(numbersIn(outcome)).toEqual(numbersOf(inside));
    // A single day is its own only part, so that its first page is the window's.
    const ranges = archive.requests
      .filter(({ page }) => page === 1)
      .slice(days === 1 ? 0 : 1)
      .map((request) => ({
        from: String(request.query.StartPositionOpenDate),
        to: String(request.query.EndPositionOpenDate),
      }))
      .sort((a, b) => a.from.localeCompare(b.from));
    expect(ranges).toHaveLength(parts);
    expect(ranges.at(0)?.from).toBe('2024-02-27');
    expect(ranges.at(-1)?.to).toBe(query.openedTo);
    for (const [index, { to }] of ranges.slice(0, -1).entries()) {
      expect(ranges[index + 1]?.from).toBe(daysAfter(to, 1));
    }
    const lengths = ranges.map(({ from, to }) => daysIn(from, to));
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
  });

  it('take in what is posted after the window was measured', async () => {
    archive.latency = () => 5 * SECOND;
    const early = postedIn(SCOPE, 1600);
    const late = postedIn(SCOPE, 100, { first: 2001, positionOpenDate: '2026-12-22' });
    archive.records = early;
    const call = read([SCOPE]);
    await vi.advanceTimersByTimeAsync(5500);
    archive.records = [...early, ...late];

    expect(numbersIn(await resultOf(call))).toEqual(numbersOf(archive.records));
  });

  it('count the unreadable records of the window once', async () => {
    const [first, ...others] = postedIn(SCOPE, 1501);
    archive.records = [{ ...first, positionTitle: null } as never, ...others];

    const outcome = await resultOf(read([SCOPE]));

    // Its record is on the window's own first page and on that of a part.
    expect(outcome.answer?.skipped).toBe(1);
    expect(numbersIn(outcome)).toEqual(numbersOf(others));
  });

  it('have the age of the oldest of them, not of the page they replace', async () => {
    archive.latency = () => 5 * SECOND;
    archive.records = postedIn(SCOPE, 1501);

    const outcome = await resultOf(read([SCOPE]));

    expect(outcome.answer?.readAt).toBe(NOON + 5 * SECOND);
  });
});

describe('several windows', () => {
  const tides = { ...SCOPE, series: '1360' };
  const clerks = { ...SCOPE, series: '0303' };

  it('are merged, with an announcement in two of them once', async () => {
    const both = postedIn(SCOPE, 300, inSeries('0303', '1360'));
    archive.records = [
      ...both,
      ...postedIn(tides, 250, { first: 1001 }),
      ...postedIn(clerks, 20, { first: 2001 }),
      ...postedIn({ ...SCOPE, series: '2210' }, 5, { first: 3001 }),
    ];

    const outcome = await resultOf(read([tides, clerks]));

    expect(outcome.totals).toEqual([550, 320]);
    expect(numbersIn(outcome)).toEqual(numbersOf(archive.records.slice(0, 570)));
    expect(outcome.progress).toMatchObject({ pagesRead: 3, pagesTotal: 3 });
  });

  it('have the age of the oldest', async () => {
    await resultOf(read([clerks]));
    await vi.advanceTimersByTimeAsync(9 * SECOND);

    const outcome = await resultOf(read([tides, clerks]));

    expect(outcome.answer?.readAt).toBe(NOON);
    expect((await resultOf(read([tides]))).answer?.readAt).toBeGreaterThan(NOON + 9 * SECOND - 1);
  });

  it('count an unreadable record of each', async () => {
    const unreadable = (number: number, ...series: string[]) =>
      ({
        ...sparseAnnouncement({ usajobsControlNumber: number, positionOpenDate: '2025-05-05' }),
        ...inSeries(...series),
        hiringDepartmentCode: null,
      }) as unknown as AnnouncementRecord;
    archive.records = [
      ...postedIn(tides, 3),
      ...postedIn(clerks, 3, { first: 11 }),
      unreadable(21, '1360'),
      unreadable(22, '0303', '1360'),
    ];

    const outcome = await resultOf(read([tides, clerks]));

    expect(outcome.totals).toEqual([5, 4]);
    expect(outcome.answer?.skipped).toBe(3);
    expect(numbersIn(outcome)).toEqual([1, 2, 3, 11, 12, 13]);
  });

  describe('that hold different copies of an announcement', () => {
    const shared = (status: string) =>
      sparseAnnouncement({
        usajobsControlNumber: 9001,
        positionOpenDate: '2025-05-05',
        positionOpeningStatus: status,
        ...inSeries('0303', '1360'),
      });
    const statusOf = async (queries: WindowQuery[]) => {
      const { answer } = await resultOf(read(queries));
      return answer?.rows.find(({ controlNumber }) => controlNumber === '9001')?.status;
    };

    it.each([
      ['first', [tides, clerks]],
      ['last', [clerks, tides]],
    ])('give the newer one when its window is named %s', async (_, queries) => {
      archive.records = [shared('Accepting applications')];
      await resultOf(read([clerks]));
      await vi.advanceTimersByTimeAsync(60 * SECOND);
      archive.records = [shared('Job canceled')];

      expect(await statusOf(queries)).toBe('Job canceled');
    });

    it('give the newer one when it is on a later page of the window begun first', async () => {
      const others = postedIn(tides, 600);
      archive.latency = () => 5 * SECOND;
      archive.records = [...others, shared('Accepting applications')];
      // Reads the first page of one window, and a minute later the whole of the other.
      await resultOf(read([tides], { budgetMs: 7 * SECOND }));
      await vi.advanceTimersByTimeAsync(60 * SECOND);
      await resultOf(read([clerks]));
      await vi.advanceTimersByTimeAsync(60 * SECOND);
      archive.records = [...others, shared('Job canceled')];
      newPages();

      // This call reads the second page, which has the announcement as it is now.
      const status = await statusOf([tides, clerks]);

      expect(newPages()).toEqual(['1360 2023-01-01..2026-12-22 #2']);
      expect(status).toBe('Job canceled');
    });
  });
});

describe('the order of requests', () => {
  beforeEachThin();
  const series = ['0101', '0102', '0103', '0104', '0105'];
  const scopes = series.map((each) => ({ ...SCOPE, series: each }));
  const filled = (counts: readonly number[]) =>
    counts.flatMap((count, index) => {
      const scope = scopes[index];
      return scope ? postedIn(scope, count, { first: index * 10_000 + 1 }) : [];
    });

  it('has at most four pages of a call under way', async () => {
    archive.latency = () => 5 * SECOND;
    archive.records = filled([1400, 1400, 1400, 1400, 1400]);
    const call = track(read(scopes));

    let most = 0;
    while (!call.result) {
      await vi.advanceTimersToNextTimerAsync();
      most = Math.max(most, archive.inFlight.length);
    }

    expect(most).toBe(4);
    expect(newPages()).toHaveLength(15);
  });

  it('lets another call in before the fifth page of the first', async () => {
    archive.latency = () => 5 * SECOND;
    const first = read(scopes);
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    const second = read([{ ...SCOPE, series: '2210' }]);

    await resultOf(Promise.all([first, second]));

    expect(newPages().map((page) => page.slice(0, 4))).toEqual([
      '0101',
      '0102',
      '0103',
      '0104',
      '2210',
      '0105',
    ]);
  });

  it('goes on with the window that has the most pages left', async () => {
    archive.latency = () => 5 * SECOND;
    archive.records = filled([501, 501, 501, 1001, 1400]);

    await resultOf(read(scopes));

    // All five are measured first. The two of three pages then go before those of two.
    const later = newPages().slice(5);
    expect(later.slice(0, 2).sort()).toEqual([
      '0104 2023-01-01..2026-12-22 #2',
      '0105 2023-01-01..2026-12-22 #2',
    ]);
    expect(later).toHaveLength(7);
  });

  it('measures every window before it reads any further', async () => {
    archive.latency = ({ query }) => (query.PositionSeries === '0105' ? 9 : 1) * SECOND;
    archive.records = filled([600, 1, 1, 1, 1]);

    await resultOf(read(scopes));

    expect(archive.requests.map(({ page }) => page)).toEqual([1, 1, 1, 1, 1, 2]);
    expect(archive.requests.at(-1)?.at).toBeGreaterThanOrEqual(
      Number(archive.requests.at(-2)?.at) + 9 * SECOND,
    );
  });
});

describe('a call that runs out of time', () => {
  it('goes on from there when repeated, and asks again only for the pages cut off', async () => {
    archive.latency = () => 15 * SECOND;
    // 1,089 in each date part, which is three pages: thirteen with the first.
    archive.records = postedIn(SCOPE, 4356);

    const first = await resultOf(read([SCOPE]));

    expect(isOutOfTime(first.error)).toBe(true);
    expect(first.totals).toEqual([4356]);
    expect(first.progress).toEqual({
      advanced: true,
      complete: false,
      pagesRead: 9,
      pagesTotal: 13,
    });
    expect(newPages()).toHaveLength(13);
    const cutOff = archive.cancelled.map(pageName);
    expect(cutOff.toSorted()).toEqual([
      '1360 2023-01-01..2023-12-29 #3',
      '1360 2023-12-30..2024-12-26 #3',
      '1360 2024-12-27..2025-12-24 #3',
      '1360 2025-12-25..2026-12-22 #3',
    ]);

    const second = await resultOf(read([SCOPE]));

    expect(newPages().toSorted()).toEqual(cutOff.toSorted());
    expect(numbersIn(second)).toEqual(numbersOf(archive.records));
    expect(second.progress).toEqual({
      advanced: true,
      complete: true,
      pagesRead: 13,
      pagesTotal: 13,
    });
  });

  it('does not claim to have every page when there are more than the total told', async () => {
    archive.latency = () => 5 * SECOND;
    const early = postedIn(SCOPE, 1000);
    archive.records = early;
    const call = read([SCOPE], { budgetMs: 12 * SECOND });
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    archive.records = [...early, ...postedIn(SCOPE, 100, { first: 2001 })];

    const outcome = await resultOf(call);

    // Two pages would have been all of it, and now a third is on its way.
    expect(isOutOfTime(outcome.error)).toBe(true);
    expect(outcome.totals).toEqual([1000]);
    expect(outcome.progress).toMatchObject({ complete: false, pagesRead: 2, pagesTotal: 3 });
  });

  it('says that no page came', async () => {
    archive.latency = () => 34 * SECOND;
    archive.records = postedIn(SCOPE, 900);

    const outcome = await resultOf(read([SCOPE], { budgetMs: 30 * SECOND }));

    expect(isOutOfTime(outcome.error)).toBe(true);
    expect(outcome.totals).toBeUndefined();
    expect(outcome.progress).toEqual({
      advanced: false,
      complete: false,
      pagesRead: 0,
      pagesTotal: undefined,
    });
    expect(archive.cancelled.map(pageName)).toEqual(['1360 2023-01-01..2026-12-22 #1']);
  });

  it('does not know how many pages there are until each window has its first', async () => {
    const slow = { ...SCOPE, series: '0303' };
    archive.latency = ({ query }) => (query.PositionSeries === '0303' ? 20 : 2) * SECOND;
    archive.records = postedIn(SCOPE, 900);

    const outcome = await resultOf(read([SCOPE, slow], { budgetMs: 10 * SECOND }));

    expect(outcome.progress).toEqual({
      advanced: true,
      complete: false,
      pagesRead: 1,
      pagesTotal: undefined,
    });
  });

  it('has not advanced when it only finds what earlier calls read', async () => {
    archive.latency = () => 5 * SECOND;
    archive.records = postedIn(SCOPE, 1400);
    await resultOf(read([SCOPE], { budgetMs: 12 * SECOND }));

    const second = await resultOf(read([SCOPE], { budgetMs: 4 * SECOND }));

    expect(isOutOfTime(second.error)).toBe(true);
    expect(second.totals).toEqual([1400]);
    expect(second.progress).toEqual({
      advanced: false,
      complete: false,
      pagesRead: 2,
      pagesTotal: 3,
    });
  });

  it('sends nothing when the time went to something else', async () => {
    const reading = hold([SCOPE], { budgetMs: 10 * SECOND });
    await vi.advanceTimersByTimeAsync(10 * SECOND);

    expect(isOutOfTime(await errorOf(reading.measure()))).toBe(true);
    expect(newPages()).toEqual([]);
  });
});

describe('a cancelled call', () => {
  it('ends as one, and its requests with it', async () => {
    archive.latency = () => 5 * SECOND;
    archive.records = postedIn(SCOPE, 1600);
    const owner = new AbortController();
    const left = new Error('The client went away');
    const reading = hold([SCOPE], { owner });
    const all = track(reading.readAll());
    await vi.advanceTimersByTimeAsync(8 * SECOND);
    expect(archive.inFlight).toHaveLength(4);

    owner.abort(left);
    await vi.advanceTimersByTimeAsync(0);

    expect(all.result?.status).toBe('rejected');
    expectCancelled((all.result as PromiseRejectedResult).reason, left);
    expect(archive.inFlight).toEqual([]);
    expect(archive.cancelled).toHaveLength(4);
    // The first page stays for whoever asks next.
    newPages();
    expect(numbersIn(await resultOf(read([SCOPE])))).toEqual(numbersOf(archive.records));
    expect(newPages()).toHaveLength(4);
  });

  it('sends nothing when it was cancelled before it began', async () => {
    const owner = new AbortController();
    const left = new Error('The client went away');
    owner.abort(left);

    expect(await errorOf(hold([SCOPE], { owner }).measure())).toBe(left);
    expect(newPages()).toEqual([]);
  });
});

describe('the store of the process', () => {
  it('is there between its start and its end, and forgets every window at the end', async () => {
    const client = new UsajobsClient('0.0.0');
    disposeWindowStore();
    expect(() => getWindowStore()).toThrow('initWindowStore()');

    const store = initWindowStore(client);
    expect(getWindowStore()).toBe(store);

    disposeWindowStore();
    expect(() => getWindowStore()).toThrow('initWindowStore()');
    expect(initWindowStore(client)).not.toBe(store);
    disposeWindowStore();
    client.dispose();
  });

  it('aborts active page turns immediately on disposeWindowStore(), even after the initiator left', async () => {
    archive.latency = () => 10 * SECOND;
    archive.records = postedIn(SCOPE, 900);
    const client = new UsajobsClient('0.0.0');
    const store = initWindowStore(client);
    const firstOwner = new AbortController();
    const secondOwner = new AbortController();

    {
      using firstDeadline = new Deadline(firstOwner.signal);
      using secondDeadline = new Deadline(secondOwner.signal);
      using firstReading = store.open([SCOPE], {
        context: createMockContext(),
        deadline: firstDeadline,
      });
      using secondReading = store.open([SCOPE], {
        context: createMockContext(),
        deadline: secondDeadline,
      });

      const first = track(firstReading.readAll());
      await vi.advanceTimersByTimeAsync(SECOND);
      const second = track(secondReading.readAll());
      await vi.advanceTimersByTimeAsync(SECOND);
      firstOwner.abort(new Error('Initiator left'));
      await vi.advanceTimersByTimeAsync(0);
      expect(first.result?.status).toBe('rejected');
      expect(archive.inFlight).toHaveLength(1);
      expect(archive.cancelled).toEqual([]);

      disposeWindowStore();
      await vi.advanceTimersByTimeAsync(0);

      expect(archive.inFlight).toEqual([]);
      expect(archive.cancelled.map(pageName)).toEqual(['1360 2023-01-01..2026-12-22 #1']);
      expect(second.result?.status).toBe('rejected');
      expect(newPages()).toEqual(['1360 2023-01-01..2026-12-22 #1']);
    }

    expect(vi.getTimerCount()).toBe(0);
    client.dispose();
  });
});

/** Sends two rows of each page, for tests that look at pages and not at rows. */
function beforeEachThin() {
  beforeEach(() => {
    archive.thin = true;
  });
}
