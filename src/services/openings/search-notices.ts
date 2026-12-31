/**
 * @fileoverview What a search says about its own result: why nothing matched and what to drop,
 * where a filter had little or no effect, and what the announcements searched may lack.
 * @module services/openings/search-notices
 */

import { type Announcement, isPlaceNegotiable, isRemote } from '../announcements/announcement.js';
import { describeRelaxations, kindsOf } from '../announcements/filter-rows.js';
import type { FilterQuery } from '../announcements/filters.js';
import type { WaysOut } from '../announcements/keyword-advice.js';
import { countryKey } from '../announcements/place-filter.js';
import { stateNamed } from '../reference/resolve.js';
import { isSeriesGroup } from '../reference/series-codes.js';
import type { OpeningsAtHand } from './openings-source.js';

/** For a cursor with no rows after it. */
export const PAST_THE_END = 'This cursor is past the last match.';

/** For keywords compared before the code lists were in. */
export const KEYWORDS_WITHOUT_NAMES =
  'keywords were compared with titles and organizations only: USAJOBS did not send its series names and agency acronyms in time, so matches on those are missing. Repeat the search to include them, or pass series in place of keywords.';

const MAX_COUNTRIES = 10;

const HOUR_MS = 60 * 60_000;
/** The age from which a caller should know. A listing is renewed at three hours, so a normal one is younger. */
const NOTABLE_AGE_MS = 6 * HOUR_MS;

/** What is known about a search that found nothing, with what it can drop or change. */
export interface EmptySearch extends WaysOut {
  /** Whether `openings` are only those in the series and agencies of the query. */
  readonly isScoped: boolean;
  readonly openings: readonly Announcement[];
  /** How many match but accept only groups that were not asked for. */
  readonly others: number;
  /** A phrase search reads only the requested series, even for a group within an agency. */
  readonly phraseSearch?: boolean;
  readonly query: FilterQuery;
}

/** Says why nothing matched. */
export function explainNoMatches(search: EmptySearch): string[] {
  const { isScoped, openings, others, query, unused } = search;
  const more = unused === undefined ? [] : [unused];
  if (query.country !== undefined && !search.phraseSearch) {
    const countries = rankCountries(openings);
    const wanted = countryKey(query.country);
    if (!countries.some((name) => countryKey(name) === wanted)) {
      return [describeUnknownCountry(query.country, countries, isScoped), ...more];
    }
  }
  const cause = isScoped ? describeScopedCause(search) : describeCause(search);
  if (others === 0) return [cause, ...more];
  const limited =
    others === 1
      ? '1 announcement matches but accepts only other groups'
      : `${others} announcements match but accept only other groups`;
  return [cause, `${limited}; see limited_to_others.`, ...more];
}

/** Says that a place filter had no effect beside `remote`. */
export function explainRemote({ city, remote, states }: FilterQuery): string[] {
  const idle = [states && 'states', city !== undefined && 'city'].filter(Boolean);
  if (!remote || idle.length === 0) return [];
  return [
    `A remote job can be done from anywhere in the US, so ${idle.join(' and ')} left none of them out.`,
  ];
}

/**
 * Says how to list the jobs that a place filter left out because they name no place: remote ones,
 * and those whose place is settled after selection. Without it the count of them is a dead end.
 *
 * @param unplaced - Those of the announcements `could_not_compare` counts under `location` that pass
 * every other filter.
 */
export function explainOpenPlaces(unplaced: readonly Announcement[] = []): string[] {
  const remote = unplaced.filter(isRemote).length;
  const negotiable = unplaced.filter((row) => !isRemote(row) && isPlaceNegotiable(row)).length;
  return [
    ...(remote > 0
      ? [
          `${remote} more ${remote > 1 ? 'are remote jobs' : 'is a remote job'}, which can be done from anywhere in the US: set remote to true to list ${remote > 1 ? 'them' : 'it'}.`,
        ]
      : []),
    ...(negotiable > 0
      ? [
          `${negotiable} more ${negotiable > 1 ? 'settle their' : 'settles its'} place after selection: set city to "Location Negotiable", without states, to list ${negotiable > 1 ? 'them' : 'it'}.`,
        ]
      : []),
  ];
}

