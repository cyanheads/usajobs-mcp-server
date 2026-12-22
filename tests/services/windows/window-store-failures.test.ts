/**
 * @fileoverview Tests for windows whose pages fail: what becomes of the pages under way, where the
 * next call goes on, and what happens when USAJOBS refuses the token of a later page.
 * @module tests/services/windows/window-store-failures.test
 */

import { describe, expect, it, vi } from 'vitest';
import { isOutOfTime } from '@/services/usajobs/upstream-errors.js';
import { resultOf } from '../../helpers/clock.js';
import { NOON, SECOND } from '../../helpers/openings.js';
import { type Answer, apologyPage, json, text } from '../../helpers/upstream.js';
import {
  numbersIn,
  numbersOf,
  pageName,
  postedIn,
  SCOPE,
  useWindows,
} from '../../helpers/windows.js';

const { archive, newPages, read } = useWindows();

const refusal = text('The continuation token is not valid.', { status: 400 });

/** Gives these pages another answer, each one once. */
function failOnce(answers: Record<string, Answer>) {
  const left = new Map(Object.entries(answers));
  archive.instead = (request) => {
    const name = pageName(request);
    const answer = left.get(name);
    left.delete(name);
    return answer;
  };
}

const PAGE_1 = '1360 2023-01-01..2026-12-22 #1';
const PAGE_2 = '1360 2023-01-01..2026-12-22 #2';
const PAGE_3 = '1360 2023-01-01..2026-12-22 #3';

describe('when a page fails', () => {
  const scopes = ['0101', '0102', '0103', '0104', '0105'].map((series) => ({ ...SCOPE, series }));

  it('the call starts no more, lets those under way arrive, and leaves them to the next', async () => {
    archive.records = scopes.flatMap((scope, index) =>
      postedIn(scope, 30, { first: index * 100 + 1 }),
    );
    archive.latency = ({ query }) => (query.PositionSeries === '0102' ? 1 : 9) * SECOND;
    failOnce({ '0102 2023-01-01..2026-12-22 #1': refusal });

    const outcome = await resultOf(read(scopes));

    expect(outcome.error).toMatchObject({
      data: { reason: 'upstream_unavailable', retryable: false, status: 400 },
    });
    expect(outcome.totals).toBeUndefined();
    expect(outcome.progress).toEqual({
      advanced: true,
      complete: false,
      pagesRead: 3,
      pagesTotal: undefined,
    });
    expect(newPages()).toHaveLength(4);
    expect(archive.cancelled).toEqual([]);

    const next = await resultOf(read(scopes));

    expect(newPages().toSorted()).toEqual([
      '0102 2023-01-01..2026-12-22 #1',
      '0105 2023-01-01..2026-12-22 #1',
    ]);
    expect(numbersIn(next)).toEqual(numbersOf(archive.records));
  });

  it.each<[string, Answer, object]>([
    ['is an outage', apologyPage(503), { status: 503 }],
    ['cannot be read', json({ unfamiliar: true }), { retryable: false }],
  ])(
    'and it %s, the pages before it stay, and the next call asks for it again',
    async (_, answer, data) => {
      archive.records = postedIn(SCOPE, 1400);
      archive.instead = ({ page }) => (page === 2 ? answer : undefined);

      const outcome = await resultOf(read([SCOPE]));

      expect(outcome.error).toMatchObject({ data: { reason: 'upstream_unavailable', ...data } });
      expect(outcome.totals).toEqual([1400]);
      expect(outcome.progress).toMatchObject({ advanced: true, pagesRead: 1, pagesTotal: 3 });
      // An outage is tried again within the call. Neither one makes the window start over.
      expect(new Set(newPages())).toEqual(new Set([PAGE_1, PAGE_2]));
      archive.instead = () => undefined;

      const next = await resultOf(read([SCOPE]));

      expect(newPages()).toEqual([PAGE_2, PAGE_3]);
      expect(numbersIn(next)).toEqual(numbersOf(archive.records));
    },
  );

  it('and it is the first, nothing is there to start over from', async () => {
    failOnce({ [PAGE_1]: refusal });

    const outcome = await resultOf(read([SCOPE]));

    expect(outcome.error).toMatchObject({ data: { status: 400 } });
    expect(outcome.progress).toMatchObject({ advanced: false, pagesRead: 0 });
    expect(newPages()).toEqual([PAGE_1]);
  });
});

