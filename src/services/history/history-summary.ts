/**
 * @fileoverview What a set of past announcements adds up to: how many opened each year and how
 * they ended, what they advertised, and who posted them. Its fields are named as
 * `usajobs_search_history` returns them, since nothing else reads it.
 * @module services/history/history-summary
 */

import { type Announcement, isCanceled } from '../announcements/announcement.js';
import { NO_STATUS } from '../announcements/filters.js';
import { rank } from '../announcements/rank.js';
import type { CodeNames } from '../reference/code-names.js';
import { PUBLIC_PATH } from '../reference/hiring-paths.js';
import { type DateRange, FIRST_COVERED_YEAR, yearOf } from './history-plan.js';

/** How many pay groups are listed when the caller doesn't say. */
export const DEFAULT_PAY_GROUPS = 40;
/** How many agencies, and how many series, are listed when the caller doesn't say. */
export const DEFAULT_CODES = 10;

/** The announcements that opened in one year. */
export interface YearCounts {
  announcements: number;
  /** By status, the most common first. */
  by_status: { announcements: number; status: string }[];
  canceled: number;
  /** Absent for a year without announcements. */
  canceled_share?: number;
  /** Announcements published without any hiring path. */
  groups_not_published: number;
  open_to_public: number;
  /** Whether some of the year is outside the window or was still to come. */
  partial?: true;
  /** The most common first. An announcement that names no plan is in none. */
  pay_plans: { announcements: number; pay_plan: string }[];
  year: number;
}

/** The announcements of one year that advertised one range of grades in one pay plan. */
export interface PayGroup {
  announcements: number;
  grade_max?: string | undefined;
  grade_min?: string | undefined;
  /** Absent when none of them gives the top of its range. */
  median_salary_max?: number | undefined;
  median_salary_min?: number | undefined;
  pay_plan?: string | undefined;
  salary_period?: string | undefined;
  year: number;
}

/** The announcements of one agency, or in one series. */
export interface CodeCounts {
  announcements: number;
  canceled: number;
  code: string;
  /** Absent when neither the code list nor an announcement gives one. */
  name?: string | undefined;
}

export interface HistorySummary {
  /** The largest. An announcement that names no agency is under its department's code. */
  agencies: CodeCounts[];
  agency_count: number;
  /** Every year of the window that the archive covers, the earliest first. */
  by_year: YearCounts[];
  /** The largest. An announcement without advertised pay is in none. */
  pay: PayGroup[];
  pay_group_count: number;
  /** The largest. An announcement in several series is under each. */
  series: CodeCounts[];
  series_count: number;
}

export interface SummaryOptions {
  readonly dates: DateRange;
  /** The most to list of pay groups, of agencies, and of series. Each has a default of its own. */
  readonly limit?: number | undefined;
  readonly names: CodeNames;
  /** The day the announcements were read, `YYYY-MM-DD` in US Eastern time. */
  readonly readOn: string;
}

/** Adds up the announcements, each of which must be there once. */
export function summarizeHistory(
  rows: readonly Announcement[],
  { dates, limit, names, readOn }: SummaryOptions,
): HistorySummary {
  const payGroups = groupByPay(rows);
  const agencies = groupByCode(rows, ({ agencyCode, departmentCode }) => [
    agencyCode ?? departmentCode,
  ]);
  const series = groupByCode(rows, (row) => row.series);
  return {
    by_year: countByYear(rows, dates, readOn),
    pay: payGroups.slice(0, limit ?? DEFAULT_PAY_GROUPS).map(describePay),
    pay_group_count: payGroups.length,
    agencies: agencies
      .slice(0, limit ?? DEFAULT_CODES)
      .map(([code, members]) => countCode(code, agencyName(code, members, names), members)),
    agency_count: agencies.length,
    series: series
      .slice(0, limit ?? DEFAULT_CODES)
      .map(([code, members]) => countCode(code, names.series(code), members)),
    series_count: series.length,
  };
}

/**
 * A year without announcements is listed too, because it would be missed otherwise. Years the
 * archive doesn't cover, and those that haven't begun, are listed only if something is in them.
 */
