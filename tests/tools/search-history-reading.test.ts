/**
 * @fileoverview Tests for how `usajobs_search_history` reads its scope: which pages it asks for,
 * where a scope becomes too large and what is counted then, calls that run out of time and go on
 * when repeated, a failing USAJOBS, late code lists, cancelling, and the turn of the year.
 * @module tests/tools/search-history-reading.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { searchHistoryTool } from '@/mcp-server/tools/definitions/search-history.tool.js';
import { getCodeLists } from '@/services/reference/code-lists.js';
import { inSeries } from '../helpers/announcements.js';
import type { PageRequest } from '../helpers/archive.js';
import { track } from '../helpers/clock.js';
import { HOUR, NOON, SECOND } from '../helpers/openings.js';
import { useServices } from '../helpers/services.js';
import { dataOf, errorIn } from '../helpers/tool-result.js';
import { apologyPage, silence, text } from '../helpers/upstream.js';
import { type AnnouncementRecord, sparseAnnouncement } from '../helpers/usajobs-records.js';
import { pageName } from '../helpers/windows.js';

const { advance, archive, codeLists, settle } = useServices();

type Input = z.input<typeof searchHistoryTool.input>;
type Data = z.infer<typeof searchHistoryTool.output> & {
  applied: Record<string, unknown>;
  notice?: string;
  retrieved_at: string;
  totalCount: number;
};

async function call(input: Input) {
  const result = await settle(runToolContract(searchHistoryTool, input));
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}
const search = async (input: Input) => dataOf<Data>(await call(input));
const failed = async (input: Input) => errorIn(await call(input));

/** Records with these numbers and in these series, one after another. */
const numbered = (from: number, count: number, record: Partial<AnnouncementRecord> = {}) =>
  Array.from({ length: count }, (_, index) =>
    sparseAnnouncement({ usajobsControlNumber: from + index, ...record }),
  );
const TIDES = inSeries('1360');
const opened = (positionOpenDate: string) => ({ ...TIDES, positionOpenDate });

let looked = 0;
beforeEach(() => {
  looked = 0;
});
/** The names of the pages asked for since the last look, or since the test began. */
function newPages(): string[] {
  const pages = archive.requests.slice(looked).map(pageName);
  looked = archive.requests.length;
  return pages.sort();
}

/** Has the code lists in memory, so that a call goes straight to the archive. */
async function loadCodeLists() {
  const names = getCodeLists();
  names.agency('QX');
  names.series('1360');
  await advance(SECOND);
  expect(names.hasNames).toBe(true);
}

const recoveryOf = (reason: string) =>
  searchHistoryTool.errors?.find((one) => one.reason === reason)?.recovery;

const WHOLE = '1360 2023-01-01..2026-12-22';
/** The four parts of the window above, 363 days each. */
const PARTS = [
  '1360 2023-01-01..2023-12-29',
  '1360 2023-12-30..2024-12-26',
  '1360 2024-12-27..2025-12-24',
  '1360 2025-12-25..2026-12-22',
];

describe('a scope', () => {
  it('that fits on a page takes one request, and none the next time', async () => {
    archive.records = numbered(1, 500, TIDES);
    expect(await search({ series: ['1360'] })).toMatchObject({ announcements_read: 500 });
    expect(newPages()).toEqual([`${WHOLE} #1`]);

    // The other filters are applied to what was read.
    expect(await search({ series: ['1360'], keywords: 'moon' })).toMatchObject({
      announcements_read: 500,
      totalCount: 0,
    });
    expect(newPages()).toEqual([]);
  });

  it('of up to 1,500 is read page by page, and one more in four parts', async () => {
    archive.records = [
      ...numbered(1, 400, opened('2023-06-01')),
      ...numbered(401, 400, opened('2024-06-01')),
      ...numbered(801, 400, opened('2025-06-01')),
      ...numbered(1201, 300, opened('2026-06-01')),
    ];
    expect(await search({ series: ['1360'] })).toMatchObject({ announcements_read: 1500 });
    expect(newPages()).toEqual([`${WHOLE} #1`, `${WHOLE} #2`, `${WHOLE} #3`]);

    vi.setSystemTime(Date.now() + HOUR);
    archive.records = [...archive.records, ...numbered(1501, 1, opened('2026-06-01'))];
    const { announcements_read, by_year } = await search({ series: ['1360'] });
    expect(newPages()).toEqual([`${WHOLE} #1`, ...PARTS.map((part) => `${part} #1`)].sort());
    expect(announcements_read).toBe(1501);
    expect(by_year?.map(({ announcements, year }) => [year, announcements])).toEqual([
      [2023, 400],
      [2024, 400],
      [2025, 400],
      [2026, 301],
    ]);
  });

  it('is one request for each series with each agency or department', async () => {
    await search({ series: ['1360', '0610'], agencies: ['BIT', 'PPB'] });
    const asked = archive.requests.map(
      ({ query }) =>
        `${query.PositionSeries} agency ${query.HiringAgencyCodes} department ${query.HiringDepartmentCodes}`,
    );
    // The list has no entry for the department ZP but its 00.
    expect(asked.sort()).toEqual([
      '0610 agency QXTB department undefined',
      '0610 agency undefined department ZP',
      '1360 agency QXTB department undefined',
      '1360 agency undefined department ZP',
    ]);
  });

  it('that finds an announcement twice counts it once, under each of its series', async () => {
    archive.records = [
      ...numbered(1, 1, { ...inSeries('1360', '0610'), hiringAgencyCode: 'QXTB' }),
      ...numbered(2, 1, { ...inSeries('1360', '0303'), hiringAgencyCode: 'QXTB' }),
      ...numbered(3, 1, inSeries('0610')),
      ...numbered(4, 1, inSeries('0303')),
    ];
    const bySeries = await search({ series: ['1360', '0610'] });
    expect(bySeries).toMatchObject({ announcements_read: 3, totalCount: 3, series_count: 3 });
    expect(bySeries.series?.map((one) => [one.code, one.announcements])).toEqual([
      ['0610', 2],
      ['1360', 2],
      // Nobody asked for this one.
      ['0303', 1],
    ]);

    const byAgency = await search({ agencies: ['DIVA', 'BIT'] });
    expect(byAgency).toMatchObject({ announcements_read: 4, totalCount: 4 });
    expect(byAgency.agencies?.map((one) => [one.code, one.announcements])).toEqual([
      ['QX', 2],
      ['QXTB', 2],
    ]);
  });
});