describe('a refused token', () => {
  it.each([400, 401, 403, 404])(
    'answered with a %i starts the window over within the call',
    async (status) => {
      archive.records = postedIn(SCOPE, 1400);
      failOnce({ [PAGE_3]: text('No', { status }) });

      const outcome = await resultOf(read([SCOPE]));

      expect(newPages()).toEqual([PAGE_1, PAGE_2, PAGE_3, PAGE_1, PAGE_2, PAGE_3]);
      expect(numbersIn(outcome)).toEqual(numbersOf(archive.records));
      expect(outcome.progress).toEqual({
        advanced: true,
        complete: true,
        pagesRead: 3,
        pagesTotal: 3,
      });
    },
  );

  it('leaves nothing of what was read before it', async () => {
    archive.latency = () => 2 * SECOND;
    const [unreadable, withdrawn, ...others] = postedIn(SCOPE, 1200);
    const noTitle = { ...unreadable, positionTitle: null } as never;
    archive.records = [noTitle, withdrawn as never, ...others];
    const call = read([SCOPE]);
    await vi.advanceTimersByTimeAsync(3 * SECOND);
    archive.forgetTokens();
    archive.records = [noTitle, ...others];

    const outcome = await resultOf(call);

    // The second page was under way already, so it was the third that USAJOBS refused.
    expect(numbersIn(outcome)).toEqual(numbersOf(others));
    expect(outcome.answer?.skipped).toBe(1);
    expect(outcome.answer?.readAt).toBeGreaterThan(NOON);
  });

  it('starts only its own date part over', async () => {
    archive.records = postedIn(SCOPE, 2904);
    failOnce({ '1360 2023-12-30..2024-12-26 #2': refusal });

    const outcome = await resultOf(read([SCOPE]));

    // One for the window, two for each part, and two more for the part that was refused.
    const pages = newPages();
    expect(pages).toHaveLength(11);
    expect(pages.filter((page) => page.startsWith('1360 2023-12-30..'))).toEqual([
      '1360 2023-12-30..2024-12-26 #1',
      '1360 2023-12-30..2024-12-26 #2',
      '1360 2023-12-30..2024-12-26 #1',
      '1360 2023-12-30..2024-12-26 #2',
    ]);
    expect(numbersIn(outcome)).toEqual(numbersOf(archive.records));
  });

  it('gives a window that has grown past 1,500 the chance to be split', async () => {
    archive.latency = () => 2 * SECOND;
    const early = postedIn(SCOPE, 1400);
    archive.records = early;
    const call = read([SCOPE], { budgetMs: 3 * SECOND });
    await resultOf(call);
    archive.forgetTokens();
    archive.records = [
      ...early,
      ...postedIn(SCOPE, 300, { first: 2001, positionOpenDate: '2026-12-22' }),
    ];
    newPages();

    const outcome = await resultOf(read([SCOPE]));

    expect(newPages().slice(0, 3)).toEqual([PAGE_2, PAGE_1, '1360 2023-01-01..2023-12-29 #1']);
    expect(numbersIn(outcome)).toEqual(numbersOf(archive.records));
  });

  it('fails the call when the new one is refused as well, and the next call starts over', async () => {
    archive.records = postedIn(SCOPE, 1400);
    archive.instead = ({ page }) => (page > 1 ? refusal : undefined);

    const outcome = await resultOf(read([SCOPE]));

    expect(outcome.error).toMatchObject({
      data: { reason: 'upstream_unavailable', retryable: false, status: 400 },
    });
    expect(newPages()).toEqual([PAGE_1, PAGE_2, PAGE_1, PAGE_2]);
    archive.instead = () => undefined;

    const next = await resultOf(read([SCOPE]));

    expect(newPages()).toEqual([PAGE_1, PAGE_2, PAGE_3]);
    expect(numbersIn(next)).toEqual(numbersOf(archive.records));
  });

  it('costs none of the pages until the window has a first page again', async () => {
    archive.latency = () => 2 * SECOND;
    archive.records = postedIn(SCOPE, 1400);
    await resultOf(read([SCOPE], { budgetMs: 5 * SECOND }));
    archive.forgetTokens();
    archive.latency = ({ page }) => (page === 1 ? 30 : 2) * SECOND;
    newPages();

    const outcome = await resultOf(read([SCOPE], { budgetMs: 20 * SECOND }));

    expect(newPages()).toEqual([PAGE_3, PAGE_1]);
    expect(isOutOfTime(outcome.error)).toBe(true);
    // Repeating this call would not find it any further along.
    expect(outcome.progress).toEqual({
      advanced: false,
      complete: false,
      pagesRead: 2,
      pagesTotal: 3,
    });
    archive.latency = () => 2 * SECOND;

    const next = await resultOf(read([SCOPE]));

    expect(newPages()).toEqual([PAGE_1, PAGE_2, PAGE_3]);
    expect(numbersIn(next)).toEqual(numbersOf(archive.records));
  });

  it('starts the window over once in each call, not once and never again', async () => {
    archive.latency = () => 2 * SECOND;
    archive.records = postedIn(SCOPE, 1400);
    // The first call reads a page, the second starts over and reads one again.
    await resultOf(read([SCOPE], { budgetMs: 3 * SECOND }));
    archive.forgetTokens();
    const second = await resultOf(read([SCOPE], { budgetMs: 5 * SECOND }));
    expect(isOutOfTime(second.error)).toBe(true);
    expect(newPages()).toEqual([PAGE_1, PAGE_2, PAGE_2, PAGE_1, PAGE_2]);
    // Minutes later its token is no good either.
    await vi.advanceTimersByTimeAsync(300 * SECOND);
    archive.forgetTokens();

    const third = await resultOf(read([SCOPE]));

    expect(newPages()).toEqual([PAGE_2, PAGE_1, PAGE_2, PAGE_3]);
    expect(numbersIn(third)).toEqual(numbersOf(archive.records));
  });
});
