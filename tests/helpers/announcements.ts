/**
 * @fileoverview Announcements as the server holds them, for tests of code that never sees a raw
 * record, and names for a few invented codes.
 * @module tests/helpers/announcements
 */

import { type Announcement, normalizeAnnouncement } from '@/services/announcements/announcement.js';
import type { CodeNames } from '@/services/reference/code-names.js';
import { rawAnnouncementSchema } from '@/services/usajobs/raw-schemas.js';
import { type AnnouncementRecord, sparseAnnouncement } from './usajobs-records.js';

/** A record that has only what every record has, and `overrides`, read the way the server reads one. */
export function toAnnouncement(overrides: Partial<AnnouncementRecord> = {}): Announcement {
  return normalizeAnnouncement(rawAnnouncementSchema.parse(sparseAnnouncement(overrides)));
}

/** Announcements by a letter each, which says more than a control number. Numbers go up from 1. */
export function lettered(records: Readonly<Record<string, Partial<AnnouncementRecord>>>) {
  const letters = new Map<Announcement, string>();
  for (const [letter, record] of Object.entries(records)) {
    letters.set(toAnnouncement({ usajobsControlNumber: 1 + letters.size, ...record }), letter);
  }
  return {
    rows: [...letters.keys()],
    /** The letters of these rows, in their order. */
    spell: (rows: readonly Announcement[] = []) => rows.map((row) => letters.get(row)).join(''),
  };
}

/** A location as records have it. Outside the US `state` is null. */
export function location(
  city: string | null,
  state: string | null,
  country: string | null = 'United States',
) {
  return {
    positionLocationCity: city,
    positionLocationState: state,
    positionLocationCountry: country,
  };
}

/** The labels of hiring paths, as records have them. */
export function openTo(...labels: string[]) {
  return { hiringpaths: labels.map((hiringPath) => ({ hiringPath })) };
}

export function inSeries(...codes: string[]) {
  return { jobcategories: codes.map((series) => ({ series })) };
}

/** One GS grade, at both ends of the range. */
export const gs = (grade: string) => ({
  payScale: 'GS',
  minimumGrade: grade,
  maximumGrade: grade,
});

const AGENCIES = new Map([
  ['QX', { label: 'Department of Invented Affairs', acronym: 'DIVA' }],
  ['QXHB', { label: 'Harbor Lights Administration', acronym: 'HLA' }],
  ['QXTB', { label: 'Bureau of Imaginary Tides', acronym: 'BIT' }],
]);
const SERIES = new Map([
  ['0303', 'Miscellaneous Clerk And Assistant'],
  ['0610', 'Nurse'],
  ['1360', 'Oceanography'],
  ['2210', 'Information Technology Management'],
]);

/** What the code lists know once they are in. */
export const NAMES: CodeNames = {
  agency: (code) => AGENCIES.get(code)?.label,
  agencyAcronym: (code) => AGENCIES.get(code)?.acronym,
  series: (code) => SERIES.get(code),
};

/** Before the code lists are in. */
export const NO_NAMES: CodeNames = {
  agency: () => undefined,
  agencyAcronym: () => undefined,
  series: () => undefined,
};
