/**
 * @fileoverview Tests for what a set of past announcements adds up to: which years are listed and
 * which are whole, how they ended, medians of advertised pay, and who posted them.
 * @module tests/services/history/history-summary.test
 */

import { describe, expect, it } from 'vitest';
import { type SummaryOptions, summarizeHistory } from '@/services/history/history-summary.js';
import { inSeries, NAMES, NO_NAMES, openTo, toAnnouncement } from '../../helpers/announcements.js';
import type { AnnouncementRecord } from '../../helpers/usajobs-records.js';

type Fields = Partial<AnnouncementRecord>;

interface Options extends Partial<Pick<SummaryOptions, 'limit' | 'names' | 'readOn'>> {
  from?: string;
  to?: string;
}

/** Adds up these records, numbered from 1, over 2023 until the day they are read. */
const summarize = (
  records: readonly Fields[],
  {
    from = '2023-01-01',
    limit,
    names = NAMES,
    readOn = '2026-12-22',
    to = '2026-12-22',
  }: Options = {},
) =>
  summarizeHistory(
    records.map((record, index) => toAnnouncement({ usajobsControlNumber: index + 1, ...record })),
    { dates: { openedFrom: from, openedTo: to }, limit, names, readOn },
  );

const opened = (positionOpenDate: string, record: Fields = {}): Fields => ({
  positionOpenDate,
  ...record,
});
const times = (count: number, record: Fields): Fields[] =>
  Array.from({ length: count }, () => record);

