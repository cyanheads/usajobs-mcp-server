/**
 * @fileoverview The announcement row that search, history, and the single-announcement tool all
 * return: its schema, how it is built, and its Markdown. Both forms carry the same data.
 * @module mcp-server/tools/shared/announcement-row
 */

import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import {
  type Announcement,
  announcementUrl,
  hiringAgency,
  isRemote,
  type Place,
  placeName,
  toAnnualPay,
} from '../../../services/announcements/announcement.js';
import type { CodeNames } from '../../../services/reference/code-names.js';
import { HIRING_PATHS } from '../../../services/reference/hiring-paths.js';
import { codeWithName } from './attribution.js';

/** How many locations a row in a list shows. Some announcements have over 300. */
const LISTED_LOCATIONS = 5;

const PATH_KEY = HIRING_PATHS.map(({ code, label }) => `${code} = ${label}`).join('; ');

export const announcementRowSchema = z.object({
  control_number: z
    .string()
    .describe('The number USAJOBS gives each announcement. It identifies the announcement.'),
  announcement_number: z
    .string()
    .optional()
    .describe("The agency's own number. Several announcements can share one."),
  title: z.string().describe('Job title.'),
  url: z.string().describe('The announcement page on USAJOBS.'),
  apply_on_usajobs: z
    .boolean()
    .optional()
    .describe(
      'Whether USAJOBS marks online applications as enabled. Follow the agency’s application instructions if they differ.',
    ),
  agency: z.string().describe('The hiring agency, or its department when no agency is named.'),
  agency_code: z.string().optional().describe('Code of the agency.'),
  department: z.string().describe('The department or independent agency it belongs to.'),
  department_code: z.string().describe('Code of the department.'),
  organization: z.string().optional().describe('The office or unit within the agency.'),
  series: z
    .array(
      z
        .object({
          code: z.string().describe('Four-digit occupational series.'),
          name: z.string().optional().describe('Name of the occupation.'),
        })
        .describe('One occupational series.'),
    )
    .describe('The occupations the job can be filled in, in code order.'),
  pay_plan: z
    .string()
    .optional()
    .describe('Pay plan code, such as GS. Grades compare only within one pay plan.'),
  grade_min: z
    .string()
    .optional()
    .describe('Lowest grade offered in this pay plan. Absent when the plan has no grades.'),
  grade_max: z
    .string()
    .optional()
    .describe('Highest grade offered in this pay plan. Absent when the plan has no grades.'),
  promotion_potential: z
    .string()
    .optional()
    .describe('Highest grade reachable without competing again, or None, as published.'),
  salary_min: z
    .number()
    .optional()
    .describe('Lowest advertised pay in US dollars, for the time salary_period names.'),
  salary_max: z
    .number()
    .optional()
    .describe('Highest advertised pay in US dollars, for the time salary_period names.'),
  salary_period: z.string().optional().describe('Such as Per Year or Per Hour.'),
  salary_max_annual: z
    .number()
    .optional()
    .describe(
      'Derived, for hourly pay only: salary_max times 2,087, the divisor 5 U.S.C. 5504(b) sets for hourly rates. Approximate, since USAJOBS gives hourly pay in whole dollars.',
    ),
  open_to: z
    .array(z.string())
    .describe(
      `The groups whose applications are accepted. ${PATH_KEY}. A group without a code appears as USAJOBS words it.`,
    ),
  locations: z
    .array(z.string())
    .describe(
      'Places the job can be, as "City, State", or "City, Country" outside the US. location_count says how many there are in all. A search shows five of them at most, those that match a place filter first, and usajobs_get_announcement shows all.',
    ),
  location_count: z.int().describe('How many locations the announcement lists.'),
  remote: z.boolean().describe('Whether the job can be done from anywhere in the US.'),
  appointment_type: z.string().optional().describe('Such as Permanent, Term, or Temporary.'),
  service_type: z.string().optional().describe('Competitive, Excepted, or Senior Executive.'),
  work_schedule: z.string().optional().describe('Such as Full-time or Intermittent.'),
  clearance: z.string().optional().describe('Security clearance the job requires.'),
  supervisory: z.boolean().optional().describe('Whether the job supervises others.'),
  travel: z.string().optional().describe('How much travel the job asks for, as published.'),
  total_openings: z
    .string()
    .optional()
    .describe('How many people may be hired: a number, "many", or "few".'),
  opens: z.iso.date().describe('First day to apply.'),
  closes: z.iso.date().describe('Last day to apply, in US Eastern time.'),
  closing_type: z
    .string()
    .optional()
    .describe('Such as Closing Date, or Applicant Cut-Off, which can close before that day.'),
  status: z
    .string()
    .optional()
    .describe('Status on USAJOBS. Absent on the day of posting, before one is set.'),
});

export type AnnouncementRow = z.infer<typeof announcementRowSchema>;

/** A row in search results. */
export const openingRowSchema = announcementRowSchema
  .extend({
    matched_paths: z
      .array(z.string())
      .describe('The groups in open_to that let this announcement through the group filters.'),
  })
  .describe('One open announcement.');

/** A row for an announcement that may have closed. */
export const recordRowSchema = announcementRowSchema
  .extend({
    open_now: z
      .boolean()
      .describe(
        'Derived: whether applications are accepted today, from the status and the dates in US Eastern time.',
      ),
  })
  .describe('One announcement.');

/** Any row, for {@link renderAnnouncementRow}. */
export type AnyAnnouncementRow = AnnouncementRow &
  Partial<Pick<z.infer<typeof openingRowSchema>, 'matched_paths'>> &
  Partial<Pick<z.infer<typeof recordRowSchema>, 'open_now'>>;

