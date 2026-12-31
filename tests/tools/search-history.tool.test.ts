/**
 * @fileoverview Tests for `usajobs_search_history` with a USAJOBS that answers at once: both
 * surfaces of a result, how inputs are read, pages and what later ones leave out, and every way
 * a call can be wrong.
 * @module tests/tools/search-history.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import {
  buildSearchHistoryTool,
  searchHistoryTool,
} from '@/mcp-server/tools/definitions/search-history.tool.js';
import { searchOpeningsTool } from '@/mcp-server/tools/definitions/search-openings.tool.js';
import { inSeries, location, openTo } from '../helpers/announcements.js';
import { expectNoGroupAsked } from '../helpers/archive.js';
import {
  MISSES_WITHOUT_CANDIDATES,
  TOO_MANY_IN_TWO,
  TOO_MANY_SERIES,
} from '../helpers/filter-codes.js';
import { tablesIn } from '../helpers/markdown-table.js';
import { HOUR, MINUTE } from '../helpers/openings.js';
import { AGENCIES, SERIES, useServices } from '../helpers/services.js';
import { dataOf, errorIn, leavesOf, plainText } from '../helpers/tool-result.js';
import { json } from '../helpers/upstream.js';
import {
  type AnnouncementRecord,
  announcement,
  code,
  codeListBody,
  sparseAnnouncement,
} from '../helpers/usajobs-records.js';

const { archive, codeLists, settle } = useServices();

const strictTool = buildSearchHistoryTool({ canvas: true, clampLimits: false });

type Data = z.infer<typeof searchHistoryTool.output> & {
  applied: Record<string, unknown>;
  notice?: string;
  retrieved_at: string;
  source: string;
  totalCount: number;
};

/** The arguments as a client sends them, whatever their form. */
type Arguments = Record<string, unknown>;

async function call(input: Arguments, tool = searchHistoryTool) {
  const result = await settle(runToolContract(tool, input as z.input<typeof tool.input>));
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}
const search = async (input: Arguments) => dataOf<Data>(await call(input));
const failed = async (input: Arguments, tool = searchHistoryTool) =>
  errorIn(await call(input, tool));

const numbersOf = ({ announcements }: Data) =>
  announcements.map(({ control_number }) => Number(control_number));

const TIDES = inSeries('1360');
const OREGON = { positionlocations: [location('Astoria', 'Oregon')] };

/** Sparse records in series 1360, numbered down from 1000, so that they come back in this order. */
const listed = (...records: Partial<AnnouncementRecord>[]) =>
  records.map((record, index) =>
    sparseAnnouncement({ usajobsControlNumber: 1000 - index, ...TIDES, ...record }),
  );

const SOURCE =
  'USAJOBS (https://www.usajobs.gov), US Office of Personnel Management. Unofficial service, not endorsed by OPM.';
const DEFAULT_DATES = { opened_from: '2023-01-01', opened_to: '2026-12-22' };
const SERIES_1360 = '1360 Oceanography';

/** How the text prints a value. */
function shown(path: string, value: unknown): string {
  if (path === 'by_year[].partial') return '(partial)';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value !== 'number' || !path.includes('salary')) return String(value);
  return `$${value.toLocaleString('en-US')}`;
}

