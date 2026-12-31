/**
 * @fileoverview The filters of search and history, one test each. A test says whether an
 * announcement passes, fails, or publishes nothing to compare. What a filter means is settled
 * here, for both tools.
 * @module services/announcements/filters
 */

import type { CodeEntry, CodeList } from '../reference/code-lists.js';
import type { CodeNames } from '../reference/code-names.js';
import { groupOf, isSeriesGroup } from '../reference/series-codes.js';
import { type AgencyScope, isUmbrella, toAgencyScope } from '../windows/scope-pairs.js';
import { type Announcement, type Place, topAnnualPay } from './announcement.js';
import { allOf, anyOf, type Outcome, passIf } from './filter-outcome.js';
import { isAtLeast, orderGrades, planIn, toGrade } from './grades.js';
import { keywordTerms } from './keyword-terms.js';
import { buildPlaceTest, type PlaceQuery } from './place-filter.js';
import { compileWords, fieldText, toWords, type WordText } from './word-match.js';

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

/** Values of `service_types`, made the same way. */
export const SERVICE_TYPES = ['competitive', 'excepted', 'senior-executive'] as const;

/**
 * The levels of travel that can be a maximum, as `[label, value]`, from the least travel to the
 * most. The order is that of the codes USAJOBS gives them.
 */
export const TRAVEL_LEVELS = [
  ['Not required', 'not-required'],
  ['Occasional travel', 'occasional'],
  ['25% or less', '25'],
  ['50% or less', '50'],
  ['75% or less', '75'],
] as const;

/** Values of `travel_max`. */
export const TRAVEL_MAXIMUMS = TRAVEL_LEVELS.map(([, value]) => value);

/** The level above those. As a maximum it would leave nothing out. */
const MOST_TRAVEL = '76% or greater';

/** How history counts an announcement that USAJOBS gives no status. */
export const NO_STATUS = 'not published';

/** Values of `statuses`, made the same way from the statuses in records and {@link NO_STATUS}. */
export const STATUSES = [
  'accepting-applications',
  'job-closed',
  'applications-under-review',
  'job-canceled',
  'candidate-selected',
  'not-published',
] as const;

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
  /** Lowest grade the position must reach, at hire or through promotion. */
  readonly promotion_min?: string | undefined;
  /** US dollars a year. */
  readonly salary_min?: number | undefined;
  /** Four-digit codes. One that ends in `00` is a group: `2200` is every series from 2201 to 2299. */
  readonly series?: readonly string[] | undefined;
  readonly service_types?: readonly (typeof SERVICE_TYPES)[number][] | undefined;
  readonly statuses?: readonly (typeof STATUSES)[number][] | undefined;
  /** Whether the job supervises others. False asks for those that don't. */
  readonly supervisory?: boolean | undefined;
  readonly travel_max?: (typeof TRAVEL_MAXIMUMS)[number] | undefined;
  readonly work_schedules?: readonly (typeof WORK_SCHEDULES)[number][] | undefined;
}

export type FilterParam = keyof FilterQuery;

/** What an announcement can fail to publish, as `could_not_compare` names it. */
export type Subject =
  'agency' | 'grade' | 'location' | 'salary' | 'service_type' | 'supervisory' | 'travel';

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

export const placeFilter: Filter = {
  params: ['states', 'city', 'country', 'remote'],
  subject: 'location',
  build: (query) => {
    const judge = buildPlaceTest(query);
    return judge && (({ locations }) => anyOf(locations.length > 0 ? locations : [NOWHERE], judge));
  },
};

const GRADE_PARAMS = ['pay_plan', 'grade_min', 'grade_max', 'promotion_min'] as const;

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
      wanted &&
      (({ series }) =>
        passIf(series.some((code) => wanted.some((one) => coversSeries(one, code))))),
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
    params: ['service_types'],
    subject: 'service_type',
    build: ({ service_types: wanted }) => {
      if (!wanted) return;
      const isWanted = buildLabelTest(wanted, ({ serviceType }) => serviceType);
      return (announcement) =>
        announcement.serviceType === undefined ? 'unknown' : isWanted(announcement);
    },
  },
  {
    params: ['supervisory'],
    subject: 'supervisory',
    build: ({ supervisory: wanted }) =>
      wanted === undefined
        ? undefined
        : ({ supervisory }) =>
            supervisory === undefined ? 'unknown' : passIf(supervisory === wanted),
  },
  {
    params: ['travel_max'],
    subject: 'travel',
    build: ({ travel_max: most }) => {
      if (most === undefined) return;
      const highest = TRAVEL_MAXIMUMS.indexOf(most);
      const judge = memoize((label): Outcome => {
        const rank = TRAVEL_RANKS.get(toValue(label));
        return rank === undefined ? 'unknown' : passIf(rank <= highest);
      });
      return ({ travel }) => (travel === undefined ? 'unknown' : judge(travel));
    },
  },
  {
    params: ['statuses'],
    build: ({ statuses: wanted }) =>
      wanted && buildLabelTest(wanted, ({ status }) => status ?? NO_STATUS),
  },
  {
    params: GRADE_PARAMS,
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
  placeFilter,
  keywordFilter,
];

