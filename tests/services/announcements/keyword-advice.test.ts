/**
 * @fileoverview Tests for what a search says about its keywords: which of them belong together,
 * what leaving each out finds, what each finds alone, and when a place is better asked for by its
 * own filter.
 * @module tests/services/announcements/keyword-advice.test
 */

import { describe, expect, it } from 'vitest';
import type { Announcement } from '@/services/announcements/announcement.js';
import { filterRows } from '@/services/announcements/filter-rows.js';
import type { FilterQuery } from '@/services/announcements/filters.js';
import {
  explainMinusKeywords,
  findWaysOut,
  suggestPlaceFilter,
} from '@/services/announcements/keyword-advice.js';
import { gs, lettered, location, NAMES, openTo } from '../../helpers/announcements.js';
import type { AnnouncementRecord } from '../../helpers/usajobs-records.js';

type Records = Readonly<Record<string, Partial<AnnouncementRecord>>>;

const job = (
  positionTitle: string,
  city?: string,
  state: string | null = null,
  office?: string,
) => ({
  positionTitle,
  hiringSubelementName: office ?? null,
  ...(city !== undefined && {
    positionlocations: [
      state === 'Germany' ? location(city, null, 'Germany') : location(city, state),
    ],
  }),
});

const finish = (
  records: Records,
  query: FilterQuery,
  isWanted?: (row: Announcement) => boolean,
) => {
  const { rows } = lettered(records);
  const filtered = filterRows(rows, query, NAMES);
  return { filtered, names: NAMES, query, rows, ...(isWanted && { isWanted }) };
};

/** The counts by what is left out, and the sentences behind them. */
function waysOut(
  records: Records,
  query: FilterQuery | string,
  isWanted?: (row: Announcement) => boolean,
) {
  const search = finish(records, typeof query === 'string' ? { keywords: query } : query, isWanted);
  const { relaxations, ...rest } = findWaysOut(search);
  return {
    counts: Object.fromEntries(relaxations.map(({ count, param }) => [param, count])),
    ...rest,
  };
}

const NURSES: Records = {
  a: job('Nurse', 'Seattle', 'Washington'),
  b: job('Nurse', 'Seattle', 'Washington'),
  c: job('Nurse', 'Raleigh', 'North Carolina'),
  d: job('Nurse', 'New York', 'New York'),
  e: job('Nurse', 'Albany', 'New York'),
  f: job('Nurse', 'San Diego', 'California'),
  g: job('Nurse', 'Landstuhl', 'Germany'),
  h: job('Nurse', 'Reading', 'Pennsylvania'),
  i: job('Clerk', 'Reading', 'Pennsylvania', 'Seattle Office'),
  j: job('Clerk', 'Portland', 'Oregon'),
};

describe('keywords that belong together', () => {
  it.each<[keywords: string, left: string[]]>([
    ['nurse zebra', ['nurse', 'zebra']],
    ['nurse, zebra; moon', ['nurse', 'zebra', 'moon']],
    ['Nurse NURSE zebra nurse', ['nurse', 'zebra']],
    // The names of places, as people write them.
    ['north carolina zebra', ['north carolina', 'zebra']],
    ['zebra San Diego', ['zebra', 'san diego']],
    ['zebra San Diego, CA', ['zebra', 'san diego ca']],
    ['zebra san diego california', ['zebra', 'san diego california']],
    ['zebra Landstuhl, Germany', ['zebra', 'landstuhl germany']],
    ['new york city zebra', ['new york city', 'zebra']],
    // With the word that leads up to them, and only then.
    ['zebra in Seattle', ['zebra', 'in seattle']],
    ['zebra near north carolina', ['zebra', 'near north carolina']],
    ['zebra in moon', ['zebra', 'in', 'moon']],
    ['zebra near me', ['zebra', 'near', 'me']],
    // No Seattle is in Virginia, and Tacoma is not listed.
    ['zebra seattle va', ['zebra', 'seattle', 'va']],
    ['zebra tacoma washington', ['zebra', 'tacoma', 'washington']],
    // Phrases, and what was typed in one piece.
    ['entry level zebra', ['entry level', 'zebra']],
    ['zebra full time', ['zebra', 'full time']],
    ['part-time zebra', ['part time', 'zebra']],
    ['gs 13 zebra', ['gs 13', 'zebra']],
    ['GS-12/13 zebra', ['gs 12 13', 'zebra']],
    ['gs 2210 zebra', ['gs', '2210', 'zebra']],
    ['R&D zebra', ['r and d', 'zebra']],
  ])('%s: %o', (keywords, left) => {
    // Every announcement has all of them but one, a different one each time.
    const words = (part: string) => ({ positionTitle: part, hiringSubelementName: null });
    const rows = left.map((one) =>
      words(left.filter((other) => other !== one).join(' ') || 'nothing'),
    );
    const { counts } = waysOut(
      { ...NURSES, ...Object.fromEntries(rows.map((row, index) => [`n${index}`, row])) },
      keywords,
    );
    expect(Object.keys(counts).sort()).toEqual(left.map((part) => `"${part}"`).sort());
  });
});

