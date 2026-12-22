/**
 * @fileoverview Tests for what a USAJOBS answer must hold to be read, and what it may lack.
 * @module tests/services/usajobs/raw-schemas.test
 */

import { describe, expect, it } from 'vitest';
import {
  codeListEnvelopeSchema,
  pageEnvelopeSchema,
  rawAnnouncementSchema,
  rawAnnouncementTextSchema,
  rawCodeSchema,
} from '@/services/usajobs/raw-schemas.js';
import {
  announcement,
  announcementText,
  code,
  codeListBody,
  pageBody,
  sparseAnnouncement,
} from '../../helpers/usajobs-records.js';

/** The path of every field a schema objects to, so a record fails for the reason meant. */
function objections(result: { error?: { issues: { path: PropertyKey[] }[] } | undefined }) {
  return (result.error?.issues ?? []).map((issue) => issue.path.join('.'));
}

const REQUIRED = [
  'usajobsControlNumber',
  'positionTitle',
  'hiringDepartmentCode',
  'hiringDepartmentName',
  'positionOpenDate',
  'positionCloseDate',
];

describe('rawAnnouncementSchema', () => {
  it('reads a record with nothing but the six fields every one has', () => {
    expect(rawAnnouncementSchema.parse(sparseAnnouncement())).toEqual({
      usajobsControlNumber: '900000001',
      positionTitle: 'Tide Table Clerk',
      hiringDepartmentCode: 'QX',
      hiringDepartmentName: 'Department of Invented Affairs',
      positionOpenDate: '2026-12-14',
      positionCloseDate: '2027-01-08',
    });
  });

  it.each(REQUIRED)('turns down a record whose %s is missing or null', (field) => {
    const { [field]: _, ...without } = announcement() as Record<string, unknown>;

    expect(objections(rawAnnouncementSchema.safeParse(without))).toEqual([field]);
    expect(objections(rawAnnouncementSchema.safeParse({ ...without, [field]: null }))).toEqual([
      field,
    ]);
  });

  it('reads a record whose other fields are all null', () => {
    const nulls = Object.fromEntries(
      Object.entries(announcement()).map(([field, value]) => [
        field,
        REQUIRED.includes(field) ? value : null,
      ]),
    );

    const record = rawAnnouncementSchema.parse(nulls);

    expect(record.positionTitle).toBe('Tide Table Clerk');
    expect(record.hiringAgencyName).toBeNull();
    expect(record.maximumSalary).toBeNull();
    expect(record.positionlocations).toBeNull();
  });

  it('keeps grades, pay, and every nested entry as published, and drops unread fields', () => {
    const record = rawAnnouncementSchema.parse(
      announcement({
        minimumGrade: '00',
        maximumGrade: '09',
        minimumSalary: 21.75,
        hiringpaths: [{ hiringPath: 'Veterans' }, { hiringPath: null }, {}],
        jobcategories: [{ series: '2210' }, { series: '0303' }, { series: '1550' }],
      }),
    );

    expect(record).toMatchObject({
      minimumGrade: '00',
      maximumGrade: '09',
      minimumSalary: 21.75,
      maximumSalary: 94500.5,
      hiringpaths: [{ hiringPath: 'Veterans' }, { hiringPath: null }, {}],
      jobcategories: [{ series: '2210' }, { series: '0303' }, { series: '1550' }],
      positionlocations: [
        {
          positionLocationCity: 'Astoria',
          positionLocationState: 'Oregon',
          positionLocationCountry: 'United States',
        },
        {
          positionLocationCity: 'Reykjavik',
          positionLocationState: null,
          positionLocationCountry: 'Iceland',
        },
      ],
    });
    expect(record).not.toHaveProperty('whoMayApply');
    expect(record).not.toHaveProperty('teleworkEligible');
  });

  it('reads a control number sent as digits in a string', () => {
    const record = rawAnnouncementSchema.parse(
      sparseAnnouncement({ usajobsControlNumber: '900000042' }),
    );

    expect(record.usajobsControlNumber).toBe('900000042');
  });

  it.each([0, -5, 9000.5, '', 'QX-27-0001', '900 000', true])(
    'turns down %j as a control number',
    (usajobsControlNumber) => {
      const result = rawAnnouncementSchema.safeParse({
        ...sparseAnnouncement(),
        usajobsControlNumber,
      });

      expect(objections(result)).toEqual(['usajobsControlNumber']);
    },
  );

  it.each([
    ['positionOpenDate', '12/14/2026'],
    ['positionOpenDate', '2026-02-30'],
    ['positionCloseDate', '2027-01-08T00:00:00'],
    ['positionCloseDate', ''],
    ['positionExpireDate', 'never'],
    ['maximumSalary', '94500.50'],
    ['minimumGrade', 9],
    ['hiringpaths', 'The public'],
  ])('turns down a %s of %j', (field, value) => {
    const result = rawAnnouncementSchema.safeParse({ ...announcement(), [field]: value });

    expect(objections(result)).toEqual([field]);
  });

  it('names the nested entry that is wrong', () => {
    const result = rawAnnouncementSchema.safeParse({
      ...announcement(),
      jobcategories: [{ series: '1360' }, { series: 303 }],
    });

    expect(objections(result)).toEqual(['jobcategories.1.series']);
  });
});

