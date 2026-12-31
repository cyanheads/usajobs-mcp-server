/**
 * @fileoverview Tests for turning a USAJOBS record into an announcement, and for what is told from
 * one: its places, its agency, its pay by the year, and whether it takes applications.
 * @module tests/services/announcements/announcement.test
 */

import { describe, expect, it } from 'vitest';
import {
  hiringAgency,
  isCanceled,
  isOpenOn,
  isRemote,
  type Place,
  placeName,
  storedAnnouncementSchema,
  toAnnualPay,
  topAnnualPay,
  withSearchText,
} from '@/services/announcements/announcement.js';
import {
  inSeries,
  location,
  NAMES,
  NO_NAMES,
  openTo,
  toAnnouncement,
} from '../../helpers/announcements.js';
import { announcement } from '../../helpers/usajobs-records.js';

const PHRASE = 'Other Agencies and Independent Organizations';

describe('a record', () => {
  it('with every field keeps each of them', () => {
    expect(toAnnouncement(announcement())).toEqual({
      controlNumber: '900000001',
      announcementNumber: 'QX-27-0001-TT',
      applyOnUsajobs: true,
      title: 'Tide Table Clerk',
      agencyName: 'Bureau of Imaginary Tides',
      agencyCode: 'QXTB',
      departmentName: 'Department of Invented Affairs',
      departmentCode: 'QX',
      organization: 'Harbor Desk',
      series: ['0303', '1360'],
      payPlan: 'GS',
      gradeMin: '9',
      gradeMax: '11',
      promotionPotential: '12',
      salaryMin: 61000,
      salaryMax: 94500.5,
      salaryPeriod: 'Per Year',
      openTo: ['public', 'vet'],
      locations: [
        { city: 'Astoria', state: 'Oregon', country: 'United States' },
        { city: 'Reykjavik', country: 'Iceland' },
      ],
      appointmentType: 'Permanent',
      serviceType: 'Competitive',
      workSchedule: 'Full-time',
      clearance: 'Not Required',
      travel: 'Occasional travel',
      supervisory: false,
      totalOpenings: '3',
      opens: '2026-12-14',
      closes: '2027-01-08',
      expireDate: '2027-01-08',
      closingType: 'Closing Date',
      status: 'Accepting applications',
      searchText:
        'tide table clerk bureau of imaginary tides department invented affairs harbor desk',
    });
  });

  const SPARSE = {
    controlNumber: '900000001',
    title: 'Tide Table Clerk',
    departmentName: 'Department of Invented Affairs',
    departmentCode: 'QX',
    series: [],
    openTo: [],
    locations: [],
    opens: '2026-12-14',
    closes: '2027-01-08',
    searchText: 'tide table clerk department of invented affairs',
  };

  it('with only what every record has makes nothing up', () => {
    expect(toAnnouncement()).toEqual(SPARSE);
  });

  it.each([
    ['null', null, null],
    ['blank', ' \t', []],
  ])('reads the same when the rest is %s', (_, text, list) => {
    const record = toAnnouncement({
      announcementNumber: text,
      announcementClosingTypeDescription: text,
      appointmentType: text,
      hiringAgencyCode: text,
      hiringAgencyName: text,
      hiringSubelementName: text,
      maximumGrade: text,
      maximumSalary: null,
      minimumGrade: text,
      minimumSalary: null,
      payScale: text,
      positionExpireDate: null,
      positionOpeningStatus: text,
      promotionPotential: text,
      salaryType: text,
      securityClearance: text,
      serviceType: text,
      supervisoryStatus: text,
      totalOpenings: text,
      travelRequirement: text,
      workSchedule: text,
      hiringpaths: list ?? [{ hiringPath: null }],
      jobcategories: list ?? [{ series: null }],
      positionlocations: list ?? [location(null, null, null)],
    });
    expect(record).toEqual(SPARSE);
  });

  it('comes back from disk as it went, search text and all', () => {
    for (const before of [toAnnouncement(announcement()), toAnnouncement()]) {
      const stored = storedAnnouncementSchema.parse(JSON.parse(JSON.stringify(before)));
      expect(stored).not.toHaveProperty('searchText');
      expect(withSearchText(stored)).toEqual(before);
    }
  });
});

