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
import { gs, inSeries, lettered, location, NAMES } from '../../helpers/announcements.js';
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
    pairs: [{ series: '1360' }],
    query,
    read: { state: 'complete', readAt: Date.parse('2026-12-22T17:00:00Z'), rows, skipped },
    ...options,
  });
  return { ...result, page: spell(result.rows), found: spell(result.matches) };
}

const oregon = { positionlocations: [location('Astoria', 'Oregon')] };
const georgia = { positionlocations: [location('Savannah', 'Georgia')] };

describe('keyword hints on the first history page', () => {
  const jobs = {
    a: { ...inSeries('0610'), positionTitle: 'Health Care Nurse' },
    b: { ...inSeries('0610'), positionTitle: 'Healthcare Nurse' },
  };
  it('only suggests series inside an agency or department read without a series', () => {
    const query = { keywords: 'healthcare AND 0610' };
    const pairs = [{ departmentCode: 'QX' }];
    expect(search(jobs, query, { pairs }).notices).toContain(
      'With "0610" as series instead, 2 match.',
    );
    for (const options of [
      { pairs: [] },
      { pairs, series: ['0600'] },
      { pairs: [{ agencyCode: 'QXTB', series: '0610' }] },
    ]) {
      expect(search(jobs, query, options).notices.join(' ')).not.toContain('as series');
    }
  });
  it('keeps a quoted minus phrase required without suggesting an openings-only filter', () => {
    const query = { keywords: 'nurse AND −“health care”' };
    const first = search(jobs, query, { limit: 1 });
    expect(first.found).toBe('ab');
    expect(first.page).toBe('b');
    expect(first.notices.join(' ')).toContain('"health care" was required');
    expect(search(jobs, query, { after: first.next }).notices).toEqual([]);
    expect(search(jobs, { keywords: 'nurse OR doctor' }).notices.join(' ')).toContain(
      'separate searches',
    );
  });
});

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

  it.each<[string, ScopePair[], string]>([
    // There is hardly anything from before 2017, so an earlier window is no help.
    ['2017-01-01', [{ series: '1360' }], 'No announcements opened in this window for that scope.'],
    [
      '2017-01-01',
      [{ agencyCode: 'QXTB', series: '1360' }],
      'No announcements opened in this window for that scope. Drop series or agencies to cover more.',
    ],
    [
      '2017-01-02',
      [{ departmentCode: 'QX' }],
      'No announcements opened in this window for that scope. Set an earlier opened_from, or, if the call has both series and agencies, drop one of them.',
    ],
    ['2016-05-05', [], 'No announcements opened in this window.'],
    ['2027-02-02', [], 'No announcements opened in this window. Set an earlier opened_from.'],
  ])('advise what can help an empty window from %s with the scope %o', (from, pairs, notice) => {
    const dates = { openedFrom: from, openedTo: '2027-12-31' };
    expect(search({}, {}, { dates, pairs }).notices).toEqual([notice]);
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

  it('say which keyword leaves nothing, or name those that no announcement has', () => {
    const records = { a: { positionTitle: 'Tide Clerk' }, b: { positionTitle: 'Moon Clerk' } };
    const advice = (keywords: string) => search(records, { keywords }).notices.slice(1);

    expect(advice('tide controllers')).toEqual(['Without "controllers", 1 matches.']);
    // Each is in one, but none has both.
    expect(advice('tide moon')).toEqual(['Without "tide", 1 matches; without "moon", 1.']);
    expect(advice('clerk zebra moth')).toEqual([
      'No single filter or keyword is the cause; drop two or more.',
      'Of the keywords, "clerk" alone matches 2.',
      'No announcement here has the keywords "zebra" or "moth".',
    ]);
    expect(advice('zebra controllers')).toEqual([
      'Without keywords, 2 match.',
      'No announcement here has the keywords "zebra" or "controllers".',
    ]);
  });

  it('say what a place among the keywords finds as a filter', () => {
    const clerk = { positionTitle: 'Clerk' };
    const records = { a: { ...clerk, ...oregon }, b: { ...clerk, ...oregon }, c: clerk };
    const query = { keywords: 'clerk oregon' };
    const instead = 'With "oregon" as states instead,';
    expect(search(records, query).notices.slice(1)).toEqual([
      'Without "oregon", 3 match.',
      `${instead} 2 match.`,
    ]);

    // One office has the place in its name, so the search ends with that alone.
    const office = { ...clerk, hiringSubelementName: 'Oregon Office' };
    const short = { ...records, d: office, e: { ...office, ...oregon } };
    const first = search(short, query, { limit: 1 });
    expect(first).toMatchObject({ found: 'de', notices: [`${instead} 3 match.`] });
    expect(search(short, query, { limit: 1, after: first.next }).notices).toEqual([]);
    expect(search(short, { keywords: 'clerk' }).notices).toEqual([]);
  });

  it('count a place only among the series asked for, when their agencies were read whole', () => {
    const tides = { ...inSeries('1360'), positionTitle: 'Clerk' };
    const records = {
      a: { ...tides, ...oregon },
      b: tides,
      c: { ...inSeries('0303'), ...oregon, positionTitle: 'Clerk' },
    };
    const group = { pairs: [{ agencyCode: 'QXTB' }], series: ['1300'] };
    expect(search(records, { keywords: 'clerk oregon' }, group).notices).toEqual([
      '2 announcements were read and none passed the filters.',
      'Without "oregon", 2 match.',
      'With "oregon" as states instead, 1 matches.',
    ]);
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

  describe('for a group of series, whose agencies were read whole', () => {
    const group = { pairs: [{ agencyCode: 'QXTB' }], series: ['1300'] };
    const tides = inSeries('1360');
    const clerks = inSeries('0303');
    const since = (openedFrom: string) => ({
      ...group,
      dates: { openedFrom, openedTo: '2027-12-31' },
    });
    const NOTHING = 'No announcements opened in this window for that scope';

    it.each<[string, Records, string, string]>([
      [
        'other series have some',
        { a: clerks, b: clerks },
        '2017-01-02',
        `${NOTHING}, but 2 did in other series there. Set an earlier opened_from, or drop series.`,
      ],
      [
        'another has one',
        { a: clerks },
        '2017-01-02',
        `${NOTHING}, but 1 did in another series there. Set an earlier opened_from, or drop series.`,
      ],
      [
        'others have some, and an earlier window is no help',
        { a: clerks, b: clerks },
        '2017-01-01',
        `${NOTHING}, but 2 did in other series there. Drop series to cover them.`,
      ],
      [
        'another has one, and an earlier window is no help',
        { a: clerks },
        '2017-01-01',
        `${NOTHING}, but 1 did in another series there. Drop series to cover it.`,
      ],
      [
        'there is nothing at all',
        {},
        '2017-01-02',
        `${NOTHING}, nor in other series there. Set an earlier opened_from.`,
      ],
      [
        'there is nothing at all, and an earlier window is no help',
        {},
        '2017-01-01',
        `${NOTHING}, nor in other series there.`,
      ],
    ])('say that it has none when %s', (_, records, from, notice) => {
      // No filter is to blame for that.
      for (const query of [{}, { keywords: 'moon', states: ['Oregon'] }]) {
        const { counts, notices } = search(records, query, since(from));
        expect(notices).toEqual([notice]);
        expect(counts?.announcements_read).toBe(0);
      }
    });

    it('count thousands of others in groups of three', () => {
      const many = Object.fromEntries(
        Array.from({ length: 1200 }, (_, index) => [`n${index}`, clerks]),
      );
      expect(search(many, {}, group).notices[0]).toContain('but 1,200 did in other series there.');
    });

    it('speak of its announcements alone, and never advise to drop series', () => {
      const records = {
        a: { ...tides, ...georgia, positionTitle: 'Tide Clerk' },
        b: { ...tides, ...georgia, positionTitle: 'Tide Clerk' },
        // Passes every filter but is in no series asked for.
        c: { ...clerks, ...oregon, positionTitle: 'Tide and Moon Clerk' },
      };
      expect(search(records, { states: ['Oregon'] }, group).notices).toEqual([
        '2 announcements were read and none passed the filters.',
        'Without states, 2 match.',
      ]);
      const { notices } = search(records, { states: ['Oregon'], keywords: 'tide moon' }, group);
      expect(notices).toEqual([
        '2 announcements were read and none passed the filters.',
        'No single filter is the cause; drop two or more.',
        'No announcement here has the keyword "moon".',
      ]);
    });

    it.each([
      [
        1,
        '1 record could not be read; if it is in the series asked for, it is missing from every count here.',
      ],
      [
        2,
        '2 records could not be read; any in the series asked for are missing from every count here.',
      ],
    ])('do not say that %i it could not read are in it', (skipped, notice) => {
      expect(search({ a: tides }, {}, { ...group, skipped }).notices).toEqual([notice]);
    });

    it('come with counts and pages of what it has, a second series of it included', () => {
      const records = {
        a: { ...inSeries('0303', '1360'), payScale: 'WG' },
        b: { ...clerks, payScale: 'WG' },
        c: { ...inSeries('1301'), ...gs('12') },
        d: { ...inSeries('0610'), ...gs('12') },
      };
      const all = search(records, {}, group);
      expect(all.found.split('').sort().join('')).toBe('ac');
      expect(all.counts).toMatchObject({ announcements_read: 2 });

      // Beside it a single series, which the archive has not applied either.
      const more = search(records, { grade_min: '9' }, { ...group, series: ['1300', '0610'] });
      expect(more.counts).toMatchObject({ announcements_read: 3, could_not_compare: { grade: 1 } });
      expect(more.found.split('').sort().join('')).toBe('cd');
    });
  });

  it('warn of a window that starts before counts are reliable', () => {
    const from = (openedFrom: string) => explainCoverage({ openedFrom, openedTo: '2026-12-22' });
    const thin =
      'Most announcements that closed before March 2017 are missing, so counts for earlier months and for 2017 as a whole are too low; from March 2017 on they are reliable.';
    expect(from('2016-12-31')).toEqual(['Announcements before 2017 are stray records.', thin]);
    expect(from('2017-01-01')).toEqual([thin]);
    expect(from('2017-02-28')).toEqual([thin]);
    expect(from('2017-03-01')).toEqual([]);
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

  it('name the filters that the counts of such a scope ignore', () => {
    const notice = (...ignored: string[]) =>
      explainTooBroad(10_001, [{ agencyCode: 'QXTB', series: '1360' }], ignored);
    expect(notice()).toBe(
      "This scope holds 10,001 announcements and one search reads at most 10,000. window_counts has the exact counts. Narrow it with a shorter window; the other filters don't reduce what has to be read.",
    );
    const sentences = (...ignored: string[]) => notice(...ignored).split(/(?<=\.) /);
    expect(sentences('states')[2]).toBe('The counts ignore states.');
    expect(sentences('keywords', 'states')[2]).toBe('The counts ignore keywords and states.');
    expect(sentences('keywords', 'states', 'city')[2]).toBe(
      'The counts ignore keywords, states, and city.',
    );
    // The rest is as it is without them.
    expect(sentences('states').toSpliced(2, 1).join(' ')).toBe(notice());
  });

  it('advise a call without a scope to add one', () => {
    expect(explainTooBroad(535_268, [])).toBe(
      "This window holds 535,268 announcements and one search reads at most 10,000. window_counts has the exact counts. Narrow it with a series, an agency, or a shorter window; the other filters don't reduce what has to be read.",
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

  it('say that a scope with a group of series is counted without them', () => {
    const rest = "the other filters don't reduce what has to be read.";
    const every = "They cover every series there, because USAJOBS can't count a group of series.";
    expect(explainTooBroad(10_001, [{ departmentCode: 'QX' }], ['series', 'keywords'])).toBe(
      `This agency has 10,001 announcements in this window and one search reads at most 10,000. window_counts has the exact counts. The counts ignore series and keywords. ${every} Narrow it with single series in place of a group, a four-character agency code, or a shorter window; ${rest}`,
    );
    const agencies = [{ agencyCode: 'QXTB' }, { agencyCode: 'QXHB' }];
    expect(explainTooBroad(12_345, agencies, ['series'])).toBe(
      `These 2 agencies have 12,345 announcements in this window between them (one in two of them counts twice) and one search reads at most 10,000. window_counts has the exact counts. The counts ignore series. ${every} Narrow it with single series in place of a group or a shorter window; ${rest}`,
    );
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

  it('matches comma-less city with state and suggests states (never country) for bare regions', () => {
    const records: Records = {
      a: { positionlocations: [location('Portland', 'Oregon')] },
      b: { positionlocations: [location('San Antonio', 'Texas')] },
      c: { positionlocations: [location('Dover', 'Delaware')] },
      d: { positionlocations: [location('Ramstein', null, 'Germany')] },
      e: { positionlocations: [location('San Juan', 'Puerto Rico')] },
    };

    expect(search(records, { city: 'Portland Oregon' })).toMatchObject({
      found: 'a',
      notices: [],
    });
    expect(search(records, { city: 'San Antonio Texas' })).toMatchObject({
      found: 'b',
      notices: [],
    });

    expect(search(records, { city: 'Texas' }).notices).toEqual([
      '5 announcements were read and none passed the filters.',
      'Without city, 5 match.',
      'With "texas" as states instead, 1 matches.',
    ]);
    expect(search(records, { city: 'PR' }).notices).toEqual([
      '5 announcements were read and none passed the filters.',
      'Without city, 5 match.',
      'With "pr" as states instead, 1 matches.',
    ]);
    // History has no country parameter, so DE only suggests states and Germany stays unlisted.
    expect(search(records, { city: 'DE' }).notices).toEqual([
      '5 announcements were read and none passed the filters.',
      'Without city, 5 match.',
      'With "de" as states instead, 1 matches.',
    ]);
    expect(search(records, { city: 'Germany' }).notices).toEqual([
      '5 announcements were read and none passed the filters.',
      'Without city, 5 match.',
      'No announcement here lists the city "germany".',
    ]);
  });

  it('warns on minus-prefixed keywords on page 1 without mentioning supervisory, and never on empty windows', () => {
    const records: Records = {
      a: { positionTitle: 'Physician (Psychiatry)' },
      b: { positionTitle: 'Physician (Psychiatry)' },
      c: { positionTitle: 'Supervisory Engineer' },
    };
    const first = search(records, { keywords: 'physician -psychiatry' }, { limit: 1 });
    expect(first.found).toBe('ab');
    expect(first.next).toBeDefined();
    expect(first.notices).toEqual([
      'Every keyword has to match; a minus sign doesn\'t leave a word out, so "psychiatry" was required.',
    ]);
    expect(
      search(records, { keywords: 'physician -psychiatry' }, { limit: 1, after: first.next })
        .notices,
    ).toEqual([]);

    const sup = search(records, { keywords: 'engineer -supervisory' });
    expect(sup.notices).toEqual([
      'Every keyword has to match; a minus sign doesn\'t leave a word out, so "supervisory" was required.',
    ]);

    // Empty window: no filter advice, no minus-sign notice.
    expect(search({}, { keywords: 'physician -psychiatry' }).notices.join(' ')).not.toContain(
      'minus sign',
    );
  });
});
