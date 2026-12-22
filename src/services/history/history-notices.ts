/**
 * @fileoverview What a history search says about its own result: why it only has counts, why
 * nothing matched, and what the counts lack.
 * @module services/history/history-notices
 */

import {
  countWithoutEach,
  describeRelaxations,
  explainDefaultPlan,
  type FilteredRows,
} from '../announcements/filter-rows.js';
import type { FilterQuery } from '../announcements/filters.js';
import type { CodeNames } from '../reference/code-names.js';
import type { ScopePair } from '../windows/scope-pairs.js';
import {
  type DateRange,
  FIRST_COVERED_YEAR,
  type HistoryRead,
  MAX_HISTORY_ANNOUNCEMENTS,
  yearOf,
} from './history-plan.js';

const NUMBER = new Intl.NumberFormat('en-US');
const ANY_OF = new Intl.ListFormat('en-US', { type: 'disjunction' });

/** Says that a window reaches back to where counts mean nothing. */
export function explainCoverage({ openedFrom }: DateRange): string[] {
  if (yearOf(openedFrom) >= FIRST_COVERED_YEAR) return [];
  return [
    `Announcements before ${FIRST_COVERED_YEAR} are stray records; counts are reliable from ${FIRST_COVERED_YEAR} on.`,
  ];
}

/** Says why there are only counts, and what of all that narrows a scope this one doesn't have yet. */
export function explainTooBroad(total: number, pairs: readonly ScopePair[]): string {
  const holds =
    pairs.length === 1
      ? `This scope holds ${NUMBER.format(total)} announcements`
      : `These ${pairs.length} combinations hold ${NUMBER.format(total)} announcements between them (one in two of them counts twice)`;
  const narrower = [
    ...(pairs.some(({ series }) => series === undefined) ? ['a series'] : []),
    ...(pairs.some(({ agencyCode }) => agencyCode === undefined)
      ? ['a four-character agency code']
      : []),
    'a shorter window',
  ];
  return `${holds} and one search reads at most ${NUMBER.format(MAX_HISTORY_ANNOUNCEMENTS)}. window_counts has the exact counts. Narrow it with ${ANY_OF.format(narrower)}; the other filters don't reduce what has to be read.`;
}

/** Says why nothing matched, and which announcements the counts are missing. */
export function explainMatches(
  { rows, skipped }: HistoryRead,
  filtered: FilteredRows,
  query: FilterQuery,
  names: CodeNames,
): string[] {
  const notices: string[] = [];
  if (rows.length === 0) {
    notices.push(
      'No announcements opened in this window for that scope. Set an earlier opened_from, or, if the call has both series and agencies, drop one of them.',
    );
  } else if (filtered.passed.length === 0) {
    const read =
      rows.length === 1 ? '1 announcement was' : `${NUMBER.format(rows.length)} announcements were`;
    notices.push(`${read} read and none passed the filters.`);
    const relaxations = countWithoutEach(filtered, query, names);
    const advice =
      describeRelaxations(relaxations) ??
      (relaxations.length > 1 ? 'No single filter is the cause; drop two or more.' : undefined);
    if (advice !== undefined) notices.push(advice);
  }
  notices.push(...explainDefaultPlan(query, filtered.unjudged.get('grade')));
  if (skipped > 0) {
    notices.push(
      `${skipped} ${skipped > 1 ? 'records' : 'record'} could not be read and ${skipped > 1 ? 'are' : 'is'} missing from every count here.`,
    );
  }
  return notices;
}
