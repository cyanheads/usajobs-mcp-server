/**
 * @fileoverview Tests for how long windows stay in memory: by what they hold, by whether their last
 * day was over when they were read, and by how far they were read. What becomes of them when there
 * is no more room is tested in `tests/integration/`.
 * @module tests/services/windows/window-store-keeping.test
 */

import { describe, expect, it, vi } from 'vitest';
import type { WindowQuery } from '@/services/windows/window-cache.js';
import { resultOf } from '../../helpers/clock.js';
import { HOUR, MINUTE, SECOND } from '../../helpers/openings.js';
import { numbersIn, postedIn, progressOf, SCOPE, useWindows } from '../../helpers/windows.js';

const { archive, hold, newPages, read } = useWindows();

/** Runs the clock until `ms` after `since`. */
const clockTo = (since: number, ms: number) => vi.advanceTimersByTimeAsync(since + ms - Date.now());

/** The pages a call has to ask for now. */
async function pagesFor(...queries: WindowQuery[]): Promise<string[]> {
  newPages();
  await resultOf(read(queries));
  return newPages();
}

const PAST: WindowQuery = { ...SCOPE, openedTo: '2026-12-21' };
const OPENINGS: WindowQuery = {
  series: '1360',
  openedTo: '2026-12-22',
  closesFrom: '2026-12-22',
};

describe('a complete window is kept', () => {
  it.each<[string, WindowQuery, number]>([
    ['24 hours when its last day was over', PAST, 24 * HOUR],
    ['an hour when its last day is today', SCOPE, HOUR],
    ['an hour when its last day is still to come', { ...SCOPE, openedTo: '2027-01-31' }, HOUR],
    ['15 minutes when it holds openings', OPENINGS, 15 * MINUTE],
  ])('%s', async (_, query, keptMs) => {
    archive.latency = () => 4 * SECOND;
    archive.records = postedIn({ ...query, openedTo: '2026-12-21' }, 600);
    await resultOf(read([query]));
    // Counted from the arrival of its last page, eight seconds after it was asked for.
    const readAt = Date.now();

    await clockTo(readAt, keptMs - 1);
    expect(await pagesFor(query)).toEqual([]);

    await clockTo(readAt, keptMs);
    expect(await pagesFor(query)).toHaveLength(2);
  });

  it('no longer for being used', async () => {
    await resultOf(read([SCOPE]));
    const readAt = Date.now();
    for (const minutes of [20, 40, 59]) {
      await clockTo(readAt, minutes * MINUTE);
      expect(await pagesFor(SCOPE)).toEqual([]);
    }

    await clockTo(readAt, HOUR);

    expect(await pagesFor(SCOPE)).toHaveLength(1);
  });

  it('for the time of the new copy once it has been read again', async () => {
    await resultOf(read([SCOPE]));
    await vi.advanceTimersByTimeAsync(HOUR);
    archive.records = postedIn(SCOPE, 3);

    const again = await resultOf(read([SCOPE]));

    expect(numbersIn(again)).toEqual([1, 2, 3]);
    await vi.advanceTimersByTimeAsync(HOUR - 1);
    expect(await pagesFor(SCOPE)).toEqual([]);
  });
});

describe('an unfinished window', () => {
  const PAGE_2 = '1360 2023-01-01..2026-12-22 #2';
  const PAGE_3 = '1360 2023-01-01..2026-12-22 #3';

  it.each<[string, WindowQuery]>([
    ['of the past', PAST],
    ['until today', SCOPE],
  ])('%s is kept 15 minutes after its last page', async (_, query) => {
    archive.latency = () => 4 * SECOND;
    archive.records = postedIn(PAST, 1400);
    const readOnePage = () => resultOf(read([query], { budgetMs: 6 * SECOND }));

    // Two more pages, each just in time. The window is half an hour old by then.
    await readOnePage();
    const firstAt = Date.now() - 2 * SECOND;
    await clockTo(firstAt, 15 * MINUTE - 1);
    await readOnePage();
    const secondAt = Date.now() - 2 * SECOND;
    newPages();
    await clockTo(secondAt, 15 * MINUTE - 1);
    expect(await pagesFor(query)).toEqual([`1360 2023-01-01..${query.openedTo} #3`]);
  });

  it('is read from the beginning after that', async () => {
    archive.latency = () => 4 * SECOND;
    archive.records = postedIn(SCOPE, 1400);
    await resultOf(read([SCOPE], { budgetMs: 10 * SECOND }));

    await clockTo(Date.now() - 2 * SECOND, 15 * MINUTE);

    expect(await pagesFor(SCOPE)).toEqual(['1360 2023-01-01..2026-12-22 #1', PAGE_2, PAGE_3]);
  });

  it('stays for as long as a call is using it', async () => {
    archive.records = postedIn(SCOPE, 1400);
    const reading = hold([SCOPE], { budgetMs: 2 * HOUR });
    await resultOf(reading.measure());
    await vi.advanceTimersByTimeAsync(HOUR);

    // Another call goes on with it instead of beginning a copy of its own.
    expect(await pagesFor(SCOPE)).toEqual([PAGE_2, PAGE_3]);

    expect(progressOf(reading)).toMatchObject({ complete: true, pagesRead: 3 });
    expect((await resultOf(reading.readAll())).rows).toHaveLength(1400);
    expect(newPages()).toEqual([]);
  });
});

