/**
 * @fileoverview What a history search says about its own result: why it only has counts, why
 * nothing matched, and what the counts lack.
 * @module services/history/history-notices
 */

import type { Announcement } from '../announcements/announcement.js';
import { explainUnlistedCities } from '../announcements/city-notices.js';
import {
  describeRelaxations,
  explainDefaultPlan,
  type FilteredRows,
  kindsOf,
} from '../announcements/filter-rows.js';
import type { FilterQuery } from '../announcements/filters.js';
import {
  explainKeywordInput,
  explainMinusKeywords,
  findWaysOut,
  suggestPlaceFilter,
} from '../announcements/keyword-advice.js';
import type { CodeNames } from '../reference/code-names.js';
import type { ScopePair } from '../windows/scope-pairs.js';
import {
  type DateRange,
  FIRST_COVERED_YEAR,
  type HistoryRead,
  MAX_HISTORY_ANNOUNCEMENTS,
  yearOf,
} from './history-plan.js';

const NUMBER = new Intl.NumberFormat('en-US');
const ANY_OF = new Intl.ListFormat('en-US', { type: 'disjunction' });
const ALL_OF = new Intl.ListFormat('en-US', { type: 'conjunction' });

/**
 * The archive lacks most of what closed before this day. Of the announcements opened in the last
 * full week of February 2017 it has 4% that closed within the month, against 24% a year later.
 */
const RELIABLE_FROM = '2017-03-01';

/** What there is from before the archive begins. */
export const STRAYS = `Announcements before ${FIRST_COVERED_YEAR} are stray records.`;

/** What its first months lack. */
export const THIN_START =
  'Most announcements that closed before March 2017 are missing, so counts for earlier months and for 2017 as a whole are too low; from March 2017 on they are reliable.';

/** Says that a window reaches back to where counts are too low, or mean nothing. */
export function explainCoverage({ openedFrom }: DateRange): string[] {
  if (openedFrom >= RELIABLE_FROM) return [];
  return [...(yearOf(openedFrom) < FIRST_COVERED_YEAR ? [STRAYS] : []), THIN_START];
}

/**
 * Says why there are only counts, which filters they were made without, and what of all that
 * narrows a scope this one doesn't have yet.
 *
 * @param pairs - None for the whole government.
 * @param ignored - The parameters the caller sent that apply only to announcements that were read.
 * `series` is one of them when it has a group, and only then.
 */
export function explainTooBroad(
  total: number,
  pairs: readonly ScopePair[],
  ignored: readonly string[] = [],
): string {
  const count = NUMBER.format(total);
  const hasGroup = ignored.includes('series');
  const sentences = [
    `${describeScope(pairs, count, hasGroup)} and one search reads at most ${NUMBER.format(MAX_HISTORY_ANNOUNCEMENTS)}.`,
    'window_counts has the exact counts.',
    ...(ignored.length > 0 ? [`The counts ignore ${ALL_OF.format(ignored)}.`] : []),
    ...(hasGroup
      ? ["They cover every series there, because USAJOBS can't count a group of series."]
      : []),
    `Narrow it with ${ANY_OF.format(narrowerThan(pairs, hasGroup))}; the other filters don't reduce what has to be read.`,
  ];
  return sentences.join(' ');
}

function describeScope(pairs: readonly ScopePair[], count: string, hasGroup: boolean): string {
  if (pairs.length === 0) return `This window holds ${count} announcements`;
  const held = `${count} announcements${hasGroup ? ' in this window' : ''}`;
  if (pairs.length === 1) return `This ${hasGroup ? 'agency has' : 'scope holds'} ${held}`;
  const several = `${pairs.length} ${hasGroup ? 'agencies have' : 'combinations hold'}`;
  return `These ${several} ${held} between them (one in two of them counts twice)`;
}

/** What a call can add to have less to read. */
function narrowerThan(pairs: readonly ScopePair[], hasGroup: boolean): string[] {
  if (pairs.length === 0) return ['a series', 'an agency', 'a shorter window'];
  const oneSeries = hasGroup ? 'single series in place of a group' : 'a series';
  return [
    ...(pairs.some(({ series }) => series === undefined) ? [oneSeries] : []),
    ...(pairs.some(({ agencyCode }) => agencyCode === undefined)
      ? ['a four-character agency code']
      : []),
    'a shorter window',
  ];
}

/** A search and the announcements that were read for it. */
export interface HistoryAtHand {
  readonly dates: DateRange;
  readonly names: CodeNames;
  /** The scope that was read. None for the whole government. */
  readonly pairs: readonly ScopePair[];
  /** Without the agencies and dates, which the archive has applied, and the series. */
  readonly query: FilterQuery;
  readonly read: HistoryRead;
  /**
   * The series to keep of what was read, when one of them is a group: the agencies were then read
   * whole. Absent when the archive has applied the series, or there are none.
   */
  readonly series?: readonly string[] | undefined;
}