describe('text', () => {
  it.each([
    ['ends in a line break', 'Tide Clerk\r\n', 'Tide Clerk'],
    ['begins with blanks', ' \u00a0\tTide Clerk', 'Tide Clerk'],
    ['has a line break inside', 'Tide\r\nClerk', 'Tide Clerk'],
    ['has several in a row', 'Tide\n\n\v\f\r\u0085\u2028\u2029Clerk', 'Tide Clerk'],
    ['has a line separator with its bytes misread', 'Tide\u00e2\u0080\u00a8Clerk', 'Tide Clerk'],
    ['has a next-line sign with its bytes misread', 'Tide\u00c2\u0085Clerk', 'Tide Clerk'],
    ['ends in a blank with its bytes misread', 'Tide Clerk\u00c2\u00a0', 'Tide Clerk'],
    ['has a letter with its bytes misread', 'R\u00c3\u00a9sum\u00c3\u00a9 Clerk', 'Résumé Clerk'],
    ['has blanks of its own', 'Tide  Clerk', 'Tide  Clerk'],
    ['has an escape sequence', 'Tide\u001b[8m Clerk', 'Tide [8m Clerk'],
    ['has several control characters in a row', 'Tide\u0000\u0007\t\u009bClerk', 'Tide Clerk'],
    ['ends in one', 'Tide Clerk\u0000', 'Tide Clerk'],
    ['has a stretch set right to left', 'Tide \u202eClerk\u202c', 'Tide  Clerk'],
    ['has one set apart', '\u2067Tide\u2069Clerk', 'Tide Clerk'],
    ['has one with its bytes misread', 'Tide\u00e2\u0080\u00aeClerk', 'Tide Clerk'],
    [
      'has HTML entities',
      'US Attorney&#39;s Office &amp; Division &#167; 2',
      "US Attorney's Office & Division § 2",
    ],
    [
      'has entity-encoded breaks and direction',
      'Tide&#10;Clerk&#8232;Desk&#8238;Unit&#160;',
      'Tide Clerk Desk Unit',
    ],
    ['has recognized HTML tags', '<b>Tide</b> <i>Clerk</i><p>Desk</p>', 'Tide Clerk Desk'],
    [
      'has non-HTML angle brackets and bare ampersand',
      'AT&T <GS-12> <name@agency.gov> x < y &copy no semi',
      'AT&T <GS-12> <name@agency.gov> x < y &copy no semi',
    ],
  ])('that %s is one tidy line', (_, published, tidy) => {
    const record = toAnnouncement({
      positionTitle: published,
      hiringDepartmentName: published,
      hiringSubelementName: published,
      travelRequirement: published,
      positionlocations: [location(published, published)],
    });
    expect(record).toMatchObject({
      title: tidy,
      departmentName: tidy,
      organization: tidy,
      travel: tidy,
      locations: [{ city: tidy, state: tidy }],
    });
  });
});

it('counts text that shows nothing as none', () => {
  for (const unseen of ['\u0000', '\u001b\u202e', '\u2066 \u2069', '\u202a\u202b\u202c\u202d']) {
    const record = toAnnouncement({ hiringSubelementName: unseen, workSchedule: unseen });
    expect(record).not.toHaveProperty('organization', expect.anything());
    expect(record).not.toHaveProperty('workSchedule', expect.anything());
  }
});

describe('grades', () => {
  it.each([
    ['09', '9'],
    ['9', '9'],
    ['10', '10'],
    [' 07 ', '7'],
    ['00', undefined],
    ['0', undefined],
    ['HS3', 'HS3'],
    ['D', 'D'],
    ['AA', 'AA'],
    ['None', 'None'],
    ['', undefined],
    [null, undefined],
  ])('%j reads as %j wherever it stands', (published, grade) => {
    const record = toAnnouncement({
      minimumGrade: published,
      maximumGrade: published,
      promotionPotential: published,
    });
    expect(record.gradeMin).toBe(grade);
    expect(record.gradeMax).toBe(grade);
    expect(record.promotionPotential).toBe(grade);
  });

  it('can have one end only', () => {
    const open = toAnnouncement({ minimumGrade: '00', maximumGrade: '15' });
    expect(open).toMatchObject({ gradeMax: '15' });
    expect(open.gradeMin).toBeUndefined();
    const other = toAnnouncement({ minimumGrade: '05', maximumGrade: null });
    expect(other).toMatchObject({ gradeMin: '5' });
    expect(other.gradeMax).toBeUndefined();
  });
});