describe('both surfaces', () => {
  it('carries keyword advice through the history scope and both result surfaces', async () => {
    archive.records = listed({ positionTitle: 'Firefighter', ...inSeries('0610') });
    const result = await call({ agencies: ['QX'], keywords: 'fire fighter AND GS-0610' });
    const hint = 'With "0610" as series instead, 1 matches.';
    expect(dataOf<Data>(result).notice).toContain(hint);
    expect(plainText(result)).toContain(hint);
    expect(codeLists.requests).not.toContain('payplans');
  });
  it('carry the same data, with every field in use', async () => {
    archive.records = [
      announcement({
        usajobsControlNumber: 910000001,
        positionTitle: 'Tide *Clerk* [senior] | <b>A&B</b> `x` _y_',
        salaryType: 'Per Hour',
        minimumSalary: 41,
        maximumSalary: 52,
        supervisoryStatus: 'Y',
        ...openTo('The public', 'Moon | walkers'),
      }),
      announcement({
        usajobsControlNumber: 910000002,
        positionOpenDate: '2025-03-03',
        positionCloseDate: '2025-03-20',
        positionOpeningStatus: 'Job canceled',
        hiringAgencyCode: 'QXHB',
        hiringAgencyName: 'Harbor Lights Administration',
      }),
      announcement({
        usajobsControlNumber: 910000003,
        positionlocations: [location('Location Negotiable', null)],
      }),
      announcement({ usajobsControlNumber: 910000004, ...OREGON, payScale: 'WG' }),
      announcement({
        usajobsControlNumber: 910000005,
        positionlocations: [location('Savannah', 'Georgia')],
      }),
      // Its date is not one, so it can't be read.
      announcement({ usajobsControlNumber: 910000006, positionOpenDate: '2026-12-1' }),
    ];

    const result = await call({
      series: ['1360'],
      states: ['OR'],
      grade_min: '9',
      keywords: 'tide',
      limit: 1,
    });

    const data = dataOf<Data>(result);
    expect(data).toMatchObject({
      status: 'complete',
      totalCount: 2,
      announcements_read: 5,
      could_not_compare: { location: 1, grade: 1 },
      source: SOURCE,
      notice:
        'Grades were compared as GS, which left out 1 announcement in another pay plan: WG 1. Pass pay_plan to compare theirs. 1 record could not be read and is missing from every count here.',
    });
    // Nothing the tool can return is missing here, so nothing escapes the comparison below. The
    // counts of a scope that is too large, and a dataset, have tests of their own.
    const paths = new Set(leavesOf(data).map(([path]) => path));
    const { announcements, dataset, window_counts, ...others } = searchHistoryTool.output.shape;
    for (const field of Object.keys(others)) expect(data).toHaveProperty(field);
    for (const field of Object.keys(announcements.element.shape)) {
      expect(
        [...paths].filter((path) => path.startsWith(`announcements[].${field}`)),
        field,
      ).not.toEqual([]);
    }
    for (const path of ['by_year[].partial', 'by_year[].canceled_share', 'pay[].grade_max']) {
      expect(paths).toContain(path);
    }

    const printed = plainText(result);
    for (const [path, value] of leavesOf(data)) {
      expect(printed, path).toContain(shown(path, value));
    }
    // Small numbers turn up anywhere, so these are read with their labels.
    expect(printed).toContain('- Status: complete');
    expect(printed).toContain('- Announcements read: 5 | Could not compare: ');
    expect(printed).toMatch(/Could not compare: (?:(?:location|grade) 1(?:; |$)){2}/m);
    expect(printed).toContain('**Advertised pay (2 of 2 groups)**');
    expect(printed).toContain('**Agencies (2 of 2)**');
    expect(printed).toContain('**Series (2 of 2)**');
    expect(printed).toContain('**2 total**');
    const text = result.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
    expect(tablesIn(text)).toEqual([
      [
        [
          'Year',
          'Announcements',
          'Open to the public',
          'Groups not published',
          'Canceled',
          'Canceled share',
          'Statuses',
          'Pay plans',
        ],
        ['2023', '0', '0', '0', '0', '', '', ''],
        ['2024', '0', '0', '0', '0', '', '', ''],
        ['2025', '1', '1', '0', '1', '1', 'Job canceled 1', 'GS 1'],
        ['2026 (partial)', '1', '1', '0', '0', '0', 'Accepting applications 1', 'GS 1'],
      ],
      [
        ['Year', 'Pay plan', 'Grade', 'Period', 'Announcements', 'Median lowest', 'Median highest'],
        ['2026', 'GS', '9 to 11', 'Per Hour', '1', '$41', '$52'],
        ['2025', 'GS', '9 to 11', 'Per Year', '1', '$61,000', '$94,500.5'],
      ],
      [
        ['Code', 'Name', 'Announcements', 'Canceled'],
        ['QXHB', 'Harbor Lights Administration', '1', '1'],
        ['QXTB', 'Bureau of Imaginary Tides', '1', '0'],
      ],
      [
        ['Code', 'Name', 'Announcements', 'Canceled'],
        ['0303', 'Miscellaneous Clerk And Assistant', '2', '1'],
        ['1360', 'Oceanography', '2', '1'],
      ],
    ]);
  });

  it('carry the same data for the sparsest announcement, and call an absent field absent', async () => {
    archive.records = [sparseAnnouncement({ usajobsControlNumber: 7 })];
    const result = await call({ agencies: ['DIVA'], opened_from: '2026-01-01' });
    const { retrieved_at, ...data } = dataOf<Data>(result);

    expect(data).toEqual({
      status: 'complete',
      announcements_read: 1,
      by_year: [
        {
          year: 2026,
          partial: true,
          announcements: 1,
          open_to_public: 0,
          groups_not_published: 1,
          canceled: 0,
          canceled_share: 0,
          by_status: [{ status: 'not published', announcements: 1 }],
          pay_plans: [],
        },
      ],
      pay: [],
      pay_group_count: 0,
      agencies: [
        { code: 'QX', name: 'Department of Invented Affairs', announcements: 1, canceled: 0 },
      ],
      agency_count: 1,
      series: [],
      series_count: 0,
      announcements: [
        {
          control_number: '7',
          title: 'Tide Table Clerk',
          url: 'https://www.usajobs.gov/job/7',
          agency: 'Department of Invented Affairs',
          department: 'Department of Invented Affairs',
          department_code: 'QX',
          series: [],
          open_to: [],
          locations: [],
          location_count: 0,
          remote: false,
          opens: '2026-12-14',
          closes: '2027-01-08',
          open_now: true,
        },
      ],
      totalCount: 1,
      source: SOURCE,
      applied: {
        agencies: ['QX Department of Invented Affairs'],
        opened_from: '2026-01-01',
        opened_to: '2026-12-22',
      },
    });
    const printed = plainText(result);
    for (const [path, value] of leavesOf({ ...data, retrieved_at })) {
      expect(printed, path).toContain(shown(path, value));
    }
    expect(printed).toContain('**Advertised pay (0 of 0 groups):** none');
    expect(printed).toContain('**Series (0 of 0):** none');
    expect(printed).not.toMatch(/undefined|null|NaN|No announcements/);
  });

  it('say what an empty result is about', async () => {
    const result = await call({ series: ['1360'], opened_from: '2025-06-01' });

    const { retrieved_at, ...data } = dataOf<Data>(result);
    const none = {
      announcements: 0,
      open_to_public: 0,
      groups_not_published: 0,
      canceled: 0,
      by_status: [],
      pay_plans: [],
      partial: true,
    };
    const notice =
      'No announcements opened in this window for that scope. Set an earlier opened_from, or, if the call has both series and agencies, drop one of them.';
    expect(data).toEqual({
      status: 'complete',
      announcements_read: 0,
      by_year: [
        { year: 2025, ...none },
        { year: 2026, ...none },
      ],
      pay: [],
      pay_group_count: 0,
      agencies: [],
      agency_count: 0,
      series: [],
      series_count: 0,
      announcements: [],
      totalCount: 0,
      source: SOURCE,
      applied: { series: [SERIES_1360], opened_from: '2025-06-01', opened_to: '2026-12-22' },
      notice,
    });
    const printed = plainText(result);
    expect(printed).toContain('No announcements.');
    expect(printed).toContain(notice);
    expect(printed).toContain('- Announcements read: 0');
    expect(printed).toContain(retrieved_at);
  });

  it('reports groups_not_published beside open_to_public on both surfaces', async () => {
    archive.records = [
      // Mirrors VA 2018 record 497093100: hiringpaths null, serviceType/closingType/promotionPotential null.
      sparseAnnouncement({
        usajobsControlNumber: 497093100,
        positionOpenDate: '2018-04-17',
        positionCloseDate: '2018-05-02',
        positionOpeningStatus: 'Candidate selected',
        ...TIDES,
        hiringpaths: null,
      }),
      announcement({
        usajobsControlNumber: 497093101,
        positionOpenDate: '2018-04-18',
        ...TIDES,
        ...openTo('Veterans'),
      }),
      announcement({
        usajobsControlNumber: 497093102,
        positionOpenDate: '2018-04-19',
        ...TIDES,
        ...openTo('The public'),
      }),
    ];

    const result = await call({
      series: ['1360'],
      opened_from: '2018-01-01',
      opened_to: '2018-12-31',
    });

    const data = dataOf<Data>(result);
    expect(data.by_year).toMatchObject([
      { year: 2018, announcements: 3, open_to_public: 1, groups_not_published: 1 },
    ]);
    const text = result.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
    expect(tablesIn(text)[0]).toEqual([
      [
        'Year',
        'Announcements',
        'Open to the public',
        'Groups not published',
        'Canceled',
        'Canceled share',
        'Statuses',
        'Pay plans',
      ],
      ['2018', '3', '1', '1', '0', '0', 'Accepting applications 2; Candidate selected 1', 'GS 2'],
    ]);
  });

  it('say how many there are of a scope that is too large', async () => {
    archive.thin = true;
    const opened = (positionOpenDate: string, from: number, count: number) =>
      Array.from({ length: count }, (_, index) =>
        sparseAnnouncement({
          usajobsControlNumber: from + index,
          positionOpenDate,
          hiringAgencyCode: 'QXTB',
          ...TIDES,
        }),
      );
    archive.records = [...opened('2025-07-01', 1, 6000), ...opened('2026-02-01', 6001, 4001)];

    const result = await call({ series: '1360', agencies: 'BIT', opened_from: '2025-03-01' });

    const { retrieved_at, ...data } = dataOf<Data>(result);
    const scope = { agency_code: 'QXTB', series_code: '1360' };
    expect(data).toEqual({
      status: 'too_broad',
      window_counts: [
        { ...scope, opened_from: '2025-03-01', opened_to: '2025-12-31', announcements: 6000 },
        { ...scope, opened_from: '2026-01-01', opened_to: '2026-12-22', announcements: 4001 },
      ],
      announcements: [],
      totalCount: 10_001,
      source: SOURCE,
      applied: {
        series: [SERIES_1360],
        agencies: ['QXTB Bureau of Imaginary Tides'],
        opened_from: '2025-03-01',
        opened_to: '2026-12-22',
      },
      notice:
        "This scope holds 10,001 announcements and one search reads at most 10,000. window_counts has the exact counts. Narrow it with a shorter window; the other filters don't reduce what has to be read.",
    });
    const printed = plainText(result);
    for (const value of [data.notice, retrieved_at, SOURCE, '- Status: too_broad', '10001 total']) {
      expect(printed).toContain(value);
    }
    // There may be announcements, so it doesn't say that there are none.
    expect(printed).not.toContain('No announcements.');
    const text = result.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
    expect(tablesIn(text)).toEqual([
      [
        ['Agency', 'Series', 'From', 'To', 'Announcements'],
        ['QXTB', '1360', '2025-03-01', '2025-12-31', '6000'],
        ['QXTB', '1360', '2026-01-01', '2026-12-22', '4001'],
      ],
    ]);
  });
});

