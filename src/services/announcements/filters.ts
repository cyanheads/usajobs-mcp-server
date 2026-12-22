/**
 * @fileoverview The filters of search and history, one test each. A test says whether an
 * announcement passes, fails, or publishes nothing to compare. What a filter means is settled
 * here, for both tools.
 * @module services/announcements/filters
 */

import type { CodeEntry, CodeList } from '../reference/code-lists.js';
import type { CodeNames } from '../reference/code-names.js';
import { type AgencyScope, isUmbrella, toAgencyScope } from '../windows/scope-pairs.js';
import { type Announcement, type Place, topAnnualPay } from './announcement.js';
import { allOf, anyOf, type Outcome, passIf } from './filter-outcome.js';
import { isAtLeast, orderGrades, planIn, toGrade } from './grades.js';
import { buildPlaceTest, type PlaceQuery } from './place-filter.js';
import { matchesEveryWord, toWords } from './word-match.js';

/** The plan grades are taken to be in when the caller names none. */
export const DEFAULT_PAY_PLAN = 'GS';

/** Values of `appointment_types`: the labels in records, in lowercase with hyphens. */
export const APPOINTMENT_TYPES = [
  'permanent',
  'temporary',
  'term',
  'detail',
  'temporary-promotion',
  'seasonal',
  'summer',
  'intermittent',
  'internships',
  'recent-graduates',
  'multiple',
  'ictap-only',
  'agency-employees-only',
  'telework',
] as const;

/** Values of `work_schedules`, made the same way. */
export const WORK_SCHEDULES = [
  'full-time',
  'part-time',
  'shift-work',
  'intermittent',
  'job-sharing',
  'multiple-schedules',
] as const;

/** Values of `clearances`, made the same way except for those in {@link SHORTENED_CLEARANCES}. */
export const CLEARANCES = [
  'not-required',
  'confidential',
  'secret',
  'top-secret',
  'sci',
  'q',
  'l',
  'other',
] as const;

/** Labels too long to type, as `[label, value]`. */
export const SHORTENED_CLEARANCES: readonly (readonly [string, string])[] = [
  ['Sensitive Compartmented Information', 'sci'],
  ['Q Access Authorization', 'q'],
  ['L Access Authorization', 'l'],
];

/** What an agency filter covers: a department, one agency, or the departments filed under one name. */
export type AgencyTarget =
  | { readonly departmentCode: string }
  | { readonly agencyCode: string; readonly parent: string | undefined }
  | { readonly departmentName: string };

/**
 * The filters of a call, resolved to what records hold. Unset ones are absent. The keys are the
 * tools' parameter names, because notices name the filters to the caller.
 */
export interface FilterQuery extends PlaceQuery {
  readonly agencies?: readonly AgencyTarget[] | undefined;
  readonly appointment_types?: readonly (typeof APPOINTMENT_TYPES)[number][] | undefined;
  readonly clearances?: readonly (typeof CLEARANCES)[number][] | undefined;
  /** `YYYY-MM-DD`, inclusive. */
  readonly closes_by?: string | undefined;
  readonly grade_max?: string | undefined;
  /** As the caller typed it: `12` and `012` are one grade, and `WG-10` names its pay plan too. */
  readonly grade_min?: string | undefined;
  readonly keywords?: string | undefined;
  /** `YYYY-MM-DD`, inclusive. */
  readonly opened_since?: string | undefined;
  /**
   * A code the caller chose. Without it a grade is in the plan it names, if any, and otherwise
   * taken to be in {@link DEFAULT_PAY_PLAN}. Other plans then count as unknown, since nobody
   * ruled them out.
   */
  readonly pay_plan?: string | undefined;
  /** US dollars a year. */
  readonly salary_min?: number | undefined;
  /** Four-digit codes. */
  readonly series?: readonly string[] | undefined;
  readonly work_schedules?: readonly (typeof WORK_SCHEDULES)[number][] | undefined;
}

export type FilterParam = keyof FilterQuery;