it.each([
  ['001', '1'],
  ['010', '10'],
  ['125', '125'],
  ['0', '0'],
  ['000', '0'],
  ['MANY', 'many'],
  ['Many', 'many'],
  ['many', 'many'],
  [' FEW ', 'few'],
  ['Few', 'few'],
  ['01 to 03', '01 to 03'],
  ['Manyfold', 'Manyfold'],
  ['', undefined],
])('%j openings are %j', (published, openings) => {
  expect(toAnnouncement({ totalOpenings: published }).totalOpenings).toBe(openings);
});

it('reads a long run of zeros that is no number as text', () => {
  const zeros = '0'.repeat(1_000_000);
  expect(toAnnouncement({ totalOpenings: `${zeros} or so` }).totalOpenings).toBe(`${zeros} or so`);
  expect(toAnnouncement({ totalOpenings: `${zeros}7` }).totalOpenings).toBe('7');
});

it.each([
  ['Y', true],
  ['N', false],
  ['', undefined],
  ['Unknown', undefined],
  [null, undefined],
])('a supervisory status of %j is %j', (published, supervisory) => {
  expect(toAnnouncement({ supervisoryStatus: published }).supervisory).toBe(supervisory);
});

it('has no pay where none is published, and nothing where nothing is paid', () => {
  expect(toAnnouncement({ minimumSalary: 0, maximumSalary: 0 })).toMatchObject({
    salaryMin: 0,
    salaryMax: 0,
  });
  expect(toAnnouncement({ minimumSalary: null }).salaryMin).toBeUndefined();
});

describe('the hiring agency', () => {
  const agencyOf = (hiringAgencyCode: string | null, hiringAgencyName: string | null) => {
    const record = toAnnouncement({ hiringAgencyCode, hiringAgencyName });
    return [record.agencyCode, hiringAgency(record, NAMES), hiringAgency(record, NO_NAMES)];
  };
  const DEPARTMENT = 'Department of Invented Affairs';

  it.each([
    ['its name as published', 'QXTB', 'Tides Bureau', ['QXTB', 'Tides Bureau', 'Tides Bureau']],
    [
      'the name its code has in the list',
      'QXTB',
      null,
      ['QXTB', 'Bureau of Imaginary Tides', DEPARTMENT],
    ],
    ['its department, for a code nobody lists', 'QXZZ', null, ['QXZZ', DEPARTMENT, DEPARTMENT]],
    [
      'its name, without any code',
      null,
      'Tides Bureau',
      [undefined, 'Tides Bureau', 'Tides Bureau'],
    ],
    [
      'its name, with a blank code',
      ' ',
      'Tides Bureau',
      [undefined, 'Tides Bureau', 'Tides Bureau'],
    ],
    ['its department, for a phrase in both', PHRASE, PHRASE, [undefined, DEPARTMENT, DEPARTMENT]],
    ['its department, for a phrase and no name', PHRASE, null, [undefined, DEPARTMENT, DEPARTMENT]],
    ['its department, without either', null, null, [undefined, DEPARTMENT, DEPARTMENT]],
  ])('is %s', (_, code, name, expected) => {
    expect(agencyOf(code, name)).toEqual(expected);
  });

  it.each([
    ['QX', 'QX'],
    ['QX1', 'QX1'],
    ['QXTB', 'QXTB'],
    [' QXTB\r\n', 'QXTB'],
    ['Q', undefined],
    ['QXTBA', undefined],
    ['qxtb', undefined],
    ['QX-B', undefined],
    ['QX B', undefined],
    ['ÄÖÜ', undefined],
  ])('has a code of two to four capitals and digits: %j is %j', (published, code) => {
    expect(toAnnouncement({ hiringAgencyCode: published }).agencyCode).toBe(code);
  });

  it('is not searched by a phrase in place of its code', () => {
    const { searchText } = toAnnouncement({ hiringAgencyCode: PHRASE, hiringAgencyName: PHRASE });
    expect(searchText).toBe('tide table clerk department of invented affairs');
  });
});

