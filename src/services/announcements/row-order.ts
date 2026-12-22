/**
 * @fileoverview The orders announcements are listed in, and the page that follows a given row.
 * A row's place is its sort key and its control number, so a page can start after a row that is
 * no longer there.
 * @module services/announcements/row-order
 */

import { type Announcement, topAnnualPay } from './announcement.js';

/** Values of `sort`. Announcements with equal keys go by control number, the highest first. */
export const SORT_ORDERS = ['newest', 'closing_soon', 'salary'] as const;

export type SortOrder = (typeof SORT_ORDERS)[number];

/** Where a row stands in an order. A cursor holds one. */
export interface RowPosition {
  /** The control number. */
  readonly c: string;
  /** The sort key, or null for a row that has none. Those come last. */
  readonly k: string | number | null;
}

/** Part of a sorted list. */
export interface Page {
  /** The place of the last row here. Absent when no rows follow it. */
  readonly next?: RowPosition;
  readonly rows: readonly Announcement[];
}

interface Order {
  readonly isAscending: boolean;
  readonly keyOf: (row: Announcement) => RowPosition['k'];
}

const ORDERS: Readonly<Record<SortOrder, Order>> = {
  newest: { isAscending: false, keyOf: ({ opens }) => opens },
  closing_soon: { isAscending: true, keyOf: ({ closes }) => closes },
  salary: { isAscending: false, keyOf: (row) => topAnnualPay(row) ?? null },
};

/** Sorts the rows and takes the first `limit` of those that come after `after`. */
export function takePage(
  rows: readonly Announcement[],
  sort: SortOrder,
  limit: number,
  after?: RowPosition,
): Page {
  const { isAscending, keyOf } = ORDERS[sort];
  const compare = (a: RowPosition, b: RowPosition) => comparePositions(a, b, isAscending);
  const remaining = rows
    .map((row) => ({ row, position: { k: keyOf(row), c: row.controlNumber } }))
    .filter(({ position }) => !after || compare(position, after) > 0)
    .sort((a, b) => compare(a.position, b.position));
  const page = remaining.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: page.map(({ row }) => row),
    ...(last && remaining.length > limit && { next: last.position }),
  };
}

function comparePositions(a: RowPosition, b: RowPosition, isAscending: boolean): number {
  if (a.k === b.k) return compareNumbers(b.c, a.c);
  if (a.k === null) return 1;
  if (b.k === null) return -1;
  return a.k < b.k === isAscending ? -1 : 1;
}

/** Compares numbers written in digits, without the limits of a number type. */
function compareNumbers(a: string, b: string): number {
  if (a === b) return 0;
  return (a.length === b.length ? a < b : a.length < b.length) ? -1 : 1;
}