describe('a scope that is too large', () => {
  it('has 10,001 announcements, not 10,000', async () => {
    archive.thin = true;
    archive.records = numbered(1, 10_000, opened('2025-06-01'));
    const most = await search({ series: ['1360'], opened_from: '2025-06-01' });
    expect(most.status).toBe('complete');
    expect(most).not.toHaveProperty('window_counts');

    vi.setSystemTime(Date.now() + HOUR);
    archive.records = [...archive.records, ...numbered(10_001, 1, opened('2025-06-01'))];
    newPages();
    const more = await search({ series: ['1360'], opened_from: '2025-06-01' });
    expect(more).toMatchObject({ status: 'too_broad', totalCount: 10_001, announcements: [] });
    // Nothing is read that would only be thrown away.
    expect(newPages()).toEqual([
      '1360 2025-06-01..2025-12-31 #1',
      '1360 2025-06-01..2026-12-22 #1',
      '1360 2026-01-01..2026-12-22 #1',
    ]);
  });

  it('has what several combinations hold together, and is counted by those', async () => {
    archive.thin = true;
    archive.records = [
      ...numbered(1, 5000, inSeries('1360', '0610')),
      ...numbered(5001, 1, inSeries('0303')),
    ];
    const dates = { opened_from: '2025-01-01', opened_to: '2026-12-31' };
    // Each is in both, and there are 10,000 to read.
    expect(await search({ series: ['1360', '0610'], ...dates })).toMatchObject({
      status: 'complete',
    });

    newPages();
    const data = await search({ series: ['1360', '0610', '0303'], ...dates });
    expect(data.window_counts).toEqual([
      { series_code: '1360', ...dates, announcements: 5000 },
      { series_code: '0610', ...dates, announcements: 5000 },
      { series_code: '0303', ...dates, announcements: 1 },
    ]);
    expect(data.totalCount).toBe(10_001);
    expect(data.notice).toMatch(
      /^These 3 combinations hold 10,001 announcements between them \(one in two of them counts twice\) and/,
    );
    expect(newPages()).toEqual(['0303 2025-01-01..2026-12-31 #1']);
  });

  it('names the agency or the department that was counted', async () => {
    archive.thin = true;
    archive.records = [
      ...numbered(1, 6000, { hiringAgencyCode: 'QXTB' }),
      ...numbered(6001, 6000, { hiringDepartmentCode: 'ZP' }),
    ];
    const { window_counts } = await search({ agencies: ['BIT', 'PPB'], opened_from: '2026-01-01' });
    const dates = { opened_from: '2026-01-01', opened_to: '2026-12-22', announcements: 6000 };
    expect(window_counts).toEqual([
      { agency_code: 'QXTB', ...dates },
      { agency_code: 'ZP', ...dates },
    ]);
  });

  it.each<[number, string, string, [string, string, number][]]>([
    [1, '2026-01-01', '2026-12-22', [['2026-01-01', '2026-12-22', 10_001]]],
    [
      2,
      '2025-12-31',
      '2026-12-22',
      [
        ['2025-12-31', '2025-12-31', 0],
        ['2026-01-01', '2026-12-22', 10_001],
      ],
    ],
    [
      12,
      '2015-12-31',
      '2026-12-22',
      [
        ['2015-12-31', '2015-12-31', 0],
        ...Array.from({ length: 10 }, (_, index): [string, string, number] => [
          `${2016 + index}-01-01`,
          `${2016 + index}-12-31`,
          0,
        ]),
        ['2026-01-01', '2026-12-22', 10_001],
      ],
    ],
    [13, '2014-12-31', '2026-12-22', [['2014-12-31', '2026-12-22', 10_001]]],
  ])('over %i calendar years is counted by year if that helps', async (_, from, to, counts) => {
    archive.thin = true;
    archive.records = numbered(1, 10_001, opened('2026-02-02'));

    const data = await search({ series: ['1360'], opened_from: from, opened_to: to });

    expect(
      data.window_counts?.map((one) => [one.opened_from, one.opened_to, one.announcements]),
    ).toEqual(counts);
    expect(data).toMatchObject({ status: 'too_broad', totalCount: 10_001 });
    expect(newPages()).toHaveLength(counts.length === 1 ? 1 : 1 + counts.length);
  });

  /** One year of the window alone. The first begins with it, and the last ends with it. */
  const isOneYear = (request: PageRequest) => pageName(request) !== `${WHOLE} #1`;

  it.each<[string, () => void]>([
    [
      'can not be read',
      () => {
        archive.instead = (request) =>
          isOneYear(request) ? text('No', { status: 400 }) : undefined;
      },
    ],
    [
      'can not be read but for some',
      () => {
        archive.instead = ({ query }) =>
          query.StartPositionOpenDate === '2025-01-01' ? apologyPage(503) : undefined;
      },
    ],
    [
      'take longer than the call has',
      () => {
        archive.latency = (request) => (isOneYear(request) ? 60 * SECOND : 20 * SECOND);
      },
    ],
    [
      'never come',
      () => {
        archive.instead = (request) => (isOneYear(request) ? silence : undefined);
      },
    ],
  ])('has its total when the counts by year %s', async (_, goWrong) => {
    archive.thin = true;
    archive.records = numbered(1, 10_001, opened('2025-02-02'));
    goWrong();
    const askedAt = Date.now();

    const data = await search({ series: ['1360'] });

    expect(data.window_counts).toEqual([
      {
        series_code: '1360',
        opened_from: '2023-01-01',
        opened_to: '2026-12-22',
        announcements: 10_001,
      },
    ]);
    expect(data).toMatchObject({ status: 'too_broad', totalCount: 10_001 });
    expect(data.notice).toMatch(/^This scope holds 10,001 announcements and/);
    expect(Date.now() - askedAt).toBeLessThanOrEqual(50 * SECOND);
  });

  it('is the same with other filters, and costs nothing for the rest of the hour', async () => {
    archive.thin = true;
    archive.records = numbered(1, 10_001, opened('2025-02-02'));
    const first = await search({ series: ['1360'] });
    expect(newPages()).toHaveLength(5);
    // The total was counted first, and the years a second or so later.
    vi.setSystemTime(Date.now() + HOUR - 5 * SECOND);
    const second = await search({ series: ['1360'], keywords: 'moon', states: ['OR'] });
    expect(newPages()).toEqual([]);
    expect(second).toMatchObject({ window_counts: first.window_counts, totalCount: 10_001 });
    expect(second.applied).toEqual(first.applied);
  });
});