describe('the groups', () => {
  it.each([
    ['Internal to an agency', 'fed-internal-search'],
    ['Internal to an agency - appears on USAJOBS', 'fed-internal-search'],
    ['Internal to an agency - does not appear on USAJOBS', 'fed-internal-search'],
    ['Peace Corps & AmeriCorps Vista', 'peace'],
    ['Peace Corps and AmeriCorps VISTA', 'peace'],
    ['THE PUBLIC', 'public'],
    ['Career transition (CTAP, ICTAP, RPL)', 'fed-transition'],
    // A name callers may use, but not a label that records have.
    ['Competitive service', 'Competitive service'],
  ])('%s is %s', (label, code) => {
    expect(toAnnouncement(openTo(label)).openTo).toEqual([code]);
  });

  it('come in one order, each once, with those that have no code last', () => {
    const labels = [
      'Star gazers',
      'Students',
      'Moon walkers\r\n',
      'Veterans',
      'The public',
      'students',
      'Star gazers',
    ];
    const expected = ['public', 'vet', 'student', 'Moon walkers', 'Star gazers'];
    expect(toAnnouncement(openTo(...labels)).openTo).toEqual(expected);
    expect(toAnnouncement(openTo(...labels.toReversed())).openTo).toEqual(expected);
  });
});

it('has its series in code order, each once', () => {
  expect(toAnnouncement(inSeries('2210', '0303', ' 1550 ', '0303')).series).toEqual([
    '0303',
    '1550',
    '2210',
  ]);
});

describe('places', () => {
  /** Every order these can come in. */
  const orders = <T>(items: readonly T[]): T[][] =>
    items.length < 2
      ? [[...items]]
      : items.flatMap((item, index) =>
          orders(items.toSpliced(index, 1)).map((rest) => [item, ...rest]),
        );

  it('are the same whatever order they come in', () => {
    const published = [
      location('Astoria', 'Oregon'),
      location('Astoria', 'New York'),
      location('Reykjavik', null, 'Iceland'),
      location('Anywhere in the U.S. (remote job)', null),
      location('aboard a ship', null),
    ];
    for (const positionlocations of orders(published)) {
      expect(toAnnouncement({ positionlocations }).locations.map(placeName)).toEqual([
        'Anywhere in the U.S. (remote job)',
        'Astoria, New York',
        'Astoria, Oregon',
        'Reykjavik, Iceland',
        'aboard a ship',
      ]);
    }
  });

  it('without any name are not places', () => {
    const { locations } = toAnnouncement({
      positionlocations: [location(null, ' ', ''), location('Astoria', 'Oregon')],
    });
    expect(locations).toEqual([{ city: 'Astoria', state: 'Oregon', country: 'United States' }]);
  });

  it.each<[Place, string]>([
    [{ city: 'Astoria', state: 'Oregon', country: 'United States' }, 'Astoria, Oregon'],
    [{ city: 'Reykjavik', country: 'Iceland' }, 'Reykjavik, Iceland'],
    [{ city: 'Tbilisi', country: 'Georgia' }, 'Tbilisi, Georgia'],
    [{ city: 'Location Negotiable', country: 'United States' }, 'Location Negotiable'],
    [{ state: 'Oregon', country: 'United States' }, 'Oregon'],
    [{ country: 'United States' }, 'United States'],
    [{ country: 'Iceland' }, 'Iceland'],
    [{ city: 'Astoria' }, 'Astoria'],
    [{}, ''],
  ])('%o is written "%s"', (place, name) => {
    expect(placeName(place)).toBe(name);
  });

  it('make a job remote when one of them is anywhere in the US', () => {
    const remote = location('Anywhere in the U.S. (remote job)', null);
    const inPlaces = (...positionlocations: ReturnType<typeof location>[]) =>
      isRemote(toAnnouncement({ positionlocations }));
    expect(inPlaces(remote)).toBe(true);
    expect(inPlaces(location('Astoria', 'Oregon'), remote)).toBe(true);
    expect(inPlaces(location('Astoria', 'Oregon'))).toBe(false);
    expect(inPlaces(location('Location Negotiable After Selection', null))).toBe(false);
    expect(inPlaces()).toBe(false);
  });
});