/** Says that the label for recent graduates finds few of the jobs they can get. */
export function explainGraduates(paths: readonly string[]): string[] {
  if (!paths.includes('graduates')) return [];
  return [
    "Few announcements are limited to recent graduates. Public jobs at GS-5 and GS-7 are OPM's general range for a college degree.",
  ];
}

/** Says what the announcements searched may lack, and how old they are if that matters. */
export function explainSource(
  { isScoped, openings: { asOf, skipped }, refreshing }: OpeningsAtHand,
  query: FilterQuery,
): string[] {
  const { agencies = [] } = query;
  const notices: string[] = [];
  const single = agencies.filter((target) => 'agencyCode' in target).length;
  if (isScoped && single > 0) {
    notices.push(
      `Read live for ${single > 1 ? 'these agencies' : 'this agency'}; the few announcements USAJOBS published without an agency code were not checked.`,
    );
  }
  if (isScoped && skipped > 0) notices.push(describeSkipped(skipped, hasGroup(query)));
  const ageMs = Date.now() - Date.parse(asOf);
  if (ageMs > NOTABLE_AGE_MS) {
    notices.push(
      `This listing is ${Math.floor(ageMs / HOUR_MS)} hours old (${asOf}): jobs posted since are missing and some may have closed. usajobs_get_announcement has the current status of any one job.`,
    );
    if (refreshing) {
      notices.push(
        'A refresh is running; repeat the search in a few minutes for the current listing.',
      );
    }
  }
  return notices;
}

/** A record that can't be read doesn't tell its series, so beside a group it may be in another. */
function describeSkipped(skipped: number, isGrouped: boolean): string {
  if (skipped > 1) {
    return isGrouped
      ? `${skipped} announcements could not be read; any in the series asked for are missing here.`
      : `${skipped} announcements in this scope could not be read and are missing here.`;
  }
  return isGrouped
    ? '1 announcement could not be read; if it is in the series asked for, it is missing here.'
    : '1 announcement in this scope could not be read and is missing here.';
}

/** Whether a group of series is asked for. Its scope is then every series of the agencies. */
function hasGroup({ series = [] }: FilterQuery): boolean {
  return series.some(isSeriesGroup);
}

function describeCause({ alternative, others, relaxations }: EmptySearch): string {
  const advice = describeRelaxations(relaxations);
  const isShared = !advice && relaxations.length > 1 && others === 0;
  return joinSentences(
    isShared
      ? `Nothing matched, and no single ${kindsOf(relaxations)} is the cause; drop two or more.`
      : 'Nothing matched.',
    advice,
    alternative,
  );
}

function describeScopedCause({
  alternative,
  query,
  relaxations,
  phraseSearch,
}: EmptySearch): string {
  const hasEverySeries = !phraseSearch && hasGroup(query);
  // Without these the search would cover announcements that were never read.
  const testable = relaxations.filter(
    ({ param }) => param !== 'agencies' && (param !== 'series' || hasEverySeries),
  );
  return joinSentences(
    'Nothing matched in this scope.',
    describeRelaxations(testable),
    alternative,
    hasEverySeries
      ? 'Other agencies were not checked.'
      : 'Other series and agencies were not checked.',
  );
}

function joinSentences(...sentences: readonly (string | undefined)[]): string {
  return sentences.filter((sentence) => sentence !== undefined).join(' ');
}

function describeUnknownCountry(
  country: string,
  countries: readonly string[],
  isScoped: boolean,
): string {
  // Puerto Rico is filed as a state, and Georgia is a state and a country.
  const hint = stateNamed(country) ? ' If you mean the US state or territory, use states.' : '';
  return isScoped
    ? `No opening in this scope lists that country.${hint}`
    : `No opening lists that country. Countries with openings now: ${countries.slice(0, MAX_COUNTRIES).join(', ')}.${hint}`;
}

/** The countries jobs are in, those with the most announcements first. */
function rankCountries(openings: readonly Announcement[]): string[] {
  const counts = new Map<string, number>();
  for (const { locations } of openings) {
    for (const country of new Set(locations.map((place) => place.country))) {
      if (country !== undefined) counts.set(country, (counts.get(country) ?? 0) + 1);
    }
  }
  return [...counts].sort(([, uses], [, otherUses]) => otherUses - uses).map(([name]) => name);
}