describe('a call that names neither series nor agencies', () => {
  const YEARS = ['2023', '2024', '2025', '2026'].map((year) =>
    year === '2026' ? 'all 2026-01-01..2026-12-22 #1' : `all ${year}-01-01..${year}-12-31 #1`,
  );
  /** More than one search reads: these many opened in each year, and in no series or agency in particular. */
  const fill = (byYear: Record<number, number>) => {
    archive.thin = true;
    archive.records = Object.entries(byYear).flatMap(([year, count], index) =>
      numbered(1 + index * 100_000, count, {
        ...inSeries(index % 2 === 0 ? '1360' : '0610'),
        positionOpenDate: `${year}-06-01`,
      }),
    );
  };
  const manyEachYear = () => fill({ 2023: 4000, 2024: 5000, 2025: 6000, 2026: 7000 });
  const countsOf = ({ window_counts: counts = [] }: Data) =>
    counts.map((one) => [one.opened_from, one.opened_to, one.announcements]);

  it('is counted by year with one request for each, and none for all of them', async () => {
    fill({ 2023: 3, 2024: 8000, 2025: 2001, 2026: 5 });

    const data = await search({ opened_from: '2024-01-01', opened_to: '2025-12-31' });

    // Neither count has a code, which would name one agency or series.
    expect(data.window_counts).toEqual([
      { opened_from: '2024-01-01', opened_to: '2024-12-31', announcements: 8000 },
      { opened_from: '2025-01-01', opened_to: '2025-12-31', announcements: 2001 },
    ]);
    expect(data).toMatchObject({
      status: 'too_broad',
      totalCount: 10_001,
      announcements: [],
      applied: { opened_from: '2024-01-01', opened_to: '2025-12-31' },
    });
    expect(newPages()).toEqual(['all 2024-01-01..2024-12-31 #1', 'all 2025-01-01..2025-12-31 #1']);
  });

  it('covers the default window when it says nothing at all', async () => {
    manyEachYear();
    const data = await search({});
    expect(countsOf(data)).toEqual([
      ['2023-01-01', '2023-12-31', 4000],
      ['2024-01-01', '2024-12-31', 5000],
      ['2025-01-01', '2025-12-31', 6000],
      ['2026-01-01', '2026-12-22', 7000],
    ]);
    expect(data.totalCount).toBe(22_000);
    expect(newPages()).toEqual(YEARS);
    expect(codeLists.requests).not.toContain('payplans');
  });

  it('counts a year only on the days inside the window', async () => {
    archive.thin = true;
    archive.records = [
      ...numbered(1, 9, { positionOpenDate: '2021-02-02' }),
      ...numbered(101, 4000, { positionOpenDate: '2021-02-03' }),
      ...numbered(10_001, 4000, { positionOpenDate: '2022-07-07' }),
      ...numbered(20_001, 4000, { positionOpenDate: '2023-11-14' }),
      ...numbered(30_001, 9, { positionOpenDate: '2023-11-15' }),
    ];
    const data = await search({ opened_from: '2021-02-03', opened_to: '2023-11-14' });
    expect(countsOf(data)).toEqual([
      ['2021-02-03', '2021-12-31', 4000],
      ['2022-01-01', '2022-12-31', 4000],
      ['2023-01-01', '2023-11-14', 4000],
    ]);
    expect(newPages()).toHaveLength(3);
  });

  it.each<[string, string, string, number]>([
    ['one calendar year', '2025-02-02', '2025-11-30', 1],
    ['12 calendar years', '2014-12-31', '2025-12-31', 12],
    ['13 calendar years', '2013-12-31', '2025-12-31', 1],
  ])('takes a request for each count over %s', async (_, from, to, requests) => {
    fill({ 2025: 10_001 });
    const data = await search({ opened_from: from, opened_to: to });
    expect(data).toMatchObject({ status: 'too_broad', totalCount: 10_001 });
    expect(data.window_counts).toHaveLength(requests);
    expect(data.window_counts?.at(0)).toMatchObject({ opened_from: from });
    expect(data.window_counts?.at(-1)).toMatchObject({ opened_to: to, announcements: 10_001 });
    expect(newPages()).toHaveLength(requests);
  });

  it('is read whole at 10,000, over several years or one, and no more than counted at 10,001', async () => {
    const over = { opened_from: '2024-01-01', opened_to: '2025-12-31' };
    fill({ 2024: 4000, 2025: 6000 });
    const most = await search(over);
    expect(most.status).toBe('complete');
    expect(most).not.toHaveProperty('window_counts');
    // The counts were its first requests, and the date parts of both years followed.
    expect(newPages().slice(0, 2)).toEqual([
      'all 2024-01-01..2024-03-31 #1',
      'all 2024-01-01..2024-12-31 #1',
    ]);

    vi.setSystemTime(Date.now() + 24 * HOUR);
    fill({ 2024: 4000, 2025: 6001 });
    newPages();
    expect(await search(over)).toMatchObject({ status: 'too_broad', totalCount: 10_001 });
    expect(newPages()).toHaveLength(2);
  });

  it('has the whole summary and every page when it is small, also over New Year', async () => {
    archive.records = [
      ...numbered(1, 1, { positionOpenDate: '2024-12-30' }),
      ...numbered(2, 2, { ...TIDES, positionOpenDate: '2024-12-31' }),
      ...numbered(4, 1, { hiringAgencyCode: 'QXTB', positionOpenDate: '2025-01-01' }),
      ...numbered(5, 1, { positionOpenDate: '2025-01-02' }),
    ];
    const input = { opened_from: '2024-12-31', opened_to: '2025-01-01', limit: 2 };

    const first = await search(input);

    expect(first).toMatchObject({
      status: 'complete',
      totalCount: 3,
      announcements_read: 3,
      by_year: [
        { year: 2024, partial: true, announcements: 2 },
        { year: 2025, partial: true, announcements: 1 },
      ],
      agencies: [
        { code: 'QX', announcements: 2 },
        { code: 'QXTB', announcements: 1 },
      ],
      series: [{ code: '1360', announcements: 2 }],
      announcements: [{ control_number: '4' }, { control_number: '3' }],
    });
    expect(first).not.toHaveProperty('notice');
    const second = await search({ ...input, cursor: first.next_cursor });
    expect(second.announcements).toMatchObject([{ control_number: '2' }]);
    expect(newPages()).toEqual(['all 2024-12-31..2024-12-31 #1', 'all 2025-01-01..2025-01-01 #1']);
  });

  it('that finds nothing says so', async () => {
    const data = await search({ opened_from: '2025-03-01', opened_to: '2025-03-02' });
    expect(data).toMatchObject({ status: 'complete', totalCount: 0, announcements: [] });
  });

  it('applies its other filters to what it can read', async () => {
    archive.records = [
      ...numbered(1, 2, { positionOpenDate: '2025-03-04', positionTitle: 'Moon Clerk' }),
      ...numbered(3, 3, { positionOpenDate: '2025-03-04' }),
    ];
    const day = { opened_from: '2025-03-04', opened_to: '2025-03-04' };
    expect(await search({ ...day, keywords: 'moon' })).toMatchObject({
      status: 'complete',
      announcements_read: 5,
      totalCount: 2,
      applied: { ...day, keywords: 'moon' },
    });
  });

  describe('that runs out of time', () => {
    /** Which pages were asked for. One that takes over 35 seconds is given up on and asked for again. */
    const yearsAskedFor = () => [...new Set(newPages())];
    const slowly = (...years: string[]) => {
      archive.latency = ({ query }) =>
        years.some((year) => query.StartPositionOpenDate?.startsWith(year))
          ? 60 * SECOND
          : 20 * SECOND;
    };

    it('says how many years it has, and asks only for the others when it is repeated', async () => {
      manyEachYear();
      slowly('2024', '2026');

      const error = await failed({});

      expect(error).toMatchObject({
        code: JsonRpcErrorCode.Timeout,
        message: 'USAJOBS did not send all of these counts in time: 2 of 4 years are in.',
        data: {
          reason: 'history_incomplete',
          retryable: true,
          years_counted: 2,
          years_total: 4,
          recovery: { hint: recoveryOf('history_incomplete') },
        },
      });
      expect(yearsAskedFor()).toEqual(YEARS);

      // One more each time, and the years from before still count.
      slowly('2026');
      expect(await failed({})).toMatchObject({ data: { years_counted: 3, years_total: 4 } });
      expect(yearsAskedFor()).toEqual([YEARS[1], YEARS[3]]);

      slowly();
      expect((await search({})).totalCount).toBe(22_000);
      expect(yearsAskedFor()).toEqual([YEARS[3]]);
    });

    it('needs only the years it lacks half an hour later as well', async () => {
      manyEachYear();
      slowly('2024');
      await failed({});
      newPages();
      slowly();
      vi.setSystemTime(Date.now() + 30 * 60 * SECOND);

      expect((await search({})).totalCount).toBe(22_000);

      expect(newPages()).toEqual([YEARS[1]]);
    });

    it('is an ordinary failure when no year came', async () => {
      archive.instead = () => silence;
      expect(await failed({})).toMatchObject({
        message: 'USAJOBS sent nothing in the time this call has.',
        data: { reason: 'upstream_unavailable', retryable: true },
      });
    });

    it('while it reads what it counted says how many pages it has', async () => {
      fill({ 2024: 4000, 2025: 6000 });
      archive.latency = ({ page }) => (page === 1 ? 10 : 60) * SECOND;
      expect(await failed({ opened_from: '2024-01-01', opened_to: '2025-12-31' })).toMatchObject({
        message: expect.stringMatching(
          /^USAJOBS did not send all of these announcements in time: /,
        ),
        data: { reason: 'history_incomplete', pages_read: expect.any(Number) },
      });
    });
  });

  it('fails when a year can not be read, and keeps the others for the next call', async () => {
    manyEachYear();
    archive.instead = ({ query }) =>
      query.StartPositionOpenDate === '2025-01-01' ? text('No', { status: 500 }) : undefined;
    expect(await failed({})).toMatchObject({
      data: { reason: 'upstream_unavailable', status: 500, retryable: true },
    });
    archive.instead = () => undefined;
    newPages();
    expect((await search({})).totalCount).toBe(22_000);
    expect(newPages()).toEqual([YEARS[2]]);
  });

  it('sends nothing when it is repeated within the hour, whatever filters it has', async () => {
    manyEachYear();
    const first = await search({});
    newPages();
    vi.setSystemTime(Date.now() + HOUR - SECOND);
    expect(await search({ keywords: 'moon' })).toMatchObject({
      window_counts: first.window_counts,
      retrieved_at: first.retrieved_at,
    });
    expect(newPages()).toEqual([]);

    // Then only the year that is not over, until the next day.
    vi.setSystemTime(Date.now() + HOUR);
    await search({});
    expect(newPages()).toEqual([YEARS[3]]);
  });

  it('has the time of its oldest count', async () => {
    manyEachYear();
    const first = await search({ opened_from: '2024-01-01', opened_to: '2025-12-31' });
    expect(first.status).toBe('too_broad');
    newPages();
    await advance(600 * SECOND);

    const second = await search({ opened_from: '2024-01-01' });

    expect(newPages()).toEqual([YEARS[3]]);
    expect(second.retrieved_at).toBe(first.retrieved_at);
  });

  it('counts at most four years at a time', async () => {
    archive.thin = true;
    archive.records = numbered(1, 10_001, { positionOpenDate: '2020-06-01' });
    let most = 0;
    archive.latency = () => {
      most = Math.max(most, archive.inFlight.length);
      return 10 * SECOND;
    };
    const data = await search({ opened_from: '2017-01-01' });
    expect(data.window_counts).toHaveLength(10);
    expect(most).toBe(4);
    expect(Date.now()).toBeLessThan(NOON + 40 * SECOND);
  });

  it('shares the years it has in common with another call, which goes on when it is cancelled', async () => {
    manyEachYear();
    archive.latency = () => 10 * SECOND;
    const owner = new AbortController();
    const early = track(
      runToolContract(
        searchHistoryTool,
        { opened_from: '2024-01-01', opened_to: '2025-12-31' },
        { context: { signal: owner.signal } },
      ),
    );
    await advance(3 * SECOND);
    const late = search({ opened_from: '2025-01-01', opened_to: '2026-12-22' });
    await advance(3 * SECOND);
    // It waits for the year that the other call is reading.
    expect(newPages()).toEqual([YEARS[1], YEARS[2], YEARS[3]]);

    owner.abort(new Error('Changed my mind'));
    const data = await settle(late);

    if (data.status === 'rejected') throw data.reason;
    expect(countsOf(data.value)).toEqual([
      ['2025-01-01', '2025-12-31', 6000],
      ['2026-01-01', '2026-12-22', 7000],
    ]);
    // Only what the cancelled call was reading for both of them is asked for again.
    expect(newPages()).toEqual([YEARS[2]]);
    expect(early.result?.status).toBe('fulfilled');
  });
});

