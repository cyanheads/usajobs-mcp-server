/**
 * @fileoverview The open announcements as of one moment, and what can be asked of them all at
 * once: how many each code has, and which series a job title belongs to.
 * @module services/openings/listing
 */

import {
  type Announcement,
  isOpenOn,
  type StoredAnnouncement,
} from '../announcements/announcement.js';
import { rank } from '../announcements/rank.js';
import { compileWords, fieldText, hasWordStart } from '../announcements/word-match.js';
import { CUSTOM_PATH } from '../reference/hiring-paths.js';
import type { SeriesFromTitles } from '../reference/resolve.js';

/** Every open announcement, as of one moment. */
export interface Listing {
  /** When its oldest page was requested. ISO 8601, UTC. */
  readonly asOf: string;
  readonly rows: readonly Announcement[];
  /** Records left out because they could not be read. */
  readonly skipped: number;
}

/**
 * Whether an announcement belongs among the openings on this day (`YYYY-MM-DD`, US Eastern).
 * A custom announcement never does: it is not a public vacancy.
 */
export function isOpening(announcement: StoredAnnouncement, day: string): boolean {
  return isOpenOn(announcement, day) && !announcement.openTo.includes(CUSTOM_PATH);
}

/** How many open announcements have each code. A code with none is absent. */
export interface OpenCounts {
  /** By agency code and by department code. An announcement counts once under each. */
  readonly agencies: ReadonlyMap<string, number>;
  /** By hiring-path code. An announcement counts under every path it is open to. */
  readonly hiringPaths: ReadonlyMap<string, number>;
  readonly payPlans: ReadonlyMap<string, number>;
  /** An announcement in several series counts under each. */
  readonly series: ReadonlyMap<string, number>;
}

export function countOpenings({ rows }: Listing): OpenCounts {
  return {
    agencies: tally(rows, ({ agencyCode, departmentCode }) => [agencyCode, departmentCode]),
    hiringPaths: tally(rows, ({ openTo }) => openTo),
    payPlans: tally(rows, ({ payPlan }) => [payPlan]),
    series: tally(rows, ({ series }) => series),
  };
}

/**
 * Series codes of open announcements whose titles contain every word, paired with how many
 * matching announcements carry each code, most used first then by code.
 */
export function rankSeriesByTitle(
  { rows }: Listing,
  words: readonly string[],
): [code: string, matches: number][] {
  const first = words[0];
  if (!first) return [];
  // Only the start is certain here: searchText has lost the title's original neighbors.
  const matches = compileWords(words);
  const titled = rows.filter(
    ({ searchText, title }) =>
      hasWordStart(first, searchText.split(' ')) && matches(fieldText(title)),
  );
  return rank(titled.flatMap(({ series }) => series));
}

/** What `resolveSeries` takes to suggest series by the titles of open jobs. */
export function seriesFromTitles(listing: Listing): SeriesFromTitles {
  return (words) => rankSeriesByTitle(listing, words).map(([code]) => code);
}

function tally(
  rows: readonly Announcement[],
  codesOf: (row: Announcement) => readonly (string | undefined)[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    // A set, because about 200 records have their department's code as the agency's.
    for (const code of new Set(codesOf(row))) {
      if (code !== undefined) counts.set(code, (counts.get(code) ?? 0) + 1);
    }
  }
  return counts;
}
