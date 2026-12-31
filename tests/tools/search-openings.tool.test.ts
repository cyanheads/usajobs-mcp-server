/**
 * @fileoverview Tests for `usajobs_search_openings` with a listing at hand: both surfaces of a
 * result, how inputs are read, what is said about the filters, pages, and every way a call can
 * be wrong.
 * @module tests/tools/search-openings.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildSearchOpeningsTool,
  searchOpeningsTool,
} from '@/mcp-server/tools/definitions/search-openings.tool.js';
import { disposeTextStore, initTextStore } from '@/services/openings/text-store.js';
import { inSeries, location, openTo } from '../helpers/announcements.js';
import {
  MISSES_WITHOUT_CANDIDATES,
  TOO_MANY_IN_TWO,
  TOO_MANY_SERIES,
} from '../helpers/filter-codes.js';
import { HOUR, NOON } from '../helpers/openings.js';
import { AGENCIES, useServices } from '../helpers/services.js';
import { dataOf, errorIn, leavesOf, plainText } from '../helpers/tool-result.js';
import { ANNOUNCEMENT_TEXT, json, text } from '../helpers/upstream.js';
import {
  type AnnouncementRecord,
  announcement,
  code,
  codeListBody,
  sparseAnnouncement,
} from '../helpers/usajobs-records.js';

const services = useServices();
const { archive, codeLists, finishLoading, hold, settle } = services;

const strictTool = buildSearchOpeningsTool({ clampLimits: false });

type Data = z.infer<typeof searchOpeningsTool.output> & {
  applied: Record<string, unknown>;
  as_of: string;
  notice?: string;
  source: string;
  totalCount: number;
};

/** The arguments as a client sends them, whatever their form. */
type Arguments = Record<string, unknown>;

async function call(input: Arguments, tool = searchOpeningsTool) {
  const result = await settle(runToolContract(tool, input as z.input<typeof tool.input>));
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}
const search = async (input: Arguments = {}) => dataOf<Data>(await call(input));
const failed = async (input: Arguments, tool = searchOpeningsTool) =>
  errorIn(await call(input, tool));

const numbersOf = ({ announcements }: Data) =>
  announcements.map(({ control_number }) => Number(control_number));

const PUBLIC = openTo('The public');
const VETERANS = openTo('Veterans');
const INTERNAL = openTo('Internal to an agency');

/** Records numbered from 1, the first posted last, so that they come back in this order. */
const listed = (...records: Partial<AnnouncementRecord>[]) =>
  records.map((record, index) =>
    sparseAnnouncement({ usajobsControlNumber: 1000 - index, ...PUBLIC, ...record }),
  );
const at = (index: number) => 1000 - index;
/** The three things a job says of itself that `supervisory`, `travel_max`, and `service_types` read. */
const onTerms = (supervisoryStatus: string, travelRequirement: string, serviceType: string) => ({
  supervisoryStatus,
  travelRequirement,
  serviceType,
});

const SOURCE =
  'USAJOBS (https://www.usajobs.gov), US Office of Personnel Management. Unofficial service, not endorsed by OPM.';

