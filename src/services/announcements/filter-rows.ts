/**
 * @fileoverview Runs the filters over a set of announcements, once. The one pass also finds the
 * announcements a filter could not judge and those a single filter keeps out, from which come
 * the counts and the advice for a search that finds nothing.
 * @module services/announcements/filter-rows
 */

import type { CodeNames } from '../reference/code-names.js';
import type { Announcement } from './announcement.js';
import {
  DEFAULT_PAY_PLAN,
  FILTERS,
  type Filter,
  type FilterParam,
  type FilterQuery,
  type FilterTest,
  namedPlan,
  type Subject,
} from './filters.js';
import { rank } from './rank.js';

/** How many counts one sentence has. */
export const MAX_NAMED = 3;

/** How many pay plans {@link explainDefaultPlan} names. */
const MAX_PLANS = 5;

/** What became of the announcements. */
export interface FilteredRows {
  /** For each filter in use, the announcements that pass every other one. */
  readonly nearMisses: ReadonlyMap<Filter, readonly Announcement[]>;
  readonly passed: readonly Announcement[];
  /**
   * The announcements no filter rules out but some can't judge, by what they don't publish. One
   * that leaves out two things is under both.
   */
  readonly unjudged: ReadonlyMap<Subject, readonly Announcement[]>;
}

/** How many announcements would pass if one parameter were dropped, or one of several keywords. */
export interface Relaxation {
  readonly count: number;
  /** A parameter by its name, or a keyword in quotes. */
  readonly param: string;
}

interface ActiveFilter {
  readonly filter: Filter;
  readonly nearMisses: Announcement[];
  readonly test: FilterTest;
}

export function filterRows(
  rows: readonly Announcement[],
  query: FilterQuery,
  names: CodeNames,
): FilteredRows {
  const active = FILTERS.flatMap((filter): ActiveFilter[] => {
    const test = filter.build(query, names);
    return test ? [{ filter, test, nearMisses: [] }] : [];
  });
  const passed: Announcement[] = [];
  const unjudged = new Map<Subject, Announcement[]>();

  for (const row of rows) {
    const missed: ActiveFilter[] = [];
    let isRuledOut = false;
    for (const one of active) {
      const outcome = one.test(row);
      if (outcome === 'pass') continue;
      missed.push(one);
      isRuledOut ||= outcome === 'fail';
      if (isRuledOut && missed.length > 1) break;
    }

    if (missed.length === 0) passed.push(row);
    if (missed.length === 1) missed[0]?.nearMisses.push(row);
    if (isRuledOut) continue;
    for (const { filter } of missed) {
      if (!filter.subject) continue;
      const others = unjudged.get(filter.subject);
      if (others) others.push(row);
      else unjudged.set(filter.subject, [row]);
    }
  }
  return {
    passed,
    unjudged,
    nearMisses: new Map(active.map(({ filter, nearMisses }) => [filter, nearMisses])),
  };
}

/**
 * For a query that nothing passed: how many announcements would, without each of its parameters
 * in turn. The rest of the query stays, a default it falls back on included.
 *
 * @param isWanted - Whether an announcement would count, for conditions that are not filters.
 */
export function countWithoutEach(
  { nearMisses }: FilteredRows,
  query: FilterQuery,
  names: CodeNames,
  isWanted: (row: Announcement) => boolean = () => true,
): Relaxation[] {
  // `remote: false` asks for nothing, while `supervisory: false` leaves jobs out.
  const isSet = (param: FilterParam) =>
    param === 'remote' ? query.remote === true : query[param] !== undefined;
  return [...nearMisses].flatMap(([filter, rows]) => {
    const wanted = rows.filter(isWanted);
    return filter.params.filter(isSet).map((param) => {
      const test = filter.build({ ...query, [param]: undefined }, names);
      const freed = test ? wanted.filter((row) => test(row) === 'pass') : wanted;
      return { param, count: freed.length };
    });
  });
}

/** `Without city, 14 match; without grade_min, 3.` Names the three that free the most, if any does. */
export function describeRelaxations(relaxations: readonly Relaxation[]): string | undefined {
  const [first, ...others] = relaxations
    .filter(({ count }) => count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, MAX_NAMED);
  if (!first) return;
  const rest = others.map(({ count, param }) => `; without ${param}, ${count}`).join('');
  return `Without ${first.param}, ${matching(first.count)}${rest}.`;
}

/** `1 matches`, `14 match`. */
export function matching(count: number): string {
  return `${count} ${count === 1 ? 'matches' : 'match'}`;
}

/** What was tried one at a time, for the sentence that says that none of it helps. */
export function kindsOf(relaxations: readonly Relaxation[]): 'filter' | 'filter or keyword' {
  return relaxations.some(({ param }) => param.startsWith('"')) ? 'filter or keyword' : 'filter';
}

/**
 * Says which pay plans a grade left out because the caller named none and it was taken to be GS.
 *
 * @param ungraded - The announcements that `could_not_compare` counts under `grade`.
 */
export function explainDefaultPlan(
  query: FilterQuery,
  ungraded: readonly Announcement[] = [],
): string[] {
  if (namedPlan(query) !== undefined) return [];
  const others = ungraded.flatMap(({ payPlan }) =>
    payPlan === undefined || payPlan === DEFAULT_PAY_PLAN ? [] : [payPlan],
  );
  if (others.length === 0) return [];
  const plans = rank(others);
  const named = plans.slice(0, MAX_PLANS).map(([plan, count]) => `${plan} ${count}`);
  const more = plans.length - named.length;
  if (more > 0) named.push(`and ${more} more ${more > 1 ? 'plans' : 'plan'}`);
  const left =
    others.length > 1
      ? `${others.length} announcements in other pay plans`
      : '1 announcement in another pay plan';
  return [
    `Grades were compared as ${DEFAULT_PAY_PLAN}, which left out ${left}: ${named.join(', ')}. Pass pay_plan to compare theirs.`,
  ];
}
