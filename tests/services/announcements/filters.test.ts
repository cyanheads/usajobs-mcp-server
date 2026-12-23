/**
 * @fileoverview Tests for the filters search and history share: what each lets through, what it
 * rules out, and what it can't tell because the announcement doesn't say. Places have a file of
 * their own.
 * @module tests/services/announcements/filters.test
 */

import { describe, expect, it } from 'vitest';
import {
  type AgencyTarget,
  APPOINTMENT_TYPES,
  CLEARANCES,
  FILTERS,
  type FilterQuery,
  SERVICE_TYPES,
  TRAVEL_MAXIMUMS,
  toAgencyTarget,
  toArchiveScope,
  WORK_SCHEDULES,
} from '@/services/announcements/filters.js';
import { buildCodeList, type CodeEntry } from '@/services/reference/code-lists.js';
import type { CodeNames } from '@/services/reference/code-names.js';
import {
  inSeries,
  location,
  NAMES,
  NO_NAMES,
  toAnnouncement,
} from '../../helpers/announcements.js';
import type { AnnouncementRecord } from '../../helpers/usajobs-records.js';

/** What the one filter this query sets says about a record. */
function judge(
  query: FilterQuery,
  record: Partial<AnnouncementRecord>,
  names: CodeNames = NO_NAMES,
) {
  const tests = FILTERS.flatMap(({ build }) => build(query, names) ?? []);
  expect(tests, 'filters in use').toHaveLength(1);
  return tests[0]?.(toAnnouncement(record));
}

it('makes no filter of a query that sets nothing', () => {
  expect(FILTERS.flatMap(({ build }) => build({}, NAMES) ?? [])).toEqual([]);
});

describe('dates', () => {
  it.each([
    ['2026-12-13', 'pass'],
    ['2026-12-14', 'pass'],
    ['2026-12-15', 'fail'],
  ])('opened_since %s against one posted on 2026-12-14: %s', (opened_since, outcome) => {
    expect(judge({ opened_since }, { positionOpenDate: '2026-12-14' })).toBe(outcome);
  });

  it.each([
    ['2027-01-07', 'fail'],
    ['2027-01-08', 'pass'],
    ['2027-01-09', 'pass'],
  ])('closes_by %s against one that closes on 2027-01-08: %s', (closes_by, outcome) => {
    expect(judge({ closes_by }, { positionCloseDate: '2027-01-08' })).toBe(outcome);
  });
});

describe('series', () => {
  it.each([
    ['its only one', ['1360'], ['1360'], 'pass'],
    ['its second one', ['0303', '1360'], ['1360'], 'pass'],
    ['any of those asked for', ['1360'], ['2210', '1360'], 'pass'],
    ['none of them', ['1360'], ['2210', '0303'], 'fail'],
    ['one it lists none beside', [], ['1360'], 'fail'],
    // A code that ends in 00 is a group, and no series has one.
    ['the group of its only one', ['2210'], ['2200'], 'pass'],
    ['the group of its second one', ['0303', '0610'], ['0600'], 'pass'],
    ['a group among those asked for', ['0610'], ['2210', '0600'], 'pass'],
    ['a series beside a group', ['1360'], ['0600', '1360'], 'pass'],
    ['another group', ['0610'], ['6000', '0100', '1600'], 'fail'],
    ['a group it lists none beside', [], ['2200'], 'fail'],
    ['the group of the lowest codes', ['0018'], ['0000'], 'pass'],
    ['a code that ends in one zero', ['2211'], ['2210'], 'fail'],
  ])('matches %s', (_, listed, series, outcome) => {
    expect(judge({ series }, inSeries(...listed))).toBe(outcome);
  });
});