describe('both surfaces', () => {
  beforeEach(() => {
    initTextStore(services.client);
  });
  afterEach(disposeTextStore);
  /** How the text prints a value. */
  const shown = (path: string, value: unknown) => {
    if (typeof value === 'boolean') return value ? 'yes' : 'no';
    if (typeof value !== 'number' || !/^announcements.*salary/.test(path)) return String(value);
    return `$${value.toLocaleString('en-US')}`;
  };

  it('carry the same data, with every field in use', async () => {
    const oregon = { positionlocations: [location('Astoria', 'Oregon')] };
    const negotiable = { positionlocations: [location('Location Negotiable', null)] };
    const fits = { payScale: 'GS', maximumSalary: 99_000, salaryType: 'Per Year' };
    const lead = (index: number, record: Partial<AnnouncementRecord> = {}) =>
      announcement({
        usajobsControlNumber: 910000000 + index,
        supervisoryStatus: 'Y',
        ...record,
      });
    await hold([
      lead(1, {
        positionTitle: 'Tide *Clerk* [senior] | <b>A&B</b> `x` _y_',
        positionCloseDate: '2027-01-02',
        salaryType: 'Per Hour',
        minimumSalary: 41,
        maximumSalary: 52,
        ...openTo('The public', 'Moon | walkers'),
      }),
      lead(2, VETERANS),
      lead(3),
      lead(4, negotiable),
      lead(5, { ...oregon, ...fits, payScale: 'WG' }),
      lead(6, { ...oregon, ...fits, salaryType: 'Per Day' }),
      lead(7, { ...oregon, hiringAgencyCode: null }),
      lead(8, { supervisoryStatus: null }),
      lead(9, { travelRequirement: null }),
      lead(10, { serviceType: null }),
    ]);

    const result = await call({
      keywords: 'tide',
      agencies: ['BIT'],
      states: ['OR'],
      grade_min: '9',
      salary_min: 50_000,
      supervisory: true,
      travel_max: '50',
      service_types: ['competitive'],
      hiring_paths: ['graduates'],
      limit: 1,
      sort: 'closing_soon',
    });

    const data = dataOf<Data>(result);
    expect(data).toMatchObject({
      totalCount: 2,
      as_of: '2026-12-22T17:00:00.000Z',
      source: SOURCE,
      limited_to_others: { count: 1, by_path: [{ code: 'vet', count: 1 }] },
      could_not_compare: {
        agency: 1,
        location: 1,
        grade: 1,
        salary: 1,
        supervisory: 1,
        travel: 1,
        service_type: 1,
      },
    });
    const subjects = searchOpeningsTool.output.shape.could_not_compare.unwrap().shape;
    expect(Object.keys(data.could_not_compare ?? {}).sort()).toEqual(Object.keys(subjects).sort());
    // Nothing the tool can return is missing here, so nothing escapes the comparison below.
    const paths = new Set(leavesOf(data).map(([path]) => path));
    services.upstream.serve(
      ANNOUNCEMENT_TEXT,
      () => true,
      json({
        data: archive.records.map(({ usajobsControlNumber }) => ({
          usajobsControlNumber,
          summary: 'Local housing',
        })),
      }),
    );
    const phrase = await call({ agencies: ['BIT'], text_phrase: 'housing', limit: 1 });
    const withText = dataOf<Data>(phrase);
    expect(withText.announcements[0]?.text_matches).toEqual([
      { section: 'summary', excerpt: 'Local housing' },
    ]);
    const rendered = plainText(phrase);
    for (const [path, value] of leavesOf(withText)) {
      paths.add(path);
      expect(rendered, path).toContain(shown(path, value));
    }
    const { announcements, ...others } = searchOpeningsTool.output.shape;
    for (const field of Object.keys(others)) expect(data).toHaveProperty(field);
    for (const field of Object.keys(announcements.element.shape)) {
      expect(
        [...paths].filter((path) => path.startsWith(`announcements[].${field}`)),
        field,
      ).not.toEqual([]);
    }
    expect(paths).toContain('announcements[].series[].name');
    expect(paths).toContain('notice');

    const printed = plainText(result);
    for (const [path, value] of leavesOf(data)) {
      expect(printed, path).toContain(shown(path, value));
    }
    // Small numbers turn up anywhere, so these are read with their labels.
    expect(printed).toContain('- Limited to other groups: 1 (vet 1)');
    expect(printed).toMatch(/^- Could not compare: (?:[a-z_]+ 1(?:; |$)){7}$/m);
    expect(printed).toMatch(/ \| Supervisory: yes \| Travel: Occasional travel \| /);
    expect(printed).toContain(
      '- Related series: 0303 Miscellaneous Clerk And Assistant (matches 2, openings without keywords 2); 1360 Oceanography (matches 2, openings without keywords 2)',
    );
    expect(printed).toContain('**2 total**');
  });

  it('carry the same data for the sparsest row, and call an absent field absent', async () => {
    await hold(listed({ hiringpaths: null }));
    const result = await call({ hiring_paths: 'any' });
    const data = dataOf<Data>(result);

    expect(data.announcements).toEqual([
      {
        control_number: '1000',
        title: 'Tide Table Clerk',
        url: 'https://www.usajobs.gov/job/1000',
        agency: 'Department of Invented Affairs',
        department: 'Department of Invented Affairs',
        department_code: 'QX',
        series: [],
        open_to: [],
        matched_paths: [],
        locations: [],
        location_count: 0,
        remote: false,
        opens: '2026-12-14',
        closes: '2027-01-08',
      },
    ]);
    const printed = plainText(result);
    for (const [path, value] of leavesOf(data)) {
      expect(printed, path).toContain(shown(path, value));
    }
    expect(printed).not.toMatch(/undefined|null|NaN/);
  });

  it('say what an empty result is about', async () => {
    await hold(listed({}, VETERANS));
    const result = await call({ keywords: 'zebra' });

    expect(dataOf<Data>(result)).toEqual({
      announcements: [],
      limited_to_others: { count: 0, by_path: [] },
      totalCount: 0,
      as_of: '2026-12-22T17:00:00.000Z',
      source: SOURCE,
      applied: { hiring_paths: ['public'], keywords: 'zebra', sort: 'newest' },
      notice: 'Nothing matched. Without keywords, 1 matches.',
    });
    const printed = plainText(result);
    expect(printed).toContain('No announcements.');
    expect(printed).toContain('Limited to other groups: 0');
    expect(printed).toContain('Nothing matched. Without keywords, 1 matches.');
    expect(printed).toContain('keywords: zebra');
    expect(printed).toContain('2026-12-22T17:00:00.000Z');
  });

  it('say the same of a page under the cap', async () => {
    await hold(listed({}, {}, {}));
    const data = await search({ limit: 5 });
    expect(data).toMatchObject({
      totalCount: 3,
      source: SOURCE,
      as_of: '2026-12-22T17:00:00.000Z',
    });
    expect(numbersOf(data)).toEqual([at(0), at(1), at(2)]);
    expect(data).not.toHaveProperty('next_cursor');
    expect(data).not.toHaveProperty('notice');
  });
});

describe('applied', () => {
  it('has the group and the order when nothing was asked for', async () => {
    await hold(listed({}));
    expect((await search()).applied).toEqual({ hiring_paths: ['public'], sort: 'newest' });
  });

  it('has every filter as it was understood', async () => {
    await hold(listed({}));
    const { applied } = await search({
      hiring_paths: ['Veterans', 'Military spouse'],
      current_agency: 'Bureau of Imaginary Tides',
      keywords: '  moon tide ',
      series: ['computer science', 303],
      agencies: ['diva', 'PPB'],
      states: ['or', 'Washington DC'],
      city: 'Astoria',
      country: 'USA',
      remote: true,
      pay_plan: 'wg',
      grade_min: 'WG-12',
      grade_max: '9',
      salary_min: 0,
      appointment_types: ['Temporary promotion'],
      work_schedules: ['full time'],
      clearances: ['Q Access Authorization', 'top_secret'],
      supervisory: false,
      travel_max: '25% or less',
      service_types: ['SES', 'Excepted service'],
      opened_since: '2026-12-01',
      closes_by: '2027-02-01',
      sort: 'Closing soon',
    });
    expect(applied).toEqual({
      hiring_paths: ['public', 'vet', 'mspouse'],
      current_agency: 'QXTB Bureau of Imaginary Tides',
      keywords: 'moon tide',
      series: ['1550 Computer Science', '0303 Miscellaneous Clerk And Assistant'],
      agencies: ['QX Department of Invented Affairs', 'ZP00 Pretend Postal Board'],
      states: ['OR Oregon', 'DC District of Columbia'],
      city: 'Astoria',
      country: 'USA',
      remote: true,
      pay_plan: 'WG Nonsupervisory Pay Schedules - Federal Wage System',
      grade_min: '9',
      grade_max: '12',
      salary_min: 0,
      appointment_types: ['temporary-promotion'],
      work_schedules: ['full-time'],
      clearances: ['q', 'top-secret'],
      supervisory: false,
      travel_max: '25',
      service_types: ['senior-executive', 'excepted'],
      opened_since: '2026-12-01',
      closes_by: '2027-02-01',
      sort: 'closing_soon',
    });
  });

  it('names the pay plan that a grade was taken to be in', async () => {
    await hold(listed({}));
    expect((await search({ grade_min: '09' })).applied).toMatchObject({
      pay_plan: 'GS',
      grade_min: '09',
    });
    expect((await search({ grade_max: 'WG-10' })).applied).toMatchObject({
      pay_plan: 'WG Nonsupervisory Pay Schedules - Federal Wage System',
      grade_max: '10',
    });
    expect((await search({ states: 'OR' })).applied).not.toHaveProperty('pay_plan');
  });

  it.each<[Arguments, string[] | undefined]>([
    [{ hiring_paths: ['vet'] }, ['public', 'vet']],
    [{ hiring_paths: ['public'] }, ['public']],
    [{ hiring_paths: ['vet', 'any'] }, ['any']],
    [{ hiring_paths: ['vet'], targeted_only: true }, ['vet']],
    [{ hiring_paths: ['public', 'vet'], targeted_only: true }, ['vet']],
    [{ hiring_paths: ['any'], targeted_only: true }, ['any']],
    [{ current_agency: 'BIT', targeted_only: true }, undefined],
    [{ current_agency: 'BIT' }, ['public']],
  ])('lists the groups of %o', async (input, groups) => {
    await hold(listed({}));
    const { applied } = await search(input);
    expect(applied.hiring_paths).toEqual(groups);
    expect(applied.targeted_only).toBe(input.targeted_only);
  });
});