/** What an announcement can fail to publish, as `could_not_compare` names it. */
export type Subject = 'agency' | 'grade' | 'location' | 'salary';

export type FilterTest = (announcement: Announcement) => Outcome;

export interface Filter {
  /** Makes the test, or nothing when none of the parameters is set. */
  readonly build: (query: FilterQuery, names: CodeNames) => FilterTest | undefined;
  /** The parameters that make up the one test. */
  readonly params: readonly FilterParam[];
  /** What an `unknown` is about. Absent for a filter that never answers it. */
  readonly subject?: Subject;
}

/** Stands in for the locations of an announcement that lists none. */
const NOWHERE: Place = {};

export const keywordFilter: Filter = {
  params: ['keywords'],
  build: ({ keywords }, names) =>
    keywords === undefined ? undefined : buildKeywordTest(keywords, names),
};

/** Every filter, the quickest first. */
export const FILTERS: readonly Filter[] = [
  {
    params: ['opened_since'],
    build: ({ opened_since: since }) =>
      since === undefined ? undefined : ({ opens }) => passIf(opens >= since),
  },
  {
    params: ['closes_by'],
    build: ({ closes_by: by }) =>
      by === undefined ? undefined : ({ closes }) => passIf(closes <= by),
  },
  {
    params: ['series'],
    build: ({ series: wanted }) =>
      wanted && (({ series }) => passIf(series.some((code) => wanted.includes(code)))),
  },
  {
    params: ['agencies'],
    subject: 'agency',
    build: ({ agencies }) =>
      agencies &&
      ((announcement) => anyOf(agencies, (target) => judgeAgency(target, announcement))),
  },
  {
    params: ['appointment_types'],
    build: ({ appointment_types: wanted }) =>
      wanted && buildLabelTest(wanted, ({ appointmentType }) => appointmentType),
  },
  {
    params: ['work_schedules'],
    build: ({ work_schedules: wanted }) =>
      wanted && buildLabelTest(wanted, ({ workSchedule }) => workSchedule),
  },
  {
    params: ['clearances'],
    build: ({ clearances: wanted }) =>
      wanted && buildLabelTest(wanted, ({ clearance }) => clearance),
  },
  {
    params: ['pay_plan', 'grade_min', 'grade_max'],
    subject: 'grade',
    build: buildGradeTest,
  },
  {
    params: ['salary_min'],
    subject: 'salary',
    build: ({ salary_min: wanted }) => {
      if (wanted === undefined) return;
      return (announcement) => {
        const top = topAnnualPay(announcement);
        return top === undefined ? 'unknown' : passIf(top >= wanted);
      };
    },
  },
  {
    params: ['states', 'city', 'country', 'remote'],
    subject: 'location',
    build: (query) => {
      const judge = buildPlaceTest(query);
      return (
        judge && (({ locations }) => anyOf(locations.length > 0 ? locations : [NOWHERE], judge))
      );
    },
  },
  keywordFilter,
];

/** What a resolved agency covers. */
export function toAgencyTarget(entry: CodeEntry, agencies: CodeList): AgencyTarget {
  // The members have department codes of their own, and share only this name.
  if (isUmbrella(entry.code)) return { departmentName: entry.label };
  const scope = toAgencyScope(entry, agencies);
  return 'agencyCode' in scope ? { ...scope, parent: entry.parent } : scope;
}

/** How to ask the archive for the agency. Undefined for a group, whose members it takes one by one. */
export function toArchiveScope(target: AgencyTarget): AgencyScope | undefined {
  if ('departmentName' in target) return;
  return 'agencyCode' in target
    ? { agencyCode: target.agencyCode }
    : { departmentCode: target.departmentCode };
}