function countByYear(
  rows: readonly Announcement[],
  { openedFrom, openedTo }: DateRange,
  readOn: string,
): YearCounts[] {
  const byYear = Map.groupBy(rows, ({ opens }) => yearOf(opens));
  const first = Math.max(yearOf(openedFrom), FIRST_COVERED_YEAR);
  const last = Math.min(yearOf(openedTo), yearOf(readOn));
  const covered = Array.from({ length: Math.max(0, last - first + 1) }, (_, at) => first + at);
  const years = new Set([...byYear.keys(), ...covered]);
  return [...years]
    .sort((a, b) => a - b)
    .map((year) => {
      const isWhole =
        openedFrom <= `${year}-01-01` && `${year}-12-31` <= openedTo && `${year}-12-31` < readOn;
      return { year, ...(!isWhole && { partial: true }), ...countYear(byYear.get(year) ?? []) };
    });
}

function countYear(rows: readonly Announcement[]): Omit<YearCounts, 'partial' | 'year'> {
  const canceled = rows.filter(isCanceled).length;
  return {
    announcements: rows.length,
    open_to_public: rows.filter(({ openTo }) => openTo.includes(PUBLIC_PATH)).length,
    groups_not_published: rows.filter(({ openTo }) => openTo.length === 0).length,
    canceled,
    ...(rows.length > 0 && { canceled_share: Math.round((canceled / rows.length) * 1000) / 1000 }),
    by_status: rank(rows.map(({ status }) => status ?? NO_STATUS)).map(
      ([status, announcements]) => ({ status, announcements }),
    ),
    pay_plans: rank(rows.flatMap(({ payPlan }) => payPlan ?? [])).map(
      ([pay_plan, announcements]) => ({ pay_plan, announcements }),
    ),
  };
}

/**
 * The announcements with the same year, plan, grades, and pay period, the largest group first.
 * Among equals the latest year comes first.
 */
function groupByPay(rows: readonly Announcement[]): Group[] {
  const groups = groupBy(rows, (row) => {
    const { gradeMax, gradeMin, opens, payPlan, salaryMax, salaryMin, salaryPeriod } = row;
    if (salaryMin === undefined && salaryMax === undefined) return [];
    return [JSON.stringify([yearOf(opens), payPlan, gradeMin, gradeMax, salaryPeriod])];
  });
  return groups
    .sort(([a, some], [b, others]) => others.length - some.length || (a < b ? 1 : -1))
    .map(([, group]) => group);
}

function describePay(group: Group): PayGroup {
  const [first] = group;
  return {
    year: yearOf(first.opens),
    pay_plan: first.payPlan,
    grade_min: first.gradeMin,
    grade_max: first.gradeMax,
    salary_period: first.salaryPeriod,
    announcements: group.length,
    median_salary_min: median(group.flatMap(({ salaryMin }) => salaryMin ?? [])),
    median_salary_max: median(group.flatMap(({ salaryMax }) => salaryMax ?? [])),
  };
}

/** The middle amount, or the mean of the two in the middle. */
function median(amounts: readonly number[]): number | undefined {
  const sorted = amounts.toSorted((a, b) => a - b);
  const upper = sorted[Math.floor(sorted.length / 2)];
  const lower = sorted[Math.ceil(sorted.length / 2) - 1];
  return upper === undefined || lower === undefined ? undefined : (lower + upper) / 2;
}

/** The announcements under each code, the largest group first, then in code order. */
function groupByCode(
  rows: readonly Announcement[],
  codesOf: (row: Announcement) => readonly string[],
): [code: string, members: Group][] {
  return groupBy(rows, codesOf).sort(
    ([a, some], [b, others]) => others.length - some.length || (a < b ? -1 : 1),
  );
}

/** Announcements that have something in common. */
type Group = [Announcement, ...Announcement[]];

/** Unlike `Map.groupBy`, it can put an announcement in several groups, or in none. */
function groupBy(
  rows: readonly Announcement[],
  keysOf: (row: Announcement) => readonly string[],
): [key: string, members: Group][] {
  const groups = new Map<string, Group>();
  for (const row of rows) {
    for (const key of keysOf(row)) {
      const members = groups.get(key);
      if (members) members.push(row);
      else groups.set(key, [row]);
    }
  }
  return [...groups];
}

function countCode(
  code: string,
  name: string | undefined,
  members: readonly Announcement[],
): CodeCounts {
  return {
    code,
    name,
    announcements: members.length,
    canceled: members.filter(isCanceled).length,
  };
}

/** The list's name for an agency, or while the list isn't in, the one its announcements give. */
function agencyName(
  code: string,
  members: readonly Announcement[],
  names: CodeNames,
): string | undefined {
  const listed = names.agency(code);
  if (listed !== undefined) return listed;
  return (
    members.find((row) => row.agencyCode === code && row.agencyName !== undefined)?.agencyName ??
    members.find((row) => row.departmentCode === code)?.departmentName
  );
}