describe('labels', () => {
  // As announcements print them.
  const appointments = [
    ['Permanent', 'permanent'],
    ['Temporary', 'temporary'],
    ['Term', 'term'],
    ['Detail', 'detail'],
    ['Temporary promotion', 'temporary-promotion'],
    ['Seasonal', 'seasonal'],
    ['Summer', 'summer'],
    ['Intermittent', 'intermittent'],
    ['Internships', 'internships'],
    ['Recent graduates', 'recent-graduates'],
    ['Multiple', 'multiple'],
    ['ICTAP Only', 'ictap-only'],
    ['Agency Employees Only', 'agency-employees-only'],
    ['Telework', 'telework'],
  ] as const;
  const schedules = [
    ['Full-time', 'full-time'],
    ['Part-time', 'part-time'],
    ['Shift work', 'shift-work'],
    ['Intermittent', 'intermittent'],
    ['Job-sharing', 'job-sharing'],
    ['Multiple Schedules', 'multiple-schedules'],
  ] as const;
  const clearances = [
    ['Not Required', 'not-required'],
    ['Confidential', 'confidential'],
    ['Secret', 'secret'],
    ['Top Secret', 'top-secret'],
    ['Sensitive Compartmented Information', 'sci'],
    ['Q Access Authorization', 'q'],
    ['L Access Authorization', 'l'],
    ['Other', 'other'],
  ] as const;

  it.each(appointments)('appointment "%s" is %s and nothing else', (appointmentType, value) => {
    const others = APPOINTMENT_TYPES.filter((type) => type !== value);
    expect(judge({ appointment_types: [value] }, { appointmentType })).toBe('pass');
    expect(judge({ appointment_types: others }, { appointmentType })).toBe('fail');
  });

  it.each(schedules)('schedule "%s" is %s and nothing else', (workSchedule, value) => {
    const others = WORK_SCHEDULES.filter((type) => type !== value);
    expect(judge({ work_schedules: [value] }, { workSchedule })).toBe('pass');
    expect(judge({ work_schedules: others }, { workSchedule })).toBe('fail');
  });

  it.each(clearances)('clearance "%s" is %s and nothing else', (securityClearance, value) => {
    const others = CLEARANCES.filter((type) => type !== value);
    expect(judge({ clearances: [value] }, { securityClearance })).toBe('pass');
    expect(judge({ clearances: others }, { securityClearance })).toBe('fail');
  });

  it('rules out one that publishes no label, instead of leaving it open', () => {
    expect(judge({ appointment_types: [...APPOINTMENT_TYPES] }, {})).toBe('fail');
    expect(judge({ work_schedules: [...WORK_SCHEDULES] }, { workSchedule: null })).toBe('fail');
    expect(judge({ clearances: [...CLEARANCES] }, { securityClearance: '' })).toBe('fail');
  });

  it('tells labels apart when one filter sees several', () => {
    const [test] = FILTERS.flatMap(
      ({ build }) => build({ appointment_types: ['term', 'detail'] }, NO_NAMES) ?? [],
    );
    const outcomes = ['Term', 'Permanent', 'Detail', 'Term', 'Permanent'].map((appointmentType) =>
      test?.(toAnnouncement({ appointmentType })),
    );
    expect(outcomes).toEqual(['pass', 'fail', 'pass', 'pass', 'fail']);
  });
});

describe('travel', () => {
  /** As announcements print them, from the least to the most, each with what it is as a maximum. */
  const levels = [
    ['Not required', 'not-required'],
    ['Occasional travel', 'occasional'],
    ['25% or less', '25'],
    ['50% or less', '50'],
    ['75% or less', '75'],
    ['76% or greater', undefined],
  ] as const;

  it.each(levels)('"%s" is let through by itself and any higher maximum', (travelRequirement) => {
    const own = levels.findIndex(([label]) => label === travelRequirement);
    const outcomes = TRAVEL_MAXIMUMS.map((travel_max) =>
      judge({ travel_max }, { travelRequirement }),
    );
    expect(outcomes).toEqual(
      levels.slice(0, -1).map((_, maximum) => (own <= maximum ? 'pass' : 'fail')),
    );
  });

  it('has a maximum for every level but the highest, which leaves nothing out', () => {
    expect([...TRAVEL_MAXIMUMS, undefined]).toEqual(levels.map(([, value]) => value));
  });

  it.each([
    ['is absent', null],
    ['is blank', ' '],
    // A retired label of the code list. It overlaps two of the levels in use.
    ['is no level in use', '50% or greater'],
    ['is no level in use', '10% or less'],
  ])("can't be compared when it %s: %j", (_, travelRequirement) => {
    for (const travel_max of TRAVEL_MAXIMUMS) {
      expect(judge({ travel_max }, { travelRequirement }), travel_max).toBe('unknown');
    }
  });
});

describe('supervisory status', () => {
  it.each([
    [true, 'Y', 'pass'],
    [true, 'N', 'fail'],
    [true, null, 'unknown'],
    [false, 'Y', 'fail'],
    [false, 'N', 'pass'],
    [false, null, 'unknown'],
  ])('%s against %j: %s', (supervisory, supervisoryStatus, outcome) => {
    expect(judge({ supervisory }, { supervisoryStatus })).toBe(outcome);
  });
});

