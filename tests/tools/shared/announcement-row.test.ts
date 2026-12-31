/**
 * @fileoverview Tests for the announcement row: what is told of an announcement, which of its
 * places are listed, and that its Markdown shows every field as it is.
 * @module tests/tools/shared/announcement-row.test
 */

import { describe, expect, it } from 'vitest';
import {
  type AnyAnnouncementRow,
  announcementRowSchema,
  dollars,
  openingRowSchema,
  range,
  recordRowSchema,
  renderAnnouncementRow,
  renderFacts,
  toAnnouncementRow,
} from '@/mcp-server/tools/shared/announcement-row.js';
import type { Place } from '@/services/announcements/announcement.js';
import { readRow } from '../../helpers/announcement-markdown.js';
import {
  inSeries,
  location,
  NAMES,
  NO_NAMES,
  openTo,
  toAnnouncement,
} from '../../helpers/announcements.js';
import { announcement } from '../../helpers/usajobs-records.js';

const JOB = 'https://www.usajobs.gov/job/900000001';

const FULL: AnyAnnouncementRow = {
  control_number: '900000001',
  announcement_number: 'QX-27-0001-TT',
  title: 'Tide Table Clerk',
  url: JOB,
  apply_on_usajobs: false,
  agency: 'Bureau of Imaginary Tides',
  agency_code: 'QXTB',
  department: 'Department of Invented Affairs',
  department_code: 'QX',
  organization: 'Harbor Desk',
  series: [{ code: '0303', name: 'Miscellaneous Clerk And Assistant' }, { code: '1360' }],
  pay_plan: 'WG',
  grade_min: '9',
  grade_max: '11',
  promotion_potential: '12',
  salary_min: 41,
  salary_max: 52,
  salary_period: 'Per Hour',
  salary_max_annual: 108_524,
  open_to: ['public', 'vet', 'Star gazers'],
  matched_paths: ['public', 'vet'],
  locations: ['Astoria, Oregon', 'Reykjavik, Iceland'],
  location_count: 7,
  remote: true,
  appointment_type: 'Term',
  service_type: 'Excepted',
  work_schedule: 'Part-time',
  clearance: 'Secret',
  supervisory: true,
  travel: '25% or less',
  total_openings: 'many',
  opens: '2026-12-14',
  closes: '2027-01-08',
  closing_type: 'Applicant Cut-Off',
  status: 'Accepting applications',
  open_now: true,
};