describe('both surfaces of a scope that is too large', () => {
  const tooMany = (record: Partial<AnnouncementRecord>) => {
    archive.thin = true;
    archive.records = Array.from({ length: 10_001 }, (_, index) =>
      sparseAnnouncement({
        usajobsControlNumber: 1 + index,
        positionOpenDate: index === 0 ? '2024-05-05' : '2025-05-05',
        ...record,
      }),
    );
  };
  const series = ['1360'];
  const agencies = ['BIT'];
  const dates = { opened_from: '2024-01-01', opened_to: '2025-12-31' };
  const filters = {
    keywords: 'moon',
    states: ['OR'],
    city: 'Astoria',
    pay_plan: 'WG',
    grade_min: '9',
    grade_max: '11',
    statuses: ['canceled'],
  };

  it.each<[string, Arguments, Arguments, string[]]>([
    ['neither', {}, {}, ['all', 'all']],
    ['a series', { series }, { series_code: '1360' }, ['all', '1360']],
    ['an agency', { agencies }, { agency_code: 'QXTB' }, ['QXTB', 'all']],
    ['both', { series, agencies }, { agency_code: 'QXTB', series_code: '1360' }, ['QXTB', '1360']],
  ])('name what is counted when the call has %s', async (_, scope, codes, cells) => {
    tooMany({ ...TIDES, hiringAgencyCode: 'QXTB' });

    const result = await call({ ...scope, ...dates });

    // Exactly these fields: a code that is left out stands for all there are.
    expect(dataOf<Data>(result).window_counts).toEqual([
      { ...codes, opened_from: '2024-01-01', opened_to: '2024-12-31', announcements: 1 },
      { ...codes, opened_from: '2025-01-01', opened_to: '2025-12-31', announcements: 10_000 },
    ]);
    const text = result.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
    expect(tablesIn(text)).toEqual([
      [
        ['Agency', 'Series', 'From', 'To', 'Announcements'],
        [...cells, '2024-01-01', '2024-12-31', '1'],
        [...cells, '2025-01-01', '2025-12-31', '10000'],
      ],
    ]);
  });

  /** What the text prints under **Applied**, by parameter. */
  const printedFilters = (result: Awaited<ReturnType<typeof call>>) =>
    [...(plainText(result).split('**Applied:**')[1] ?? '').matchAll(/^- (\w+): /gm)].map(
      ([, name]) => name,
    );

  it('show only what shaped the counts as applied, and name the filters that did not', async () => {
    tooMany({ ...TIDES, hiringAgencyCode: 'QXTB' });
    const scope = { series, agencies, ...dates };
    const plain = dataOf<Data>(await call(scope));

    const result = await call({ ...scope, ...filters });

    const { applied, notice, totalCount, window_counts: counts } = dataOf<Data>(result);
    expect(applied).toEqual({
      series: [SERIES_1360],
      agencies: ['QXTB Bureau of Imaginary Tides'],
      ...dates,
    });
    expect(printedFilters(result)).toEqual(['series', 'agencies', 'opened_from', 'opened_to']);
    expect(notice).toContain(
      'The counts ignore keywords, states, city, pay_plan, grade_min, grade_max, and statuses.',
    );
    expect(plainText(result)).toContain(notice);
    expect({ counts, totalCount }).toEqual({
      counts: plain.window_counts,
      totalCount: plain.totalCount,
    });
    expect(plain.applied).toEqual(applied);
    expect(plain.notice).not.toContain('ignore');
  });

  it.each(Object.entries(filters))('name %s by itself', async (name, value) => {
    tooMany(TIDES);
    const { applied, notice } = await search({ ...dates, [name]: value });
    expect(applied).toEqual(dates);
    expect(notice).toContain(`The counts ignore ${name}. `);
  });

  it('do not mention the pay plan that a grade was taken to be in', async () => {
    tooMany(TIDES);
    const { applied, notice } = await search({ ...dates, grade_min: '12' });
    expect(applied).not.toHaveProperty('pay_plan');
    expect(notice).toContain('The counts ignore grade_min. ');
    expect(notice).not.toContain('pay_plan');
  });

  it('do not mention a filter that is blank', async () => {
    tooMany(TIDES);
    const { notice } = await search({ ...dates, keywords: '*', states: [], city: ' ' });
    expect(notice).not.toContain('ignore');
  });
});

describe('applied', () => {
  it('has the dates a search falls back on', async () => {
    expect((await search({ series: ['1360'] })).applied).toEqual({
      series: [SERIES_1360],
      ...DEFAULT_DATES,
    });
    // Counted from the end of the window, not from today.
    expect((await search({ series: ['1360'], opened_to: '2021-06-30' })).applied).toMatchObject({
      opened_from: '2018-01-01',
      opened_to: '2021-06-30',
    });
    expect((await search({ series: ['1360'], opened_from: '2020-02-29' })).applied).toMatchObject({
      opened_from: '2020-02-29',
      opened_to: '2026-12-22',
    });
  });

  it('has every filter as it was understood', async () => {
    const { applied } = await search({
      series: ['computer science', 303],
      agencies: ['diva', 'PPB'],
      opened_from: ' 2024-01-01 ',
      opened_to: '2025-12-31',
      keywords: '  moon tide ',
      states: ['or', 'Washington DC'],
      city: ' Astoria, OR ',
      pay_plan: 'wg',
      grade_min: 'WG-12',
      grade_max: '9',
    });
    expect(applied).toEqual({
      series: ['1550 Computer Science', '0303 Miscellaneous Clerk And Assistant'],
      agencies: ['QX Department of Invented Affairs', 'ZP00 Pretend Postal Board'],
      opened_from: '2024-01-01',
      opened_to: '2025-12-31',
      keywords: 'moon tide',
      states: ['OR Oregon', 'DC District of Columbia'],
      city: 'Astoria, OR',
      pay_plan: 'WG Nonsupervisory Pay Schedules - Federal Wage System',
      grade_min: '9',
      grade_max: '12',
    });
  });

  it('names the pay plan that a grade was taken to be in', async () => {
    const { applied } = await search({ series: ['1360'], grade_min: '12' });
    expect(applied).toMatchObject({ pay_plan: 'GS', grade_min: '12' });
  });
});

describe('inputs', () => {
  it('count as unset when blank', async () => {
    archive.records = listed({}, {});
    const data = await search({
      series: ['1360', ' '],
      agencies: [''],
      opened_from: '',
      opened_to: ' ',
      keywords: '*',
      states: [],
      city: '-',
      pay_plan: '',
      grade_min: ' ',
      grade_max: '',
      cursor: '',
    });
    expect(data).toMatchObject({ totalCount: 2 });
    expect(data.applied).toEqual({ series: [SERIES_1360], ...DEFAULT_DATES });
  });

  it.each<[Arguments, Record<string, string[]>]>([
    [{ series: 610 }, { series: ['0610 Nurse'] }],
    [{ series: '610, Computer Science' }, { series: ['0610 Nurse', '1550 Computer Science'] }],
    [{ series: '["610","1360"]' }, { series: ['0610 Nurse', SERIES_1360] }],
    [
      { agencies: 'BIT, HLA' },
      { agencies: ['QXTB Bureau of Imaginary Tides', 'QXHB Harbor Lights Administration'] },
    ],
    [{ series: '1360', states: 'Washington, DC' }, { states: ['DC District of Columbia'] }],
  ])('read %o as the list it means', async (input, lists) => {
    expect((await search(input)).applied).toMatchObject(lists);
  });

  it.each<[string, Arguments, string]>([
    ['a day that does not exist', { opened_from: '2026-02-30' }, 'opened_from'],
    ['another form of date', { opened_to: '01/08/2027' }, 'opened_to'],
    ['a range where one grade belongs', { grade_min: '12-13' }, 'grade_min'],
    ['a grade that is a word', { grade_max: 'SES' }, 'grade_max'],
    ['an empty page', { limit: 0 }, 'limit'],
    ['a summary of nothing', { summary_limit: 0 }, 'summary_limit'],
    ['more text than any name has', { keywords: 'x'.repeat(201) }, 'keywords'],
    ['a cursor longer than any', { cursor: 'x'.repeat(513) }, 'cursor'],
  ])('are refused for %s', async (_, input, field) => {
    const error = await failed({ series: ['1360'], ...input });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: { issues: [{ path: expect.arrayContaining([field]) }] },
    });
  });

  it('advertise every filter as one flat object that needs nothing', () => {
    const schema = z.toJSONSchema(searchHistoryTool.input, { io: 'input' });
    expect(schema.type).toBe('object');
    expect(schema.required).toBeUndefined();
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual([
      'agencies',
      'city',
      'cursor',
      'grade_max',
      'grade_min',
      'keywords',
      'limit',
      'opened_from',
      'opened_to',
      'pay_plan',
      'series',
      'states',
      'statuses',
      'summary_limit',
    ]);
  });
});