describe('inputs', () => {
  it('count as unset when blank', async () => {
    await hold(listed({}, {}));
    const data = await search({
      hiring_paths: '',
      current_agency: ' ',
      keywords: '*',
      series: [],
      agencies: ['', ' '],
      states: '  ',
      city: '-',
      country: '',
      pay_plan: '',
      grade_min: ' ',
      grade_max: '',
      appointment_types: [''],
      work_schedules: '',
      clearances: null,
      supervisory: null,
      travel_max: ' ',
      service_types: [''],
      opened_since: '',
      closes_by: ' ',
      sort: '',
      cursor: '',
    });
    expect(data).toMatchObject({ totalCount: 2 });
    expect(data.applied).toEqual({ hiring_paths: ['public'], sort: 'newest' });
  });

  it.each<[Arguments, Record<string, string[]>]>([
    [{ hiring_paths: 'VET' }, { hiring_paths: ['public', 'vet'] }],
    [{ hiring_paths: 'Veterans, students' }, { hiring_paths: ['public', 'vet', 'student'] }],
    [
      { hiring_paths: 'Career transition (CTAP, ICTAP, RPL)' },
      { hiring_paths: ['public', 'fed-transition'] },
    ],
    [{ hiring_paths: '["vet","ses"]' }, { hiring_paths: ['public', 'vet', 'ses'] }],
    [{ series: 610 }, { series: ['0610 Nurse'] }],
    [{ series: '610, Computer Science' }, { series: ['0610 Nurse', '1550 Computer Science'] }],
    [{ series: ['610', '0610', 'nurse'] }, { series: ['0610 Nurse'] }],
    [
      { agencies: 'BIT, HLA' },
      { agencies: ['QXTB Bureau of Imaginary Tides', 'QXHB Harbor Lights Administration'] },
    ],
    [{ states: 'OR' }, { states: ['OR Oregon'] }],
    [{ states: 'Oregon, GA' }, { states: ['OR Oregon', 'GA Georgia'] }],
    [{ states: 'Washington, DC' }, { states: ['DC District of Columbia'] }],
    [{ appointment_types: 'Term, detail' }, { appointment_types: ['term', 'detail'] }],
    [{ work_schedules: 'Part Time' }, { work_schedules: ['part-time'] }],
    [{ clearances: 'SCI,secret' }, { clearances: ['sci', 'secret'] }],
    [
      { service_types: 'Competitive Service, SES' },
      { service_types: ['competitive', 'senior-executive'] },
    ],
    [
      { service_types: ['Senior Executive', 'Senior Executive Service'] },
      { service_types: ['senior-executive'] },
    ],
    [
      { agencies: 'BIT, PPB; Harbor Lights Administration' },
      {
        agencies: [
          'QXTB Bureau of Imaginary Tides',
          'ZP00 Pretend Postal Board',
          'QXHB Harbor Lights Administration',
        ],
      },
    ],
    [{ city: 'Astoria, OR; Reykjavik' }, { city: ['Astoria, OR', 'Reykjavik'] }],
  ])('read %o as the list it means', async (input, lists) => {
    await hold(listed({}));
    expect((await search(input)).applied).toMatchObject(lists);
  });

  it('take every list back as the text prints it', async () => {
    await hold(listed({}));
    const lists = {
      hiring_paths: ['public', 'vet', 'fed-transition'],
      series: ['1550', '0610'],
      agencies: ['BIT', 'PPB'],
      states: ['OR', 'DC'],
      city: ['Astoria, OR', 'Pentagon, Arlington'],
      appointment_types: ['term', 'temporary-promotion'],
      work_schedules: ['full-time', 'job-sharing'],
      clearances: ['q', 'top-secret'],
      service_types: ['excepted', 'senior-executive'],
    };
    const result = await call(lists);
    const { applied } = dataOf<Data>(result);
    const printed = Object.fromEntries(
      Object.keys(lists).map((name) => {
        const [, text = ''] = plainText(result).match(new RegExp(`^- ${name}: (.+)$`, 'm')) ?? [];
        expect(text, name).toContain('; ');
        return [name, text];
      }),
    );
    expect(printed.series).toBe('1550 Computer Science; 0610 Nurse');
    expect((await search(printed)).applied).toEqual(applied);
  });

  it.each<[Arguments, (string | number)[]]>([
    [{ keywords: '***' }, ['keywords']],
    [{ country: '--' }, ['country']],
    [{ city: '?!' }, ['city']],
    [{ city: ['Astoria', '*'] }, ['city', 1]],
  ])(
    'refuse words with nothing to compare, instead of finding every job: %o',
    async (input, path) => {
      const message =
        'There is no letter or digit here to look for. Give a word, or leave this out to search without it.';
      const error = await failed(input);
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.InvalidParams,
        data: { reason: 'invalid_arguments', issues: [{ path, message }] },
      });
      expect(error.message).toContain(`${path.join('.')}: ${message}`);
    },
  );

  it.each<[string, Arguments, string]>([
    ['the internal path', { hiring_paths: ['fed-internal-search'] }, 'hiring_paths'],
    ['the internal path by its label', { hiring_paths: 'Internal to an agency' }, 'hiring_paths'],
    ['custom announcements', { hiring_paths: ['custom'] }, 'hiring_paths'],
    ['an unfamiliar group', { hiring_paths: ['vet', 'astronauts'] }, 'hiring_paths'],
    ['an unfamiliar order', { sort: 'oldest' }, 'sort'],
    ['a day that does not exist', { opened_since: '2026-02-30' }, 'opened_since'],
    ['another form of date', { closes_by: '01/08/2027' }, 'closes_by'],
    ['pay below nothing', { salary_min: -1 }, 'salary_min'],
    ['a range where one grade belongs', { grade_min: 'GS-12/13' }, 'grade_min'],
    ['a grade that is a word', { grade_max: 'entry' }, 'grade_max'],
    ['an empty page', { limit: 0 }, 'limit'],
    ['half a row', { limit: 1.5 }, 'limit'],
    ['more text than any name has', { city: 'x'.repeat(201) }, 'city'],
    ['a cursor longer than any', { cursor: 'x'.repeat(513) }, 'cursor'],
  ])('are refused for %s', async (_, input, field) => {
    const error = await failed(input);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: { issues: [{ path: expect.arrayContaining([field]) }] },
    });
    expect(error.message).toContain(field);
  });

  it.each(['GS-12/13', '12-13', '7/9', 'GS 12 to 13', 'GS-12+', '12.0', '1,2', 'entry', 'SES'])(
    'say how to give a range of grades when one is %s',
    async (grade) => {
      const { message } = await failed({ grade_min: grade });
      expect(message).toContain(
        'grade_min: Give one grade: one or two digits or letters, alone or behind a pay plan, such as 12, GS-12, or AA. For a range, put the lowest in grade_min and the highest in grade_max.',
      );
    },
  );

  it('take a grade in any of its forms, a number too', async () => {
    await hold(listed({}));
    for (const grade of [12, '12', ' gs-12 ', 'WG 10', 'AA']) {
      expect(await search({ grade_min: grade })).toHaveProperty('applied.grade_min');
    }
  });

  it.each<[unknown, string]>([
    ['Not required', 'not-required'],
    ['none', 'not-required'],
    ['no travel', 'not-required'],
    ['0', 'not-required'],
    [0, 'not-required'],
    ['Occasional travel', 'occasional'],
    ['25% or less', '25'],
    ['25%', '25'],
    [25, '25'],
    ['50% or less', '50'],
    [75, '75'],
  ])('take %j for the most travel as %s', async (sent, travel_max) => {
    await hold(listed({}));
    expect((await search({ travel_max: sent })).applied).toMatchObject({ travel_max });
  });

  it.each(['76% or greater', '50% or greater', 30, '30', 100, true])(
    'list the levels when the most travel is %j',
    async (travel_max) => {
      const { message } = await failed({ travel_max });
      expect(message).toContain('travel_max: ');
      expect(message).toContain('"not-required"|"occasional"|"25"|"50"|"75"');
    },
  );

  it.each([
    'fed-internal-search',
    'Fed Internal Search',
    'Internal to an agency',
    'Internal to an agency - appears on USAJOBS',
  ])('say how to ask for jobs internal to an agency when they are named: %s', async (path) => {
    const { data, message } = await failed({ hiring_paths: ['vet', path] });
    const advice =
      'fed-internal-search is not a value of hiring_paths. Pass the agency the applicant works for as current_agency.';
    expect(message).toContain(`hiring_paths.1: ${advice}`);
    expect(data.recovery?.hint).toContain(advice);
  });

  it('say that custom announcements are left out, which rows of history can name', async () => {
    const { message } = await failed({ hiring_paths: 'Custom announcement' });
    expect(message).toContain(
      'custom is not a value of hiring_paths. Custom announcements are not public vacancies, and this search leaves them out.',
    );
  });

  it('offer the groups that can be asked for when one is unfamiliar', async () => {
    const { message } = await failed({ hiring_paths: ['astronauts'] });
    for (const group of ['public', 'vet', 'fed-competitive', 'special-authorities', 'any']) {
      expect(message).toContain(`"${group}"`);
    }
    expect(message).not.toContain('"fed-internal-search"');
    expect(message).not.toContain('"custom"');
  });

  it('advertise every filter as one flat object that needs nothing', () => {
    const schema = z.toJSONSchema(searchOpeningsTool.input, { io: 'input' });
    expect(schema.type).toBe('object');
    expect(schema.required).toBeUndefined();
    expect(schema.properties?.hiring_paths).toMatchObject({ type: 'array' });
    expect(schema.properties?.sort).toMatchObject({
      enum: ['newest', 'closing_soon', 'salary'],
      default: 'newest',
    });
    expect(schema.properties?.supervisory).toMatchObject({ type: 'boolean' });
    expect(schema.properties?.supervisory).not.toHaveProperty('default');
    expect(schema.properties?.travel_max).toMatchObject({
      type: 'string',
      enum: ['not-required', 'occasional', '25', '50', '75'],
    });
    expect(schema.properties?.service_types).toMatchObject({
      type: 'array',
      items: { enum: ['competitive', 'excepted', 'senior-executive'] },
    });
  });
});

