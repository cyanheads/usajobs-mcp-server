/**
 * @fileoverview Tests for calls that want the same windows at once: they take turns page by page,
 * and one that leaves, fails, or splits a window does no harm to the others.
 * @module tests/services/windows/window-store-callers.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isOutOfTime } from '@/services/usajobs/upstream-errors.js';
import { resultOf, track } from '../../helpers/clock.js';
import { NOON, SECOND } from '../../helpers/openings.js';
import { text } from '../../helpers/upstream.js';
import {
  expectCancelled,
  numbersIn,
  numbersOf,
  pageName,
  postedIn,
  progressOf,
  SCOPE,
  useWindows,
  watchReaders,
} from '../../helpers/windows.js';

const { archive, hold, newPages, read } = useWindows();

const PAGE_1 = '1360 2023-01-01..2026-12-22 #1';
const PAGE_2 = '1360 2023-01-01..2026-12-22 #2';
const PAGE_3 = '1360 2023-01-01..2026-12-22 #3';

const left = new Error('The client went away');
let readers: { mostAtOnce: number };

beforeEach(() => {
  readers = watchReaders(archive, () => 5 * SECOND);
});

describe('two calls for one window', () => {
  it('ask for each page once, and both get everything', async () => {
    archive.records = postedIn(SCOPE, 2904);
    const first = read([SCOPE]);
    await vi.advanceTimersByTimeAsync(SECOND);
    const second = read([SCOPE]);

    const outcomes = await resultOf(Promise.all([first, second]));

    const pages = newPages();
    expect(pages).toHaveLength(9);
    expect(new Set(pages).size).toBe(9);
    expect(readers.mostAtOnce).toBe(1);
    for (const outcome of outcomes) {
      expect(numbersIn(outcome)).toEqual(numbersOf(archive.records));
      expect(outcome.totals).toEqual([2904]);
      expect(outcome.progress).toEqual({
        advanced: true,
        complete: true,
        pagesRead: 9,
        pagesTotal: 9,
      });
    }
  });

  it.each([
    ['is cancelled', {}],
    ['runs out of time', { budgetMs: 7 * SECOND }],
  ])('go on when the one that reads %s in the middle of a page', async (_, options) => {
    archive.records = postedIn(SCOPE, 1400);
    const owner = new AbortController();
    const first = track(read([SCOPE], { owner, ...options }));
    await vi.advanceTimersByTimeAsync(SECOND);
    const second = read([SCOPE]);
    await vi.advanceTimersByTimeAsync(6 * SECOND);
    if (!('budgetMs' in options)) owner.abort(left);
    await vi.advanceTimersByTimeAsync(0);

    const outcome = first.result?.status === 'fulfilled' ? first.result.value : undefined;
    if ('budgetMs' in options) expect(isOutOfTime(outcome?.error)).toBe(true);
    else expectCancelled(outcome?.error, left);
    expect(outcome?.progress).toEqual({
      advanced: true,
      complete: false,
      pagesRead: 1,
      pagesTotal: 3,
    });
    expect(numbersIn(await resultOf(second))).toEqual(numbersOf(archive.records));
    // The page under way continues for the call still waiting, with no duplicate request.
    expect(archive.cancelled).toEqual([]);
    expect(newPages()).toEqual([PAGE_1, PAGE_2, PAGE_3]);
    expect(readers.mostAtOnce).toBe(1);
  });

  it('go on when the one that waits is cancelled, which ends no page', async () => {
    archive.records = postedIn(SCOPE, 900);
    const owner = new AbortController();
    const first = read([SCOPE]);
    await vi.advanceTimersByTimeAsync(SECOND);
    const second = track(read([SCOPE], { owner }));
    await vi.advanceTimersByTimeAsync(SECOND);

    owner.abort(left);
    await vi.advanceTimersByTimeAsync(0);

    // It had no request of its own to end with an error of another kind.
    expect(second.result).toMatchObject({
      status: 'fulfilled',
      value: { error: left, progress: { advanced: false, pagesRead: 0 } },
    });
    expect(numbersIn(await resultOf(first))).toEqual(numbersOf(archive.records));
    expect(archive.cancelled).toEqual([]);
    expect(newPages()).toEqual([PAGE_1, PAGE_2]);
  });

  it('count a page that arrived while one waited as progress of that one', async () => {
    archive.records = postedIn(SCOPE, 1400);
    const first = read([SCOPE]);
    await vi.advanceTimersByTimeAsync(SECOND);

    const second = await resultOf(read([SCOPE], { budgetMs: 8 * SECOND }));

    // It read nothing itself. Repeating it goes on from further along all the same.
    expect(isOutOfTime(second.error)).toBe(true);
    expect(second.totals).toEqual([1400]);
    expect(second.progress).toEqual({
      advanced: true,
      complete: false,
      pagesRead: 1,
      pagesTotal: 3,
    });
    expect(archive.cancelled).toEqual([]);
    await resultOf(first);
    expect(newPages()).toEqual([PAGE_1, PAGE_2, PAGE_3]);
  });

  it('do not count what arrived before one began', async () => {
    archive.records = postedIn(SCOPE, 1400);
    const first = read([SCOPE]);
    await vi.advanceTimersByTimeAsync(6 * SECOND);

    const second = await resultOf(read([SCOPE], { budgetMs: 2 * SECOND }));

    expect(isOutOfTime(second.error)).toBe(true);
    expect(second.progress).toMatchObject({ advanced: false, pagesRead: 1 });
    await resultOf(first);
  });

  it('each meet a failure for themselves', async () => {
    archive.records = postedIn(SCOPE, 900);
    let refusals = 0;
    archive.instead = () => (refusals++ === 0 ? text('No', { status: 400 }) : undefined);
    const first = read([SCOPE]);
    await vi.advanceTimersByTimeAsync(SECOND);
    const second = read([SCOPE]);

    const [failed, answered] = await resultOf(Promise.all([first, second]));

    expect(failed.error).toMatchObject({ data: { status: 400 } });
    expect(numbersIn(answered)).toEqual(numbersOf(archive.records));
    expect(newPages()).toEqual([PAGE_1, PAGE_1, PAGE_2]);
  });
});

it('a page continues for every call that waits when the first cancels, with no duplicate request', async () => {
  archive.records = postedIn(SCOPE, 900);
  const owner = new AbortController();
  const first = read([SCOPE], { owner });
  const others = [read([SCOPE]), read([SCOPE]), read([SCOPE])];
  await vi.advanceTimersByTimeAsync(2 * SECOND);
  owner.abort(left);

  const outcomes = await resultOf(Promise.all(others));

  expectCancelled((await first).error, left);
  expect(archive.cancelled).toEqual([]);
  expect(newPages()).toEqual([PAGE_1, PAGE_2]);
  expect(readers.mostAtOnce).toBe(1);
  for (const outcome of outcomes) {
    expect(numbersIn(outcome)).toEqual(numbersOf(archive.records));
  }
});

describe('shared in-flight page lifecycle', () => {
  it('finishes an 18-page staggered scope in 18 requests when the first call times out', async () => {
    // 1 parent page + 4 split date parts of 5, 4, 4, 4 pages = 18 pages total.
    archive.records = [
      ...postedIn({ ...SCOPE, openedFrom: '2023-01-01', openedTo: '2023-12-29' }, 2001, {
        first: 1,
      }),
      ...postedIn({ ...SCOPE, openedFrom: '2023-12-30', openedTo: '2024-12-26' }, 2000, {
        first: 3001,
      }),
      ...postedIn({ ...SCOPE, openedFrom: '2024-12-27', openedTo: '2025-12-24' }, 2000, {
        first: 6001,
      }),
      ...postedIn({ ...SCOPE, openedFrom: '2025-12-25', openedTo: '2026-12-22' }, 2000, {
        first: 9001,
      }),
    ];
    archive.thin = true;
    readers = watchReaders(archive, () => 14 * SECOND);

    const first = read([SCOPE]);
    await vi.advanceTimersByTimeAsync(38 * SECOND);
    const second = read([SCOPE]);

    const [firstOutcome, secondOutcome] = await resultOf(Promise.all([first, second]));

    expect(isOutOfTime(firstOutcome.error)).toBe(true);
    expect(firstOutcome.progress).toEqual({
      advanced: true,
      complete: false,
      pagesRead: 9,
      pagesTotal: 18,
    });
    expect(secondOutcome.error).toBeUndefined();
    expect(secondOutcome.progress).toEqual({
      advanced: true,
      complete: true,
      pagesRead: 18,
      pagesTotal: 18,
    });
    expect(archive.cancelled).toEqual([]);
    expect(newPages()).toHaveLength(18);
    expect(readers.mostAtOnce).toBe(1);
    expect(archive.inFlight).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the page running across three overlapping callers until the last waiter leaves', async () => {
    archive.records = postedIn(SCOPE, 900);
    readers = watchReaders(archive, () => 10 * SECOND);
    const firstOwner = new AbortController();

    const first = track(read([SCOPE], { owner: firstOwner }));
    await vi.advanceTimersByTimeAsync(SECOND);
    const second = track(read([SCOPE], { budgetMs: 3 * SECOND }));
    await vi.advanceTimersByTimeAsync(SECOND);
    const third = read([SCOPE]);

    // First cancels at 2s; second times out at 4s; third stays and finishes both pages.
    firstOwner.abort(left);
    await vi.advanceTimersByTimeAsync(0);
    expect(archive.inFlight).toHaveLength(1);
    expect(archive.cancelled).toEqual([]);

    await vi.advanceTimersByTimeAsync(2 * SECOND);
    expect(second.result?.status).toBe('fulfilled');
    if (second.result?.status === 'fulfilled')
      expect(isOutOfTime(second.result.value.error)).toBe(true);
    expect(archive.inFlight).toHaveLength(1);
    expect(archive.cancelled).toEqual([]);

    const thirdOutcome = await resultOf(third);
    expect(first.result?.status).toBe('fulfilled');
    if (first.result?.status === 'fulfilled') expectCancelled(first.result.value.error, left);
    expect(numbersIn(thirdOutcome)).toEqual(numbersOf(archive.records));
    expect(archive.cancelled).toEqual([]);
    expect(newPages()).toEqual([PAGE_1, PAGE_2]);
    expect(readers.mostAtOnce).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts immediately when all overlapping waiters cancel or time out, leaking nothing', async () => {
    archive.records = postedIn(SCOPE, 900);
    readers = watchReaders(archive, () => 10 * SECOND);
    const secondOwner = new AbortController();

    const first = track(read([SCOPE], { budgetMs: 2 * SECOND }));
    await vi.advanceTimersByTimeAsync(SECOND);
    const second = track(read([SCOPE], { owner: secondOwner }));
    await vi.advanceTimersByTimeAsync(500);
    const third = track(read([SCOPE], { budgetMs: 2500 }));

    // T=2s: first times out; two waiters remain.
    await vi.advanceTimersByTimeAsync(500);
    expect(first.result?.status).toBe('fulfilled');
    expect(archive.inFlight).toHaveLength(1);
    expect(archive.cancelled).toEqual([]);

    // T=3s: second cancels; one waiter remains.
    await vi.advanceTimersByTimeAsync(SECOND);
    secondOwner.abort(left);
    await vi.advanceTimersByTimeAsync(0);
    expect(second.result?.status).toBe('fulfilled');
    expect(archive.inFlight).toHaveLength(1);
    expect(archive.cancelled).toEqual([]);

    // T=4s: last waiter times out -> fetch aborts immediately with zero leaked timers or slots.
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(third.result?.status).toBe('fulfilled');
    expect(archive.inFlight).toEqual([]);
    expect(archive.cancelled.map(pageName)).toEqual([PAGE_1]);
    expect(vi.getTimerCount()).toBe(0);

    // A later call starts cleanly and reads the full scope.
    newPages();
    const after = await resultOf(read([SCOPE]));
    expect(numbersIn(after)).toEqual(numbersOf(archive.records));
    expect(newPages()).toEqual([PAGE_1, PAGE_2]);
  });

  it('lets late joiners bound only their own wait, whether shorter or longer than the initiator', async () => {
    archive.records = postedIn(SCOPE, 900);
    readers = watchReaders(archive, () => 10 * SECOND);

    const initiator = read([SCOPE], { budgetMs: 12 * SECOND });
    await vi.advanceTimersByTimeAsync(SECOND);
    const shortJoiner = read([SCOPE], { budgetMs: 2 * SECOND });
    await vi.advanceTimersByTimeAsync(7 * SECOND);
    const longJoiner = read([SCOPE], { budgetMs: 30 * SECOND });

    const [firstOutcome, shortOutcome, longOutcome] = await resultOf(
      Promise.all([initiator, shortJoiner, longJoiner]),
    );

    expect(isOutOfTime(shortOutcome.error)).toBe(true);
    expect(shortOutcome.progress).toMatchObject({ advanced: false, pagesRead: 0 });
    expect(isOutOfTime(firstOutcome.error)).toBe(true);
    expect(firstOutcome.progress).toEqual({
      advanced: true,
      complete: false,
      pagesRead: 1,
      pagesTotal: 2,
    });
    expect(numbersIn(longOutcome)).toEqual(numbersOf(archive.records));
    expect(archive.cancelled).toEqual([]);
    expect(newPages()).toEqual([PAGE_1, PAGE_2]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds a stalled page by the 50 s per-page deadline even while a later waiter has time left', async () => {
    archive.records = postedIn(SCOPE, 400);
    let attempts = 0;
    // First two attempts of the stalled turn hang past 50 s; a fresh turn after that answers in 2 s.
    readers = watchReaders(archive, () => (++attempts <= 2 ? 120 * SECOND : 2 * SECOND));

    const first = track(read([SCOPE], { budgetMs: 20 * SECOND }));
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    const second = read([SCOPE], { budgetMs: 70 * SECOND });

    // T=20s: first times out, but the turn stays alive for second without aborting.
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(first.result?.status).toBe('fulfilled');
    if (first.result?.status === 'fulfilled')
      expect(isOutOfTime(first.result.value.error)).toBe(true);
    expect(archive.inFlight).toHaveLength(1);
    expect(archive.cancelled).toEqual([]);

    // T=50s: per-page 50 s ceiling aborts the stalled turn (30 s before second's own deadline),
    // and second wakes up to retry and finish at ~52 s.
    const secondOutcome = await resultOf(second);
    expect(numbersIn(secondOutcome)).toEqual(numbersOf(archive.records));
    expect(Date.now()).toBeGreaterThanOrEqual(NOON + 52 * SECOND);
    expect(Date.now()).toBeLessThan(NOON + 55 * SECOND);
    expect(archive.inFlight).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lets a remaining waiter recover or meet a failure itself when the initiator left before an error', async () => {
    archive.records = postedIn(SCOPE, 900);
    let refusals = 0;
    archive.instead = () => (refusals++ === 0 ? text('No', { status: 400 }) : undefined);
    const owner = new AbortController();

    const first = read([SCOPE], { owner });
    await vi.advanceTimersByTimeAsync(SECOND);
    const second = read([SCOPE]);
    await vi.advanceTimersByTimeAsync(SECOND);
    owner.abort(left);

    const [firstOutcome, secondOutcome] = await resultOf(Promise.all([first, second]));

    expectCancelled(firstOutcome.error, left);
    expect(archive.cancelled).toEqual([]);
    expect(numbersIn(secondOutcome)).toEqual(numbersOf(archive.records));
    expect(newPages()).toEqual([PAGE_1, PAGE_1, PAGE_2]);
  });

  it('fails a remaining waiter once on a persistent 400 after the initiator leaves, without looping', async () => {
    archive.records = postedIn(SCOPE, 900);
    archive.instead = () => text('No', { status: 400 });
    const owner = new AbortController();

    const first = read([SCOPE], { owner });
    await vi.advanceTimersByTimeAsync(SECOND);
    const second = read([SCOPE]);
    await vi.advanceTimersByTimeAsync(SECOND);
    owner.abort(left);

    const [firstOutcome, secondOutcome] = await resultOf(Promise.all([first, second]));

    expectCancelled(firstOutcome.error, left);
    expect(archive.cancelled).toEqual([]);
    expect(secondOutcome.error).toMatchObject({ data: { status: 400 } });
    expect(newPages()).toEqual([PAGE_1, PAGE_1]);
  });
});

it('a call reads its other windows while another reads the one they share', async () => {
  const other = { ...SCOPE, series: '0303' };
  archive.records = [...postedIn(SCOPE, 1400), ...postedIn(other, 1400, { first: 5001 })];
  const first = read([SCOPE]);
  await vi.advanceTimersByTimeAsync(SECOND);
  const second = read([SCOPE, other]);

  const outcomes = await resultOf(Promise.all([first, second]));

  // Three pages of five seconds each, side by side.
  expect(Date.now()).toBeLessThan(NOON + 20 * SECOND);
  expect(newPages()).toHaveLength(6);
  expect(outcomes.map((outcome) => numbersIn(outcome).length)).toEqual([1400, 2800]);
});

it('a call goes on with the windows that nobody else is reading', async () => {
  // Without a beginning they stay whole, which makes for chains of five pages.
  const shared = ['0101', '0102', '0103', '0104'].map((series) => ({
    series,
    openedTo: '2026-12-22',
  }));
  const own = { series: '2210', openedTo: '2026-12-22' };
  archive.records = [...shared, own].flatMap((query, index) =>
    postedIn(query, query === own ? 1001 : 2001, { first: index * 3000 + 1 }),
  );
  archive.thin = true;
  const first = read(shared);
  await vi.advanceTimersByTimeAsync(8 * SECOND);
  const second = read([...shared, own]);

  await resultOf(Promise.all([first, second]));

  // As soon as it has the first page of its own, it asks for the second. If it waited for the
  // windows it shares, the next page of one of those would come before.
  const pages = newPages().map((page) => page.replace(/ .* /, ' '));
  expect(pages).toHaveLength(23);
  expect(pages.slice(8, 15)).toEqual([
    '2210 #1',
    '0101 #3',
    '0102 #3',
    '0103 #3',
    '0104 #3',
    '2210 #2',
    '0101 #4',
  ]);
});

describe('a window that is a date part of another', () => {
  const LAST_PART = { ...SCOPE, openedFrom: '2025-12-25' };

  it('is read once for both', async () => {
    archive.records = postedIn(SCOPE, 2904);

    const [whole, part] = await resultOf(Promise.all([read([SCOPE]), read([LAST_PART])]));

    const pages = newPages();
    expect(pages).toHaveLength(9);
    expect(new Set(pages).size).toBe(9);
    expect(numbersIn(whole)).toEqual(numbersOf(archive.records));
    expect(numbersIn(part)).toHaveLength(726);
  });

  it('can be split by the call that asked for it, under the one that reads it as a part', async () => {
    const other = { ...SCOPE, series: '0303' };
    const inLastPart = postedIn(LAST_PART, 1501);
    archive.records = [
      ...inLastPart,
      // Six pages in each part, so that these go before the three the part has left.
      ...postedIn(other, 10_164, { first: 10_001 }),
    ];
    archive.thin = true;
    readers = watchReaders(archive, () => 2 * SECOND);
    const both = read([SCOPE, other], { budgetMs: 100 * SECOND });
    // The first page of every part is in, and the last part of 1360 waits behind longer ones.
    await vi.advanceTimersByTimeAsync(8 * SECOND);
    const early = newPages();
    expect(early.filter((page) => page.startsWith('1360 2025-12-25..'))).toHaveLength(1);

    const part = await resultOf(read([LAST_PART]));
    const outcome = await resultOf(both);

    const pages = [...early, ...newPages()];
    // One page for each of the four parts of the part, and none of its own any more.
    expect(pages.filter((page) => page.startsWith('1360 2025-12-25..2026-12-22'))).toHaveLength(1);
    expect(pages.filter((page) => page.startsWith('1360')).slice(-4)).toEqual([
      '1360 2025-12-25..2026-03-24 #1',
      '1360 2026-03-25..2026-06-23 #1',
      '1360 2026-06-24..2026-09-22 #1',
      '1360 2026-09-23..2026-12-22 #1',
    ]);
    expect(pages).toHaveLength(2 + 8 + 4 + 4 * 5);
    expect(new Set(pages).size).toBe(pages.length);
    expect(readers.mostAtOnce).toBe(1);
    // The first and last row of each page are all that was sent.
    const fromPart = numbersIn(part);
    expect(fromPart).toHaveLength(8);
    expect(numbersIn(outcome).filter((number) => number <= 1501)).toEqual(fromPart);
    expect(outcome.progress).toEqual({
      advanced: true,
      complete: true,
      pagesRead: 34,
      pagesTotal: 34,
    });
  });

  it('stays whole for the call that asked for it once it was read past its first page', async () => {
    archive.records = postedIn(LAST_PART, 2100);
    // Cut off in the third page of the part, after the first of all.
    await resultOf(read([SCOPE], { budgetMs: 17 * SECOND }));
    newPages();

    const outcome = await resultOf(read([LAST_PART]));

    // Three more pages. Date parts would bring all of its rows again.
    expect(newPages()).toEqual([
      '1360 2025-12-25..2026-12-22 #3',
      '1360 2025-12-25..2026-12-22 #4',
      '1360 2025-12-25..2026-12-22 #5',
    ]);
    expect(numbersIn(outcome)).toEqual(numbersOf(archive.records));
  });

  it.each([0, 600, 2100, 2300, 2700, 4400, 5000, 7000])(
    'gives both calls everything when the second comes %i ms after the first',
    async (delayMs) => {
      const extra = postedIn(LAST_PART, 1700, { first: 5001 });
      archive.records = [...postedIn(SCOPE, 1452), ...extra];
      readers = watchReaders(archive, () => 2 * SECOND);
      const whole = read([SCOPE]);
      await vi.advanceTimersByTimeAsync(delayMs);
      const part = read([LAST_PART]);

      const [first, second] = await resultOf(Promise.all([whole, part]));

      expect(numbersIn(first)).toEqual(numbersOf(archive.records));
      expect(numbersIn(second)).toHaveLength(363 + 1700);
      expect(readers.mostAtOnce).toBe(1);
      const pages = newPages();
      expect(new Set(pages).size).toBe(pages.length);
    },
  );
});

it('letting go twice does not take a window from another call', async () => {
  archive.records = postedIn(SCOPE, 900);
  const first = hold([SCOPE]);
  const second = hold([SCOPE]);
  await resultOf(first.measure());
  first[Symbol.dispose]();
  first[Symbol.dispose]();

  // Unfinished and unused, the window would be gone in fifteen minutes.
  await vi.advanceTimersByTimeAsync(20 * SECOND);
  expect(progressOf(second)).toMatchObject({ advanced: true, pagesRead: 1, pagesTotal: 2 });
  await vi.advanceTimersByTimeAsync(16 * 60 * SECOND);
  await resultOf(read([SCOPE]));

  expect(newPages()).toEqual([PAGE_1, PAGE_2]);
});