describe('service types', () => {
  it.each([
    ['Competitive', 'competitive'],
    ['Excepted', 'excepted'],
    ['Senior Executive', 'senior-executive'],
  ] as const)('"%s" is %s and nothing else', (serviceType, value) => {
    const others = SERVICE_TYPES.filter((type) => type !== value);
    expect(judge({ service_types: [value] }, { serviceType })).toBe('pass');
    expect(judge({ service_types: others }, { serviceType })).toBe('fail');
  });

  it("can't be compared when none is published, and one of another name is none of them", () => {
    const every = { service_types: [...SERVICE_TYPES] };
    expect(judge(every, { serviceType: null })).toBe('unknown');
    expect(judge(every, { serviceType: 'Lunar' })).toBe('fail');
  });
});

describe('agencies', () => {
  const tides: AgencyTarget = { agencyCode: 'QXTB', parent: 'QX' };

  it.each([
    ['is the agency', 'QXTB', 'QX', 'pass'],
    ['is another agency of the department', 'QXHB', 'QX', 'fail'],
    ['has no agency code', null, 'QX', 'unknown'],
    ['has only the department in its place', 'QX', 'QX', 'unknown'],
    ['has a phrase in its place', 'Other Agencies and Independent Organizations', 'QX', 'unknown'],
    ['has no agency code and is of another department', null, 'ZP', 'fail'],
    ['has only another department in its place', 'ZP', 'ZP', 'fail'],
  ])('one agency, when the announcement %s', (_, hiringAgencyCode, department, outcome) => {
    const record = { hiringAgencyCode, hiringDepartmentCode: department };
    expect(judge({ agencies: [tides] }, record)).toBe(outcome);
  });

  it('knows an agency by the start of its code when the list files it under another parent', () => {
    // The list has the services under Defense. Announcements have them as departments.
    const depot: AgencyTarget = { agencyCode: 'AFQ1', parent: 'DD' };
    const filed = (hiringDepartmentCode: string) =>
      judge({ agencies: [depot] }, { hiringDepartmentCode });
    expect(filed('AF')).toBe('unknown');
    expect(filed('DD')).toBe('unknown');
    expect(filed('NV')).toBe('fail');
  });

  it('knows an agency of a parent whose code does not start its own', () => {
    const kites: AgencyTarget = { agencyCode: 'KS01', parent: 'QX' };
    expect(judge({ agencies: [kites] }, { hiringDepartmentCode: 'QX' })).toBe('unknown');
    expect(judge({ agencies: [{ ...kites, parent: undefined }] }, {})).toBe('fail');
  });

  it.each([
    ['one of its agencies', 'QXTB', 'QX', 'pass'],
    ['no agency code', null, 'QX', 'pass'],
    ['another department', 'QXTB', 'ZP', 'fail'],
  ])('a department covers one with %s', (_, hiringAgencyCode, hiringDepartmentCode, outcome) => {
    const record = { hiringAgencyCode, hiringDepartmentCode };
    expect(judge({ agencies: [{ departmentCode: 'QX' }] }, record)).toBe(outcome);
  });

  it('a group covers whatever has its name as the department, under any code', () => {
    const agencies = [{ departmentName: 'Assorted Invented Boards' }];
    const record = { hiringDepartmentCode: 'KS', hiringDepartmentName: 'Assorted Invented Boards' };
    expect(judge({ agencies }, record)).toBe('pass');
    expect(judge({ agencies }, { ...record, hiringDepartmentName: 'Assorted Boards' })).toBe(
      'fail',
    );
  });

  it('of several, one that matches is enough, and one that might match keeps it open', () => {
    const lights: AgencyTarget = { agencyCode: 'QXHB', parent: 'QX' };
    const boards: AgencyTarget = { departmentCode: 'ZP' };
    expect(judge({ agencies: [tides, { departmentCode: 'QX' }] }, {})).toBe('pass');
    expect(judge({ agencies: [boards, tides] }, {})).toBe('unknown');
    expect(judge({ agencies: [boards, lights] }, { hiringAgencyCode: 'QXTB' })).toBe('fail');
  });
});