describe('matching', () => {
  it("adds jobs internal to the applicant's department, filed under its 00 or not", async () => {
    await hold(
      listed(
        { ...INTERNAL, hiringAgencyCode: 'ZP01', hiringDepartmentCode: 'ZP' },
        { ...INTERNAL, hiringAgencyCode: 'QXTB' },
        { ...INTERNAL, hiringAgencyCode: 'QX00' },
        { ...INTERNAL, hiringAgencyCode: null },
      ),
    );
    expect(numbersOf(await search({ current_agency: 'PPB' }))).toEqual([at(0)]);
    expect(numbersOf(await search({ current_agency: 'QX00' }))).toEqual([at(2)]);
    expect(numbersOf(await search({ current_agency: 'DIVA' }))).toEqual([at(1), at(2), at(3)]);
    expect(await search()).toMatchObject({
      totalCount: 0,
      limited_to_others: { count: 4, by_path: [{ code: 'fed-internal-search', count: 4 }] },
    });
  });

  it('finds the members of a group of agencies by its name', async () => {
    const grouped = { hiringDepartmentName: 'Other Agencies and Independent Organizations' };
    await hold(
      listed({ ...grouped, hiringDepartmentCode: 'KS', hiringAgencyCode: 'KS00' }, grouped, {}),
    );
    expect(numbersOf(await search({ agencies: ['OT'] }))).toEqual([at(0), at(1)]);
    expect(numbersOf(await search({ agencies: ['KSB'] }))).toEqual([at(0)]);
  });

  it('puts the places asked for first among the five a row shows', async () => {
    const cities = ['Albany', 'Boston', 'Concord', 'Dover', 'Easton', 'Fargo'].map((city) =>
      location(city, 'Georgia'),
    );
    await hold(listed({ positionlocations: [...cities, location('Zigzag', 'Oregon')] }));
    const [row] = (await search({ states: ['OR'] })).announcements;
    expect(row).toMatchObject({
      location_count: 7,
      locations: [
        'Zigzag, Oregon',
        'Albany, Georgia',
        'Boston, Georgia',
        'Concord, Georgia',
        'Dover, Georgia',
      ],
    });
    const [unfiltered] = (await search()).announcements;
    expect(unfiltered?.locations[0]).toBe('Albany, Georgia');
    expect(unfiltered?.locations).toHaveLength(5);
  });

  it('finds the jobs in any of several cities, on both surfaces', async () => {
    const inCities = (...cities: string[]) => ({
      positionlocations: cities.map((city) => location(city, 'Washington')),
    });
    await hold(
      listed(
        inCities('Olympia'),
        inCities('Bellevue', 'Everett', 'Kent', 'Lacey', 'Renton', 'Seattle', 'Tacoma'),
        inCities('Tacoma'),
        inCities('Yakima'),
      ),
    );
    const result = await call({ city: ['Seattle', 'Tacoma', 'Tacomma'] });
    const data = dataOf<Data>(result);
    expect(numbersOf(data)).toEqual([at(1), at(2)]);
    expect(data.announcements[0]?.locations.slice(0, 3)).toEqual([
      'Seattle, Washington',
      'Tacoma, Washington',
      'Bellevue, Washington',
    ]);
    expect(data).toMatchObject({
      applied: { city: ['Seattle', 'Tacoma', 'Tacomma'] },
      notice: 'No announcement here lists the city "tacomma".',
    });
    const printed = plainText(result);
    expect(printed).toContain('- city: Seattle; Tacoma; Tacomma');
    expect(printed).toContain('No announcement here lists the city "tacomma".');

    const one = await call({ city: ['Seattle'] });
    expect(dataOf<Data>(one)).toMatchObject({ totalCount: 1, applied: { city: 'Seattle' } });
    expect(plainText(one)).toMatch(/^- city: Seattle$/m);
  });

  it('narrows by supervisory status, travel, and service type, alone and together', async () => {
    await hold(
      listed(
        onTerms('Y', 'Not required', 'Competitive'),
        onTerms('N', 'Occasional travel', 'Excepted'),
        onTerms('N', '25% or less', 'Competitive'),
        onTerms('Y', '76% or greater', 'Senior Executive'),
        {},
      ),
    );
    const find = async (input: Arguments) => {
      const data = await search(input);
      return [numbersOf(data), data.could_not_compare];
    };
    expect(await find({ supervisory: true })).toEqual([[at(0), at(3)], { supervisory: 1 }]);
    expect(await find({ supervisory: false })).toEqual([[at(1), at(2)], { supervisory: 1 }]);
    expect(await find({ travel_max: 'none' })).toEqual([[at(0)], { travel: 1 }]);
    expect(await find({ travel_max: 25 })).toEqual([[at(0), at(1), at(2)], { travel: 1 }]);
    expect(await find({ service_types: 'SES' })).toEqual([[at(3)], { service_type: 1 }]);
    expect(
      await find({ supervisory: false, travel_max: '75', service_types: ['competitive', 'ses'] }),
    ).toEqual([[at(2)], { supervisory: 1, travel: 1, service_type: 1 }]);
    // Without them nothing is left out, not even the one that gives none of the three.
    expect(await find({})).toEqual([[at(0), at(1), at(2), at(3), at(4)], undefined]);
  });

  it('knows series and agencies by names that no record has', async () => {
    await hold(listed(inSeries('1360'), { hiringAgencyCode: 'QXHB' }, {}));
    expect(numbersOf(await search({ keywords: 'oceanography' }))).toEqual([at(0)]);
    expect(numbersOf(await search({ keywords: 'hla' }))).toEqual([at(1)]);
    const { announcements } = await search({ keywords: 'lights' });
    expect(announcements).toMatchObject([
      { agency: 'Harbor Lights Administration', agency_code: 'QXHB' },
    ]);
  });
});