describe('statuses', () => {
  const status = (positionOpeningStatus: string | null) => ({ positionOpeningStatus });
  const records = () =>
    listed(
      status('Job canceled'),
      status('Candidate selected'),
      status(null),
      { ...status('Job canceled'), ...OREGON },
      status('Applications under review'),
      status('Job closed'),
      status('Accepting applications'),
    );

  // Without the SQL tables, reading every row was the only other way to these.
  it('lists the canceled announcements, and counts only those', async () => {
    archive.records = records();
    const data = await search({
      series: ['1360'],
      statuses: ['canceled'],
      opened_from: '2026-01-01',
    });

    expect(numbersOf(data)).toEqual([1000, 997]);
    expect(data).toMatchObject({
      totalCount: 2,
      announcements_read: 7,
      applied: { statuses: ['job-canceled'] },
      by_year: [{ announcements: 2, canceled: 2 }],
    });
    expect(data.could_not_compare).toBeUndefined();
  });

  it.each<[unknown, number[]]>([
    ['Job canceled', [1000, 997]],
    ['cancelled, hiring complete', [1000, 999, 997]],
    [['not published'], [998]],
    ['none', [998]],
    ['Reviewing applications', [996]],
    // The codes and labels of the statuses topic, which clients send as text or numbers.
    [4, [1000, 997]],
    ['5, No status', [999, 998]],
    [
      [1, '2', 'Applications under review'],
      [996, 995, 994],
    ],
    [
      ['job-closed', 'accepting-applications'],
      [995, 994],
    ],
  ])('reads %o', async (statuses, numbers) => {
    archive.records = records();
    expect(numbersOf(await search({ series: ['1360'], statuses }))).toEqual(numbers);
  });

  it('take every code and name that usajobs_list_reference prints', async () => {
    const listed = await settle(runToolContract(listReferenceTool, { topic: 'statuses' }));
    if (listed.status === 'rejected') throw listed.reason;
    const { entries } = dataOf<{ entries: { code: string; label: string }[] }>(listed.value);
    const statuses = searchHistoryTool.input.shape.statuses;

    expect(entries).toHaveLength(6);
    for (const { code: printed, label } of entries) {
      const [value] = statuses.parse([printed]) ?? [];
      expect(value, printed).toBeTypeOf('string');
      expect(statuses.parse(label), label).toEqual([value]);
    }
  });

  it.each(['open', 'filled', 'hired'])('are not %s, which is no status', async (statuses) => {
    expect(await failed({ series: ['1360'], statuses })).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
    });
    expect(archive.requests).toEqual([]);
  });

  it('tell one query from another in a cursor, and are named when they rule everything out', async () => {
    archive.records = records();
    const { next_cursor } = await search({ series: ['1360'], statuses: 'canceled', limit: 1 });
    expect(
      numbersOf(await search({ series: ['1360'], statuses: 'canceled', cursor: next_cursor })),
    ).toEqual([997]);
    expect(await failed({ series: ['1360'], cursor: next_cursor })).toMatchObject({
      data: { reason: 'invalid_cursor' },
    });

    archive.records = listed(status('Job closed'));
    const nothing = await search({ agencies: ['QX'], statuses: 'canceled' });
    expect(nothing.notice).toContain('Without statuses, 1 matches.');
  });
});

describe('city', () => {
  const at = (city: string, state: string | null) => ({
    positionlocations: [location(city, state)],
  });

  it('finds the jobs in one place, and says how many could be anywhere', async () => {
    archive.records = listed(
      at('Astoria', 'Oregon'),
      at('Portland', 'Oregon'),
      at('Location Negotiable', null),
      { positionlocations: [location('Salem', 'Oregon'), location('Astoria', 'Oregon')] },
      at('Astoria', 'Illinois'),
    );

    const data = await search({ series: ['1360'], city: 'Astoria', opened_from: '2026-01-01' });
    expect(numbersOf(data)).toEqual([1000, 997, 996]);
    expect(data).toMatchObject({
      announcements_read: 5,
      by_year: [{ announcements: 3 }],
      could_not_compare: { location: 1 },
      applied: { city: 'Astoria' },
    });
    // The place asked for comes first in a row with several.
    expect(data.announcements[1]?.locations).toEqual(['Astoria, Oregon', 'Salem, Oregon']);

    for (const input of [{ city: 'Astoria, OR' }, { city: 'Astoria', states: ['OR'] }]) {
      expect(numbersOf(await search({ series: ['1360'], ...input }))).toEqual([1000, 997]);
    }
  });

  it('is named when it is what rules everything out', async () => {
    archive.records = listed(at('Portland', 'Oregon'), at('Salem', 'Oregon'));
    const { notice } = await search({ series: ['1360'], city: 'Astoria' });
    expect(notice).toContain('Without city, 2 match.');
  });

  it('can be several, and a job in any of them is there once', async () => {
    archive.records = listed(
      at('Astoria', 'Oregon'),
      { positionlocations: [location('Salem', 'Oregon'), location('Astoria', 'Oregon')] },
      at('Portland', 'Oregon'),
    );
    const input = { series: ['1360'], limit: 1 };

    const both = await search({ ...input, city: ['Astoria', 'Salem'] });
    expect(both).toMatchObject({ totalCount: 2, applied: { city: ['Astoria', 'Salem'] } });
    expect(both).not.toHaveProperty('notice');
    const next = await search({ ...input, city: 'Salem; Astoria', cursor: both.next_cursor });
    expect(numbersOf(next)).toEqual([999]);

    const one = await search({ ...input, city: 'Astoria' });
    expect(one.applied.city).toBe('Astoria');
    const listOfOne = await search({ ...input, city: ['Astoria'], cursor: one.next_cursor });
    expect(numbersOf(listOfOne)).toEqual([999]);
    expect(listOfOne.applied.city).toBe('Astoria');
  });

  it('that no announcement lists is named on the first page, though others match', async () => {
    archive.records = listed(at('Astoria', 'Oregon'), at('Astoria', 'Oregon'));
    const input = { series: ['1360'], city: ['Astoria', 'Tacomma'], limit: 1 };
    const notice = 'No announcement here lists the city "tacomma".';

    const first = await search(input);
    expect(first).toMatchObject({ totalCount: 2, notice });
    expect(await search({ ...input, cursor: first.next_cursor })).not.toHaveProperty('notice');

    // Nothing was read, so nothing is known about the city.
    const empty = await search({ ...input, opened_to: '2025-01-01' });
    expect(empty.notice).not.toContain('lists the city');
    archive.thin = true;
    archive.records = Array.from({ length: 10_001 }, (_, index) =>
      sparseAnnouncement({ usajobsControlNumber: 1 + index, ...inSeries('0303') }),
    );
    const { notice: counted } = await search({ ...input, series: ['0303'] });
    expect(counted).toContain('The counts ignore city. ');
    expect(counted).not.toContain('lists the city');
  });
});

describe('a retired code', () => {
  const agency = (own: string, Value: string, ParentCode = '') => ({
    ...code({ Code: own, Value, ParentCode }),
    IsDisabled: 'Yes',
  });
  beforeEach(() => {
    codeLists.instead = (list) =>
      list === 'agencysubelements'
        ? json(
            codeListBody([
              ...AGENCIES,
              agency('QXOL', 'Bureau of Whale Oil', 'QX'),
              agency('QXOT', 'Bureau of Imaginary Tides', 'QX'),
              agency('RX', 'Old Sailors Homes'),
            ]),
          )
        : undefined;
  });
  const NOTHING = 'No announcements opened in this window for that scope.';
  const RETIRED =
    'QXOL (Bureau of Whale Oil) is a retired code, so its announcements may be filed under a newer one. usajobs_list_reference with topic agencies and parent QX lists the current agencies of the Department of Invented Affairs.';

  it('is named where an earlier window can not help, and that window is not advised', async () => {
    const data = await search({
      agencies: ['Bureau of Whale Oil'],
      opened_from: '2017-01-01',
      opened_to: '2018-12-31',
    });
    expect(data.totalCount).toBe(0);
    expect(data.notice?.startsWith(`${NOTHING} Most announcements that closed`)).toBe(true);
    expect(data.notice?.endsWith(` ${RETIRED}`)).toBe(true);
    expect(data.notice).not.toContain('opened_from');
  });

  it('is named beside the advice to look further back where that can help', async () => {
    const { notice } = await search({ agencies: ['QXOL'], opened_from: '2020-01-01' });
    expect(notice).toBe(
      `${NOTHING} Set an earlier opened_from, or, if the call has both series and agencies, drop one of them. ${RETIRED}`,
    );
  });

  it('is named on the first page when there are announcements, and only the retired one', async () => {
    archive.records = listed({ hiringAgencyCode: 'QXHB' }, { hiringAgencyCode: 'QXHB' });
    const input = { agencies: ['QXOL', 'QXHB'], limit: 1 };
    const first = await search(input);
    expect(first).toMatchObject({ totalCount: 2, notice: RETIRED });
    expect(await search({ ...input, cursor: first.next_cursor })).not.toHaveProperty('notice');
    expect(await search({ agencies: ['QXHB'] })).not.toHaveProperty('notice');
  });

  it('leads to the active agency of the same name', async () => {
    const { notice } = await search({ agencies: ['QXOT'], opened_from: '2017-03-01' });
    expect(notice).toContain(
      'QXOT is a retired code. Bureau of Imaginary Tides now has the code QXTB; search that as well.',
    );
  });

  it('of a whole department is named only when nothing was found in it', async () => {
    const isNamed = async (input: Arguments) =>
      (await search({ agencies: ['RX'], ...input })).notice?.includes('RX (Old Sailors Homes)') ??
      false;
    archive.records = listed({ hiringDepartmentCode: 'RX' });
    // What was read counts, not what the other filters leave of it.
    expect(await isNamed({})).toBe(false);
    expect(await isNamed({ keywords: 'zebra' })).toBe(false);
    expect(await isNamed({ opened_to: '2025-01-01' })).toBe(true);
  });

  it('is named with counts alone as well', async () => {
    archive.thin = true;
    archive.records = Array.from({ length: 10_001 }, (_, index) =>
      sparseAnnouncement({
        usajobsControlNumber: 1 + index,
        hiringDepartmentCode: index % 2 === 0 ? 'QX' : 'RX',
        hiringAgencyCode: 'QXHB',
      }),
    );
    const { notice, status } = await search({ agencies: ['QXHB', 'QXOL', 'RX'] });
    expect(status).toBe('too_broad');
    expect(notice?.endsWith(`has to be read. ${RETIRED}`)).toBe(true);
  });
});

