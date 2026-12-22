/**
 * @fileoverview Where a search gets its announcements. The snapshot answers whenever it can.
 * Until there is one, a search that names series or agencies reads just those from the archive,
 * and any other waits for the full listing.
 * @module services/openings/openings-source
 */

import { type FilterQuery, toArchiveScope } from '../announcements/filters.js';
import { todayEastern } from '../usajobs/eastern-date.js';
import { isOutOfTime, upstreamUnavailable } from '../usajobs/upstream-errors.js';
import type { RequestOptions } from '../usajobs/usajobs-client.js';
import type { PageProgress } from '../windows/page-progress.js';
import { MAX_SCOPE_PAIRS, type ScopePair, toScopePairs } from '../windows/scope-pairs.js';
import { getWindowStore } from '../windows/window-store.js';
import type { Listing } from './listing.js';
import { getOpeningsSnapshot } from './openings-snapshot.js';

/** Reading more than this can outlast a call on a slow day, so the full listing is the better wait. */
const MAX_LIVE_ANNOUNCEMENTS = 2000;

/** The announcements to search. */
export interface OpeningsAtHand {
  /** Whether they were read for this search's series and agencies alone, so that others are unknown. */
  readonly isScoped: boolean;
  readonly openings: Listing;
  /** Whether a newer listing is on its way. */
  readonly refreshing: boolean;
  readonly state: 'ready';
}

/** The call has run out of time, or is sure to. What was read is kept. */
export interface OpeningsUnderway extends PageProgress {
  /** What the call was waiting for: its own series and agencies, or every open announcement. */
  readonly reading: 'scope' | 'listing';
  /** Seconds until it is worth asking again. Absent for a scope, which the next call goes on reading. */
  readonly retryAfter?: number;
  readonly state: 'loading';
}

export type OpeningsSource = OpeningsAtHand | OpeningsUnderway;

/**
 * Finds the open announcements that cover a search. They can include some that the search rules
 * out, and some that have closed since.
 *
 * @throws {McpError} `upstream_unavailable`, or the caller's own cancellation.
 */
export async function findOpenings(
  query: FilterQuery,
  options: RequestOptions,
): Promise<OpeningsSource> {
  const snapshot = getOpeningsSnapshot();
  const pairs = toLivePairs(query);
  if (pairs && !(await snapshot.peek())) {
    try {
      const source = await readScope(pairs, options);
      if (source) return source;
    } finally {
      // For the calls that follow. Any sooner, and the load would slow this one down.
      snapshot.refresh();
    }
  }

  const answer = await snapshot.read(options.deadline);
  if (answer.state === 'failed') throw answer.error;
  return answer.state === 'ready'
    ? { ...answer, isScoped: false }
    : { ...answer, reading: 'listing' };
}

/**
 * The archive queries for a search's series and agencies. None when it names neither, makes too
 * many combinations, or names a group of agencies, which the archive can't be asked for.
 */
function toLivePairs({ agencies = [], series = [] }: FilterQuery): ScopePair[] | undefined {
  const scopes = agencies.map(toArchiveScope);
  if (!scopes.every((scope) => scope !== undefined)) return;
  const pairs = toScopePairs(series, scopes);
  return pairs.length > 0 && pairs.length <= MAX_SCOPE_PAIRS ? pairs : undefined;
}

/** Reads every open announcement in the scope, or returns nothing if there are too many. */
async function readScope(
  pairs: readonly ScopePair[],
  options: RequestOptions,
): Promise<OpeningsSource | undefined> {
  const today = todayEastern();
  using reading = getWindowStore().open(
    pairs.map((pair) => ({ ...pair, openedTo: today, closesFrom: today })),
    options,
  );
  try {
    const { totals } = await reading.measure();
    if (totals.reduce((sum, total) => sum + total, 0) > MAX_LIVE_ANNOUNCEMENTS) return;

    const { readAt, rows, skipped } = await reading.readAll();
    const openings = { asOf: new Date(readAt).toISOString(), rows, skipped };
    return { state: 'ready', openings, isScoped: true, refreshing: false };
  } catch (error) {
    if (!isOutOfTime(error)) throw error;
    if (!reading.advanced) {
      // Repeating the call at once would only stall the same way.
      throw upstreamUnavailable('USAJOBS sent nothing in the time this call has.', {}, error);
    }
    const { pagesRead, pagesTotal } = reading;
    return { state: 'loading', reading: 'scope', pagesRead, pagesTotal };
  }
}