/**
 * Says why nothing matched or where a place among the keywords finds more, which cities are
 * unknown, and which announcements the counts are missing.
 *
 * @param rows - What was read, without the series that weren't asked for.
 */
export function explainMatches(
  { dates, names, pairs, query, read, series }: HistoryAtHand,
  rows: readonly Announcement[],
  filtered: FilteredRows,
): string[] {
  const { skipped } = read;
  const notices: string[] = [];
  if (rows.length === 0) {
    notices.push(
      series ? explainEmptyGroup(dates, read.rows.length) : explainEmptyWindow(dates, pairs),
    );
  } else if (filtered.passed.length === 0) {
    const several = `${NUMBER.format(rows.length)} announcements were`;
    notices.push(
      `${rows.length === 1 ? '1 announcement was' : several} read and none passed the filters.`,
    );
    const { alternative, relaxations, unused } = findWaysOut({ filtered, names, query, rows });
    const advice =
      describeRelaxations(relaxations) ??
      (relaxations.length > 1
        ? `No single ${kindsOf(relaxations)} is the cause; drop two or more.`
        : undefined);
    notices.push(...[advice, alternative, unused].filter((sentence) => sentence !== undefined));
  } else {
    notices.push(...suggestPlaceFilter({ filtered, names, query, rows }));
  }
  if (rows.length > 0) {
    // Individual series are in the archive pairs. Groups are applied to an agency read here.
    const agencyOnly = !series && pairs.length > 0 && pairs.every((pair) => !pair.series);
    notices.push(
      ...explainKeywordInput({ filtered, names, query, rows }, filtered.passed.length, agencyOnly),
    );
    notices.push(...explainMinusKeywords(query, { hasSupervisoryFilter: false }));
  }
  notices.push(...explainUnlistedCities(rows, query, { filtered, hasCountryFilter: false }));
  notices.push(...explainDefaultPlan(query, filtered.unjudged.get('grade')));
  if (skipped > 0) notices.push(describeSkipped(skipped, series !== undefined));
  return notices;
}

/** A record that can't be read doesn't tell its series, so behind a group it may be in another. */
function describeSkipped(skipped: number, hasGroup: boolean): string {
  if (skipped > 1) {
    return hasGroup
      ? `${skipped} records could not be read; any in the series asked for are missing from every count here.`
      : `${skipped} records could not be read and are missing from every count here.`;
  }
  return hasGroup
    ? '1 record could not be read; if it is in the series asked for, it is missing from every count here.'
    : '1 record could not be read and is missing from every count here.';
}

/** Whether an earlier window can hold more. One that starts with the archive can't start earlier. */
function canStartEarlier({ openedFrom }: DateRange): boolean {
  return openedFrom > `${FIRST_COVERED_YEAR}-01-01`;
}

/**
 * Says that nothing opened in a group of series, and what would cover more. Agencies can't be
 * dropped, since a group needs one.
 *
 * @param others - How many announcements the agencies opened in other series.
 */
function explainEmptyGroup(dates: DateRange, others: number): string {
  const nothing = 'No announcements opened in this window for that scope';
  if (others === 0) {
    return `${nothing}, nor in other series there.${canStartEarlier(dates) ? ' Set an earlier opened_from.' : ''}`;
  }
  const isOne = others === 1;
  const found = isOne ? '1 did in another series' : `${NUMBER.format(others)} did in other series`;
  const advice = canStartEarlier(dates)
    ? 'Set an earlier opened_from, or drop series.'
    : `Drop series to cover ${isOne ? 'it' : 'them'}.`;
  return `${nothing}, but ${found} there. ${advice}`;
}

/** Says that nothing opened, and what would cover more. */
function explainEmptyWindow(dates: DateRange, pairs: readonly ScopePair[]): string {
  if (pairs.length === 0) {
    const nothing = 'No announcements opened in this window.';
    return canStartEarlier(dates) ? `${nothing} Set an earlier opened_from.` : nothing;
  }
  const nothing = 'No announcements opened in this window for that scope.';
  if (canStartEarlier(dates)) {
    return `${nothing} Set an earlier opened_from, or, if the call has both series and agencies, drop one of them.`;
  }
  const hasBoth = pairs.some(
    ({ agencyCode, departmentCode, series }) =>
      series !== undefined && (agencyCode ?? departmentCode) !== undefined,
  );
  return hasBoth ? `${nothing} Drop series or agencies to cover more.` : nothing;
}