describe('a group of series', () => {
  const TIDES_OFFICE = { hiringAgencyCode: 'QXTB' };
  const GROUP = '1300 Group of 2 series';
  beforeEach(() => {
    codeLists.instead = (list) =>
      list === 'occupationalseries'
        ? json(codeListBody([...SERIES, code({ Code: '1350', Value: 'Rock Listening' })]))
        : undefined;
    archive.records = [
      ...listed(
        { ...TIDES_OFFICE, positionOpenDate: '2025-05-05' },
        { ...TIDES_OFFICE, ...inSeries('1350') },
        { ...TIDES_OFFICE, ...inSeries('0303', '1399') },
        { ...TIDES_OFFICE, ...inSeries('0303') },
        { ...TIDES_OFFICE, ...inSeries('0610') },
        // In the group, and in no agency asked for.
        { hiringAgencyCode: 'QXHB' },
      ),
    ];
  });
  afterEach(() => expectNoGroupAsked(archive.requests));
  const scopesAsked = () =>
    archive.requests.map(({ query }) => [
      query.PositionSeries,
      query.HiringAgencyCodes ?? query.HiringDepartmentCodes,
    ]);

  it('is read from its agency in one request, and counted without the other series', async () => {
    const result = await call({ series: ['1300'], agencies: ['BIT'] });

    const data = dataOf<Data>(result);
    expect(numbersOf(data)).toEqual([999, 998, 1000]);
    expect(data).toMatchObject({
      status: 'complete',
      totalCount: 3,
      announcements_read: 3,
      applied: { series: [GROUP], agencies: ['QXTB Bureau of Imaginary Tides'] },
      agencies: [{ code: 'QXTB', announcements: 3 }],
    });
    expect(data.by_year?.map(({ announcements, year }) => [year, announcements])).toEqual([
      [2023, 0],
      [2024, 0],
      [2025, 1],
      [2026, 2],
    ]);
    // One is in a series outside the group as well, and is counted there too.
    expect(data.series?.map((one) => one.code).sort()).toEqual(['0303', '1350', '1360', '1399']);
    expect(data).not.toHaveProperty('notice');
    expect(scopesAsked()).toEqual([[undefined, 'QXTB']]);
    expect(plainText(result)).toContain(`- series: ${GROUP}`);
    expect(plainText(result)).toContain('- Announcements read: 3');
  });

  it.each([
    '1300',
    'the 1300s',
    '13xx',
    'GS-1300',
    '1300 series',
    GROUP,
    '1300 Group of 7 series',
    '1300, 13xx',
  ])('is the same, and asked for once, as %s', async (series) => {
    const input = { agencies: ['BIT'], limit: 1 };
    const { applied, next_cursor: cursor } = await search({ ...input, series: ['1300'] });

    const again = await search({ ...input, series });

    expect(again).toMatchObject({ totalCount: 3, announcements_read: 3, applied });
    // So that a cursor goes on, however the group is written.
    const next = await search({ ...input, series, limit: 5, cursor });
    expect(numbersOf(next)).toEqual([998, 1000]);
    expect(next).toMatchObject({ totalCount: 3, applied });
    expect(archive.requests).toHaveLength(1);
  });

  it('finds the same with a series of its own beside it, which applied has too', async () => {
    const data = await search({ series: ['1300', '1360'], agencies: ['BIT'] });
    expect(data).toMatchObject({ totalCount: 3, announcements_read: 3 });
    expect(data.applied.series).toEqual([GROUP, SERIES_1360]);
    expect(scopesAsked()).toEqual([[undefined, 'QXTB']]);
  });

  it('goes with single series, whose text in applied can be sent back whole', async () => {
    const first = await search({ series: ['1300', 'nurse'], agencies: ['BIT'], limit: 1 });
    expect(first).toMatchObject({ totalCount: 4, announcements_read: 4 });
    expect(first.applied.series).toEqual([GROUP, '0610 Nurse']);

    const next = await search({
      series: `${GROUP}; 0610 Nurse`,
      agencies: ['BIT'],
      cursor: first.next_cursor,
    });
    expect(numbersOf(next)).toEqual([998, 996, 1000]);
    expect(archive.requests).toHaveLength(1);
  });

  it('is one read for each agency, whatever series stand beside it, and five fit', async () => {
    const agencies = ['BIT', 'HLA', 'PPB', 'KSB', 'AR'];
    const series = ['1300', '0300', '0303', '0610', '2210'];
    const { totalCount } = await search({ series, agencies });
    expect(totalCount).toBe(6);
    expect(scopesAsked()).toHaveLength(5);
    expect(scopesAsked()).toEqual(
      expect.arrayContaining(['QXTB', 'QXHB', 'ZP', 'KS', 'AR'].map((one) => [undefined, one])),
    );
    expect(await failed({ series: ['1300'], agencies: [...agencies, 'NV'] })).toMatchObject({
      message: 'The series and agencies make 6 combinations, and one call reads at most 5.',
      data: { reason: 'too_many_scopes' },
    });
  });

  it('that is not there says what other series have, and blames no department for it', async () => {
    codeLists.instead = (list) =>
      list === 'agencysubelements'
        ? json(
            codeListBody([
              ...AGENCIES,
              { ...code({ Code: 'RX', Value: 'Old Sailors Homes' }), IsDisabled: 'Yes' },
            ]),
          )
        : undefined;
    archive.records = listed({ hiringDepartmentCode: 'RX' }, { hiringDepartmentCode: 'RX' });
    const input = { series: ['2200'], agencies: ['RX'] };
    const nothing = 'No announcements opened in this window for that scope';
    const result = await call(input);
    expect(dataOf<Data>(result)).toMatchObject({
      totalCount: 0,
      announcements_read: 0,
      notice: `${nothing}, but 2 did in other series there. Set an earlier opened_from, or drop series.`,
    });
    expect(plainText(result)).toContain('but 2 did in other series there.');
    // What it advises works.
    expect(await search({ agencies: ['RX'] })).toMatchObject({ totalCount: 2 });

    const { notice } = await search({ ...input, opened_to: '2025-01-01' });
    expect(notice).toContain(`${nothing}, nor in other series there. Set an earlier opened_from.`);
    expect(notice).toContain('RX (Old Sailors Homes) is a retired code');
  });

  it('is left out of what an agency with too many has counted, which says so', async () => {
    archive.thin = true;
    archive.records = Array.from({ length: 10_001 }, (_, index) =>
      sparseAnnouncement({
        usajobsControlNumber: 1 + index,
        positionOpenDate: index < 4000 ? '2024-05-05' : '2025-05-05',
        ...(index < 10 ? TIDES : inSeries('0303')),
        ...TIDES_OFFICE,
      }),
    );
    const scope = { agencies: ['BIT'], opened_from: '2024-01-01', opened_to: '2025-12-31' };
    const whole = await search(scope);

    const result = await call({ ...scope, series: ['1300', '1360'], keywords: 'tide' });

    const data = dataOf<Data>(result);
    expect(data).toMatchObject({ status: 'too_broad', totalCount: 10_001 });
    expect(data.window_counts).toEqual(whole.window_counts);
    expect(data.window_counts?.map((one) => one.announcements)).toEqual([4000, 6001]);
    expect(data.window_counts?.[0]).not.toHaveProperty('series_code');
    expect(data.applied).toEqual(whole.applied);
    expect(data.applied).not.toHaveProperty('series');
    expect(data.notice).toBe(
      "This agency has 10,001 announcements in this window and one search reads at most 10,000. window_counts has the exact counts. The counts ignore series and keywords. They cover every series there, because USAJOBS can't count a group of series. Narrow it with single series in place of a group or a shorter window; the other filters don't reduce what has to be read.",
    );
    expect(plainText(result)).toContain(data.notice);
    // What it advises works.
    archive.thin = false;
    expect(await search({ ...scope, series: ['1360'] })).toMatchObject({
      status: 'complete',
      totalCount: 10,
    });
  });
});

