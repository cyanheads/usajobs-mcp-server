/**
 * @fileoverview Tests for one search over past announcements in memory: pages and what only the
 * first of them carries, what the filters couldn't judge, and what a result says about itself.
 * @module tests/services/history/search-history.test
 */

import { describe, expect, it } from 'vitest';
import type { FilterQuery } from '@/services/announcements/filters.js';
import { explainCoverage, explainTooBroad } from '@/services/history/history-notices.js';
import { type HistorySearch, searchHistory } from '@/services/history/search-history.js';
import type { ScopePair } from '@/services/windows/scope-pairs.js';
import { lettered, location, NAMES } from '../../helpers/announcements.js';
import type { AnnouncementRecord } from '../../helpers/usajobs-records.js';

type Records = Readonly<Record<string, Partial<AnnouncementRecord>>>;

/** Searches lettered records, read at noon on 2026-12-22. `page` spells the rows, in order. */
function search(
  records: Records,
  query: FilterQuery = {},
  { skipped = 0, ...options }: Partial<HistorySearch> & { skipped?: number } = {},
) {
  const { rows, spell } = lettered(records);
  const result = searchHistory({
    dates: { openedFrom: '2023-01-01', openedTo: '2026-12-22' },
    limit: 100,
    names: NAMES,
    query,
    read: { state: 'complete', readAt: Date.parse('2026-12-22T17:00:00Z'), rows, skipped },
    ...options,
  });
  return { ...result, page: spell(result.rows), found: spell(result.matches) };
}

const oregon = { positionlocations: [location('Astoria', 'Oregon')] };
const georgia = { positionlocations: [location('Savannah', 'Georgia')] };
const gs = (grade: string) => ({ payScale: 'GS', minimumGrade: grade, maximumGrade: grade });

describe('a page', () => {
  const records: Records = {
    a: { positionOpenDate: '2024-05-01', usajobsControlNumber: 99 },
    b: { positionOpenDate: '2025-05-01', usajobsControlNumber: 1 },
    c: { positionOpenDate: '2024-05-01', usajobsControlNumber: 1000 },
    d: { positionOpenDate: '2024-05-01', usajobsControlNumber: 998 },
    e: { positionOpenDate: '2023-05-01', usajobsControlNumber: 5000 },
  };

  it('starts with the latest to open, and the highest number among those of one day', () => {
    expect(search(records).page).toBe('bcdae');
  });

  it('ends where its limit says, and names the row to go on from', () => {
    const first = search(records, {}, { limit: 2 });
    expect(first.page).toBe('bc');
    expect(first.next).toEqual({ k: '2024-05-01', c: '1000' });

    const second = search(records, {}, { limit: 2, after: first.next });
    expect(second.page).toBe('da');
    const third = search(records, {}, { limit: 2, after: second.next });
    expect(third.page).toBe('e');
    expect(third.next).toBeUndefined();
  });

  it('has the counts only when it is the first, and those are of every match', () => {
    const first = search(records, {}, { limit: 1 });
    expect(first.counts).toMatchObject({
      announcements_read: 5,
      by_year: [
        { year: 2023, announcements: 1 },
        { year: 2024, announcements: 3 },
        { year: 2025, announcements: 1 },
        { year: 2026, announcements: 0 },
      ],
      agencies: [{ code: 'QX', announcements: 5 }],
    });
    const second = search(records, {}, { limit: 1, after: first.next, skipped: 2 });
    expect(second.counts).toBeUndefined();
    expect(second.notices).toEqual([]);
    expect(second.matches).toHaveLength(5);
  });

  it('past the last match is empty and says so', () => {
    const last = { k: '2023-05-01', c: '5000' };
    expect(search(records, {}, { after: last })).toMatchObject({
      page: '',
      notices: ['This cursor is past the last match.'],
    });
  });

  it('counts the matches, and says how many were read for them', () => {
    const { counts, found } = search(
      { a: oregon, b: georgia, c: oregon },
      { states: ['Oregon'] },
      { limit: 1 },
    );
    expect(found).toBe('ac');
    expect(counts).toMatchObject({
      announcements_read: 3,
      agencies: [{ code: 'QX', announcements: 2 }],
    });
  });

  it('tells which locations were asked for', () => {
    const { isWantedPlace } = search({ a: oregon }, { states: ['Oregon'] });
    expect(isWantedPlace?.({ city: 'Bend', state: 'Oregon', country: 'United States' })).toBe(true);
    expect(isWantedPlace?.({ city: 'Bend', state: 'Texas', country: 'United States' })).toBe(false);
    // Nothing says that it is not in Oregon, or that it is.
    expect(isWantedPlace?.({ city: 'Negotiable', country: 'United States' })).toBe(false);
    expect(search({ a: oregon })).not.toHaveProperty('isWantedPlace');
  });
});

