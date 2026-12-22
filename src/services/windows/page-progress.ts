/**
 * @fileoverview How far a read of several pages has come, for a caller who has to wait for it.
 * @module services/windows/page-progress
 */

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