describe('summary_limit', () => {
  const REDUCED = 'summary_limit 1001 was reduced to 1000, the most one call returns.';
  /** 12 announcements, each with an agency, a series, and pay of its own. */
  const apart = () =>
    Array.from({ length: 12 }, (_, index) =>
      sparseAnnouncement({
        usajobsControlNumber: 1 + index,
        hiringAgencyCode: `QX${String(index).padStart(2, '0')}`,
        ...inSeries(String(1000 + index)),
        payScale: 'GS',
        minimumGrade: '09',
        maximumGrade: String(20 + index),
        salaryType: 'Per Year',
        minimumSalary: 50_000,
        maximumSalary: 60_000,
      }),
    );
  const lengths = ({ agencies, pay, series }: Data) => [
    pay?.length,
    agencies?.length,
    series?.length,
  ];

  it('lengthens or shortens every list of the counts, on both surfaces', async () => {
    archive.records = apart();
    const input = { agencies: ['QX'] };
    expect(lengths(await search(input))).toEqual([12, 10, 10]);
    expect(lengths(await search({ ...input, summary_limit: 3 }))).toEqual([3, 3, 3]);

    const result = await call({ ...input, summary_limit: 12 });
    const data = dataOf<Data>(result);
    expect(lengths(data)).toEqual([12, 12, 12]);
    expect(data).not.toHaveProperty('notice');
    const printed = plainText(result);
    expect(printed).toContain('**Agencies (12 of 12)**');
    expect(printed).toContain('**Series (12 of 12)**');
    for (const { code: one } of data.series ?? []) expect(printed).toContain(`| ${one} |`);
  });

  it('is served at 1,000 with a word about it, or refused when the server is told to', async () => {
    archive.records = apart();
    const input = { agencies: ['QX'], summary_limit: 1001 };
    expect((await search(input)).notice).toBe(REDUCED);
    expect(await failed(input, strictTool)).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: { issues: [{ path: ['summary_limit'], maximum: 1000 }] },
    });
    const { properties } = z.toJSONSchema(searchHistoryTool.input, { io: 'input' });
    expect(properties?.summary_limit).toMatchObject({ type: 'integer', minimum: 1 });
    expect(properties?.summary_limit).not.toHaveProperty('maximum');
  });

  it('can change between pages, and does nothing on a later one', async () => {
    archive.records = apart();
    const first = await search({ agencies: ['QX'], summary_limit: 2, limit: 5 });
    const second = await search({
      agencies: ['QX'],
      summary_limit: 1001,
      cursor: first.next_cursor,
    });
    expect(numbersOf(second)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(lengths(second)).toEqual([undefined, undefined, undefined]);
    expect(second).not.toHaveProperty('notice');
    expect(first.applied).not.toHaveProperty('summary_limit');
  });
});

describe('the announcements', () => {
  it('say which can still be applied for', async () => {
    const status = (positionOpeningStatus: string | null) => ({ positionOpeningStatus });
    archive.records = listed(
      status('Accepting applications'),
      status(null),
      status('Job canceled'),
      { ...status('Accepting applications'), positionCloseDate: '2026-12-22' },
      { ...status('Accepting applications'), positionCloseDate: '2026-12-21' },
    );
    const { announcements } = await search({ series: ['1360'] });
    expect(announcements.map(({ open_now }) => open_now)).toEqual([true, true, false, true, false]);
  });

  it('that have not opened yet can not be applied for', async () => {
    archive.records = listed({ positionOpenDate: '2026-12-23' });
    const { announcements } = await search({ series: ['1360'], opened_to: '2026-12-31' });
    expect(announcements).toMatchObject([{ opens: '2026-12-23', open_now: false }]);
    // Not in the window that ends today.
    expect(await search({ series: ['1360'] })).toMatchObject({ announcements: [] });
  });

  it('put the places asked for first among the five a row shows', async () => {
    const cities = ['Albany', 'Boston', 'Concord', 'Dover', 'Easton', 'Fargo'].map((city) =>
      location(city, 'Georgia'),
    );
    archive.records = listed({ positionlocations: [...cities, location('Zigzag', 'Oregon')] });
    const [row] = (await search({ series: ['1360'], states: ['OR'] })).announcements;
    expect(row?.location_count).toBe(7);
    expect(row?.locations).toEqual([
      'Zigzag, Oregon',
      'Albany, Georgia',
      'Boston, Georgia',
      'Concord, Georgia',
      'Dover, Georgia',
    ]);
  });
});

describe('the notice', () => {
  const separate =
    'Army (AR), Navy (NV), and Air Force (AF) are filed as separate departments; add them to include their jobs.';
  const early =
    'Announcements before 2017 are stray records. Most announcements that closed before March 2017 are missing, so counts for earlier months and for 2017 as a whole are too low; from March 2017 on they are reliable.';

  it('puts all there is to say into one, and only the first page has what is about the scope', async () => {
    // The last has a date that is none, so it can't be read.
    archive.records = ['2026-12-14', '2026-12-14', '2026-12-14', '2026-12-1'].map(
      (positionOpenDate, index) =>
        announcement({
          usajobsControlNumber: 1 + index,
          hiringDepartmentCode: 'DD',
          positionOpenDate,
        }),
    );
    const input = { agencies: ['DOD'], opened_from: '2016-12-31' };

    const nothing = await search({ ...input, keywords: 'zebra', limit: 1001 });
    expect(nothing.notice).toBe(
      [
        'limit 1001 was reduced to 1000, the most one call returns.',
        '3 announcements were read and none passed the filters. Without keywords, 3 match.',
        '1 record could not be read and is missing from every count here.',
        early,
        separate,
      ].join(' '),
    );

    const first = await search({ ...input, limit: 1 });
    expect(first.notice).toBe(
      `1 record could not be read and is missing from every count here. ${early} ${separate}`,
    );
    const second = await search({ ...input, limit: 1, cursor: first.next_cursor });
    expect(second).not.toHaveProperty('notice');
    const third = await search({ ...input, limit: 1001, cursor: second.next_cursor });
    expect(third.notice).toBe('limit 1001 was reduced to 1000, the most one call returns.');
  });

  it('says what a grade in no pay plan left out, on both surfaces and the first page only', async () => {
    const graded = (payScale: string) => ({ payScale, minimumGrade: '13', maximumGrade: '13' });
    archive.records = listed(...['GS', 'SK', 'GS', 'ES', 'SK'].map(graded));
    const input = { series: ['1360'], grade_min: '13', limit: 1 };

    const result = await call(input);
    const first = dataOf<Data>(result);
    const second = await search({ ...input, cursor: first.next_cursor });

    const notice =
      'Grades were compared as GS, which left out 3 announcements in other pay plans: SK 2, ES 1. Pass pay_plan to compare theirs.';
    expect(first).toMatchObject({ totalCount: 2, could_not_compare: { grade: 3 }, notice });
    expect(plainText(result)).toContain(notice);
    expect(second).not.toHaveProperty('notice');
    for (const named of [{ grade_min: 'GS-13' }, { pay_plan: 'GS' }]) {
      expect(await search({ ...input, ...named })).not.toHaveProperty('notice');
    }
  });

  it('about the scope comes with one that is too large as well', async () => {
    archive.thin = true;
    archive.records = Array.from({ length: 10_001 }, (_, index) =>
      sparseAnnouncement({ usajobsControlNumber: 1 + index, hiringDepartmentCode: 'DD' }),
    );
    const { notice, status } = await search({ agencies: ['DD'], opened_from: '2016-12-31' });
    expect(status).toBe('too_broad');
    expect(notice?.endsWith(`has to be read. ${early} ${separate}`)).toBe(true);
  });

  it.each<Arguments>([
    { grade_min: '10', pay_plan: 'WG', states: ['OR'] },
    { grade_min: 'WG-10', states: ['OR'] },
    { keywords: 'moon', grade_max: '4' },
  ])('promises what the same call finds without the parameter: %o', async (filters) => {
    const graded = (payScale: string, grade: string, positionTitle = 'Tide Clerk') => ({
      ...OREGON,
      payScale,
      minimumGrade: grade,
      maximumGrade: grade,
      positionTitle,
    });
    archive.records = listed(
      graded('WG', '05'),
      graded('GS', '04'),
      graded('GS', '12'),
      graded('GS', '13', 'Moon Clerk'),
      { ...graded('WG', '10'), positionlocations: [location('Savannah', 'Georgia')] },
    );
    const input = { series: ['1360'], ...filters };
    const { notice = '', totalCount } = await search(input);
    expect(totalCount).toBe(0);
    const promised = [...notice.matchAll(/[Ww]ithout (\w+), (\d+)/g)];
    expect(promised).not.toEqual([]);
    for (const [phrase, param = '', count] of promised) {
      expect(input, phrase).toHaveProperty(param);
      const { [param]: _dropped, ...rest } = input as Arguments;
      expect((await search(rest)).totalCount, phrase).toBe(Number(count));
    }
  });
});