describe('the years', () => {
  const yearsOf = (records: readonly Fields[], options?: Options) =>
    summarize(records, options).by_year.map(({ year }) => year);

  it('are counted one by one, with a year nothing opened in', () => {
    const status = (positionOpeningStatus: string | null) => ({ positionOpeningStatus });
    const { by_year } = summarize([
      opened('2026-03-02', { ...openTo('The public', 'Veterans'), payScale: 'WG' }),
      opened('2024-12-31', { ...openTo('Veterans'), ...status('Job canceled'), payScale: 'GS' }),
      opened('2023-01-01', { ...openTo('The public'), ...status('Job canceled'), payScale: 'GS' }),
      opened('2023-06-01', { ...status('Job closed'), payScale: 'WG' }),
      opened('2023-12-31', { ...status(null), payScale: 'WG' }),
    ]);

    expect(by_year).toEqual([
      {
        year: 2023,
        announcements: 3,
        open_to_public: 1,
        groups_not_published: 2,
        canceled: 1,
        canceled_share: 0.333,
        by_status: [
          { status: 'Job canceled', announcements: 1 },
          { status: 'Job closed', announcements: 1 },
          { status: 'not published', announcements: 1 },
        ],
        pay_plans: [
          { pay_plan: 'WG', announcements: 2 },
          { pay_plan: 'GS', announcements: 1 },
        ],
      },
      {
        year: 2024,
        announcements: 1,
        open_to_public: 0,
        groups_not_published: 0,
        canceled: 1,
        canceled_share: 1,
        by_status: [{ status: 'Job canceled', announcements: 1 }],
        pay_plans: [{ pay_plan: 'GS', announcements: 1 }],
      },
      {
        year: 2025,
        announcements: 0,
        open_to_public: 0,
        groups_not_published: 0,
        canceled: 0,
        by_status: [],
        pay_plans: [],
      },
      {
        year: 2026,
        partial: true,
        announcements: 1,
        open_to_public: 1,
        groups_not_published: 0,
        canceled: 0,
        canceled_share: 0,
        by_status: [{ status: 'not published', announcements: 1 }],
        pay_plans: [{ pay_plan: 'WG', announcements: 1 }],
      },
    ]);
  });

  it('distinguishes restricted announcements from those with no hiring paths published', () => {
    const { by_year } = summarize(
      [
        opened('2018-04-17', { hiringpaths: null }),
        opened('2018-04-18', { ...openTo('Veterans') }),
        opened('2018-04-19', { ...openTo('The public') }),
        opened('2018-04-20', { ...openTo('The public', 'Veterans') }),
      ],
      { from: '2018-01-01', to: '2018-12-31' },
    );

    expect(by_year).toMatchObject([
      { year: 2018, announcements: 4, open_to_public: 2, groups_not_published: 1 },
    ]);
  });

  it('put the most common status and plan first, and count no plan for one without', () => {
    const [year] = summarize(
      [
        ...times(2, { positionOpeningStatus: 'Accepting applications', payScale: 'AD' }),
        ...times(3, { positionOpeningStatus: 'Job closed', payScale: 'WG' }),
        ...times(4, { positionOpeningStatus: 'Candidate selected' }),
      ].map((record) => opened('2025-05-05', record)),
      { from: '2025-01-01', to: '2025-12-31' },
    ).by_year;

    expect(year?.by_status.map(({ announcements }) => announcements)).toEqual([4, 3, 2]);
    expect(year?.by_status[0]?.status).toBe('Candidate selected');
    expect(year?.pay_plans).toEqual([
      { pay_plan: 'WG', announcements: 3 },
      { pay_plan: 'AD', announcements: 2 },
    ]);
  });

  it.each([
    [1, 3, 0.333],
    [2, 3, 0.667],
    [1, 8, 0.125],
    [1, 1600, 0.001],
    [1, 2400, 0],
  ])('give the share of %i canceled in %i with three decimals', (canceled, all, share) => {
    const records = [
      ...times(canceled, { positionOpeningStatus: 'Job canceled' }),
      ...times(all - canceled, { positionOpeningStatus: 'Job closed' }),
    ].map((record) => opened('2025-05-05', record));
    const { by_year } = summarize(records, { from: '2025-01-01', to: '2025-12-31' });
    expect(by_year).toMatchObject([{ canceled, announcements: all, canceled_share: share }]);
  });

  it('begin with the first the archive covers, unless a stray is older', () => {
    expect(yearsOf([], { from: '2012-01-01', to: '2018-12-31' })).toEqual([2017, 2018]);
    expect(yearsOf([opened('2016-07-01')], { from: '2012-01-01', to: '2018-12-31' })).toEqual([
      2016, 2017, 2018,
    ]);
    expect(yearsOf([], { from: '2012-01-01', to: '2016-12-31' })).toEqual([]);
    expect(yearsOf([opened('2014-07-01')], { from: '2012-01-01', to: '2014-12-31' })).toEqual([
      2014,
    ]);
  });

  it('before the archive begins are listed only with something in them', () => {
    const strays = [opened('2013-07-01'), opened('2015-07-01'), opened('2018-07-01')];
    expect(yearsOf(strays, { from: '2010-01-01', to: '2018-12-31' })).toEqual([
      2013, 2015, 2017, 2018,
    ]);
  });

  it('end with the year of reading, unless something opens later', () => {
    const until = (to: string) => ({ from: '2025-01-01', to });
    expect(yearsOf([], until('2030-12-31'))).toEqual([2025, 2026]);
    expect(yearsOf([opened('2027-01-04')], until('2030-12-31'))).toEqual([2025, 2026, 2027]);
    expect(yearsOf([], { from: '2027-02-01', to: '2027-12-31' })).toEqual([]);
    expect(yearsOf([opened('2027-02-02')], { from: '2027-02-01', to: '2027-12-31' })).toEqual([
      2027,
    ]);
  });

  it('still to come are listed only with something in them', () => {
    const planned = [opened('2028-01-04')];
    expect(yearsOf(planned, { from: '2026-01-01', to: '2029-12-31' })).toEqual([2026, 2028]);
  });

  it.each<[string, Required<Omit<Options, 'limit' | 'names'>>, number[]]>([
    ['whole years', { from: '2023-01-01', to: '2025-12-31', readOn: '2026-12-22' }, []],
    ['a first year cut', { from: '2023-01-02', to: '2025-12-31', readOn: '2026-12-22' }, [2023]],
    ['a last year cut', { from: '2023-01-01', to: '2025-12-30', readOn: '2026-12-22' }, [2025]],
    [
      'one year cut at both ends',
      { from: '2025-02-01', to: '2025-11-30', readOn: '2026-12-22' },
      [2025],
    ],
    ['both ends cut', { from: '2023-06-01', to: '2025-06-30', readOn: '2026-12-22' }, [2023, 2025]],
    ['this year', { from: '2025-01-01', to: '2026-12-31', readOn: '2026-12-22' }, [2026]],
    ['its last day', { from: '2025-01-01', to: '2026-12-31', readOn: '2026-12-31' }, [2026]],
    ['the day after', { from: '2025-01-01', to: '2026-12-31', readOn: '2027-01-01' }, []],
    [
      'a year that has just begun',
      { from: '2025-01-01', to: '2027-01-01', readOn: '2027-01-01' },
      [2027],
    ],
  ])('are partial for %s', (_, options, partial) => {
    const { by_year } = summarize([], options);
    // Said only where it holds, so a whole year doesn't have the field.
    expect(by_year.filter((year) => 'partial' in year).map(({ year }) => year)).toEqual(partial);
  });
});