describe('what could not be compared', () => {
  const nowhere = { positionlocations: [location('Location Negotiable', null)] };
  const query = { states: ['Oregon'], grade_min: '12' };

  it('is counted by what is missing, unless another filter rules it out', () => {
    const { counts, found } = search(
      {
        a: { ...oregon, ...gs('12') },
        b: { ...nowhere, ...gs('12') },
        c: { ...oregon, payScale: 'WG', minimumGrade: '12', maximumGrade: '12' },
        d: { ...nowhere, payScale: 'GS' },
        e: { ...nowhere, ...gs('11') },
        f: { ...georgia, payScale: 'WG' },
        g: gs('12'),
      },
      query,
    );
    expect(found).toBe('a');
    expect(counts?.could_not_compare).toEqual({ location: 3, grade: 2 });
  });

  it('is left out when there is none, alone or both', () => {
    expect(search({ a: { ...oregon, ...gs('12') } }, query).counts).not.toHaveProperty(
      'could_not_compare',
    );
    expect(
      search({ a: { ...nowhere, ...gs('12') } }, query).counts?.could_not_compare,
    ).toStrictEqual({ location: 1 });
    expect(search({ a: { ...oregon, payScale: 'WG' } }, query).counts?.could_not_compare).toEqual({
      grade: 1,
    });
  });
});

