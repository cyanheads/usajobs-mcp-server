/**
 * @fileoverview An announcement as the server holds it: one USAJOBS record with its text tidied,
 * its codes checked, and its lists in a fixed order. Search, history, the copy on disk, and the
 * SQL tables all start from it. Anything USAJOBS left blank stays absent.
 *
 * Agencies and series are kept as codes and as published text. Their names come from the code
 * lists when something is shown, so they appear as soon as the lists have loaded.
 * @module services/announcements/announcement
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { CodeNames } from '../reference/code-names.js';
import { toHiringPathCodes } from '../reference/hiring-paths.js';
import type { RawAnnouncement } from '../usajobs/raw-schemas.js';
import { cleanPlainHtml } from './announcement-text.js';
import { toOneLine } from './blank-text.js';
import { repairMisread } from './misread-text.js';
import { toWords } from './word-match.js';

const text = z.string().optional();

const placeSchema = z.object({ city: text, state: text, country: text });

/** Where a job is. Outside the US there is no state. City can also be a phrase, such as "Location Negotiable After Selection". */
export type Place = z.infer<typeof placeSchema>;

/** Everything about an announcement that is worth writing to disk. */
export const storedAnnouncementSchema = z.object({
  controlNumber: z.string(),
  announcementNumber: text,
  applyOnUsajobs: z.boolean().optional(),
  title: z.string(),
  agencyName: text,
  /** Two to four characters. About 1% of records have a phrase in its place, or a department's code. */
  agencyCode: text,
  departmentName: z.string(),
  departmentCode: z.string(),
  organization: text,
  /** Four-digit codes, ascending. */
  series: z.array(z.string()),
  payPlan: text,
  /** Without leading zeros. Absent for a pay plan that has no grades. */
  gradeMin: text,
  gradeMax: text,
  /** A grade, or a word such as "None". */
  promotionPotential: text,
  /** US dollars for each `salaryPeriod`. */
  salaryMin: z.number().optional(),
  salaryMax: z.number().optional(),
  salaryPeriod: text,
  /** Hiring-path codes in table order, then any label that has no code. */
  openTo: z.array(z.string()),
  /** In alphabetical order of {@link placeName}. */
  locations: z.array(placeSchema),
  appointmentType: text,
  serviceType: text,
  workSchedule: text,
  clearance: text,
  travel: text,
  supervisory: z.boolean().optional(),
  /** A number in digits, `many`, or `few`. */
  totalOpenings: text,
  /** Dates are `YYYY-MM-DD`, in US Eastern time. */
  opens: z.iso.date(),
  closes: z.iso.date(),
  /** Can fall before `opens`, between the dates, or after `closes`, so it says nothing by itself. */
  expireDate: z.iso.date().optional(),
  closingType: text,
  /** Absent on the day of posting. */
  status: text,
});

export type StoredAnnouncement = z.infer<typeof storedAnnouncementSchema>;

/** An announcement in memory. */
export interface Announcement extends StoredAnnouncement {
  /**
   * The words of the title, agency, department, and organization as published, each once,
   * separated by spaces. A title prefilter only: the original fields retain the neighbors
   * needed to match compounds. Names and acronyms from code lists are absent.
   */
  readonly searchText: string;
}

const AGENCY_CODE = /^[A-Z0-9]{2,4}$/;
const UNITED_STATES = 'United States';
const REMOTE_CITY = 'Anywhere in the U.S. (remote job)';
const NEGOTIABLE_CITY = 'Location Negotiable After Selection';
const ACCEPTING_STATUS = 'Accepting applications';
const CANCELED_STATUS = 'Job canceled';
/** The divisor 5 U.S.C. 5504(b) sets between a yearly and an hourly rate of pay. */
const HOURS_A_YEAR = 2087;

/** Turns a checked USAJOBS record into an {@link Announcement}. */
export function normalizeAnnouncement(raw: RawAnnouncement): Announcement {
  const agencyCode = published(raw.hiringAgencyCode);
  const hasCode = agencyCode !== undefined && AGENCY_CODE.test(agencyCode);
  return withSearchText({
    controlNumber: raw.usajobsControlNumber,
    announcementNumber: published(raw.announcementNumber),
    applyOnUsajobs: toFlag(raw.disableAppyOnline, 'N'),
    title: tidy(raw.positionTitle),
    // A phrase in place of the code is repeated as the name, and names no agency.
    agencyName: agencyCode === undefined || hasCode ? published(raw.hiringAgencyName) : undefined,
    agencyCode: hasCode ? agencyCode : undefined,
    departmentName: tidy(raw.hiringDepartmentName),
    departmentCode: tidy(raw.hiringDepartmentCode),
    organization: published(raw.hiringSubelementName),
    series: toSeriesCodes(raw.jobcategories ?? []),
    payPlan: published(raw.payScale),
    gradeMin: toGrade(raw.minimumGrade),
    gradeMax: toGrade(raw.maximumGrade),
    promotionPotential: toGrade(raw.promotionPotential),
    salaryMin: raw.minimumSalary ?? undefined,
    salaryMax: raw.maximumSalary ?? undefined,
    salaryPeriod: published(raw.salaryType),
    openTo: toHiringPathCodes(present((raw.hiringpaths ?? []).map((path) => path.hiringPath))),
    locations: toPlaces(raw.positionlocations ?? []),
    appointmentType: published(raw.appointmentType),
    serviceType: published(raw.serviceType),
    workSchedule: published(raw.workSchedule),
    clearance: published(raw.securityClearance),
    travel: published(raw.travelRequirement),
    supervisory: toFlag(raw.supervisoryStatus),
    totalOpenings: toOpenings(raw.totalOpenings),
    opens: raw.positionOpenDate,
    closes: raw.positionCloseDate,
    expireDate: raw.positionExpireDate ?? undefined,
    closingType: published(raw.announcementClosingTypeDescription),
    status: published(raw.positionOpeningStatus),
  });
}