describe('a row', () => {
  it('has every field of a full record', () => {
    const row = toAnnouncementRow(toAnnouncement(announcement()), NAMES);
    expect(announcementRowSchema.parse(row)).toEqual({
      control_number: '900000001',
      announcement_number: 'QX-27-0001-TT',
      title: 'Tide Table Clerk',
      url: JOB,
      apply_on_usajobs: true,
      agency: 'Bureau of Imaginary Tides',
      agency_code: 'QXTB',
      department: 'Department of Invented Affairs',
      department_code: 'QX',
      organization: 'Harbor Desk',
      series: [
        { code: '0303', name: 'Miscellaneous Clerk And Assistant' },
        { code: '1360', name: 'Oceanography' },
      ],
      pay_plan: 'GS',
      grade_min: '9',
      grade_max: '11',
      promotion_potential: '12',
      salary_min: 61000,
      salary_max: 94500.5,
      salary_period: 'Per Year',
      open_to: ['public', 'vet'],
      locations: ['Astoria, Oregon', 'Reykjavik, Iceland'],
      location_count: 2,
      remote: false,
      appointment_type: 'Permanent',
      service_type: 'Competitive',
      work_schedule: 'Full-time',
      clearance: 'Not Required',
      supervisory: false,
      travel: 'Occasional travel',
      total_openings: '3',
      opens: '2026-12-14',
      closes: '2027-01-08',
      closing_type: 'Closing Date',
      status: 'Accepting applications',
    });
  });

  it('leaves the names out until the lists have them', () => {
    const record = toAnnouncement({ hiringAgencyCode: 'QXTB', ...inSeries('1360', '9999') });
    expect(toAnnouncementRow(record, NO_NAMES)).toMatchObject({
      agency: 'Department of Invented Affairs',
      agency_code: 'QXTB',
      series: [{ code: '1360' }, { code: '9999' }],
    });
    const named = announcementRowSchema.parse(toAnnouncementRow(record, NAMES));
    expect(named.agency).toBe('Bureau of Imaginary Tides');
    expect(named.series).toEqual([{ code: '1360', name: 'Oceanography' }, { code: '9999' }]);
  });

  it.each([
    [{ maximumSalary: 52, salaryType: 'Per Hour' }, 108_524],
    [{ maximumSalary: 23.99, salaryType: 'Per Hour' }, 50_067],
    [{ maximumSalary: 0, salaryType: 'Per Hour' }, 0],
    [{ minimumSalary: 41, salaryType: 'Per Hour' }, undefined],
    [{ maximumSalary: 94_000, salaryType: 'Per Year' }, undefined],
    [{ maximumSalary: 500, salaryType: 'Per Day' }, undefined],
    [{ maximumSalary: 52 }, undefined],
  ])('works out the pay for a year from an hourly rate alone: %o', (pay, annual) => {
    const row = toAnnouncementRow(toAnnouncement(pay), NAMES);
    expect(row.salary_max_annual).toBe(annual);
  });

  it('decodes the groups where the field is described', () => {
    const { description } = announcementRowSchema.shape.open_to;
    expect(description).toContain('vet = Veterans;');
    expect(description).toContain('fed-internal-search = Internal to an agency;');
    expect(description).toContain('custom = Custom announcement.');
  });

  it('of a search says which groups matched, and any other whether it is open', () => {
    const row = toAnnouncementRow(toAnnouncement(), NAMES);
    expect(openingRowSchema.safeParse(row).error?.issues).toMatchObject([
      { path: ['matched_paths'] },
    ]);
    expect(recordRowSchema.safeParse(row).error?.issues).toMatchObject([{ path: ['open_now'] }]);
  });
});

describe('the places of a row', () => {
  const inOregon = (...cities: string[]) =>
    toAnnouncement({ positionlocations: cities.map((city) => location(city, 'Oregon')) });
  const citiesOf = ({ locations }: { locations: string[] }) =>
    locations.map((place) => place.replace(', Oregon', '')).join(' ');
  const seven = inOregon('Gold', 'Bend', 'Echo', 'Adel', 'Coos', 'Dale', 'Fox');
  const isIn =
    (...cities: string[]) =>
    ({ city = '' }: Place) =>
      cities.includes(city);

  it('are the first five, and the count of all', () => {
    const row = toAnnouncementRow(seven, NAMES);
    expect(citiesOf(row)).toBe('Adel Bend Coos Dale Echo');
    expect(row.location_count).toBe(7);
  });

  it('are all of them when there are five', () => {
    const row = toAnnouncementRow(inOregon('E', 'D', 'C', 'B', 'A'), NAMES);
    expect(citiesOf(row)).toBe('A B C D E');
    expect(row.location_count).toBe(5);
  });

  it('are all of them when asked for', () => {
    const row = toAnnouncementRow(seven, NAMES, { allLocations: true });
    expect(citiesOf(row)).toBe('Adel Bend Coos Dale Echo Fox Gold');
  });

  it.each<[string, (place: Place) => boolean, string]>([
    ['one of the last', isIn('Gold'), 'Gold Adel Bend Coos Dale'],
    ['several, in their own order', isIn('Gold', 'Bend', 'Fox'), 'Bend Fox Gold Adel Coos'],
    ['more than there is room for', () => true, 'Adel Bend Coos Dale Echo'],
    ['none of them', () => false, 'Adel Bend Coos Dale Echo'],
  ])('begin with those that were wanted: %s', (_, isWanted, cities) => {
    const row = toAnnouncementRow(seven, NAMES, { isWanted });
    expect(citiesOf(row)).toBe(cities);
    expect(row.location_count).toBe(7);
  });

  it('begin with those that were wanted when all are listed, too', () => {
    const options = { allLocations: true, isWanted: isIn('Fox') };
    expect(citiesOf(toAnnouncementRow(seven, NAMES, options))).toBe(
      'Fox Adel Bend Coos Dale Echo Gold',
    );
  });
});