describe('the notice', () => {
  it('explains Defense, for an agency searched and for an employer', async () => {
    await hold(listed({}));
    const separate = 'Army (AR), Navy (NV), and Air Force (AF) are filed as separate departments; ';
    expect((await search({ agencies: ['DOD'] })).notice).toContain(
      `${separate}add them to include their jobs.`,
    );
    expect((await search({ agencies: ['DD', 'AR', 'NV'] })).notice).toContain(
      'Air Force (AF) is filed as a separate department; add it to include its jobs.',
    );
    expect((await search({ agencies: ['DD', 'AR', 'NV', 'AF'] })).notice).not.toContain('separate');
    expect((await search({ current_agency: 'DOD' })).notice).toBe(
      `${separate}for an employee of one of them, pass that one as current_agency.`,
    );
  });

  it.each<Arguments>([
    { grade_min: '10', pay_plan: 'WG', states: ['OR'] },
    { grade_min: 'WG-10', states: ['OR'] },
    { grade_min: '9', grade_max: '8', states: ['OR'] },
    { pay_plan: 'WG', supervisory: true },
    { pay_plan: 'GS', supervisory: false, travel_max: 'none' },
    { supervisory: false, travel_max: 'none', service_types: 'SES' },
  ])('promises what the same call finds without the parameter: %o', async (input) => {
    const oregon = { positionlocations: [location('Astoria', 'Oregon')] };
    const graded = (payScale: string, grade: string) => ({
      ...oregon,
      payScale,
      minimumGrade: grade,
      maximumGrade: grade,
    });
    await hold(
      listed(
        graded('WG', '05'),
        graded('WG', '06'),
        graded('GS', '05'),
        graded('GS', '12'),
        graded('GS', '13'),
        graded('GS', '14'),
        ...[
          ['Y', 'Not required', 'Senior Executive'],
          ['Y', '25% or less', 'Senior Executive'],
          ['N', '25% or less', 'Senior Executive'],
          ['N', 'Not required', 'Excepted'],
          ['N', 'Not required', 'Competitive'],
        ].map(([supervisoryStatus, travelRequirement, serviceType]) => ({
          supervisoryStatus,
          travelRequirement,
          serviceType,
        })),
      ),
    );
    const { notice = '', totalCount } = await search(input);
    expect(totalCount).toBe(0);
    const promised = [...notice.matchAll(/[Ww]ithout (\w+), (\d+)/g)];
    expect(promised).not.toEqual([]);
    for (const [phrase, param = '', count] of promised) {
      expect(input, phrase).toHaveProperty(param);
      const { [param]: _dropped, ...rest } = input;
      expect((await search(rest)).totalCount, phrase).toBe(Number(count));
    }
  });

  it('can name a false among the filters to drop, the one that frees the most first', async () => {
    await hold(
      listed(
        onTerms('N', '50% or less', 'Excepted'),
        onTerms('Y', 'Occasional travel', 'Excepted'),
        onTerms('Y', 'Not required', 'Excepted'),
        onTerms('Y', '25% or less', 'Excepted'),
        onTerms('N', 'Not required', 'Competitive'),
        onTerms('N', 'Not required', 'Senior Executive'),
      ),
    );
    const input = { supervisory: false, travel_max: '25', service_types: ['excepted'] };
    expect((await search(input)).notice).toBe(
      'Nothing matched. Without supervisory, 3 match; without service_types, 2; without travel_max, 1.',
    );
    expect((await search({ ...input, travel_max: 'none', series: ['0610'] })).notice).toBe(
      'Nothing matched, and no single filter is the cause; drop two or more.',
    );
  });

  describe('about a grade in no pay plan', () => {
    const graded = (payScale: string | null, grade = '13') => ({
      payScale,
      minimumGrade: grade,
      maximumGrade: grade,
    });

    it('says what comparing it in GS left out, on both surfaces', async () => {
      await hold(
        listed(
          graded('GS'),
          graded('SK'),
          graded('ES'),
          graded('SK', '14'),
          // Neither is counted: one for its groups, the other for its series.
          { ...graded('SK'), ...VETERANS },
        ),
      );
      const result = await call({ grade_min: '13' });
      const data = dataOf<Data>(result);

      const notice =
        'Grades were compared as GS, which left out 3 announcements in other pay plans: SK 2, ES 1. Pass pay_plan to compare theirs.';
      expect(data).toMatchObject({ totalCount: 1, could_not_compare: { grade: 3 }, notice });
      expect(plainText(result)).toContain(notice);
    });

    it('says so beside why nothing matched', async () => {
      await hold(listed(graded('WG', '10')));
      expect((await search({ grade_max: '12' })).notice).toBe(
        'Nothing matched. Without grade_max, 1 matches. Grades were compared as GS, which left out 1 announcement in another pay plan: WG 1. Pass pay_plan to compare theirs.',
      );
    });

    it.each<Arguments>([
      { grade_min: 'GS-13' },
      { grade_min: '13', grade_max: 'GS-15' },
      { grade_min: '13', pay_plan: 'GS' },
      { pay_plan: 'GS' },
      {},
    ])('says nothing when the call names a plan, or no grade: %o', async (input) => {
      await hold(listed(graded('GS'), graded('SK')));
      const data = await search(input);
      expect(data).not.toHaveProperty('could_not_compare');
      expect(data).not.toHaveProperty('notice');
    });
  });

  describe('about a retired code', () => {
    const retired = (own: string, Value: string, ParentCode = '') => ({
      ...code({ Code: own, Value, ParentCode }),
      IsDisabled: 'Yes',
    });
    beforeEach(() => {
      codeLists.instead = (list) =>
        list === 'agencysubelements'
          ? json(
              codeListBody([
                ...AGENCIES,
                retired('QXOL', 'Bureau of Whale Oil', 'QX'),
                retired('RX', 'Old Sailors Homes'),
              ]),
            )
          : undefined;
    });
    const LOOK_UP =
      'usajobs_list_reference with topic agencies and parent QX lists the current agencies of the Department of Invented Affairs';
    const RETIRED = `QXOL (Bureau of Whale Oil) is a retired code, so its announcements may be filed under a newer one. ${LOOK_UP}.`;

    it('says where else to look, behind why nothing matched', async () => {
      await hold(listed({ hiringAgencyCode: 'QXHB' }));
      expect((await search({ agencies: ['Bureau of Whale Oil'] })).notice).toBe(
        `Nothing matched. Without agencies, 1 matches. ${RETIRED}`,
      );
    });

    it('says so on the first page alone when there are matches, and only of the retired one', async () => {
      await hold(listed({ hiringAgencyCode: 'QXHB' }, { hiringAgencyCode: 'QXHB' }));
      const input = { agencies: ['QXOL', 'QXHB'], limit: 1 };
      const first = await search(input);
      expect(first).toMatchObject({ totalCount: 2, notice: RETIRED });
      expect(await search({ ...input, cursor: first.next_cursor })).not.toHaveProperty('notice');
      expect(await search({ agencies: ['QXHB'] })).not.toHaveProperty('notice');
    });

    it('speaks of internal jobs for an employer', async () => {
      await hold(listed({}));
      expect((await search({ current_agency: 'QXOL' })).notice).toBe(
        `QXOL (Bureau of Whale Oil) is a retired code, so its internal jobs may be filed under a newer one. ${LOOK_UP}; pass the current code as current_agency.`,
      );
    });

    it('names a whole department only when no open job is in it', async () => {
      await hold(listed({ hiringDepartmentCode: 'RX' }));
      expect(await search({ agencies: ['RX'] })).not.toHaveProperty('notice');
      // What is open there counts, not what the other filters leave of it.
      const { notice, totalCount } = await search({ agencies: ['RX'], keywords: 'zebra' });
      expect(totalCount).toBe(0);
      expect(notice).not.toContain('retired');

      vi.setSystemTime(NOON + 6 * HOUR + 1);
      archive.records = listed({ hiringDepartmentCode: 'QX' });
      await search();
      await finishLoading();
      expect((await search({ agencies: ['RX'] })).notice).toContain(
        'RX (Old Sailors Homes) is a retired code',
      );
    });
  });

  it('says how few jobs are limited to graduates, to those who ask for them', async () => {
    await hold(listed({}));
    expect((await search({ hiring_paths: ['Recent graduates'] })).notice).toBe(
      "Few announcements are limited to recent graduates. Public jobs at GS-5 and GS-7 are OPM's general range for a college degree.",
    );
    expect(await search({ hiring_paths: ['any'] })).not.toHaveProperty('notice');
  });

  it('puts all there is to say into one', async () => {
    await hold(listed({}));
    const { notice } = await search({
      agencies: ['DD'],
      hiring_paths: ['graduates'],
      limit: 1001,
    });
    expect(notice).toBe(
      [
        'limit 1001 was reduced to 1000, the most one call returns.',
        'Nothing matched. Without agencies, 1 matches.',
        'Army (AR), Navy (NV), and Air Force (AF) are filed as separate departments; add them to include their jobs.',
        "Few announcements are limited to recent graduates. Public jobs at GS-5 and GS-7 are OPM's general range for a college degree.",
      ].join(' '),
    );
  });

  it('tells the age of a listing over six hours old, and that a newer one is coming', async () => {
    await hold(listed({}));
    vi.setSystemTime(NOON + 6 * HOUR);
    archive.latency = () => 5000;
    expect(await search()).not.toHaveProperty('notice');

    vi.setSystemTime(NOON + 6 * HOUR + 1);
    expect((await search()).notice).toBe(
      'This listing is 6 hours old (2026-12-22T17:00:00.000Z): jobs posted since are missing and some may have closed. usajobs_get_announcement has the current status of any one job. A refresh is running; repeat the search in a few minutes for the current listing.',
    );
    await finishLoading();
    expect(await search()).not.toHaveProperty('notice');
  });

  it('does not promise a newer listing when the last try for one failed', async () => {
    await hold(listed({}));
    archive.instead = () => text('No', { status: 400 });
    vi.setSystemTime(NOON + 23 * HOUR + 1);
    await search();
    await finishLoading();
    expect((await search()).notice).toBe(
      'This listing is 23 hours old (2026-12-22T17:00:00.000Z): jobs posted since are missing and some may have closed. usajobs_get_announcement has the current status of any one job.',
    );
  });
});