describe('a search that found nothing', () => {
  it('names each keyword to blame, and the filter for one that is a place', () => {
    expect(waysOut(NURSES, 'nurse seattle')).toEqual({
      counts: { '"nurse"': 1, '"seattle"': 8 },
      alternative: 'With "seattle" as city instead, 2 match.',
      unused: undefined,
    });
  });

  it.each<[string, FilterQuery, string | undefined]>([
    [
      'a state',
      { keywords: 'nurse north carolina' },
      'With "north carolina" as states instead, 1 matches.',
    ],
    [
      'both, the larger first',
      { keywords: 'nurse new york' },
      'With "new york" as states instead, 2 match; as city, 1.',
    ],
    [
      'a city with its state',
      { keywords: 'nurse san diego ca' },
      'With "san diego, ca" as city instead, 1 matches.',
    ],
    [
      'a city abroad',
      { keywords: 'nurse landstuhl germany' },
      'With "landstuhl, germany" as city instead, 1 matches.',
    ],
    [
      'a city behind "in"',
      { keywords: 'nurse in raleigh' },
      'With "raleigh" as city instead, 1 matches.',
    ],
    ['a lone place', { keywords: 'albany' }, 'With "albany" as city instead, 1 matches.'],
    ['nothing, where that would find nothing', { keywords: 'nurse portland' }, undefined],
    ['nothing, for a code that is a word', { keywords: 'clerk or' }, undefined],
    [
      'the other parameter, when one is set',
      { keywords: 'nurse new york', states: ['New York'] },
      'With "new york" as city instead, 1 matches.',
    ],
    [
      'nothing, when both are',
      { keywords: 'nurse new york', states: ['New York'], city: 'Albany' },
      undefined,
    ],
    [
      'nothing, when several cities are',
      { keywords: 'nurse raleigh', city: ['Albany', 'Raleigh'] },
      undefined,
    ],
  ])('offers %s', (_, query, alternative) => {
    expect(waysOut(NURSES, query).alternative).toBe(alternative);
  });

  it('offers no place beside remote', () => {
    const remote = job('Nurse', 'Anywhere in the U.S. (remote job)');
    const { alternative, counts } = waysOut(
      { ...NURSES, r: remote },
      {
        keywords: 'nurse seattle',
        remote: true,
      },
    );
    expect(counts).toEqual({ remote: 0, '"nurse"': 0, '"seattle"': 1 });
    expect(alternative).toBeUndefined();
  });

  it('gives what each finds alone when none is to blame, three at most', () => {
    const records = {
      a: job('Tide Moon'),
      b: job('Tide'),
      c: job('Star'),
      d: job('Sun'),
      e: job('Tide'),
    };
    expect(waysOut(records, 'star tide moon sun zebra')).toEqual({
      counts: { '"star"': 0, '"tide"': 0, '"moon"': 0, '"sun"': 0, '"zebra"': 0 },
      alternative: 'Of the keywords, "tide" alone matches 3, "star" 1, "moon" 1.',
      unused: 'No announcement here has the keyword "zebra".',
    });
  });

  it('counts without all of them when none finds anything alone, and for a single one', () => {
    expect(waysOut({ a: job('Tide'), b: job('Moon') }, 'zebra unicorn')).toEqual({
      counts: { keywords: 2 },
      alternative: undefined,
      unused: 'No announcement here has the keywords "zebra" or "unicorn".',
    });
    expect(waysOut({ a: job('Tide'), b: job('Moon') }, 'zebra')).toEqual({
      counts: { keywords: 2 },
      alternative: undefined,
      unused: undefined,
    });
  });

  it('names a keyword as unused only when nothing searched has it, whatever the other filters', () => {
    const records = { a: job('Tide', 'Astoria', 'Oregon'), b: job('Moon', 'Savannah', 'Georgia') };
    const query = { keywords: 'moon zebra', states: ['Oregon'] };
    expect(waysOut(records, query).unused).toBe('No announcement here has the keyword "zebra".');
    expect(waysOut({}, query).unused).toBeUndefined();
  });

  it('keeps the other filters in every count, and leaves out what is not wanted', () => {
    const records = {
      a: { ...job('Tide Clerk'), ...gs('12') },
      b: { ...job('Tide Clerk'), ...gs('05') },
      c: { ...job('Tide Clerk'), ...gs('12'), ...openTo('Veterans') },
      d: { ...job('Moon Clerk'), ...gs('12') },
    };
    const query = { keywords: 'tide moon', grade_min: '9' };
    const isWanted = ({ openTo: groups }: Announcement) => !groups.includes('vet');
    expect(waysOut(records, query, isWanted).counts).toEqual({
      grade_min: 0,
      '"tide"': 1,
      '"moon"': 1,
    });
  });

  it('says nothing more of the keywords when something unwanted has them all', () => {
    const records = { a: { ...job('Tide Moon Star'), ...openTo('Veterans') }, b: job('Tide') };
    const isWanted = ({ openTo: groups }: Announcement) => !groups.includes('vet');
    expect(waysOut(records, 'tide moon star', isWanted)).toEqual({
      counts: { '"tide"': 0, '"moon"': 0, '"star"': 0 },
      alternative: undefined,
      unused: undefined,
    });
  });
});