describe('pay', () => {
  const yearly = (minimumSalary: number | null, maximumSalary: number | null): Fields =>
    opened('2025-05-05', {
      payScale: 'GS',
      minimumGrade: '09',
      maximumGrade: '11',
      salaryType: 'Per Year',
      minimumSalary,
      maximumSalary,
    });
  const group = { year: 2025, pay_plan: 'GS', grade_min: '9', grade_max: '11' };

  it.each<[string, Fields[], object]>([
    ['one announcement', [yearly(50_000, 70_000)], { min: 50_000, max: 70_000 }],
    [
      // As text, 100,000 would come first and 9,000 last.
      'an odd count, by size and not as text',
      [yearly(9000, 90_000), yearly(100_000, 200_000), yearly(20_000, 110_000)],
      { min: 20_000, max: 110_000 },
    ],
    [
      'an even count, between the two in the middle',
      [
        yearly(10_000, 90_000),
        yearly(61_001, 80_000),
        yearly(61_000, 70_000),
        yearly(99_000, 60_000),
      ],
      { min: 61_000.5, max: 75_000 },
    ],
    [
      'those that publish that end',
      [yearly(40_000, null), yearly(50_000, 60_000), yearly(60_000, 80_000)],
      { min: 50_000, max: 70_000 },
    ],
  ])('has the median of %s', (_, records, { min, max }: { min?: number; max?: number }) => {
    const { pay, pay_group_count } = summarize(records);
    expect(pay_group_count).toBe(1);
    expect(pay).toEqual([
      {
        ...group,
        salary_period: 'Per Year',
        announcements: records.length,
        median_salary_min: min,
        median_salary_max: max,
      },
    ]);
  });

  it('has no median for an end that none of them publishes', () => {
    const [lowest] = summarize([yearly(40_000, null), yearly(50_000, null)]).pay;
    expect(lowest).toMatchObject({ announcements: 2, median_salary_min: 45_000 });
    expect(lowest?.median_salary_max).toBeUndefined();
    const [highest] = summarize([yearly(null, 90_000)]).pay;
    expect(highest).toMatchObject({ announcements: 1, median_salary_max: 90_000 });
    expect(highest?.median_salary_min).toBeUndefined();
  });

  it('leaves out announcements without any', () => {
    const summary = summarize([yearly(null, null), yearly(50_000, 70_000), {}]);
    expect(summary).toMatchObject({ pay: [{ announcements: 1 }], pay_group_count: 1 });
    expect(summarize([yearly(null, null)])).toMatchObject({ pay: [], pay_group_count: 0 });
  });

  it('is apart for every year, plan, range of grades, and period', () => {
    const base = yearly(50_000, 70_000);
    const { pay, pay_group_count } = summarize([
      base,
      { ...base, positionOpenDate: '2025-12-31' },
      { ...base, positionOpenDate: '2026-01-01' },
      { ...base, payScale: 'GL' },
      { ...base, minimumGrade: '07' },
      { ...base, maximumGrade: '12' },
      { ...base, salaryType: 'Per Hour' },
      { ...base, payScale: null, minimumGrade: '00', maximumGrade: null, salaryType: null },
    ]);

    expect(pay_group_count).toBe(7);
    expect(pay[0]).toMatchObject({ ...group, announcements: 2 });
    expect(pay.slice(1).map(({ announcements }) => announcements)).toEqual([1, 1, 1, 1, 1, 1]);
    // What isn't published stays out.
    expect(JSON.parse(JSON.stringify(pay))).toContainEqual({
      year: 2025,
      announcements: 1,
      median_salary_min: 50_000,
      median_salary_max: 70_000,
    });
  });

  it('lists the largest groups first, and the latest year first among equals', () => {
    const base = yearly(50_000, 70_000);
    const { pay } = summarize([
      { ...base, positionOpenDate: '2023-05-05' },
      { ...base, positionOpenDate: '2025-05-05' },
      ...times(2, { ...base, positionOpenDate: '2024-05-05' }),
      { ...base, positionOpenDate: '2026-05-05' },
    ]);
    expect(pay.map(({ announcements, year }) => [year, announcements])).toEqual([
      [2024, 2],
      [2026, 1],
      [2025, 1],
      [2023, 1],
    ]);
  });

  it('lists 40 groups and counts the rest', () => {
    const grades = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...yearly(50_000, 70_000),
        maximumGrade: String(20 + index),
      }));
    expect(summarize(grades(40))).toMatchObject({ pay: { length: 40 }, pay_group_count: 40 });
    const larger = { ...yearly(1, 2), positionOpenDate: '2023-05-05' };
    const { pay, pay_group_count } = summarize([...grades(40), larger, larger]);
    expect(pay_group_count).toBe(41);
    expect(pay).toHaveLength(40);
    expect(pay[0]).toMatchObject({ year: 2023, announcements: 2 });
  });
});