describe('a read that is cut short', () => {
  /** Two pages in each of the four parts. */
  const eightPages = () => {
    archive.thin = true;
    archive.records = ['2023-06-01', '2024-06-01', '2025-06-01', '2026-06-01'].flatMap(
      (day, part) => numbered(1 + part * 1000, 1000, opened(day)),
    );
  };

  it('says how far it got, and goes on from there when it is repeated', async () => {
    eightPages();
    await loadCodeLists();
    archive.latency = () => 20 * SECOND;

    const error = await failed({ series: ['1360'] });

    expect(error).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      message: 'USAJOBS did not send all of these announcements in time: 5 of 9 pages are in.',
      data: {
        reason: 'history_incomplete',
        retryable: true,
        pages_read: 5,
        pages_total: 9,
        recovery: { hint: recoveryOf('history_incomplete') },
      },
    });
    const seconds = PARTS.map((part) => `${part} #2`);
    expect(newPages()).toEqual(
      [`${WHOLE} #1`, ...PARTS.map((part) => `${part} #1`), ...seconds].sort(),
    );

    const data = await search({ series: ['1360'] });
    // Only the pages that had not come.
    expect(newPages()).toEqual(seconds);
    // The first and last row of each page, which is all this archive sends.
    expect(data).toMatchObject({ status: 'complete', announcements_read: 16 });
    expect(data.by_year?.map(({ announcements }) => announcements)).toEqual([4, 4, 4, 4]);
  });

  it('leaves out how many pages there are until every scope has one', async () => {
    archive.records = numbered(1, 1, inSeries('1360', '0610'));
    archive.latency = ({ query }) => (query.PositionSeries === '0303' ? 60 * SECOND : 1);

    const { data, message } = await failed({ series: ['1360', '0610', '0303'] });

    expect(message).toBe(
      'USAJOBS did not send all of these announcements in time: 2 pages are in.',
    );
    expect(data).toMatchObject({ reason: 'history_incomplete', pages_read: 2 });
    expect(data).not.toHaveProperty('pages_total');
  });

  it('is an ordinary failure when nothing came, even if there are pages from before', async () => {
    const nothing = {
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: 'USAJOBS sent nothing in the time this call has.',
      data: {
        reason: 'upstream_unavailable',
        retryable: true,
        recovery: { hint: recoveryOf('upstream_unavailable') },
      },
    };
    archive.instead = () => silence;
    expect(await failed({ series: ['1360'] })).toMatchObject(nothing);

    archive.instead = () => undefined;
    eightPages();
    archive.latency = () => 20 * SECOND;
    expect(await failed({ series: ['1360'] })).toMatchObject({
      data: { reason: 'history_incomplete' },
    });
    archive.instead = () => silence;
    expect(await failed({ series: ['1360'] })).toMatchObject(nothing);

    archive.instead = () => undefined;
    newPages();
    expect(await search({ series: ['1360'] })).toMatchObject({ announcements_read: 16 });
    expect(newPages()).toEqual(PARTS.map((part) => `${part} #2`));
  });

  it('by a failure keeps its pages too', async () => {
    eightPages();
    const broken = `${PARTS[0]} #2`;
    archive.instead = (request) =>
      pageName(request) === broken ? text('No', { status: 500 }) : undefined;

    const { data, message } = await failed({ series: ['1360'] });

    expect(message).toBe('USAJOBS answered with HTTP 500 (failed after 3 attempts).');
    expect(data).toMatchObject({
      reason: 'upstream_unavailable',
      status: 500,
      retryable: true,
      recovery: { hint: recoveryOf('upstream_unavailable') },
    });
    archive.instead = () => undefined;
    newPages();
    expect(await search({ series: ['1360'] })).toMatchObject({ announcements_read: 16 });
    expect(newPages()).toEqual([broken]);
  });
});