describe('applications', () => {
  const on = (day: string, positionOpeningStatus: string | null = 'Accepting applications') =>
    isOpenOn(
      toAnnouncement({
        positionOpeningStatus,
        positionOpenDate: '2026-12-14',
        positionCloseDate: '2027-01-08',
      }),
      day,
    );

  it('are taken from the first day through the last', () => {
    expect(
      ['2026-12-13', '2026-12-14', '2026-12-31', '2027-01-08', '2027-01-09'].map((day) => on(day)),
    ).toEqual([false, true, true, true, false]);
  });

  it.each([
    ['Accepting applications', true],
    [null, true],
    ['Job canceled', false],
    ['Job closed', false],
    ['Applications under review', false],
    ['Candidate selected', false],
  ])('with a status of %j: %j', (status, isOpen) => {
    expect(on('2026-12-20', status)).toBe(isOpen);
  });

  it('are over for good only when the job was canceled', () => {
    const canceled = (positionOpeningStatus: string | null) =>
      isCanceled(toAnnouncement({ positionOpeningStatus }));
    expect(canceled('Job canceled')).toBe(true);
    expect(canceled('Job closed')).toBe(false);
    expect(canceled(null)).toBe(false);
  });
});

describe('pay by the year', () => {
  it.each([
    [94_500.5, 'Per Year', 94_500.5],
    [1, 'Per Hour', 2087],
    [52, 'Per Hour', 108_524],
    [20.5, 'Per Hour', 42_784],
    [23.99, 'Per Hour', 50_067],
    [0, 'Per Hour', 0],
    [500, 'Per Day', undefined],
    [500, 'Fee Basis', undefined],
    [500, undefined, undefined],
  ])('%d %s comes to %j', (amount, period, annual) => {
    expect(toAnnualPay(amount, period)).toBe(annual);
  });

  it('goes by the top of the range, and by nothing when that is not published', () => {
    const pay = { salaryType: 'Per Hour', minimumSalary: 41 };
    expect(topAnnualPay(toAnnouncement({ ...pay, maximumSalary: 52 }))).toBe(108_524);
    expect(topAnnualPay(toAnnouncement(pay))).toBeUndefined();
    expect(topAnnualPay(toAnnouncement({ ...pay, maximumSalary: 0 }))).toBe(0);
  });
});

describe('the search text', () => {
  it('has each word of the title, the agency, the department, and the office once', () => {
    const { searchText } = toAnnouncement({
      positionTitle: "Harbor Master's Clerk, U.S. Harbor",
      hiringAgencyCode: 'QXTB',
      hiringAgencyName: 'Résumé & Tide Bureau',
      hiringSubelementName: 'Harbor Desk',
      announcementNumber: 'QX-SECRET',
      ...inSeries('1360'),
      ...openTo('Veterans'),
    });
    expect(searchText).toBe(
      'harbor masters clerk us resume and tide bureau department of invented affairs desk',
    );
  });

  it('indexes decoded organization entities without entity digits (484252800 shape)', () => {
    const record = toAnnouncement({
      positionTitle: 'IT Specialist Automated Litigation Support',
      hiringDepartmentName: 'Department of Justice',
      hiringAgencyName: 'Executive Office for U.S. Attorneys',
      hiringSubelementName: 'US Attorney&#39;s Office, Northern District of Florida',
    });
    expect(record.organization).toBe("US Attorney's Office, Northern District of Florida");
    expect(record.searchText).toContain('attorneys');
    expect(record.searchText).not.toContain('39');
  });
});