describe('rawAnnouncementTextSchema', () => {
  it('reads a text with a control number and nothing else', () => {
    expect(rawAnnouncementTextSchema.parse({ usajobsControlNumber: 900000001 })).toEqual({
      usajobsControlNumber: '900000001',
    });
  });

  it('turns down a text without its control number', () => {
    const { usajobsControlNumber: _, ...without } = announcementText();

    expect(objections(rawAnnouncementTextSchema.safeParse(without))).toEqual([
      'usajobsControlNumber',
    ]);
  });

  it('turns down a section that is not text', () => {
    const result = rawAnnouncementTextSchema.safeParse({
      ...announcementText(),
      evaluations: { html: '<p>By points</p>' },
    });

    expect(objections(result)).toEqual(['evaluations']);
  });
});

describe('rawCodeSchema', () => {
  it('reads an entry with and without a parent', () => {
    expect(rawCodeSchema.parse(code())).toEqual({
      Code: 'QXTB',
      Value: 'Bureau of Imaginary Tides',
      IsDisabled: 'No',
    });
    expect(rawCodeSchema.parse(code({ ParentCode: '', Acronym: null }))).toMatchObject({
      ParentCode: '',
      Acronym: null,
    });
  });

  it.each([
    ['Code', 303],
    ['Value', null],
    ['IsDisabled', 'no'],
    ['IsDisabled', false],
  ])('turns down a %s of %j', (field, value) => {
    expect(objections(rawCodeSchema.safeParse({ ...code(), [field]: value }))).toEqual([field]);
  });
});

describe('the envelopes', () => {
  it('leave the records for later, so one bad record is not a bad page', () => {
    const records = [null, 'not a record', { any: 'thing' }];

    expect(pageEnvelopeSchema.parse(pageBody(records)).data).toEqual(records);
    expect(codeListEnvelopeSchema.parse(codeListBody(records)).CodeList[0].ValidValue).toEqual(
      records,
    );
  });

  it('take a missing or null paging, and one without next', () => {
    expect(pageEnvelopeSchema.safeParse({ data: [] }).success).toBe(true);
    expect(pageEnvelopeSchema.safeParse({ data: [], paging: null }).success).toBe(true);
    expect(
      pageEnvelopeSchema.safeParse({ data: [], paging: { metadata: { totalCount: 0 } } }).success,
    ).toBe(true);
  });

  it.each([-1, 1.5, '12', null])('turn down a count of %j', (totalCount) => {
    const result = pageEnvelopeSchema.safeParse({ data: [], paging: { metadata: { totalCount } } });

    expect(objections(result)).toEqual(['paging.metadata.totalCount']);
  });
});