describe('a search that found something', () => {
  const records: Records = {
    a: job('Nurse', 'Buffalo', 'New York', 'VA New York Harbor Healthcare System'),
    b: job('Nurse', 'New York', 'New York', 'VA Clinic'),
    c: job('Nurse', 'Albany', 'New York', 'VA Clinic'),
    d: job('Clerk', 'Albany', 'New York', 'Albany Office'),
    e: job('Mobile Equipment Mechanic', 'Macon', 'Georgia'),
    f: job('Mobile Equipment Mechanic', 'Mobile', 'Alabama'),
  };
  const suggest = (query: FilterQuery) => suggestPlaceFilter(finish(records, query));

  it.each<[string, FilterQuery, string[]]>([
    [
      'more under states, and no more under city',
      { keywords: 'nurse new york' },
      ['With "new york" as states instead, 3 match.'],
    ],
    ['more for a lone place', { keywords: 'albany' }, ['With "albany" as city instead, 2 match.']],
    ['as many', { keywords: 'clerk albany' }, []],
    ['fewer, for a city that is a common word', { keywords: 'mobile mechanic' }, []],
    ['no place', { keywords: 'nurse' }, []],
    ['no keywords', { states: ['New York'] }, []],
    ['the state set already', { keywords: 'nurse new york', states: ['New York'] }, []],
    [
      'one word more of the name of an office',
      { keywords: 'nurse va new york' },
      ['With "new york" as states instead, 3 match.'],
    ],
    ['the name of an office', { keywords: 'nurse new york harbor healthcare' }, []],
  ])('is told of a place with %s', (_, query, notices) => {
    const { filtered } = finish(records, query);
    expect(filtered.passed).not.toEqual([]);
    expect(suggest(query)).toEqual(notices);
  });
});