describe('the notices', () => {
  it('are none when there is nothing to say', () => {
    expect(search({ a: {} }).notices).toEqual([]);
  });

  it('say that the scope is empty', () => {
    const nothing =
      'No announcements opened in this window for that scope. Set an earlier opened_from, or, if the call has both series and agencies, drop one of them.';
    expect(search({}).notices).toEqual([nothing]);
    // No filter is to blame for that.
    expect(search({}, { keywords: 'moon' }).notices).toEqual([nothing]);
  });

  it.each<[string, Records, FilterQuery, string[]]>([
    [
      'the only filter',
      { a: {} },
      { keywords: 'moon' },
      ['1 announcement was read and none passed the filters.', 'Without keywords, 1 matches.'],
    ],
    [
      'one filter of two',
      { a: georgia, b: { ...georgia, positionTitle: 'Moon Clerk' } },
      { keywords: 'tide', states: ['Oregon'] },
      ['2 announcements were read and none passed the filters.', 'Without states, 1 matches.'],
    ],
    [
      'each of two alone',
      { a: georgia, b: { ...georgia }, c: { ...oregon, positionTitle: 'Moon Clerk' } },
      { keywords: 'tide', states: ['Oregon'] },
      [
        '3 announcements were read and none passed the filters.',
        'Without states, 2 match; without keywords, 1.',
      ],
    ],
    [
      'two only together',
      { a: { ...georgia, positionTitle: 'Moon Clerk' } },
      { keywords: 'tide', states: ['Oregon'] },
      [
        '1 announcement was read and none passed the filters.',
        'No single filter is the cause; drop two or more.',
      ],
    ],
    [
      'a filter that could not judge',
      { a: { payScale: 'WG' } },
      { grade_min: '12' },
      [
        '1 announcement was read and none passed the filters.',
        'Without grade_min, 1 matches.',
        'Grades were compared as GS, which left out 1 announcement in another pay plan: WG 1. Pass pay_plan to compare theirs.',
      ],
    ],
  ])('blame %s', (_, records, query, notices) => {
    expect(search(records, query).notices).toEqual(notices);
  });

  it('count thousands in groups of three', () => {
    const many = Object.fromEntries(Array.from({ length: 1200 }, (_, index) => [`n${index}`, {}]));
    expect(search(many, { keywords: 'moon' }).notices[0]).toBe(
      '1,200 announcements were read and none passed the filters.',
    );
  });

  it.each([
    [1, '1 record could not be read and is missing from every count here.'],
    [2, '2 records could not be read and are missing from every count here.'],
  ])('say that %i could not be read, beside anything else', (skipped, notice) => {
    expect(search({ a: {} }, {}, { skipped }).notices).toEqual([notice]);
    expect(search({ a: {} }, { keywords: 'moon' }, { skipped }).notices).toHaveLength(3);
  });

  it('warn of years that are not covered', () => {
    const from = (openedFrom: string) => explainCoverage({ openedFrom, openedTo: '2026-12-22' });
    expect(from('2016-12-31')).toEqual([
      'Announcements before 2017 are stray records; counts are reliable from 2017 on.',
    ]);
    expect(from('2017-01-01')).toEqual([]);
  });

  it('explain a scope that is too large', () => {
    const advice =
      'and one search reads at most 10,000. window_counts has the exact counts. Narrow it with';
    const rest = "the other filters don't reduce what has to be read.";
    expect(explainTooBroad(10_001, [{ departmentCode: 'QX' }])).toBe(
      `This scope holds 10,001 announcements ${advice} a series, a four-character agency code, or a shorter window; ${rest}`,
    );
    const pairs = ['0303', '0610', '1360'].map((series) => ({ series }));
    expect(explainTooBroad(12_345, pairs)).toBe(
      `These 3 combinations hold 12,345 announcements between them (one in two of them counts twice) ${advice} a four-character agency code or a shorter window; ${rest}`,
    );
  });

  it.each<[ScopePair[], string]>([
    [[{ agencyCode: 'QXTB' }], 'a series or a shorter window'],
    [[{ agencyCode: 'QXTB', series: '1360' }], 'a shorter window'],
    [
      [{ departmentCode: 'QX', series: '1360' }],
      'a four-character agency code or a shorter window',
    ],
    // The department is the one that a code of four characters would narrow.
    [
      [{ agencyCode: 'ZPIG' }, { departmentCode: 'QX' }],
      'a series, a four-character agency code, or a shorter window',
    ],
  ])('advise only what the scope does not have: %o', (pairs, advice) => {
    expect(explainTooBroad(10_001, pairs)).toContain(`Narrow it with ${advice}; `);
  });

  it('names the five largest pay plans that a grade left out, and how many more there are', () => {
    const inPlans = (...plans: string[]) =>
      Object.fromEntries(plans.map((payScale, index) => [`n${index}`, { ...gs('13'), payScale }]));
    const noticeOf = (...plans: string[]) =>
      search(inPlans('GS', ...plans), { grade_min: '13' }).notices.join(' ');
    const five = ['WG', 'WG', 'AD', 'AD', 'ES', 'NH', 'SK'];

    expect(noticeOf(...five)).toContain(
      '7 announcements in other pay plans: AD 2, WG 2, ES 1, NH 1, SK 1. Pass',
    );
    expect(noticeOf(...five, 'ZZ')).toContain('SK 1, and 1 more plan. Pass');
    expect(noticeOf(...five, 'ZA', 'ZZ')).toContain('SK 1, and 2 more plans. Pass');
    expect(noticeOf()).toBe('');
  });

  it('counts a grade that is missing under none of the other pay plans', () => {
    const { counts, notices } = search(
      { a: { ...gs('13'), payScale: 'SK' }, b: { payScale: 'GS' }, c: {} },
      { grade_min: '13' },
    );
    expect(counts?.could_not_compare).toEqual({ grade: 3 });
    expect(notices.at(-1)).toContain('left out 1 announcement in another pay plan: SK 1.');
  });
});