/** Whether an announcement is the agency's. Unknown when it names only the agency's department. */
export function judgeAgency(
  target: AgencyTarget,
  { agencyCode, departmentCode, departmentName }: Announcement,
): Outcome {
  if ('departmentName' in target) return passIf(departmentName === target.departmentName);
  if ('departmentCode' in target) return passIf(departmentCode === target.departmentCode);
  if (agencyCode === target.agencyCode) return 'pass';
  const namesAgency = agencyCode !== undefined && agencyCode !== departmentCode;
  const isSameDepartment =
    departmentCode === target.parent || departmentCode === target.agencyCode.slice(0, 2);
  return !namesAgency && isSameDepartment ? 'unknown' : 'fail';
}

const VALUE_BY_LABEL = new Map(
  SHORTENED_CLEARANCES.map(([label, value]) => [toWords(label).join('-'), value]),
);

/** Compares a label as published with the values callers use. */
function buildLabelTest(
  wanted: readonly string[],
  labelOf: (announcement: Announcement) => string | undefined,
): FilterTest {
  const isWanted = memoize((label) => {
    const value = toWords(label).join('-');
    return wanted.includes(VALUE_BY_LABEL.get(value) ?? value);
  });
  return (announcement) => {
    const label = labelOf(announcement);
    return passIf(label !== undefined && isWanted(label));
  };
}

/** The pay plan the caller named, by itself or in front of a grade. Without one, grades are GS. */
export function namedPlan({ grade_max, grade_min, pay_plan }: FilterQuery): string | undefined {
  return pay_plan ?? planIn(grade_min) ?? planIn(grade_max);
}

function buildGradeTest(query: FilterQuery): FilterTest | undefined {
  const { grade_max: gradeMax, grade_min: gradeMin, pay_plan: planByItself } = query;
  if (planByItself === undefined && gradeMin === undefined && gradeMax === undefined) return;
  const chosenPlan = namedPlan(query);
  const plan = chosenPlan ?? DEFAULT_PAY_PLAN;
  const [lowest, highest] = orderGrades(gradeMin, gradeMax, plan).map((one) => toGrade(one, plan));

  return ({ gradeMax, gradeMin, payPlan }) => {
    if (payPlan !== plan) {
      return chosenPlan === undefined || payPlan === undefined ? 'unknown' : 'fail';
    }
    // The ranges overlap when each one's top reaches the other's bottom.
    return allOf(
      lowest ? isAtLeast(toGrade(gradeMax, plan), lowest) : 'pass',
      highest ? isAtLeast(highest, toGrade(gradeMin, plan)) : 'pass',
    );
  };
}

/**
 * Every word has to be in the title, or in the name or acronym of the agency, department,
 * organization, or series. The code lists supply what the record doesn't publish.
 */
function buildKeywordTest(keywords: string, names: CodeNames): FilterTest | undefined {
  const query = toWords(keywords);
  if (query.length === 0) return;
  /** The query words that a code's listed name has. */
  const wordsIn = (nameOf: (code: string) => string | undefined) =>
    memoize((code) => {
      const words = toWords(nameOf(code) ?? '');
      return query.filter((word) => matchesEveryWord([word], words));
    });
  const inSeries = wordsIn((code) => names.series(code));
  const inAcronym = wordsIn((code) => names.agencyAcronym(code));
  const inAgency = wordsIn((code) => names.agency(code));

  return ({ agencyCode, agencyName, departmentCode, searchText, series }) => {
    const words = searchText.split(' ');
    const isListed = (word: string) =>
      series.some((code) => inSeries(code).includes(word)) ||
      inAcronym(departmentCode).includes(word) ||
      (agencyCode !== undefined &&
        (inAcronym(agencyCode).includes(word) ||
          (agencyName === undefined && inAgency(agencyCode).includes(word))));
    return passIf(query.every((word) => matchesEveryWord([word], words) || isListed(word)));
  };
}

/** Remembers each answer, since thousands of announcements share a few codes and labels. */
function memoize<T>(compute: (key: string) => T): (key: string) => T {
  const known = new Map<string, T>();
  return (key) => {
    const value = known.get(key) ?? compute(key);
    known.set(key, value);
    return value;
  };
}
