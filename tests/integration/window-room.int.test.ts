/**
 * @fileoverview Tests for which windows of the archive are dropped when more than 30,000
 * announcements are in memory. They read that many for real, which takes longer than a unit test
 * should.
 * @module tests/integration/window-room.int.test
 */

import { describe, expect, it } from 'vitest';
import type { WindowQuery } from '@/services/windows/window-cache.js';
import { resultOf } from '../helpers/clock.js';
import { HOUR } from '../helpers/openings.js';
import { numbersOf, postedIn, progressOf, SCOPE, useWindows } from '../helpers/windows.js';

const { archive, hold, newPages, read } = useWindows();

type Letter = 'A' | 'B' | 'C' | 'D' | 'E';

/** One day in one series each. A day is never split, so its window holds all of its rows. */
const day = (series: string) => ({ series, openedFrom: '2026-12-01', openedTo: '2026-12-01' });
const WINDOWS: Record<Letter, WindowQuery> = {
  A: day('0101'),
  B: day('0102'),
  C: day('0103'),
  D: day('0104'),
  E: day('0105'),
};

function fill(counts: Partial<Record<Letter, number>>) {
  return Object.entries(counts).flatMap(([letter, count], index) =>
    postedIn(WINDOWS[letter as Letter], count, { first: index * 20_000 + 1 }),
  );
}

/** Reads these windows whole, one call after another. */
async function use(letters: string) {
  for (const letter of letters) await resultOf(read([WINDOWS[letter as Letter]]));
}

/** Which of the windows are gone. Asks for their sizes only, in the order of their last use. */
async function goneFrom(letters: string): Promise<string> {
  let gone = '';
  for (const letter of letters) {
    newPages();
    using reading = hold([WINDOWS[letter as Letter]]);
    await resultOf(reading.measure());
    if (newPages().length > 0) gone += letter;
  }
  return gone;
}

describe('windows', () => {
  it('all stay up to 30,000 announcements, and the one unused longest goes for one more', async () => {
    archive.records = fill({ A: 10_000, B: 10_000, C: 9999 });
    await use('ABC');
    // Without a match, but it counts as one. Else there could be any number of these.
    await use('D');
    expect(await goneFrom('ABCD')).toBe('');

    await use('E');

    // `A` last, because reading its first page again leaves too little room for another.
    expect(await goneFrom('BCDEA')).toBe('A');
  });

  it('go by their last use, not by when they were read', async () => {
    archive.records = fill({ A: 10_000, B: 10_000, C: 10_000 });
    await use('ABC');
    await use('A');

    await use('D');

    expect(await goneFrom('CADB')).toBe('B');
  });

  it('stay while a call is using them', async () => {
    archive.records = fill({ A: 10_000, B: 10_000, C: 10_000 });
    const reading = hold([WINDOWS.A], { budgetMs: HOUR });
    await resultOf(reading.readAll());
    await use('BC');

    await use('D');

    expect(await goneFrom('ACDB')).toBe('B');
    expect(progressOf(reading)).toMatchObject({ complete: true, pagesRead: 20 });
  });

  it('that were only counted take no room, whatever their number', async () => {
    archive.records = [
      ...fill({ A: 10_000, B: 10_000 }),
      ...postedIn({ ...SCOPE, series: '0201' }, 1501, { first: 50_001 }),
    ];
    await use('AB');

    // Their first pages together have more rows than there is room for beside those two.
    for (let day = 10; day < 32; day++) {
      using counted = hold([{ ...SCOPE, series: '0201', openedTo: `2027-01-${day}` }]);
      await resultOf(counted.measure());
    }

    expect(await goneFrom('AB')).toBe('');
  });

  it('make room for a call that is still reading, which loses nothing', async () => {
    const large = { ...SCOPE, openedTo: '2026-12-21', series: '0201' };
    archive.records = [
      ...fill({ A: 10_000, B: 10_000 }),
      ...postedIn(large, 10_100, { first: 50_001 }),
    ];
    await use('AB');
    const reading = hold([large], { budgetMs: HOUR });

    const { rows } = await resultOf(reading.readAll());

    // It is still there, so that nothing but the pages arriving can have made the room.
    expect(await goneFrom('AB')).toBe('A');
    expect(rows.map(({ controlNumber }) => Number(controlNumber)).sort((a, b) => a - b)).toEqual(
      numbersOf(archive.records.slice(20_000)),
    );
    newPages();
    await resultOf(read([large]));
    expect(newPages()).toEqual([]);
  });
});
