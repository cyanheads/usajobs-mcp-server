/**
 * @fileoverview Tests for the three orders and for the page that follows a row: ties, rows
 * without yearly pay, a row that is gone by the next page, and a walk over many pages.
 * @module tests/services/announcements/row-order.test
 */

import { describe, expect, it } from 'vitest';
import type { Announcement } from '@/services/announcements/announcement.js';
import {
  type RowPosition,
  SORT_ORDERS,
  type SortOrder,
  takePage,
} from '@/services/announcements/row-order.js';
import { toAnnouncement } from '../../helpers/announcements.js';

const numbers = (rows: readonly Announcement[]) => rows.map((row) => Number(row.controlNumber));

const paid = (usajobsControlNumber: number, maximumSalary?: number, salaryType = 'Per Year') =>
  toAnnouncement({
    usajobsControlNumber,
    ...(maximumSalary !== undefined && { maximumSalary, salaryType }),
  });

const dated = (usajobsControlNumber: number, positionOpenDate: string, positionCloseDate: string) =>
  toAnnouncement({ usajobsControlNumber, positionOpenDate, positionCloseDate });

/** The page after `after`, as it would come back from a cursor. */
function pageAfter(
  rows: readonly Announcement[],
  sort: SortOrder,
  limit: number,
  after?: RowPosition,
) {
  return takePage(rows, sort, limit, after && JSON.parse(JSON.stringify(after)));
}

describe('orders', () => {
  const rows = [
    dated(101, '2026-12-01', '2026-12-30'),
    dated(104, '2026-12-20', '2027-01-15'),
    dated(103, '2026-12-01', '2026-12-24'),
    dated(102, '2026-12-20', '2026-12-24'),
  ];

  it('newest: latest posted first, then the highest number', () => {
    expect(numbers(takePage(rows, 'newest', 10).rows)).toEqual([104, 102, 103, 101]);
  });

  it('closing_soon: earliest to close first, then the highest number', () => {
    expect(numbers(takePage(rows, 'closing_soon', 10).rows)).toEqual([103, 102, 101, 104]);
  });

  it('salary: highest top pay a year first, hourly pay converted, and none last', () => {
    const paying = [
      paid(1, 50_000),
      paid(2),
      paid(3, 40, 'Per Hour'),
      paid(4, 900, 'Per Day'),
      paid(5, 83_481),
      paid(6, 83_480),
      paid(7, 83_479),
      paid(8, 0),
    ];
    expect(numbers(takePage(paying, 'salary', 10).rows)).toEqual([5, 6, 3, 7, 1, 8, 4, 2]);
  });

  it('settles ties by number, not by text', () => {
    const uneven = [99_999, 100_000, 1_000_000].map((number) => paid(number, 1));
    expect(numbers(takePage(uneven, 'salary', 10).rows)).toEqual([1_000_000, 100_000, 99_999]);
  });
});

describe('pages', () => {
  it('names the last row only while more follow', () => {
    const rows = [paid(1, 30), paid(2, 20), paid(3, 10)];
    expect(takePage(rows, 'salary', 2).next).toEqual({ k: 20, c: '2' });
    expect(takePage(rows, 'salary', 3)).not.toHaveProperty('next');
    expect(takePage(rows, 'salary', 4)).not.toHaveProperty('next');
    expect(takePage([], 'salary', 4)).toEqual({ rows: [] });
  });

  it('goes on among rows without yearly pay, and into them', () => {
    const rows = [paid(11, 90), paid(12), paid(13, 5, 'Per Day'), paid(14), paid(15, 80)];

    const first = pageAfter(rows, 'salary', 1);
    const second = pageAfter(rows, 'salary', 2, first.next);
    const third = pageAfter(rows, 'salary', 2, second.next);

    expect([first, second, third].map((page) => numbers(page.rows))).toEqual([
      [11],
      [15, 14],
      [13, 12],
    ]);
    expect(second.next).toEqual({ k: null, c: '14' });
    expect(third).not.toHaveProperty('next');
  });

  it('starts in the right place when the row it names is gone or has company', () => {
    const rows = [paid(1, 30), paid(2, 20), paid(3, 20), paid(4, 10)];
    const { next } = pageAfter(rows, 'salary', 2);
    expect(next).toEqual({ k: 20, c: '3' });

    const later = [paid(9, 99), paid(5, 20), paid(1, 30), paid(2, 20), paid(4, 10)];
    expect(numbers(pageAfter(later, 'salary', 10, next).rows)).toEqual([2, 4]);
  });

  it('is empty past the last row', () => {
    expect(takePage([paid(1, 30)], 'salary', 5, { k: 30, c: '1' })).toEqual({ rows: [] });
    expect(takePage([paid(1)], 'salary', 5, { k: null, c: '1' })).toEqual({ rows: [] });
  });
});

describe('a walk over all pages', () => {
  /** A fixed sequence of numbers below `limit`, the same in every run. */
  function sequence(seed: number) {
    let state = seed;
    return (limit: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((state / 2_147_483_648) * limit);
    };
  }

  const pick = sequence(20_261_222);
  const day = (month: string) => `2026-${month}-${String(10 + pick(4))}`;
  const rows = Array.from({ length: 211 }, (_, index) =>
    toAnnouncement({
      usajobsControlNumber: 99_900 + index,
      positionOpenDate: day('11'),
      positionCloseDate: day('12'),
      maximumSalary: pick(6),
      salaryType: ['Per Year', 'Per Year', 'Per Hour', 'Per Day'][pick(4)],
    }),
  );
  /** What decides a row's place, written out by hand and compared from left to right. */
  const placeOf = {
    newest: (row: Announcement) => [-Date.parse(row.opens)],
    closing_soon: (row: Announcement) => [Date.parse(row.closes)],
    salary: ({ salaryMax = 0, salaryPeriod }: Announcement) =>
      salaryPeriod === 'Per Day'
        ? [1, 0]
        : [0, -salaryMax * (salaryPeriod === 'Per Hour' ? 2087 : 1)],
  };

  it.each(SORT_ORDERS.flatMap((sort) => [1, 7, 50, 211].map((limit) => [sort, limit] as const)))(
    'by %s, %i at a time, meets every row once and in order',
    (sort, limit) => {
      const seen: Announcement[] = [];
      let after: RowPosition | undefined;
      do {
        const page = pageAfter(rows, sort, limit, after);
        expect(page.rows).toHaveLength(Math.min(limit, rows.length - seen.length));
        seen.push(...page.rows);
        after = page.next;
      } while (after);

      const inOrder = [...rows].sort((a, b) => {
        const [first = 0, second = 0] = placeOf[sort](a).map(
          (part, index) => part - (placeOf[sort](b)[index] ?? 0),
        );
        return first || second || Number(b.controlNumber) - Number(a.controlNumber);
      });
      expect(numbers(seen)).toEqual(numbers(inOrder));
    },
  );
});
