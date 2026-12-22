/**
 * @fileoverview How far a read of several pages has come, for a caller who has to wait for it.
 * @module services/windows/page-progress
 */

import { isOutOfTime, upstreamUnavailable } from '../usajobs/upstream-errors.js';

export interface PageProgress {
  readonly pagesRead: number;
  /** Undefined until every query has its first page. */
  readonly pagesTotal?: number | undefined;
}

/** `5 of 9 pages are in`, or `1 page is in` while the total isn't known. */
export function describeProgress({ pagesRead, pagesTotal }: PageProgress): string {
  if (pagesTotal !== undefined) return `${pagesRead} of ${pagesTotal} pages are in`;
  return pagesRead === 1 ? '1 page is in' : `${pagesRead} pages are in`;
}

/**
 * How far a call got before its time ran out.
 *
 * @param reading - `advanced` says whether a page arrived while the call waited.
 * @throws `upstream_unavailable` when none did, and the error itself when it is not about time.
 */
export function progressAtTimeout(
  error: unknown,
  reading: PageProgress & { readonly advanced: boolean },
): PageProgress {
  if (!isOutOfTime(error)) throw error;
  if (!reading.advanced) {
    // Repeating the call at once would only stall the same way.
    throw upstreamUnavailable('USAJOBS sent nothing in the time this call has.', {}, error);
  }
  const { pagesRead, pagesTotal } = reading;
  return { pagesRead, pagesTotal };
}
