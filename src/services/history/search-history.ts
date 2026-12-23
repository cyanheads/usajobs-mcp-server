/**
 * @fileoverview One search of past announcements that have been read: which match, one page of
 * them, and on the first page what they add up to. Works on what is in memory and asks for
 * nothing.
 * @module services/history/search-history
 */

import type { Announcement, Place } from '../announcements/announcement.js';
import { type FilteredRows, filterRows } from '../announcements/filter-rows.js';
import { buildPlaceTest } from '../announcements/place-filter.js';
import { type RowPosition, takePage } from '../announcements/row-order.js';
import { PAST_THE_END } from '../openings/search-notices.js';
import { toEasternDate } from '../usajobs/eastern-date.js';
import { explainMatches, type HistoryAtHand } from './history-notices.js';
import { type HistorySummary, summarizeHistory } from './history-summary.js';

export interface HistorySearch extends HistoryAtHand {
  /** The place a cursor names. The page starts with the first row after it. */
  readonly after?: RowPosition | undefined;
  /** The most rows on a page. */
  readonly limit: number;
  /** The most pay groups, agencies, and series the counts list. Each has a default of its own. */
  readonly summaryLimit?: number | undefined;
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

export function searchHistory(search: HistorySearch): HistoryMatches {
  const { after, dates, limit, names, query, read, series, summaryLimit } = search;
  // Before anything is counted, so that a group's result says what that of a single series does.
  const rows = series ? filterRows(read.rows, { series }, names).passed : read.rows;
  const filtered = filterRows(rows, query, names);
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
      announcements_read: rows.length,
      ...countUnjudged(filtered),
      ...summarizeHistory(matches, { dates, limit: summaryLimit, names, readOn }),
    },
    notices: explainMatches(search, rows, filtered),
  };
}

function countUnjudged({ unjudged }: FilteredRows): Pick<HistoryCounts, 'could_not_compare'> {
  if (unjudged.size === 0) return {};
  const counts = [...unjudged].map(([subject, rows]) => [subject, rows.length] as const);
  return { could_not_compare: Object.fromEntries(counts) };
}