describe('what an agency entry covers', () => {
  const entry = (code: string, label = code, parent?: string): CodeEntry => ({
    active: true,
    code,
    label,
    ...(parent && { parent }),
  });
  const tides = entry('QXTB', 'Bureau of Imaginary Tides', 'QX');
  const headquarters = entry('QX00', 'Invented Affairs Headquarters', 'QX');
  const postal = entry('ZP00', 'Pretend Postal Board');
  const group = entry('OT', 'Assorted Invented Boards');
  const list = buildCodeList(
    [entry('QX'), headquarters, tides, postal, entry('ZP01'), group],
    '2026-12-22T17:00:00.000Z',
  );

  it.each([
    ['a department', entry('QX'), { departmentCode: 'QX' }],
    ['an agency', tides, { agencyCode: 'QXTB', parent: 'QX' }],
    ['a 00 beside its department', headquarters, { agencyCode: 'QX00', parent: 'QX' }],
    ['a 00 without its department', postal, { departmentCode: 'ZP' }],
    ['a group', group, { departmentName: 'Assorted Invented Boards' }],
  ])('%s', (_, one, target) => {
    expect(toAgencyTarget(one, list)).toEqual(target);
  });

  it('a 00 without its department matches announcements filed under any code of it', () => {
    const agencies = [toAgencyTarget(postal, list)];
    const filed = (hiringAgencyCode: string) =>
      judge({ agencies }, { hiringAgencyCode, hiringDepartmentCode: 'ZP' });
    expect([filed('ZP00'), filed('ZP01')]).toEqual(['pass', 'pass']);
  });

  it('a 00 beside its department matches only its own', () => {
    const agencies = [toAgencyTarget(headquarters, list)];
    const filed = (hiringAgencyCode: string | null) =>
      judge({ agencies }, { hiringAgencyCode, hiringDepartmentCode: 'QX' });
    expect([filed('QX00'), filed('QXTB'), filed(null)]).toEqual(['pass', 'fail', 'unknown']);
  });

  it('can be asked of the archive, but for a group', () => {
    const scopes = [entry('QX'), tides, postal, group].map((one) =>
      toArchiveScope(toAgencyTarget(one, list)),
    );
    expect(scopes).toEqual([
      { departmentCode: 'QX' },
      { agencyCode: 'QXTB' },
      { departmentCode: 'ZP' },
      undefined,
    ]);
  });
});