export interface RowOptions {
  /** Shows every location instead of the first few. */
  allLocations?: boolean;
  /** Puts the locations it accepts first, so that a place filter's matches are among those shown. */
  isWanted?: (place: Place) => boolean;
}

/** Builds the row for an announcement. `names` fills in what the code lists know by now. */
export function toAnnouncementRow(
  announcement: Announcement,
  names: CodeNames,
  { allLocations = false, isWanted }: RowOptions = {},
): AnnouncementRow {
  const { locations, salaryMax, salaryPeriod } = announcement;
  const ordered = isWanted
    ? [...locations.filter(isWanted), ...locations.filter((place) => !isWanted(place))]
    : locations;
  const listed = allLocations ? ordered : ordered.slice(0, LISTED_LOCATIONS);
  return {
    control_number: announcement.controlNumber,
    announcement_number: announcement.announcementNumber,
    title: announcement.title,
    url: announcementUrl(announcement),
    apply_on_usajobs: announcement.applyOnUsajobs,
    agency: hiringAgency(announcement, names),
    agency_code: announcement.agencyCode,
    department: announcement.departmentName,
    department_code: announcement.departmentCode,
    organization: announcement.organization,
    series: announcement.series.map((code) => ({ code, name: names.series(code) })),
    pay_plan: announcement.payPlan,
    grade_min: announcement.gradeMin,
    grade_max: announcement.gradeMax,
    promotion_potential: announcement.promotionPotential,
    salary_min: announcement.salaryMin,
    salary_max: salaryMax,
    salary_period: salaryPeriod,
    salary_max_annual:
      salaryMax !== undefined && salaryPeriod === 'Per Hour'
        ? toAnnualPay(salaryMax, salaryPeriod)
        : undefined,
    open_to: announcement.openTo,
    locations: listed.map(placeName),
    location_count: locations.length,
    remote: isRemote(announcement),
    appointment_type: announcement.appointmentType,
    service_type: announcement.serviceType,
    work_schedule: announcement.workSchedule,
    clearance: announcement.clearance,
    supervisory: announcement.supervisory,
    travel: announcement.travel,
    total_openings: announcement.totalOpenings,
    opens: announcement.opens,
    closes: announcement.closes,
    closing_type: announcement.closingType,
    status: announcement.status,
  };
}

/** The row as Markdown: the title as a linked heading, then a list with every field labeled. */
export function renderAnnouncementRow(row: AnyAnnouncementRow): string {
  const { locations, location_count: count } = row;
  const shown = locations.length < count ? `${count}, first ${locations.length} shown` : `${count}`;
  return [
    `### ${markdownLink(row.title, row.url)}`,
    renderFacts({
      Agency: withCode(row.agency, row.agency_code),
      Department: withCode(row.department, row.department_code),
      Organization: row.organization,
    }),
    renderFacts({
      'Control number': row.control_number,
      'Announcement number': row.announcement_number,
    }),
    renderFacts({
      Series: joined(row.series.map(({ code, name }) => codeWithName(code, name))),
      'Pay plan': row.pay_plan,
      Grade: range(row.grade_min, row.grade_max),
      'Promotion potential': row.promotion_potential,
    }),
    renderFacts({
      Pay: range(dollars(row.salary_min), dollars(row.salary_max)),
      Period: row.salary_period,
      'Top of range a year': dollars(row.salary_max_annual),
    }),
    renderFacts({
      'Open to': joined(row.open_to),
      'Matched on': row.matched_paths && (row.matched_paths.join('; ') || 'none'),
    }),
    renderFacts({ [`Locations (${shown})`]: joined(locations), Remote: yesNo(row.remote) }),
    renderFacts({
      Appointment: row.appointment_type,
      Service: row.service_type,
      Schedule: row.work_schedule,
      Clearance: row.clearance,
      Supervisory: yesNo(row.supervisory),
      Travel: row.travel,
      Openings: row.total_openings,
    }),
    renderFacts({
      Opens: row.opens,
      Closes: row.closes,
      'Closing type': row.closing_type,
      Status: row.status,
      'USAJOBS application enabled': yesNo(row.apply_on_usajobs),
      'Open now': yesNo(row.open_now),
    }),
  ]
    .filter((line) => line !== undefined)
    .join('\n');
}

const NUMBER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 });

/** One list item of labeled values. Those that are absent are left out, and so is an empty item. */
export function renderFacts(facts: Record<string, string | undefined>): string | undefined {
  const parts = Object.entries(facts).flatMap(([label, value]) =>
    value === undefined ? [] : [`${label}: ${escapeMarkdownInline(value)}`],
  );
  return parts.length > 0 ? `- ${parts.join(' | ')}` : undefined;
}

function withCode(name: string, code: string | undefined): string {
  return code === undefined ? name : `${name} (${code})`;
}

/** Semicolons, because the values can contain commas. */
function joined(values: readonly string[]): string {
  return values.join('; ') || 'none published';
}

/** `9 to 11`, or `up to 11` when only one end is known. */
export function range(min: string | undefined, max: string | undefined): string | undefined {
  if (min === undefined) return max === undefined ? undefined : `up to ${max}`;
  if (max === undefined) return `from ${min}`;
  return min === max ? min : `${min} to ${max}`;
}

/** `$98,496`. */
export function dollars(amount: number | undefined): string | undefined {
  return amount === undefined ? undefined : `$${NUMBER.format(amount)}`;
}

function yesNo(value: boolean | undefined): string | undefined {
  if (value === undefined) return;
  return value ? 'yes' : 'no';
}