describe('a window that was only counted', () => {
  const YESTERDAY: WindowQuery = { ...SCOPE, openedFrom: '2026-12-21', openedTo: '2026-12-21' };

  /** The totals a call gets that asks for nothing else, and how many pages it needs for them. */
  async function count(...queries: WindowQuery[]) {
    newPages();
    using reading = hold(queries);
    const { readAt, totals } = await resultOf(reading.measure());
    return { pages: newPages().length, readAt, totals };
  }

  it.each<[string, WindowQuery, number, number]>([
    ['a day when it is past', PAST, 10_001, 24 * HOUR],
    ['an hour when it ends today', SCOPE, 10_001, HOUR],
    // Neither of these two is ever read as date parts.
    ['a day when it is past and has two pages', PAST, 501, 24 * HOUR],
    ['a day when it is a single past day', YESTERDAY, 1600, 24 * HOUR],
    ['15 minutes when it holds openings', OPENINGS, 600, 15 * MINUTE],
  ])('keeps its total %s', async (_, query, total, keptMs) => {
    const posted = (count: number) => postedIn({ ...query, openedTo: '2026-12-21' }, count);
    archive.thin = true;
    archive.records = posted(total);
    const first = await count(query);
    expect(first).toMatchObject({ pages: 1, totals: [total] });
    const countedAt = Date.now();
    archive.records = posted(total + 1);

    await clockTo(countedAt, keptMs - 1);
    expect(await count(query)).toEqual({ pages: 0, readAt: first.readAt, totals: [total] });

    await clockTo(countedAt, keptMs);
    expect(await count(query)).toMatchObject({ pages: 1, totals: [total + 1] });
  });

  it('keeps it too when the call that counted it ran out of time over another', async () => {
    const other = { ...PAST, series: '0303' };
    archive.thin = true;
    archive.records = postedIn(PAST, 10_001);
    archive.latency = ({ query }) => (query.PositionSeries === '0303' ? 30 : 2) * SECOND;
    await resultOf(read([PAST, other], { budgetMs: 20 * SECOND }));
    archive.latency = () => SECOND;
    await vi.advanceTimersByTimeAsync(3 * HOUR);

    expect(await count(PAST, other)).toMatchObject({ pages: 1, totals: [10_001, 0] });
    expect(archive.requests.at(-1)?.query).toMatchObject({ PositionSeries: '0303' });
  });

  it('is read from its first page on once that page is 15 minutes old', async () => {
    archive.records = postedIn(PAST, 600);
    const { readAt } = await count(PAST);
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    archive.records = postedIn(PAST, 700);

    const later = await resultOf(read([PAST]));

    expect(newPages()).toEqual([
      '1360 2023-01-01..2026-12-21 #1',
      '1360 2023-01-01..2026-12-21 #2',
    ]);
    expect(numbersIn(later)).toHaveLength(700);
    expect(later.answer?.readAt).toBeGreaterThan(readAt + 14 * MINUTE);
    // From now on that is its total.
    expect(await count(PAST)).toMatchObject({ pages: 0, totals: [700] });
  });

  it('is no count of a finished day because a read after midnight failed', async () => {
    vi.setSystemTime(Date.parse('2026-12-23T04:59:00Z'));
    archive.records = postedIn(SCOPE, 600);
    await count(SCOPE);
    const countedAt = Date.now();
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    archive.latency = () => 30 * SECOND;
    await resultOf(read([SCOPE], { budgetMs: 10 * SECOND }));
    archive.latency = () => 1;

    await clockTo(countedAt, HOUR - 1);
    expect(await count(SCOPE)).toMatchObject({ pages: 0 });
    await clockTo(countedAt, HOUR);
    expect(await count(SCOPE)).toMatchObject({ pages: 1 });
  });

  it('is read from its second page on before that', async () => {
    archive.records = postedIn(PAST, 600);
    await count(PAST);
    await vi.advanceTimersByTimeAsync(15 * MINUTE - 1);

    expect(await pagesFor(PAST)).toEqual(['1360 2023-01-01..2026-12-21 #2']);
  });

  it('goes on to its date parts hours later without being counted again', async () => {
    archive.records = postedIn(PAST, 1501);
    await count(PAST);
    await vi.advanceTimersByTimeAsync(5 * HOUR);

    const later = await resultOf(read([PAST]));

    const pages = newPages();
    expect(pages).toHaveLength(4);
    expect(pages).not.toContain('1360 2023-01-01..2026-12-21 #1');
    expect(numbersIn(later)).toHaveLength(1501);
  });
});