describe('the Markdown of a row', () => {
  it('shows every field with a label, on a line for each subject', () => {
    expect(readRow(renderAnnouncementRow(FULL))).toEqual({
      title: 'Tide Table Clerk',
      url: JOB,
      facts: [
        {
          Agency: 'Bureau of Imaginary Tides (QXTB)',
          Department: 'Department of Invented Affairs (QX)',
          Organization: 'Harbor Desk',
        },
        { 'Control number': '900000001', 'Announcement number': 'QX-27-0001-TT' },
        {
          Series: '0303 Miscellaneous Clerk And Assistant; 1360',
          'Pay plan': 'WG',
          Grade: '9 to 11',
          'Promotion potential': '12',
        },
        { Pay: '$41 to $52', Period: 'Per Hour', 'Top of range a year': '$108,524' },
        { 'Open to': 'public; vet; Star gazers', 'Matched on': 'public; vet' },
        {
          'Locations (7, first 2 shown)': 'Astoria, Oregon; Reykjavik, Iceland',
          Remote: 'yes',
        },
        {
          Appointment: 'Term',
          Service: 'Excepted',
          Schedule: 'Part-time',
          Clearance: 'Secret',
          Supervisory: 'yes',
          Travel: '25% or less',
          Openings: 'many',
        },
        {
          Opens: '2026-12-14',
          Closes: '2027-01-08',
          'Closing type': 'Applicant Cut-Off',
          Status: 'Accepting applications',
          'Open now': 'yes',
          'USAJOBS application enabled': 'no',
        },
      ],
    });
  });

  it('has nothing to say of a field that is absent', () => {
    const row = toAnnouncementRow(toAnnouncement(), NAMES);
    expect(readRow(renderAnnouncementRow(row))).toEqual({
      title: 'Tide Table Clerk',
      url: JOB,
      facts: [
        {
          Agency: 'Department of Invented Affairs',
          Department: 'Department of Invented Affairs (QX)',
        },
        { 'Control number': '900000001' },
        { Series: 'none published' },
        { 'Open to': 'none published' },
        { 'Locations (0)': 'none published', Remote: 'no' },
        { Opens: '2026-12-14', Closes: '2027-01-08' },
      ],
    });
  });

  /** Every sign of markup there is, and the row's own separators. */
  const HOSTILE =
    '# *a* _b_ `c` ~~d~~ [e](f) ![g](h) <i> </i> <j@k.l> &amp; &#42; \\* | - m: n \\ #';

  it('shows text that looks like markup, or like the row itself, as it is', () => {
    const signs = (field: string) => `${field} ${HOSTILE}`;
    const row = {
      ...FULL,
      announcement_number: signs('number'),
      title: HOSTILE,
      agency: signs('agency'),
      department: signs('department'),
      organization: signs('organization'),
      series: [{ code: '0303', name: signs('series') }],
      pay_plan: signs('plan'),
      grade_min: signs('lowest'),
      grade_max: signs('highest'),
      promotion_potential: signs('potential'),
      salary_period: signs('period'),
      open_to: [signs('open')],
      matched_paths: [signs('matched')],
      locations: [signs('location')],
      appointment_type: signs('appointment'),
      service_type: signs('service'),
      work_schedule: signs('schedule'),
      clearance: signs('clearance'),
      travel: signs('travel'),
      total_openings: signs('openings'),
      closing_type: signs('closing'),
      status: HOSTILE,
    };
    const { facts, title } = readRow(renderAnnouncementRow(row));
    expect(title).toBe(HOSTILE);
    expect(Object.assign({}, ...facts)).toMatchObject({
      'Announcement number': signs('number'),
      Agency: `${signs('agency')} (QXTB)`,
      Department: `${signs('department')} (QX)`,
      Organization: signs('organization'),
      Series: `0303 ${signs('series')}`,
      'Pay plan': signs('plan'),
      Grade: `${signs('lowest')} to ${signs('highest')}`,
      'Promotion potential': signs('potential'),
      Period: signs('period'),
      'Open to': signs('open'),
      'Matched on': signs('matched'),
      'Locations (7, first 1 shown)': signs('location'),
      Appointment: signs('appointment'),
      Service: signs('service'),
      Schedule: signs('schedule'),
      Clearance: signs('clearance'),
      Travel: signs('travel'),
      Openings: signs('openings'),
      'Closing type': signs('closing'),
      Status: HOSTILE,
    });
  });

  it('changes with every field there is, and only with those', () => {
    const fields = {
      ...announcementRowSchema.shape,
      ...openingRowSchema.shape,
      ...recordRowSchema.shape,
    };
    expect(Object.keys(FULL).sort()).toEqual(Object.keys(fields).sort());

    const markdown = renderAnnouncementRow(FULL);
    const others: Partial<Record<string, unknown>> = {
      series: [{ code: '0303', name: 'Clerk' }, { code: '1360' }],
      open_to: ['public'],
      matched_paths: [],
      locations: ['Astoria, Oregon'],
      url: `${JOB}0`,
    };
    for (const [field, value] of Object.entries(FULL)) {
      const other =
        others[field] ??
        { string: `${value}0`, number: Number(value) + 1, boolean: !value }[typeof value as string];
      expect(renderAnnouncementRow({ ...FULL, [field]: other }), field).not.toBe(markdown);
    }
  });

  it('says that no group matched, where that is known', () => {
    const { matched_paths: _, ...unknown } = FULL;
    const factsOf = (row: AnyAnnouncementRow) =>
      Object.assign({}, ...readRow(renderAnnouncementRow(row)).facts);
    expect(factsOf({ ...FULL, matched_paths: [] })).toHaveProperty(['Matched on'], 'none');
    expect(factsOf(unknown)).not.toHaveProperty(['Matched on']);
  });

  it('counts the places without a word about the first when all are there', () => {
    const row = { ...FULL, ...toAnnouncementRow(toAnnouncement(announcement()), NAMES) };
    expect(renderAnnouncementRow(row)).toContain('- Locations (2): Astoria, Oregon; ');
  });

  it('puts a group that has no code in its own words', () => {
    const record = toAnnouncement(openTo('Moon | walkers', 'Veterans'));
    expect(renderAnnouncementRow(toAnnouncementRow(record, NAMES))).toContain(
      '\n- Open to: vet; Moon \\| walkers\n',
    );
  });
});

describe('the parts of a line', () => {
  it.each([
    ['9', '11', '9 to 11'],
    ['11', '9', '11 to 9'],
    ['9', '9', '9'],
    [undefined, '15', 'up to 15'],
    ['9', undefined, 'from 9'],
    [undefined, undefined, undefined],
  ])('a range from %j to %j is %j', (min, max, words) => {
    expect(range(min, max)).toBe(words);
  });

  it.each([
    [98_496, '$98,496'],
    [1_234_567, '$1,234,567'],
    [94_500.5, '$94,500.5'],
    [41.375, '$41.375'],
    [0, '$0'],
    [undefined, undefined],
  ])('%j is %j', (amount, written) => {
    expect(dollars(amount)).toBe(written);
  });

  it('are left out one by one, and with all of them the line', () => {
    expect(renderFacts({ One: 'a', Two: undefined, Three: '' })).toBe('- One: a | Three: ');
    expect(renderFacts({ One: undefined })).toBeUndefined();
    expect(renderFacts({})).toBeUndefined();
  });
});