describe('code lists', () => {
  it.each<[string, string, Input]>([
    ['agencies', 'agencysubelements', { agencies: ['BIT'] }],
    ['series', 'occupationalseries', { series: ['1360'] }],
    ['pay plans', 'payplans', { series: ['1360'], grade_min: 'WG-10' }],
  ])('end a call that needs the %s to begin when they never come', async (list, path, input) => {
    codeLists.instead = (name) => (name === path ? silence : undefined);
    expect(await failed(input)).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: `USAJOBS did not send its list of ${list} in time.`,
      data: {
        reason: 'upstream_unavailable',
        recovery: { hint: recoveryOf('upstream_unavailable') },
      },
    });
    expect(archive.requests).toEqual([]);
  });

  it('are waited for, since the counts show names', async () => {
    archive.records = numbered(1, 1, { ...TIDES, hiringAgencyCode: 'QXTB' });
    // The call needs only the agencies to begin.
    codeLists.latency = 4 * SECOND;

    const { agencies, announcements, series } = await search({ agencies: ['BIT'] });

    expect(agencies).toMatchObject([{ name: 'Bureau of Imaginary Tides' }]);
    expect(series).toMatchObject([{ name: 'Oceanography' }]);
    expect(announcements).toMatchObject([{ series: [{ code: '1360', name: 'Oceanography' }] }]);
  });

  describe('that are late', () => {
    const missing =
      'keywords were compared with titles and organizations only: USAJOBS did not send its series names and agency acronyms in time, so matches on those are missing. Repeat the search to include them, or pass series in place of keywords.';
    // Needs the series to begin, which come after 12 seconds. The agencies, whose acronyms
    // keywords match, are asked for then and come after 24.
    const input: Input = { series: ['1360'], keywords: 'bit' };
    beforeEach(() => {
      codeLists.latency = 12 * SECOND;
      archive.records = [
        ...numbered(1, 1, { ...TIDES, positionTitle: 'Bit Counter' }),
        ...numbered(2, 1, { ...TIDES, hiringAgencyCode: 'QXTB' }),
      ];
    });

    it('are given up on after ten seconds, and there for the next call', async () => {
      const early = await search(input);
      expect(Date.now()).toBe(NOON + 22 * SECOND);
      expect(early).toMatchObject({ totalCount: 1, notice: missing });

      await advance(2 * SECOND);
      const later = await search(input);
      expect(later.totalCount).toBe(2);
      expect(later).not.toHaveProperty('notice');
    });

    it('are not said to be missing if they came while the announcements were read', async () => {
      archive.latency = () => 20 * SECOND;
      const data = await search(input);
      expect(data.totalCount).toBe(2);
      expect(data).not.toHaveProperty('notice');
    });

    it('are not mentioned to a call without keywords, whose counts go without', async () => {
      const data = await search({ series: ['1360'] });
      expect(data).not.toHaveProperty('notice');
      expect(data.agencies).toEqual([
        { code: 'QX', name: 'Department of Invented Affairs', announcements: 1, canceled: 0 },
        { code: 'QXTB', announcements: 1, canceled: 0 },
      ]);
    });
  });
});