describe('a complete window that expires while a call holds it', () => {
  it('stays as it is for that call, and is read again for the next', async () => {
    archive.records = postedIn(SCOPE, 40);
    const reading = hold([SCOPE], { budgetMs: 3 * HOUR });
    await resultOf(reading.measure());
    await vi.advanceTimersByTimeAsync(HOUR);
    archive.records = postedIn(SCOPE, 50);

    const next = await resultOf(read([SCOPE]));

    expect(numbersIn(next)).toHaveLength(50);
    expect((await resultOf(reading.readAll())).rows).toHaveLength(40);
    // Letting go of the old one doesn't take the new one along.
    reading[Symbol.dispose]();
    expect(await pagesFor(SCOPE)).toEqual([]);
  });
});

describe('midnight in Washington', () => {
  const today = { ...SCOPE, openedFrom: '2026-12-22' };
  /** A minute before it, in winter and in summer. */
  const LAST_MINUTE = Date.parse('2026-12-23T04:59:00Z');
  const SUMMER_LAST_MINUTE = Date.parse('2026-07-16T03:59:00Z');

  it.each([
    ['in winter', LAST_MINUTE, today],
    ['in summer', SUMMER_LAST_MINUTE, { ...SCOPE, openedTo: '2026-07-15' }],
  ])('does not make a past window of one read at 23:59 %s', async (_, lastMinute, query) => {
    vi.setSystemTime(lastMinute);
    archive.records = postedIn(query, 2);
    await resultOf(read([query]));
    const readAt = Date.now();
    // Posted in the last minute of the day.
    archive.records = postedIn(query, 3);

    await clockTo(readAt, HOUR - 1);
    expect(await pagesFor(query)).toEqual([]);

    await clockTo(readAt, HOUR);
    const again = await resultOf(read([query]));
    expect(numbersIn(again)).toEqual([1, 2, 3]);

    // This time the day was over, so it is kept as one of the past.
    const againAt = Date.now();
    await clockTo(againAt, 24 * HOUR - 1);
    expect(await pagesFor(query)).toEqual([]);
    await clockTo(againAt, 24 * HOUR);
    expect(await pagesFor(query)).toHaveLength(1);
  });

  it('counts as over in Washington, not where it is over already', async () => {
    // Eleven at night there, and the next day in UTC.
    vi.setSystemTime(Date.parse('2026-12-23T04:00:00Z'));
    await resultOf(read([today]));

    await vi.advanceTimersByTimeAsync(HOUR);

    expect(await pagesFor(today)).toHaveLength(1);
  });

  it('does not make a past window of one whose pages came on both sides of it', async () => {
    vi.setSystemTime(LAST_MINUTE + 40 * SECOND);
    archive.latency = () => 30 * SECOND;
    archive.records = postedIn(today, 600);
    await resultOf(read([today], { budgetMs: 2 * MINUTE }));
    // The second was asked for ten seconds into the new day.
    expect(archive.requests.map(({ at }) => at - LAST_MINUTE)).toEqual([40 * SECOND, 70 * SECOND]);

    await vi.advanceTimersByTimeAsync(HOUR);

    expect(await pagesFor(today)).toHaveLength(2);
  });

  it('does make one of a window whose first page came only after it', async () => {
    vi.setSystemTime(LAST_MINUTE);
    archive.latency = () => 34 * SECOND;
    // Cut off before midnight with nothing, so that the next call begins the window.
    await resultOf(read([today], { budgetMs: 30 * SECOND }));
    await clockTo(LAST_MINUTE, MINUTE);
    archive.latency = () => SECOND;
    await resultOf(read([today]));

    await vi.advanceTimersByTimeAsync(2 * HOUR);

    expect(await pagesFor(today)).toEqual([]);
  });
});

describe('the date parts of a window', () => {
  const WHOLE = '1360 2023-01-01..2026-12-22 #1';

  it('are each kept by their own last day', async () => {
    archive.records = postedIn(SCOPE, 1501);
    await resultOf(read([SCOPE]));

    await vi.advanceTimersByTimeAsync(HOUR);

    // The window and its last part still gain announcements. Three parts are past.
    expect(await pagesFor(SCOPE)).toEqual([WHOLE, '1360 2025-12-25..2026-12-22 #1']);
  });

  it('are each kept by how far they were read', async () => {
    archive.records = postedIn(SCOPE, 2904);
    archive.latency = ({ page, query }) =>
      (page === 2 && query.StartPositionOpenDate === '2024-12-27' ? 34 : 2) * SECOND;
    await resultOf(read([SCOPE], { budgetMs: 20 * SECOND }));
    archive.latency = () => SECOND;

    await vi.advanceTimersByTimeAsync(16 * MINUTE);

    // The window needs no measuring, and only the part that was cut off begins again.
    expect(await pagesFor(SCOPE)).toEqual([
      '1360 2024-12-27..2025-12-24 #1',
      '1360 2024-12-27..2025-12-24 #2',
    ]);
  });
});