describe('grades', () => {
  const graded = (payScale: string | null, minimumGrade?: string, maximumGrade = minimumGrade) => ({
    payScale,
    ...(minimumGrade !== undefined && { minimumGrade }),
    ...(maximumGrade !== undefined && { maximumGrade }),
  });

  it.each([
    ['9', undefined, 'pass'],
    ['11', undefined, 'pass'],
    ['12', undefined, 'fail'],
    [undefined, '9', 'pass'],
    [undefined, '8', 'fail'],
    ['10', '10', 'pass'],
    ['7', '9', 'pass'],
    ['11', '13', 'pass'],
    ['5', '8', 'fail'],
    ['12', '15', 'fail'],
    ['1', '15', 'pass'],
  ])('GS 09 to 11 against %s to %s: %s', (grade_min, grade_max, outcome) => {
    const record = graded('GS', '09', '11');
    expect(judge({ grade_min, grade_max }, record)).toBe(outcome);
    expect(judge({ grade_min, grade_max, pay_plan: 'GS' }, record)).toBe(outcome);
  });

  it.each([
    [{ grade_min: '11' }, 'pass'],
    [{ grade_min: '13' }, 'pass'],
    [{ grade_min: '15' }, 'pass'],
    [{ grade_min: '16' }, 'fail'],
    [{ grade_max: '11' }, 'unknown'],
    [{ grade_max: '16' }, 'unknown'],
    [{ grade_min: '11', grade_max: '13' }, 'unknown'],
    [{ grade_min: '16', grade_max: '17' }, 'fail'],
  ])('a range from 00 to 15 has no lowest grade to compare: %o is %s', (query, outcome) => {
    expect(judge(query, graded('GS', '00', '15'))).toBe(outcome);
  });

  it('compares numbers as numbers', () => {
    expect(judge({ grade_min: '9' }, graded('GS', '11'))).toBe('pass');
    expect(judge({ grade_max: '11' }, graded('GS', '9'))).toBe('pass');
    expect(judge({ grade_min: '012' }, graded('GS', '12'))).toBe('pass');
  });

  it('takes the ends in either order', () => {
    expect(judge({ grade_min: '13', grade_max: '9' }, graded('GS', '11'))).toBe('pass');
    expect(judge({ grade_min: '13', grade_max: '9' }, graded('GS', '14'))).toBe('fail');
    expect(judge({ grade_min: '13', grade_max: '9' }, graded('GS', '7'))).toBe('fail');
  });

  it('leaves another plan open when none was chosen, and rules it out when one was', () => {
    const trades = graded('WG', '10');
    expect(judge({ grade_min: '9' }, trades)).toBe('unknown');
    expect(judge({ grade_min: '9', pay_plan: 'GS' }, trades)).toBe('fail');
    expect(judge({ grade_min: '9', pay_plan: 'WG' }, trades)).toBe('pass');
    expect(judge({ grade_min: '11', pay_plan: 'WG' }, trades)).toBe('fail');
  });

  it('leaves one without a pay plan open either way', () => {
    expect(judge({ grade_min: '9' }, graded(null, '09'))).toBe('unknown');
    expect(judge({ pay_plan: 'GS' }, graded(null, '09'))).toBe('unknown');
  });

  it('takes a plan by itself, graded or not', () => {
    expect(judge({ pay_plan: 'ES' }, graded('ES', '00'))).toBe('pass');
    expect(judge({ pay_plan: 'ES' }, graded('ES'))).toBe('pass');
    expect(judge({ pay_plan: 'ES' }, graded('GS', '15'))).toBe('fail');
    expect(judge({ pay_plan: 'ES', grade_min: '1' }, graded('ES', '00'))).toBe('unknown');
  });

  it.each([
    ['letters in order', { pay_plan: 'SV', grade_min: 'F', grade_max: 'H' }, ['G', 'G'], 'pass'],
    ['letters below', { pay_plan: 'SV', grade_min: 'F' }, ['D', 'E'], 'fail'],
    ['a number against a letter', { pay_plan: 'SV', grade_min: '5' }, ['G', 'G'], 'unknown'],
    ['a word against itself', { pay_plan: 'AD', grade_min: 'AA' }, ['AA', 'AA'], 'pass'],
    ['a word against a letter', { pay_plan: 'AD', grade_min: 'AA' }, ['B', 'B'], 'unknown'],
    ['a grade with its plan', { pay_plan: 'HS', grade_min: '3' }, ['HS2', 'HS4'], 'pass'],
    ['one with its plan, below', { pay_plan: 'HS', grade_min: '5' }, ['HS2', 'HS4'], 'fail'],
  ])('%s', (_, query, [lowest, highest], outcome) => {
    expect(judge(query, graded(query.pay_plan, lowest, highest))).toBe(outcome);
  });
});

describe('salary_min', () => {
  it.each([
    ['the top of yearly pay', 94500, 'Per Year', 94500, 'pass'],
    ['a dollar over it', 94500, 'Per Year', 94501, 'fail'],
    ['hourly pay over 2,087 hours', 40, 'Per Hour', 83480, 'pass'],
    ['a dollar over that', 40, 'Per Hour', 83481, 'fail'],
    ['daily pay', 900, 'Per Day', 1, 'unknown'],
    ['no pay at all', 0, 'Without Compensation', 0, 'unknown'],
    ['a yearly zero', 0, 'Per Year', 0, 'pass'],
  ])('compares with %s', (_, maximumSalary, salaryType, salary_min, outcome) => {
    const record = { minimumSalary: 0, maximumSalary, salaryType };
    expect(judge({ salary_min }, record)).toBe(outcome);
  });

  it('leaves one open that publishes no top, or no period', () => {
    expect(judge({ salary_min: 1 }, { minimumSalary: 90000, salaryType: 'Per Year' })).toBe(
      'unknown',
    );
    expect(judge({ salary_min: 1 }, { maximumSalary: 90000 })).toBe('unknown');
  });
});

