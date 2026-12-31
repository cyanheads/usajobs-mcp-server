/**
 * @fileoverview Builders for invented USAJOBS records, in the shape the API sends them. Pass
 * overrides for what a test is about; spread a built record to make one that breaks the shape.
 * @module tests/helpers/usajobs-records
 */

import type { z } from '@cyanheads/mcp-ts-core';
import type {
  rawAnnouncementSchema,
  rawAnnouncementTextSchema,
  rawCodeSchema,
} from '@/services/usajobs/raw-schemas.js';

export type AnnouncementRecord = z.input<typeof rawAnnouncementSchema>;
export type TextRecord = z.input<typeof rawAnnouncementTextSchema>;
export type CodeRecord = z.input<typeof rawCodeSchema>;

/** Some of the fields that come with every record and are never read. */
const UNREAD_FIELDS = {
  agencyLevel: 2,
  vendor: 'Invented Staffing',
  whoMayApply: null,
  teleworkEligible: 'N',
  drugTestRequired: 'N',
  relocationExpensesReimbursed: 'N',
};

/** Only the fields every record has. */
export function sparseAnnouncement(
  overrides: Partial<AnnouncementRecord> = {},
): AnnouncementRecord {
  return {
    usajobsControlNumber: 900000001,
    positionTitle: 'Tide Table Clerk',
    hiringDepartmentCode: 'QX',
    hiringDepartmentName: 'Department of Invented Affairs',
    positionOpenDate: '2026-12-14',
    positionCloseDate: '2027-01-08',
    ...overrides,
  };
}

/** A record with every field filled: two series, two locations, two hiring paths. */
export function announcement(overrides: Partial<AnnouncementRecord> = {}): AnnouncementRecord {
  return {
    ...UNREAD_FIELDS,
    ...sparseAnnouncement(),
    announcementNumber: 'QX-27-0001-TT',
    announcementClosingTypeDescription: 'Closing Date',
    appointmentType: 'Permanent',
    disableAppyOnline: 'N',
    hiringAgencyCode: 'QXTB',
    hiringAgencyName: 'Bureau of Imaginary Tides',
    hiringSubelementName: 'Harbor Desk',
    minimumGrade: '09',
    maximumGrade: '11',
    promotionPotential: '12',
    payScale: 'GS',
    minimumSalary: 61000,
    maximumSalary: 94500.5,
    salaryType: 'Per Year',
    positionExpireDate: '2027-01-08',
    positionOpeningStatus: 'Accepting applications',
    securityClearance: 'Not Required',
    serviceType: 'Competitive',
    supervisoryStatus: 'N',
    totalOpenings: '3',
    travelRequirement: 'Occasional travel',
    workSchedule: 'Full-time',
    hiringpaths: [{ hiringPath: 'The public' }, { hiringPath: 'Veterans' }],
    jobcategories: [{ series: '1360' }, { series: '0303' }],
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
    ...overrides,
  };
}

/** The text of one announcement: plain text and HTML, some sections null, some left out. */
export function announcementText(overrides: Partial<TextRecord> = {}): TextRecord {
  return {
    usajobsControlNumber: 900000001,
    summary: 'Keep the tide tables of an invented harbor.',
    duties: '<ul><li>Copy the tables</li><li>Check the moon&#39;s phase</li></ul>',
    requirementsQualifications: '<p>One year of reading tables at the <b>GS-07</b> level.</p>',
    howToApply: '<p>Apply through the invented form.</p>',
    benefitsURL: 'https://www.example.gov/benefits',
    hiringPathExplanation: 'Anyone who can read a tide table',
    otherInformation: null,
    requirementsEducation: null,
    ...overrides,
  };
}

/** One code-list entry. `agencysubelements` entries add `ParentCode` and `Acronym`. */
export function code(overrides: Partial<CodeRecord> = {}): CodeRecord {
  return { Code: 'QXTB', Value: 'Bureau of Imaginary Tides', IsDisabled: 'No', ...overrides };
}

/** The body of an archive page. `more` is what every page but the last one carries. */
export function pageBody(data: unknown[], more?: { next: string; totalCount: number }) {
  if (!more) return { data };
  const metadata = { totalCount: more.totalCount, pageSize: 500, continuationToken: 'unread' };
  return { paging: { metadata, next: more.next }, data };
}

/** The body of a code list. */
export function codeListBody(entries: unknown[]) {
  return {
    CodeList: [{ ValidValue: entries, id: 'Invented' }],
    DateGenerated: '2026-12-21T10:00:00.000',
  };
}