describe('the size of a page', () => {
  it('is 25 unless asked, and what was asked up to 1,000', async () => {
    await hold(
      Array.from({ length: 1001 }, (_, index) =>
        sparseAnnouncement({ usajobsControlNumber: 1 + index, ...PUBLIC }),
      ),
    );
    expect((await search()).announcements).toHaveLength(25);

    const most = await search({ limit: 1000 });
    expect(most.announcements).toHaveLength(1000);
    expect(most.totalCount).toBe(1001);
    expect(most).toHaveProperty('next_cursor');
    expect(most).not.toHaveProperty('notice');

    const more = await search({ limit: 1001 });
    expect(more.announcements).toHaveLength(1000);
    expect(more.notice).toBe('limit 1001 was reduced to 1000, the most one call returns.');
    expect(dataOf<Data>(await call({ limit: 1000 }, strictTool)).announcements).toHaveLength(1000);
  });

  it('is refused over the cap when the server is told to', async () => {
    expect(await failed({ limit: 1001 }, strictTool)).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: { issues: [{ path: ['limit'], maximum: 1000 }] },
    });
  });

  it('is advertised with a maximum only when that holds', () => {
    const limitOf = (tool: typeof searchOpeningsTool) =>
      z.toJSONSchema(tool.input, { io: 'input' }).properties?.limit;
    expect(limitOf(searchOpeningsTool)).toMatchObject({ type: 'integer', minimum: 1, default: 25 });
    expect(limitOf(searchOpeningsTool)).not.toHaveProperty('maximum');
    expect(limitOf(strictTool)).toMatchObject({ minimum: 1, maximum: 1000, default: 25 });
  });
});