/** Whether a code asked for is this series or its group. */
function coversSeries(wanted: string, code: string): boolean {
  return wanted === code || (isSeriesGroup(wanted) && groupOf(code) === wanted);
}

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

/** A label as a value of a filter: `Full-time` is `full-time`. */
const toValue = (label: string) => toWords(label).join('-');

const VALUE_BY_LABEL = new Map(
  SHORTENED_CLEARANCES.map(([label, value]) => [toValue(label), value]),
);

/** Every level of travel in use, by its label, with its place from the least to the most. */
const TRAVEL_RANKS = new Map(
  [...TRAVEL_LEVELS.map(([label]) => label), MOST_TRAVEL].map((label, rank) => [
    toValue(label),
    rank,
  ]),
);

/** Compares a label as published with the values callers use. */
function buildLabelTest(
  wanted: readonly string[],
  labelOf: (announcement: Announcement) => string | undefined,
): FilterTest {
  const isWanted = memoize((label) => {
    const value = toValue(label);
    return wanted.includes(VALUE_BY_LABEL.get(value) ?? value);
  });
  return (announcement) => {
    const label = labelOf(announcement);
    return passIf(label !== undefined && isWanted(label));
  };
}

/** The pay plan the caller named, by itself or in front of a grade. Without one, grades are GS. */
export function namedPlan({
  grade_max,
  grade_min,
  promotion_min,
  pay_plan,
}: FilterQuery): string | undefined {
  return pay_plan ?? planIn(grade_min) ?? planIn(grade_max) ?? planIn(promotion_min);
}

function buildGradeTest(query: FilterQuery): FilterTest | undefined {
  if (GRADE_PARAMS.every((param) => query[param] === undefined)) return;
  const { grade_max, grade_min, promotion_min } = query;
  const chosenPlan = namedPlan(query);
  const plan = chosenPlan ?? DEFAULT_PAY_PLAN;
  const [lowest, highest] = orderGrades(grade_min, grade_max, plan).map((one) =>
    toGrade(one, plan),
  );
  const target = toGrade(promotion_min, plan);

  return ({ gradeMax, gradeMin, payPlan, promotionPotential }) => {
    if (payPlan !== plan) {
      return chosenPlan === undefined || payPlan === undefined ? 'unknown' : 'fail';
    }
    const top = toGrade(gradeMax, plan);
    // Missing promotion information leaves the advertised hiring ceiling to decide.
    let reach: Outcome = 'pass';
    if (target) {
      reach =
        promotionPotential && !/^(?:none|na|no)$/i.test(promotionPotential)
          ? anyOf([top, toGrade(promotionPotential, plan)], (grade) => isAtLeast(grade, target))
          : isAtLeast(top, target);
    }
    // The ranges overlap when each one's top reaches the other's bottom.
    return allOf(
      reach,
      lowest ? isAtLeast(top, lowest) : 'pass',
      highest ? isAtLeast(highest, toGrade(gradeMin, plan)) : 'pass',
    );
  };
}

function buildKeywordTest(keywords: string, names: CodeNames): FilterTest | undefined {
  const words = keywordTerms(keywords).terms.flatMap(({ words }) => words);
  if (words.length === 0) return;
  const matches = compileWords(words);
  const textOf = keywordText(names);
  return (row) => passIf(matches(textOf(row)));
}

// A row lives as long as its listing. Code-list names can change while that listing is held.
const publishedText = new WeakMap<Announcement, WordText>();

/** Searchable fields, including only the code-list names available to this search. */
export function keywordText(names: CodeNames): (announcement: Announcement) => WordText {
  const named = (nameOf: (code: string) => string | undefined) =>
    memoize((code) => fieldText(nameOf(code)));
  const seriesName = named((code) => names.series(code));
  const acronym = named((code) => names.agencyAcronym(code));
  const agency = named((code) => names.agency(code));

  return (row) => {
    const { agencyCode, agencyName, departmentCode, series } = row;
    let published = publishedText.get(row);
    if (!published) {
      published = fieldText(row.title, agencyName, row.departmentName, row.organization);
      publishedText.set(row, published);
    }
    let { words, joined } = published;
    const add = (text: WordText) => {
      words += text.words;
      joined += text.joined;
    };
    for (const code of series) add(seriesName(code));
    add(acronym(departmentCode));
    if (agencyCode !== undefined) {
      add(acronym(agencyCode));
      if (agencyName === undefined) add(agency(agencyCode));
    }
    return { words, joined };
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