describe('a caller that cancels', () => {
  /** Cancels a call after `ms`, and gives the error it ends with. */
  async function cancelledAfter(ms: number, input: Input) {
    const owner = new AbortController();
    const running = track(
      runToolContract(searchHistoryTool, input, { context: { signal: owner.signal } }),
    );
    await advance(ms);
    expect(running.result).toBeUndefined();
    owner.abort(new Error('Changed my mind'));
    await advance(1);
    if (running.result?.status !== 'fulfilled') throw new Error('Still running');
    return errorIn(running.result.value);
  }
  const cancelled = { code: JsonRpcErrorCode.RequestCancelled };

  it('while it waits for a code list is told that it did', async () => {
    codeLists.latency = 8 * SECOND;
    expect(await cancelledAfter(3 * SECOND, { series: ['1360'] })).toMatchObject({
      ...cancelled,
      message: expect.stringContaining('Changed my mind'),
    });
    expect(archive.requests).toEqual([]);
  });

  it('while it waits for names is told that it did', async () => {
    codeLists.instead = (list) => (list === 'agencysubelements' ? silence : undefined);
    expect(await cancelledAfter(3 * SECOND, { series: ['1360'] })).toMatchObject(cancelled);
    // The announcements were in by then.
    expect(archive.cancelled).toEqual([]);
    expect(archive.inFlight).toEqual([]);
  });

  it('while its scope is read stops that, and leaves what came for the next call', async () => {
    archive.records = numbered(1, 501, TIDES);
    await loadCodeLists();
    archive.latency = () => 5 * SECOND;
    expect(await cancelledAfter(7 * SECOND, { series: ['1360'] })).toMatchObject(cancelled);
    expect(archive.cancelled.map(pageName)).toEqual([`${WHOLE} #2`]);
    newPages();
    expect(await search({ series: ['1360'] })).toMatchObject({ announcements_read: 501 });
    expect(newPages()).toEqual([`${WHOLE} #2`]);
  });

  it('while it is counted by year does not get the total instead', async () => {
    archive.thin = true;
    archive.records = numbered(1, 10_001, opened('2025-02-02'));
    await loadCodeLists();
    archive.latency = () => 5 * SECOND;
    expect(await cancelledAfter(7 * SECOND, { series: ['1360'] })).toMatchObject(cancelled);
    expect(archive.cancelled).toHaveLength(4);
  });
});