describe('cursors', () => {
  const pay = (maximumSalary?: number, salaryType = 'Per Year') => ({ maximumSalary, salaryType });

  it('walk through rows without yearly pay, a page of any size at a time', async () => {
    await hold(
      listed(pay(80_000), pay(), pay(90_000), pay(500, 'Per Day'), pay(), pay(40, 'Per Hour')),
    );
    const first = await search({ sort: 'salary', limit: 4 });
    const second = await search({ sort: 'salary', limit: 1, cursor: first.next_cursor });
    const third = await search({ sort: 'salary', cursor: second.next_cursor });

    expect([first, second, third].map(numbersOf)).toEqual([
      [at(2), at(5), at(0), at(1)],
      [at(3)],
      [at(4)],
    ]);
    expect(third).not.toHaveProperty('next_cursor');
    expect([first, second, third].map(({ totalCount }) => totalCount)).toEqual([6, 6, 6]);
  });

  it('hold for the same filters in other words and another order', async () => {
    await hold(listed(...Array.from({ length: 3 }, () => ({ ...inSeries('1360', '0610') }))));
    const { next_cursor: cursor } = await search({
      agencies: ['QX', 'BIT'],
      series: ['1360', 'Nurse'],
      hiring_paths: ['vet', 'student'],
      limit: 1,
    });
    const next = await search({
      agencies: 'DIVA, Bureau of Imaginary Tides, QXTB',
      series: '610, Oceanography',
      hiring_paths: 'Students, Veterans, public',
      targeted_only: false,
      remote: false,
      limit: 2,
      cursor,
    });
    expect(numbersOf(next)).toEqual([at(1), at(2)]);
  });

  describe('of a search by city', () => {
    const inCity = (city: string) => ({ positionlocations: [location(city, 'Oregon')] });
    const records = () => listed(...['Astoria', 'Bend', 'Astoria', 'Bend'].map(inCity));

    it('hold for one city as text and as a list, and from version 0.1.1 on', async () => {
      await hold(records());
      const { next_cursor: cursor } = await search({ city: 'Astoria', limit: 1 });
      // What 0.1.1 returns for this search.
      expect(cursor).toBe(
        'eyJ2IjoxLCJxIjoiOWI4ODkwNTlmYTdkOTIxNiIsImsiOiIyMDI2LTEyLTE0IiwiYyI6IjEwMDAifQ',
      );
      for (const city of ['Astoria', ['Astoria'], ['Astoria', 'Astoria'], 'Astoria;']) {
        expect(numbersOf(await search({ city, cursor }))).toEqual([at(2)]);
      }
      const fromList = await search({ city: ['Astoria'], limit: 1 });
      expect(fromList.next_cursor).toBe(cursor);
    });

    it('hold for the same cities in another order or form, and for no others', async () => {
      await hold(records());
      const { next_cursor: cursor } = await search({ city: ['Astoria', 'Bend'], limit: 1 });
      for (const city of [['Bend', 'Astoria', 'Bend'], 'Bend; Astoria', '["Astoria","Bend"]']) {
        expect(numbersOf(await search({ city, cursor }))).toEqual([at(1), at(2), at(3)]);
      }
      for (const city of ['Astoria', ['Astoria', 'Salem'], undefined]) {
        expect(await failed({ city, cursor })).toMatchObject({
          data: { reason: 'invalid_cursor' },
        });
      }
    });
  });

  it('hold for the same terms in other words, and for no others', async () => {
    const terms = {
      supervisoryStatus: 'N',
      travelRequirement: 'Not required',
      serviceType: 'Excepted',
    };
    await hold(listed(terms, terms));
    const input = { supervisory: false, travel_max: '25', service_types: ['excepted', 'ses'] };
    const { next_cursor: cursor } = await search({ ...input, limit: 1 });
    const same = {
      supervisory: 'false',
      travel_max: '25% or less',
      service_types: 'Senior Executive, Excepted',
    };
    expect(numbersOf(await search({ ...same, cursor }))).toEqual([at(1)]);
    for (const other of [
      { supervisory: true },
      { supervisory: undefined },
      { travel_max: '50' },
      { travel_max: undefined },
      { service_types: ['excepted'] },
      { service_types: undefined },
    ]) {
      expect(await failed({ ...input, ...other, cursor }), JSON.stringify(other)).toMatchObject({
        data: { reason: 'invalid_cursor' },
      });
    }
  });

  it.each<[string, Arguments]>([
    ['another filter', { states: ['OR'] }],
    ['another order', { sort: 'salary' }],
    ['another group', { hiring_paths: ['vet'] }],
    ['the groups alone', { hiring_paths: ['public', 'vet'], targeted_only: true }],
    ['an employer', { current_agency: 'BIT' }],
  ])('do not carry over to %s', async (_, input) => {
    await hold(listed({}, {}));
    const { next_cursor: cursor } = await search({ limit: 1 });
    expect(await failed({ ...input, cursor })).toMatchObject({
      message: 'This cursor was made by a different query.',
      data: { reason: 'invalid_cursor' },
    });
  });

  it('go on in the right place after a refresh', async () => {
    const records = listed({}, {}, {}, {});
    await hold(records);
    const first = await search({ limit: 2 });
    expect(numbersOf(first)).toEqual([at(0), at(1)]);

    // The last row of the page is gone, and a new one is on top.
    vi.setSystemTime(NOON + 3 * HOUR);
    archive.records = [
      ...records.filter(({ usajobsControlNumber }) => usajobsControlNumber !== at(1)),
      sparseAnnouncement({ usajobsControlNumber: 2000, ...PUBLIC }),
    ];
    await search();
    await finishLoading();
    const second = await search({ limit: 2, cursor: first.next_cursor });

    expect(numbersOf(second)).toEqual([at(2), at(3)]);
    expect(second.totalCount).toBe(4);
    expect(second.as_of > first.as_of).toBe(true);
  });

  it('past the last row bring an empty page that says so', async () => {
    const records = listed({}, {});
    await hold(records);
    const { next_cursor: cursor } = await search({ limit: 1 });
    vi.setSystemTime(NOON + 3 * HOUR);
    archive.records = records.slice(0, 1);
    await search();
    await finishLoading();

    expect(await search({ limit: 1, cursor })).toMatchObject({
      announcements: [],
      totalCount: 1,
      source: SOURCE,
      notice: 'This cursor is past the last match.',
    });
  });
});