/** Adds the search text, for an announcement just read from USAJOBS or from disk. */
export function withSearchText(stored: StoredAnnouncement): Announcement {
  const { title, agencyName, departmentName, organization } = stored;
  const words = toWords([title, agencyName, departmentName, organization].join(' '));
  return { ...stored, searchText: [...new Set(words)].join(' ') };
}

/** `City, State`, or `City, Country` outside the US. A US place without a state is its city alone. */
export function placeName({ city, state, country }: Place): string {
  const region = state ?? (city !== undefined && country === UNITED_STATES ? undefined : country);
  return [city, region].filter((part) => part !== undefined).join(', ');
}

/** The announcement's page on USAJOBS. */
export function announcementUrl({ controlNumber }: StoredAnnouncement): string {
  return `https://www.usajobs.gov/job/${controlNumber}`;
}

/** What to call the hiring agency: its name as published, the list's name for its code, or its department. */
export function hiringAgency(
  { agencyCode, agencyName, departmentName }: StoredAnnouncement,
  names: CodeNames,
): string {
  const listed = agencyCode === undefined ? undefined : names.agency(agencyCode);
  return agencyName ?? listed ?? departmentName;
}

/** Whether the job can be done from anywhere in the US. */
export function isRemote({ locations }: StoredAnnouncement): boolean {
  return locations.some(isRemotePlace);
}

/** Whether one of its locations is settled only after a selection. */
export function isPlaceNegotiable({ locations }: StoredAnnouncement): boolean {
  return locations.some(({ city }) => city === NEGOTIABLE_CITY);
}

/** Whether a location stands for anywhere in the US. */
export function isRemotePlace({ city }: Place): boolean {
  return city === REMOTE_CITY;
}

/** Whether applications can be sent on this day (`YYYY-MM-DD`, US Eastern). Dates alone don't say: a canceled announcement keeps them. */
export function isOpenOn({ status, opens, closes }: StoredAnnouncement, day: string): boolean {
  return (status === undefined || status === ACCEPTING_STATUS) && opens <= day && day <= closes;
}

/** Whether the agency canceled it, as far as USAJOBS was told. */
export function isCanceled({ status }: StoredAnnouncement): boolean {
  return status === CANCELED_STATUS;
}

/** An amount of pay as US dollars a year, or `undefined` unless it is paid by the year or the hour. */
export function toAnnualPay(amount: number, period: string | undefined): number | undefined {
  if (period === 'Per Year') return amount;
  if (period === 'Per Hour') return Math.round(amount * HOURS_A_YEAR);
  return;
}

/** The top of the advertised pay in US dollars a year, or `undefined` when it can't be told. */
export function topAnnualPay({ salaryMax, salaryPeriod }: StoredAnnouncement): number | undefined {
  return salaryMax === undefined ? undefined : toAnnualPay(salaryMax, salaryPeriod);
}

/** One line of text, with recognized HTML and strict entities cleaned and unseen characters removed. */
function tidy(value: string): string {
  return toOneLine(cleanPlainHtml(repairMisread(value)));
}

/** Tidied text, or `undefined` when USAJOBS published none. */
function published(value: string | null | undefined): string | undefined {
  return (value && tidy(value)) || undefined;
}

function present(values: readonly (string | null | undefined)[]): string[] {
  return values.map(published).filter((value) => value !== undefined);
}

/** `09` is grade 9. Only zeros is how USAJOBS says the pay plan has no grades. */
function toGrade(value: string | null | undefined): string | undefined {
  return published(value)?.replace(/^0+/, '') || undefined;
}

function toFlag(value: unknown, yes: 'Y' | 'N' = 'Y'): boolean | undefined {
  return value === 'Y' || value === 'N' ? value === yes : undefined;
}

/** `001` is one opening, and `MANY`, `Many`, and `many` are the same answer. */
function toOpenings(value: string | null | undefined): string | undefined {
  const openings = published(value);
  if (openings === undefined) return;
  if (/^\d+$/.test(openings)) return openings.replace(/^0+(?=\d)/, '');
  return /^(?:many|few)$/i.test(openings) ? openings.toLowerCase() : openings;
}

/** Sorted, because USAJOBS doesn't promise an order. */
function toSeriesCodes(categories: NonNullable<RawAnnouncement['jobcategories']>): string[] {
  return [...new Set(present(categories.map(({ series }) => series)))].sort();
}

/** Sorted, because USAJOBS changes the order between requests, and a row shows only the first few. */
function toPlaces(locations: NonNullable<RawAnnouncement['positionlocations']>): Place[] {
  return locations
    .map((location) => ({
      city: published(location.positionLocationCity),
      state: published(location.positionLocationState),
      country: published(location.positionLocationCountry),
    }))
    .map((place) => ({ place, name: placeName(place) }))
    .filter(({ name }) => name !== '')
    .sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)))
    .map(({ place }) => place);
}
