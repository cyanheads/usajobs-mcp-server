/**
 * @fileoverview Reads what a history search covers. The archive says how many announcements each
 * series and agency has before any of them is read, so a scope that is too large is answered
 * with those counts.
 * @module services/history/history-plan
 */

import type { Announcement } from '../announcements/announcement.js';
import { todayEastern } from '../usajobs/eastern-date.js';
import {
  isOutOfTime,
  isUpstreamUnavailable,
  upstreamUnavailable,
} from '../usajobs/upstream-errors.js';
import type { RequestOptions } from '../usajobs/usajobs-client.js';
import type { PageProgress } from '../windows/page-progress.js';
import type { ScopePair } from '../windows/scope-pairs.js';
import { getWindowStore } from '../windows/window-store.js';

/** The most announcements one search reads. On a slow day even these take two or three calls. */
export const MAX_HISTORY_ANNOUNCEMENTS = 10_000;

/** The first year the archive covers. What it has from before are strays. */
export const FIRST_COVERED_YEAR = 2017;

/** How many years before the last one a search covers when it doesn't say. */
const DEFAULT_YEARS_BACK = 3;

/** Counting by year takes a request for each. More would outlast the call. */
const MAX_COUNTED_YEARS = 12;

/** The days announcements opened on, `YYYY-MM-DD` in US Eastern time, both ends included. */
export interface DateRange {
  readonly openedFrom: string;
  readonly openedTo: string;
}

/** How many announcements one scope has in one range. */
export interface WindowCount extends ScopePair, DateRange {
  readonly announcements: number;
}

/** Every announcement in the scope. */
export interface HistoryRead {
  /** `Date.now()` when the oldest page was requested. */
  readonly readAt: number;
  /** Each announcement once, in no particular order. */
  readonly rows: readonly Announcement[];
  /** Records left out because they could not be read. */
  readonly skipped: number;
  readonly state: 'complete';
}

/** There are too many to read. */
export interface HistoryTooBroad {
  /** One for each year of a single scope if those could be read, else one for each scope. */
  readonly counts: readonly WindowCount[];
  readonly readAt: number;
  readonly state: 'too_broad';
}

/** The call ran out of time. What it read is kept, and the same call goes on from there. */
export interface HistoryUnderway extends PageProgress {
  readonly state: 'incomplete';
}

/**
 * Fills in the dates a caller left out: until today, and from January 1 three years before, so
 * that no year but the last is cut short.
 */
export function resolveDates(from: string | undefined, to: string | undefined): DateRange {
  const openedTo = to ?? todayEastern();
  return { openedTo, openedFrom: from ?? `${yearOf(openedTo) - DEFAULT_YEARS_BACK}-01-01` };
}

/**
 * Reads every announcement in the scope, or only counts them when there are too many.
 *
 * @param pairs - At least one, no two alike.
 * @throws {McpError} `upstream_unavailable`, also when the time ran out before a single page
 * came. The caller's own cancellation passes through.
 */
export async function readHistory(
  pairs: readonly ScopePair[],
  dates: DateRange,
  options: RequestOptions,
): Promise<HistoryRead | HistoryTooBroad | HistoryUnderway> {
  const windows = pairs.map((pair) => ({ ...pair, ...dates }));
  using reading = getWindowStore().open(windows, options);
  try {
    const { readAt, totals } = await reading.measure();
    if (totals.reduce((sum, total) => sum + total, 0) <= MAX_HISTORY_ANNOUNCEMENTS) {
      return { state: 'complete', ...(await reading.readAll()) };
    }
    const [pair, ...others] = pairs;
    const byYear = pair && others.length === 0 && (await countByYear(pair, dates, options));
    return { state: 'too_broad', ...(byYear || { readAt, counts: withTotals(windows, totals) }) };
  } catch (error) {
    if (!isOutOfTime(error)) throw error;
    if (!reading.advanced) {
      // Repeating the call at once would only stall the same way.
      throw upstreamUnavailable('USAJOBS sent nothing in the time this call has.', {}, error);
    }
    const { pagesRead, pagesTotal } = reading;
    return { state: 'incomplete', pagesRead, pagesTotal };
  }
}

/** Counts one scope year by year. Undefined if that says no more than its total, or can't be read. */
async function countByYear(
  pair: ScopePair,
  dates: DateRange,
  options: RequestOptions,
): Promise<Pick<HistoryTooBroad, 'counts' | 'readAt'> | undefined> {
  const years = splitByYear(dates);
  if (years.length < 2 || years.length > MAX_COUNTED_YEARS) return;
  const windows = years.map((year) => ({ ...pair, ...year }));
  using reading = getWindowStore().open(windows, options);
  try {
    const { readAt, totals } = await reading.measure();
    return { readAt, counts: withTotals(windows, totals) };
  } catch (error) {
    // The scope's total is in, and that is an answer without these.
    if (isOutOfTime(error) || isUpstreamUnavailable(error)) return;
    throw error;
  }
}

/** Puts each window's total beside it. */
function withTotals(
  windows: readonly (ScopePair & DateRange)[],
  totals: readonly number[],
): WindowCount[] {
  return totals.flatMap((announcements, index) => {
    const window = windows[index];
    return window ? [{ ...window, announcements }] : [];
  });
}

/** Cuts a range at each January 1. */
function splitByYear({ openedFrom, openedTo }: DateRange): DateRange[] {
  const first = yearOf(openedFrom);
  const last = yearOf(openedTo);
  return Array.from({ length: last - first + 1 }, (_, index) => {
    const year = first + index;
    return {
      openedFrom: year === first ? openedFrom : `${year}-01-01`,
      openedTo: year === last ? openedTo : `${year}-12-31`,
    };
  });
}

/** Read from the text, because a `Date` would move January 1 into the year before. */
export function yearOf(date: string): number {
  return Number(date.slice(0, 4));
}
