/**
 * @fileoverview One search of past announcements that have been read: which match, one page of
 * them, and on the first page what they add up to. Works on what is in memory and asks for
 * nothing.
 * @module services/history/search-history
 */

import type { Announcement, Place } from '../announcements/announcement.js';
import { type FilteredRows, filterRows } from '../announcements/filter-rows.js';
import type { FilterQuery } from '../announcements/filters.js';
import { buildPlaceTest } from '../announcements/place-filter.js';
import { type RowPosition, takePage } from '../announcements/row-order.js';
import { PAST_THE_END } from '../openings/search-notices.js';
import type { CodeNames } from '../reference/code-names.js';
import { toEasternDate } from '../usajobs/eastern-date.js';
import { explainMatches } from './history-notices.js';
import type { DateRange, HistoryRead } from './history-plan.js';
import { type HistorySummary, summarizeHistory } from './history-summary.js';

export interface HistorySearch {
  /** The place a cursor names. The page starts with the first row after it. */
  readonly after?: RowPosition | undefined;
  readonly dates: DateRange;
  /** The most rows on a page. */
  readonly limit: number;
  readonly names: CodeNames;
  /** Without the series, agencies, and dates, which the archive has applied. */
  readonly query: FilterQuery;
  readonly read: HistoryRead;
}

/** What only a first page carries, with its fields named as `usajobs_search_history` returns them. */
export interface HistoryCounts extends HistorySummary {
  /** Before the filters. */
  announcements_read: number;
  /**
   * How many announcements nothing rules out but a filter can't judge, by what they don't
   * publish. One can count under two. Absent when there are none.
   */
  could_not_compare?: { grade?: number; location?: number };
}

export interface HistoryMatches {
  /** Absent on a page after the first. */
  readonly counts?: HistoryCounts;
  /** Picks the locations a place filter asked for. Absent without one. */
  readonly isWantedPlace?: (place: Place) => boolean;
  /** Every match, not one page. */
  readonly matches: readonly Announcement[];
  /** The place of the last row on this page. Absent when no rows follow it. */
  readonly next?: RowPosition;
  /** What a caller should know about this result, as sentences. */
  readonly notices: readonly string[];
  /** One page of the matches, the latest to open first. */
  readonly rows: readonly Announcement[];
}

export function searchHistory({
  after,
  dates,
  limit,
  names,
  query,
  read,
}: HistorySearch): HistoryMatches {
  const filtered = filterRows(read.rows, query, names);
  const matches = filtered.passed;
  const judgePlace = buildPlaceTest(query);
  const page = {
    ...takePage(matches, 'newest', limit, after),
    ...(judgePlace && { isWantedPlace: (place: Place) => judgePlace(place) === 'pass' }),
    matches,
  };
  if (after) return { ...page, notices: page.rows.length === 0 ? [PAST_THE_END] : [] };

  const readOn = toEasternDate(read.readAt);
  return {
    ...page,
    counts: {
      announcements_read: read.rows.length,
      ...countUnjudged(filtered),
      ...summarizeHistory(matches, { dates, names, readOn }),
    },
    notices: explainMatches(read, filtered, query, names),
  };
}

function countUnjudged({ unjudged }: FilteredRows): Pick<HistoryCounts, 'could_not_compare'> {
  if (unjudged.size === 0) return {};
  const counts = [...unjudged].map(([subject, rows]) => [subject, rows.length] as const);
  return { could_not_compare: Object.fromEntries(counts) };
}