describe('errors', () => {
  /** The calls that are wrong in themselves. Those of a slow or failing USAJOBS have a file of their own. */
  const cases: [reason: string, input: Arguments, message: string | RegExp][] = [
    ['text_scope_required', { text_phrase: 'housing' }, /needs a series or agency/],
    [
      'group_required',
      { targeted_only: true },
      'targeted_only leaves out jobs open to the public, and no other group was named.',
    ],
    ['group_required', { targeted_only: true, hiring_paths: ['public'] }, /no other group/],
    [
      'unknown_agency',
      { agencies: ['BIT', 'OII'] },
      '"OII" names 2 agencies: QXIG Office of Invented Inspections (Department of Invented Affairs); ZPIG Office of Invented Inspections (Pretend Postal Board).',
    ],
    [
      'unknown_agency',
      { current_agency: 'Ministry of Tides' },
      /^No agency matches "Ministry of T/,
    ],
    [
      'unknown_series',
      { series: ['clerk table'] },
      // From the title of an open job. The other two have one of the words in their names.
      'No series matches "clerk table". Closest: 2210 Information Technology Management; 0303 Miscellaneous Clerk And Assistant.',
    ],
    ['unknown_series', { series: '1360, 9999' }, /^No series matches "1360, 9999"/],
    ['unknown_pay_plan', { pay_plan: 'wage' }, /^No pay plan matches "wage"\. Closest: WG .*; WS /],
    [
      'mixed_pay_plans',
      { pay_plan: 'GS', grade_min: 'WG-10' },
      'This call names more than one pay plan: GS, WG. Grades compare only within one.',
    ],
    ['mixed_pay_plans', { grade_min: 'WG-10', grade_max: 'WS-12' }, /WG, WS/],
    ['unknown_state', { states: ['OR', 'Ontario'] }, /^No state matches "Ontario"/],
    ['invalid_cursor', { cursor: 'abc' }, 'This cursor cannot be read.'],
  ];
  const declared = searchOpeningsTool.errors ?? [];

  it.each(cases)('%s: %o', async (reason, input, message) => {
    await hold(listed(inSeries('2210')));
    const contract = declared.find((one) => one.reason === reason);

    const error = await failed(input);

    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason, retryable: false, recovery: { hint: contract?.recovery } },
    });
    expect(error.message).toMatch(message);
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
    const elsewhere = ['snapshot_loading', 'upstream_unavailable'];
    const raised = new Set([...cases.map(([reason]) => reason), 'too_many_values', ...elsewhere]);
    expect([...raised].sort()).toEqual(declared.map(({ reason }) => reason).sort());
  });

  it('send nobody to a tool that a deployment can turn off', () => {
    const { description, input, output } = searchOpeningsTool;
    const written = JSON.stringify([
      description,
      z.toJSONSchema(input, { io: 'input' }),
      z.toJSONSchema(output),
      declared,
    ]);
    // Neither of these has a gate.
    expect([...new Set(written.match(/usajobs_\w+/g))].sort()).toEqual([
      'usajobs_get_announcement',
      'usajobs_list_reference',
    ]);
  });

  it('come before anything is read', async () => {
    expect(await failed({ targeted_only: true })).toMatchObject({
      data: { reason: 'group_required' },
    });
    expect(archive.requests).toEqual([]);
    expect(codeLists.requests).toEqual([]);
  });
});