describe('minus-prefixed keywords', () => {
  it.each([
    '-"civil engineer"',
    '−“civil engineer”',
    "–'civil engineer'",
    '-‘civil engineer’',
    '-(civil engineer)',
  ])('names the whole phrase in %s once', (term) => {
    expect(explainMinusKeywords({ keywords: `engineer ${term} ${term}` })).toEqual([
      'Every keyword has to match; a minus sign doesn\'t leave a word out, so "civil engineer" was required.',
    ]);
  });
  it.each<[string, string]>([
    ['physician -psychiatry', '"psychiatry" was required.'],
    ['physician \u2212psychiatry', '"psychiatry" was required.'],
    ['physician \u2013psychiatry', '"psychiatry" was required.'],
    ['-supervisory', '"supervisory" was required.'],
    ['physician,-psychiatry', '"psychiatry" was required.'],
    ['physician;-psychiatry', '"psychiatry" was required.'],
    ['physician -psychiatry -Psychiatry', '"psychiatry" was required.'],
    ['physician -psychiatry -pediatrics', '"psychiatry" and "pediatrics" were required.'],
    [
      'physician -psychiatry -pediatrics -surgery',
      '"psychiatry", "pediatrics", and "surgery" were required.',
    ],
    // Sanitized via toWords: punctuation and markdown are stripped.
    ['physician -psychiatry[x](y)', '"psychiatry x y" was required.'],
    ['physician -full-time', '"full time" was required.'],
    ['Diagnostic Radiologic Technologist -Computed Tomography', '"computed" was required.'],
  ])('warns for %j', (keywords, tail) => {
    expect(explainMinusKeywords({ keywords })).toEqual([
      `Every keyword has to match; a minus sign doesn't leave a word out, so ${tail}`,
    ]);
  });

  it('appends the supervisory hint only when the tool supports supervisory and it is unset', () => {
    const base =
      'Every keyword has to match; a minus sign doesn\'t leave a word out, so "supervisory" was required.';
    expect(
      explainMinusKeywords({ keywords: 'engineer -supervisory' }, { hasSupervisoryFilter: true }),
    ).toEqual([`${base} To exclude supervisory jobs, set supervisory to false.`]);
    expect(
      explainMinusKeywords(
        { keywords: 'engineer -supervisory', supervisory: false },
        { hasSupervisoryFilter: true },
      ),
    ).toEqual([base]);
    expect(
      explainMinusKeywords(
        { keywords: 'engineer -supervisory', supervisory: true },
        { hasSupervisoryFilter: true },
      ),
    ).toEqual([base]);
    expect(
      explainMinusKeywords({ keywords: 'engineer -supervisory' }, { hasSupervisoryFilter: false }),
    ).toEqual([base]);
  });

  it.each<string | undefined>([
    undefined,
    'physician',
    'a-b',
    'full-time',
    'GS-13',
    'physician - psychiatry',
    'nurse -',
    '-',
    '--psychiatry',
    'physician \u2014psychiatry',
  ])('adds no notice for %j', (keywords) => {
    expect(explainMinusKeywords({ keywords }, { hasSupervisoryFilter: true })).toEqual([]);
  });

  it('scans worst-case inputs in linear thread CPU time', { timeout: 0 }, () => {
    const cpuUs = (fn: () => void): number => {
      const start = process.threadCpuUsage();
      fn();
      const delta = process.threadCpuUsage(start);
      return delta.user + delta.system;
    };
    const bestOf = (fn: () => void, runs = 5): number => {
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < runs; i++) best = Math.min(best, cpuUs(fn));
      return best;
    };

    const shapes: readonly [string, (n: number) => string][] = [
      ['repeated dashes without word', (n) => '-'.repeat(n)],
      ['unclosed parentheses', (n) => '-(word '.repeat(Math.floor(n / 7))],
      ['quoted line ending in newline', (n) => `-“${'1'.repeat(n)}\ny`],
      ['nested prefix runs', (n) => '-a '.repeat(Math.max(1, Math.floor(n / 3)))],
      ['long word run after dash', (n) => `-${'a'.repeat(n)}`],
      ['one long line ending in newline', (n) => `${'a'.repeat(n)}\ny`],
      ['breaks throughout', (n) => '  \r\n'.repeat(Math.max(1, Math.floor(n / 4)))],
    ];

    for (const [label, make] of shapes) {
      const baseInput = make(5_000);
      // Warm up JIT before measuring.
      explainMinusKeywords({ keywords: baseInput }, { hasSupervisoryFilter: true });
      for (const size of [10_000, 20_000, 40_000, 80_000, 160_000, 320_000]) {
        const largeInput = make(size);
        const baseUs = Math.max(
          100,
          bestOf(() => explainMinusKeywords({ keywords: baseInput })),
        );
        const largeUs = bestOf(() => explainMinusKeywords({ keywords: largeInput }));
        expect(largeUs, `${label} at ${size} absolute CPU us`).toBeLessThan(2_000_000);
        if (size === 320_000) {
          expect(largeUs / baseUs, `${label} 64x scaling ratio`).toBeLessThan(256);
        }
      }
    }
  });
});