describe('keywords', () => {
  const record: Partial<AnnouncementRecord> = {
    positionTitle: 'IT Specialist (Data Management)',
    hiringAgencyCode: 'QXTB',
    hiringAgencyName: 'Bureau of Imaginary Tides',
    hiringSubelementName: 'Harbor Desk',
    ...inSeries('1360', '2210'),
  };

  it.each([
    ['a word of the title', 'specialist', 'pass'],
    ['the start of a word, from three letters', 'spe', 'pass'],
    ['two letters that are a word', 'IT', 'pass'],
    ['two letters that only start one', 'sp', 'fail'],
    ['the end of a word', 'ialist', 'fail'],
    ['words in another order', 'management specialist', 'pass'],
    ['the agency', 'imaginary tides', 'pass'],
    ['the department', 'invented affairs', 'pass'],
    ['the organization', 'harbor desk', 'pass'],
    ['a series name', 'oceanography', 'pass'],
    ['the name of its second series', 'information technology', 'pass'],
    ['the acronym of the agency', 'BIT', 'pass'],
    ['the acronym of the department', 'diva', 'pass'],
    ['words from the title, a series, and an acronym together', 'data oceanography bit', 'pass'],
    ['one word that is nowhere', 'specialist zebra', 'fail'],
    ['another agency of the department', 'HLA', 'fail'],
    ['another series', 'nurse', 'fail'],
  ])('finds %s', (_, keywords, outcome) => {
    expect(judge({ keywords }, record, NAMES)).toBe(outcome);
  });

  it('has only what the announcement publishes until the lists are in', () => {
    expect(judge({ keywords: 'imaginary specialist' }, record)).toBe('pass');
    expect(judge({ keywords: 'oceanography' }, record)).toBe('fail');
    expect(judge({ keywords: 'BIT' }, record)).toBe('fail');
  });

  it("takes the agency's name from the list when the announcement leaves it out", () => {
    const nameless = { ...record, hiringAgencyName: null };
    expect(judge({ keywords: 'imaginary' }, nameless, NAMES)).toBe('pass');
    expect(judge({ keywords: 'imaginary' }, nameless)).toBe('fail');
  });

  it("goes by the announcement's own name for the agency when it has one", () => {
    const renamed = { ...record, hiringAgencyName: 'Tide Office' };
    expect(judge({ keywords: 'tide office' }, renamed, NAMES)).toBe('pass');
    expect(judge({ keywords: 'imaginary' }, renamed, NAMES)).toBe('fail');
  });

  it('tells announcements in different series and agencies apart', () => {
    const [test] = FILTERS.flatMap(({ build }) => build({ keywords: 'nurse hla' }, NAMES) ?? []);
    const at = (hiringAgencyCode: string, series: string) =>
      test?.(toAnnouncement({ hiringAgencyCode, ...inSeries(series) }));
    expect([
      at('QXHB', '0610'),
      at('QXTB', '0610'),
      at('QXHB', '1360'),
      at('QXHB', '0610'),
    ]).toEqual(['pass', 'fail', 'fail', 'pass']);
  });

  it('is no filter without a word in it', () => {
    expect(FILTERS.flatMap(({ build }) => build({ keywords: ' * ' }, NAMES) ?? [])).toEqual([]);
  });
});

describe('places', () => {
  const inTwo = {
    positionlocations: [location('Astoria', 'Oregon'), location('Savannah', 'Georgia')],
  };

  it('needs one location that has everything asked for', () => {
    expect(judge({ states: ['Oregon'], city: 'Astoria' }, inTwo)).toBe('pass');
    expect(judge({ states: ['Georgia'], city: 'Astoria' }, inTwo)).toBe('fail');
  });

  it('is left open by one location that might be it, unless another is', () => {
    const negotiable = location('Location Negotiable After Selection', null);
    const abroad = location('Reykjavik', null, 'Iceland');
    const among = (...positionlocations: ReturnType<typeof location>[]) =>
      judge({ states: ['Oregon'] }, { positionlocations });
    expect(among(abroad, negotiable)).toBe('unknown');
    expect(among(negotiable, location('Astoria', 'Oregon'))).toBe('pass');
    expect(among(abroad, location('Savannah', 'Georgia'))).toBe('fail');
  });

  it.each([
    [{ states: ['Oregon'] }, 'unknown'],
    [{ city: 'Astoria' }, 'unknown'],
    [{ city: 'Tokyo, Japan' }, 'fail'],
    [{ country: 'Japan' }, 'unknown'],
    [{ remote: true }, 'fail'],
  ])('an announcement that lists no location, against %o: %s', (query, outcome) => {
    expect(judge(query, {})).toBe(outcome);
    expect(judge(query, { positionlocations: [location(null, null, null)] })).toBe(outcome);
  });
});