describe('the time', () => {
  const yearsOf = ({ by_year = [] }: Data) =>
    by_year.map(({ partial, year }) => (partial ? `${year} in part` : `${year}`));
  const year: Input = { series: ['1360'], opened_from: '2026-01-01', opened_to: '2026-12-31' };

  it('of a result is when its oldest page was asked for, also when it is given again', async () => {
    archive.records = numbered(1, 501, TIDES);
    await loadCodeLists();
    archive.latency = () => 5 * SECOND;
    vi.setSystemTime(Date.parse('2026-12-22T18:30:00Z'));
    const first = await search({ series: ['1360'], limit: 1 });
    expect(first.retrieved_at).toBe('2026-12-22T18:30:00.000Z');

    await advance(60 * SECOND);
    const second = await search({ series: ['1360'], limit: 1, cursor: first.next_cursor });
    expect(second.retrieved_at).toBe('2026-12-22T18:30:00.000Z');
  });

  it('of counts by year is when those were asked for', async () => {
    archive.thin = true;
    archive.records = numbered(1, 10_001, opened('2025-02-02'));
    await loadCodeLists();
    archive.latency = () => 5 * SECOND;
    vi.setSystemTime(Date.parse('2026-12-22T18:30:00Z'));
    const { retrieved_at } = await search({ series: ['1360'] });
    // Once the total was in, and before the first of them came.
    expect(retrieved_at >= '2026-12-22T18:30:05.000Z').toBe(true);
    expect(retrieved_at < '2026-12-22T18:30:10.000Z').toBe(true);
  });

  it('decides whether a year was over, by the clock in Washington when it was read', async () => {
    await loadCodeLists();
    vi.setSystemTime(Date.parse('2027-01-01T04:59:00Z'));
    expect(yearsOf(await search(year))).toEqual(['2026 in part']);
    // Two minutes later it is over, but this is what was read before.
    vi.setSystemTime(Date.parse('2027-01-01T05:01:00Z'));
    expect(yearsOf(await search(year))).toEqual(['2026 in part']);
    expect(archive.requests).toHaveLength(1);

    vi.setSystemTime(Date.parse('2027-01-01T05:59:30Z'));
    expect(yearsOf(await search(year))).toEqual(['2026']);
    expect(archive.requests).toHaveLength(2);
  });

  it('that counts is when the reading began', async () => {
    await loadCodeLists();
    vi.setSystemTime(Date.parse('2027-01-01T04:59:50Z'));
    archive.latency = () => 20 * SECOND;
    expect(yearsOf(await search(year))).toEqual(['2026 in part']);
  });

  it('moves the default window at midnight in Washington, and to another first year', async () => {
    const datesAt = async (time: string) => {
      vi.setSystemTime(Date.parse(time));
      const data = await search({ series: ['1360'] });
      return [data.applied.opened_from, data.applied.opened_to, ...yearsOf(data)];
    };
    expect(await datesAt('2027-01-01T04:59:58Z')).toEqual([
      '2023-01-01',
      '2026-12-31',
      '2023',
      '2024',
      '2025',
      '2026 in part',
    ]);
    expect(await datesAt('2027-01-01T05:00:00Z')).toEqual([
      '2024-01-01',
      '2027-01-01',
      '2024',
      '2025',
      '2026',
      '2027 in part',
    ]);
  });
});