describe('the size of a page', () => {
  it('is 25 unless asked, and what was asked up to 1,000', async () => {
    archive.records = listed(...Array.from({ length: 1001 }, () => ({}))).map((record, index) => ({
      ...record,
      usajobsControlNumber: 1 + index,
    }));
    expect((await search({ series: ['1360'] })).announcements).toHaveLength(25);

    const most = await search({ series: ['1360'], limit: 1000 });
    expect(most.announcements).toHaveLength(1000);
    expect(most.totalCount).toBe(1001);
    expect(most).toHaveProperty('next_cursor');
    expect(most).not.toHaveProperty('notice');

    const more = await search({ series: ['1360'], limit: 1001 });
    expect(more.announcements).toHaveLength(1000);
    expect(more.notice).toBe('limit 1001 was reduced to 1000, the most one call returns.');
    const strict = await call({ series: ['1360'], limit: 1000 }, strictTool);
    expect(dataOf<Data>(strict).announcements).toHaveLength(1000);
  });

  it('is refused over the cap when the server is told to', async () => {
    expect(await failed({ series: ['1360'], limit: 1001 }, strictTool)).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: { issues: [{ path: ['limit'], maximum: 1000 }] },
    });
  });
});

describe('cursors', () => {
  const page = (input: Arguments, cursor: string | undefined) => search({ ...input, cursor });

  it('lead through every match once, whatever the page size, without the counts', async () => {
    archive.records = listed({}, {}, { positionOpenDate: '2024-04-04' }, {}, {});
    const input = { series: ['1360'] };
    const first = await search({ ...input, limit: 2 });
    const second = await page({ ...input, limit: 1 }, first.next_cursor);
    const third = await page(input, second.next_cursor);

    expect([first, second, third].map(numbersOf)).toEqual([[1000, 999], [997], [996, 998]]);
    expect(first).toMatchObject({ announcements_read: 5, by_year: { length: 4 } });
    for (const later of [second, third]) {
      expect(Object.keys(later).sort()).toEqual(
        [
          'announcements',
          'applied',
          'retrieved_at',
          'source',
          'status',
          'totalCount',
          ...(later === second ? ['next_cursor'] : []),
        ].sort(),
      );
      expect(later).toMatchObject({ status: 'complete', totalCount: 5, applied: first.applied });
    }
    expect(archive.requests).toHaveLength(1);
  });

  it('keep the dates of the first page past midnight in Washington', async () => {
    vi.setSystemTime(Date.parse('2027-01-01T04:59:00Z'));
    archive.records = listed({}, {}, {});
    const input = { series: ['1360'], limit: 1 };
    const first = await search(input);
    expect(first.applied).toMatchObject({ opened_from: '2023-01-01', opened_to: '2026-12-31' });

    vi.setSystemTime(Date.parse('2027-01-01T05:01:00Z'));
    const second = await page(input, first.next_cursor);
    const third = await page(input, second.next_cursor);

    expect([second, third].map(numbersOf)).toEqual([[999], [998]]);
    expect(third.applied).toEqual(first.applied);
    expect(archive.requests).toHaveLength(1);
    // Without one, the window moves on, and with the year its start does too.
    expect((await search(input)).applied).toMatchObject({
      opened_from: '2024-01-01',
      opened_to: '2027-01-01',
    });
  });

  it('go on in the right place after the pages were read again', async () => {
    const records = listed({}, {}, {}, {});
    archive.records = records;
    const input = { series: ['1360'], limit: 2 };
    const first = await search(input);
    expect(numbersOf(first)).toEqual([1000, 999]);

    // The last row of the page is gone, and a new one is on top.
    vi.setSystemTime(Date.now() + HOUR + MINUTE);
    archive.records = [
      ...records.filter(({ usajobsControlNumber }) => usajobsControlNumber !== 999),
      ...listed({ usajobsControlNumber: 2000 }),
    ];
    const second = await page(input, first.next_cursor);

    expect(archive.requests).toHaveLength(2);
    expect(numbersOf(second)).toEqual([998, 997]);
    expect(second.totalCount).toBe(4);
    expect(second.retrieved_at > first.retrieved_at).toBe(true);
  });

  it('past the last row bring an empty page that says so', async () => {
    const records = listed({}, {});
    archive.records = records;
    const input = { series: ['1360'], limit: 1 };
    const { next_cursor: cursor } = await search(input);
    vi.setSystemTime(Date.now() + HOUR + MINUTE);
    archive.records = records.slice(0, 1);

    const { announcements, notice, totalCount, ...rest } = await page(input, cursor);
    expect(announcements).toEqual([]);
    expect(totalCount).toBe(1);
    expect(notice).toBe('This cursor is past the last match.');
    expect(rest).not.toHaveProperty('by_year');
    expect(rest).not.toHaveProperty('next_cursor');
  });

  it('hold for the same filters in other words and another order', async () => {
    archive.records = [1, 2, 3].map((usajobsControlNumber) =>
      announcement({ usajobsControlNumber, ...inSeries('1360', '0610') }),
    );
    const { next_cursor: cursor } = await search({
      series: ['1360', 'Nurse'],
      agencies: ['QX', 'BIT'],
      states: ['OR', 'WA'],
      grade_min: '9',
      limit: 1,
    });
    const next = await search({
      series: '610, Oceanography',
      agencies: 'Bureau of Imaginary Tides, DIVA',
      states: 'Washington, Oregon',
      pay_plan: 'gs',
      grade_min: '9',
      limit: 5,
      cursor,
    });
    expect(numbersOf(next)).toEqual([2, 1]);
  });

  it.each<[string, Arguments]>([
    ['another series', { series: ['0303'] }],
    ['an agency', { agencies: ['BIT'] }],
    ['keywords', { keywords: 'tide' }],
    ['a state', { states: ['OR'] }],
    ['a city', { city: 'Astoria' }],
    ['a grade', { grade_max: '15' }],
    // The dates the cursor has, but typed this time.
    ['its first day', { opened_from: '2023-01-01' }],
    ['its last day', { opened_to: '2026-12-22' }],
  ])('do not carry over to a call with %s', async (_, input) => {
    archive.records = listed({}, {});
    const { next_cursor: cursor } = await search({ series: ['1360'], limit: 1 });
    expect(await failed({ series: ['1360'], ...input, cursor })).toMatchObject({
      message: 'This cursor was made by a different query.',
      data: { reason: 'invalid_cursor' },
    });
  });

  it('do not carry over from a search of openings', async () => {
    archive.records = listed(openTo('The public'), openTo('The public'));
    const input = { series: ['1360'] };
    const openings = await settle(runToolContract(searchOpeningsTool, { ...input, limit: 1 }));
    if (openings.status === 'rejected') throw openings.reason;
    const { next_cursor: cursor } = dataOf<{ next_cursor: string }>(openings.value);
    expect(cursor).toBeTypeOf('string');
    expect(await failed({ ...input, cursor })).toMatchObject({
      message: 'This cursor was made by a different query.',
    });
  });
});

