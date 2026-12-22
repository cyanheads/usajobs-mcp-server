/**
 * @fileoverview Runs the filters over a set of announcements, once. The one pass also finds the
 * announcements a filter could not judge and those a single filter keeps out, from which come
 * the counts and the advice for a search that finds nothing.
 * @module services/announcements/filter-rows
 */

import type { CodeNames } from '../reference/code-names.js';
import type { Announcement } from './announcement.js';
import {
  FILTERS,
  type Filter,
  type FilterParam,
  type FilterQuery,
  type FilterTest,
  type Subject,
} from './filters.js';

/** How many parameters {@link describeRelaxations} names. */
const MAX_NAMED = 3;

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

/** How many announcements would pass if one parameter were dropped. */
export interface Relaxation {
  readonly count: number;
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
  const isSet = (param: FilterParam) => query[param] !== undefined && query[param] !== false;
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
  const verb = first.count === 1 ? 'matches' : 'match';
  const rest = others.map(({ count, param }) => `; without ${param}, ${count}`).join('');
  return `Without ${first.param}, ${first.count} ${verb}${rest}.`;
}