describe('a limit', () => {
  /** 45 announcements, each with an agency, a series, and a range of grades of its own. */
  const apart = Array.from({ length: 45 }, (_, index) =>
    opened('2025-05-05', {
      hiringAgencyCode: `QX${String(index).padStart(2, '0')}`,
      ...inSeries(String(1000 + index)),
      payScale: 'GS',
      maximumGrade: String(20 + index),
      minimumSalary: 50_000,
    }),
  );
  const counts = { pay_group_count: 45, agency_count: 45, series_count: 45 };

  it.each([
    [undefined, 40, 10],
    [1, 1, 1],
    [20, 20, 20],
    [45, 45, 45],
    [1000, 45, 45],
  ])(
    'of %s lists %i pay groups and %i agencies and series, and counts all',
    (limit, groups, codes) => {
      expect(summarize(apart, { limit })).toMatchObject({
        pay: { length: groups },
        agencies: { length: codes },
        series: { length: codes },
        ...counts,
      });
    },
  );
});

describe('agencies and series', () => {
  const by = (hiringAgencyCode: string | null, record: Fields = {}): Fields => ({
    hiringAgencyCode,
    ...record,
  });
  const canceled = { positionOpeningStatus: 'Job canceled' };

  it('are counted with what was canceled, the largest first', () => {
    const summary = summarize([
      by('QXTB', { ...inSeries('1360', '0303'), ...canceled }),
      by('QXHB', { ...inSeries('0303') }),
      by('QXHB', { ...inSeries('2210', '0303'), ...canceled }),
    ]);

    expect(summary.agencies).toEqual([
      { code: 'QXHB', name: 'Harbor Lights Administration', announcements: 2, canceled: 1 },
      { code: 'QXTB', name: 'Bureau of Imaginary Tides', announcements: 1, canceled: 1 },
    ]);
    expect(summary.agency_count).toBe(2);
    expect(summary.series).toEqual([
      { code: '0303', name: 'Miscellaneous Clerk And Assistant', announcements: 3, canceled: 2 },
      { code: '1360', name: 'Oceanography', announcements: 1, canceled: 1 },
      { code: '2210', name: 'Information Technology Management', announcements: 1, canceled: 1 },
    ]);
    expect(summary.series_count).toBe(3);
  });

  it('put one without an agency code under its department', () => {
    const summary = summarize([
      by(null),
      by('Other Agencies and Independent Organizations'),
      by('QXTB'),
    ]);
    expect(summary.agencies).toEqual([
      { code: 'QX', name: 'Department of Invented Affairs', announcements: 2, canceled: 0 },
      { code: 'QXTB', name: 'Bureau of Imaginary Tides', announcements: 1, canceled: 0 },
    ]);
  });

  it('count one without a series in none', () => {
    expect(summarize([{}])).toMatchObject({ series: [], series_count: 0, agency_count: 1 });
  });

  it('take their names from the list first', () => {
    const { agencies } = summarize([by('QXTB', { hiringAgencyName: 'An Older Name' })]);
    expect(agencies).toMatchObject([{ name: 'Bureau of Imaginary Tides' }]);
  });

  it('take them from the announcements while there is no list, and have none otherwise', () => {
    const { agencies, series } = summarize(
      [
        by('QXTB', { ...inSeries('1360') }),
        by('QXTB', { hiringAgencyName: 'Bureau of Imaginary Tides' }),
        by('QXHB'),
        by(null),
      ],
      { names: NO_NAMES },
    );
    expect(agencies.map(({ code, name }) => [code, name])).toEqual([
      ['QXTB', 'Bureau of Imaginary Tides'],
      ['QX', 'Department of Invented Affairs'],
      ['QXHB', undefined],
    ]);
    expect(series.map(({ code, name }) => [code, name])).toEqual([['1360', undefined]]);
  });

  it('list ten and count the rest, by code among equals', () => {
    const codes = ['K', 'J', 'I', 'H', 'G', 'F', 'E', 'D', 'C', 'B', 'A'];
    const { agencies, agency_count, series, series_count } = summarize([
      ...codes.map((letter, index) => by(`QX${letter}A`, inSeries(String(1011 - index)))),
      by('QXKA', inSeries('1011')),
    ]);

    expect(agency_count).toBe(11);
    expect(agencies.map(({ code }) => code.charAt(2)).join('')).toBe('KABCDEFGHI');
    expect(series_count).toBe(11);
    expect(series.map(({ code }) => code)).toEqual([
      '1011',
      '1001',
      '1002',
      '1003',
      '1004',
      '1005',
      '1006',
      '1007',
      '1008',
      '1009',
    ]);
  });
});