describe('errors', () => {
  /** The calls that are wrong in themselves. Those of a slow or failing USAJOBS have a file of their own. */
  const cases: [reason: string, input: Arguments, message: string | RegExp][] = [
    [
      'too_many_scopes',
      { series: ['1360', '0610', '0303'], agencies: ['BIT', 'HLA'] },
      'The series and agencies make 6 combinations, and one call reads at most 5.',
    ],
    [
      'too_many_scopes',
      { agencies: ['BIT', 'HLA', 'PPB', 'KSB', 'AR', 'NV'] },
      /make 6 combinations/,
    ],
    [
      'scope_required',
      { series: ['1300'] },
      "USAJOBS can't be asked for a group of series by itself, so 1300 needs an agency beside it.",
    ],
    // The single series could be read, but only without what else was asked for.
    [
      'scope_required',
      { series: ['2210', 'GS-13xx'], keywords: 'tide', opened_from: '2026-12-01' },
      "USAJOBS can't be asked for a group of series by itself, so 1300 needs an agency beside it.",
    ],
    [
      'scope_required',
      { series: ['1300', '0300', '0600'], agencies: [] },
      "USAJOBS can't be asked for a group of series by itself, so 1300, 0300, and 0600 need an agency beside them.",
    ],
    [
      'invalid_date_range',
      { series: ['1360'], opened_from: '2025-02-02', opened_to: '2025-02-01' },
      'opened_from (2025-02-02) is after opened_to (2025-02-01).',
    ],
    [
      // The one date given is fine by itself.
      'invalid_date_range',
      { series: ['1360'], opened_from: '2026-12-23' },
      'opened_from (2026-12-23) is after opened_to (2026-12-22).',
    ],
    [
      'unknown_agency',
      { agencies: ['BIT', 'OII'] },
      '"OII" names 2 agencies: QXIG Office of Invented Inspections (Department of Invented Affairs); ZPIG Office of Invented Inspections (Pretend Postal Board).',
    ],
    ['unknown_agency', { agencies: ['Ministry of Tides'] }, /^No agency matches "Ministry of T/],
    ['unknown_series', { series: ['nurse zebra'] }, /^No series matches "nurse zebra"\. Closest/],
    ['unknown_pay_plan', { series: ['1360'], pay_plan: 'wage' }, /^No pay plan matches "wage"/],
    [
      'mixed_pay_plans',
      { series: ['1360'], pay_plan: 'GS', grade_min: 'WG-10' },
      'This call names more than one pay plan: GS, WG. Grades compare only within one.',
    ],
    [
      'unknown_state',
      { series: ['1360'], states: ['OR', 'Ontario'] },
      /^No state matches "Ontario"/,
    ],
    ['invalid_cursor', { series: ['1360'], cursor: 'abc' }, 'This cursor cannot be read.'],
  ];
  const declared = searchHistoryTool.errors ?? [];

  it.each(cases)('%s: %o', async (reason, input, message) => {
    const contract = declared.find((one) => one.reason === reason);

    const error = await failed(input);

    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason, retryable: false, recovery: { hint: contract?.recovery } },
    });
    expect(error.message).toMatch(message);
    expect(archive.requests).toEqual([]);
  });

  it.each<[Arguments, string]>(MISSES_WITHOUT_CANDIDATES)(
    'send nobody to candidates that are not there: %o',
    async (input, hint) => {
      const { data } = await failed(input);
      expect(data).toMatchObject({ candidates: [], recovery: { hint } });
    },
  );

  it('too_many_values: when a list comes to more than it takes', async () => {
    codeLists.instead = (list) =>
      list === 'occupationalseries' ? json(codeListBody(TOO_MANY_SERIES)) : undefined;
    const contract = declared.find((one) => one.reason === 'too_many_values');

    expect(await failed(TOO_MANY_IN_TWO.input)).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: TOO_MANY_IN_TWO.message,
      data: {
        reason: 'too_many_values',
        retryable: false,
        recovery: { hint: contract?.recovery },
      },
    });
    expect(archive.requests).toEqual([]);
  });

  it.each(['series', 'agencies', 'states'])(
    'say how many values fit when %s has more, before anything is read',
    async (list) => {
      const { code: kind, message } = await failed({
        series: ['1360'],
        [list]: Array(61).fill('AR'),
      });
      expect(kind).toBe(JsonRpcErrorCode.InvalidParams);
      expect(message).toContain(
        'A list takes at most 60 values. Make a separate call for the rest.',
      );
      expect(codeLists.requests).toEqual([]);
    },
  );

  it('are all raised, here or by a slow or failing USAJOBS', () => {
    const elsewhere = ['history_incomplete', 'upstream_unavailable'];
    const raised = new Set([...cases.map(([reason]) => reason), 'too_many_values', ...elsewhere]);
    expect([...raised].sort()).toEqual(declared.map(({ reason }) => reason).sort());
  });

  it.each([
    ['OT', 'Other Agencies and Independent Organizations'],
    ['LL', 'Invented Legislative Offices'],
    ['EOP', 'Invented Executive Offices'],
  ])('offer the members of the group %s, by its code and its name', async (Code, name) => {
    const agency = (own: string, Value: string, ParentCode = '') =>
      code({ Code: own, Value, ParentCode });
    codeLists.instead = (list) =>
      list === 'agencysubelements'
        ? json(
            codeListBody([
              ...AGENCIES,
              agency('LL', 'Invented Legislative Offices'),
              agency('EOP', 'Invented Executive Offices'),
              agency('ZZ01', 'First Member', Code),
              agency('ZZ02', 'Second Member', Code),
              { ...agency('ZZ03', 'Retired Member', Code), IsDisabled: 'Yes' },
            ]),
          )
        : undefined;
    for (const typed of [Code, name]) {
      const { data, message } = await failed({ agencies: ['BIT', typed] });
      expect(data).toMatchObject({ reason: 'unknown_agency', input: typed });
      expect(data.candidates).toEqual(
        expect.arrayContaining([
          { code: 'ZZ01', label: 'First Member' },
          { code: 'ZZ02', label: 'Second Member' },
        ]),
      );
      expect(message).toContain('ZZ01 First Member; ZZ02 Second Member');
      expect(message).not.toContain('Retired');
    }
    expect(archive.requests).toEqual([]);
  });

  it('come before the whole government is counted when no scope is given', async () => {
    expect(await failed({ states: ['Ontario'] })).toMatchObject({
      data: { reason: 'unknown_state' },
    });
    expect(await failed({ opened_from: '2027-02-02' })).toMatchObject({
      data: { reason: 'invalid_date_range' },
    });
    expect(archive.requests).toEqual([]);
  });

  it('do not meet five combinations, or a window of one day', async () => {
    archive.records = ['2026-12-13', '2026-12-14', '2026-12-15'].flatMap((positionOpenDate) =>
      listed({ positionOpenDate, usajobsControlNumber: Number(positionOpenDate.slice(-2)) }),
    );
    const data = await search({
      series: ['1360', '0610', '0303', '1550', '2210'],
      agencies: ['DIVA'],
      opened_from: '2026-12-14',
      opened_to: '2026-12-14',
    });
    expect(archive.requests).toHaveLength(5);
    expect(numbersOf(data)).toEqual([14]);
  });

  it('count a combination once, under whatever names it comes', async () => {
    const { applied } = await search({
      series: ['1360', 'oceanography', '610', 'Nurse', '0303'],
      agencies: ['BIT', 'QXTB', 'Bureau of Imaginary Tides'],
    });
    expect(applied.agencies).toEqual(['QXTB Bureau of Imaginary Tides']);
    expect(archive.requests.map(({ query }) => query.PositionSeries).sort()).toEqual([
      '0303',
      '0610',
      '1360',
    ]);
  });
});
