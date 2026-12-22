/**
 * @fileoverview What a search says about its own result: why nothing matched and what to drop,
 * where a filter had little or no effect, and what the announcements searched may lack.
 * @module services/openings/search-notices
 */

import type { Announcement } from '../announcements/announcement.js';
import { describeRelaxations, type Relaxation } from '../announcements/filter-rows.js';
import type { FilterQuery } from '../announcements/filters.js';
import { countryKey } from '../announcements/place-filter.js';
import { resolveState } from '../reference/resolve.js';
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

/** What is known about a search that found nothing. */
export interface EmptySearch {
  /** Whether `openings` are only those in the series and agencies of the query. */
  readonly isScoped: boolean;
  readonly openings: readonly Announcement[];
  /** How many match but accept only groups that were not asked for. */
  readonly others: number;
  readonly query: FilterQuery;
  /** What dropping each filter would find. */
  readonly relaxations: readonly Relaxation[];
}

/** Says why nothing matched. */
export function explainNoMatches(search: EmptySearch): string[] {
  const { isScoped, openings, others, query } = search;
  if (query.country !== undefined) {
    const countries = rankCountries(openings);
    const wanted = countryKey(query.country);
    if (!countries.some((name) => countryKey(name) === wanted)) {
      return [describeUnknownCountry(query.country, countries, isScoped)];
    }
  }
  const cause = isScoped ? describeScopedCause(search) : describeCause(search);
  if (others === 0) return [cause];
  const limited =
    others === 1
      ? '1 announcement matches but accepts only other groups'
      : `${others} announcements match but accept only other groups`;
  return [cause, `${limited}; see limited_to_others.`];
}

/** Says that a place filter had no effect beside `remote`. */
export function explainRemote({ city, remote, states }: FilterQuery): string[] {
  const idle = [states && 'states', city !== undefined && 'city'].filter(Boolean);
  if (!remote || idle.length === 0) return [];
  return [
    `A remote job can be done from anywhere in the US, so ${idle.join(' and ')} left none of them out.`,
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
  { agencies = [] }: FilterQuery,
): string[] {
  const notices: string[] = [];
  const single = agencies.filter((target) => 'agencyCode' in target).length;
  if (isScoped && single > 0) {
    notices.push(
      `Read live for ${single > 1 ? 'these agencies' : 'this agency'}; the few announcements USAJOBS published without an agency code were not checked.`,
    );
  }
  if (isScoped && skipped > 0) {
    notices.push(
      `${skipped} ${skipped > 1 ? 'announcements' : 'announcement'} in this scope could not be read and ${skipped > 1 ? 'are' : 'is'} missing here.`,
    );
  }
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

function describeCause({ others, relaxations }: EmptySearch): string {
  const advice = describeRelaxations(relaxations);
  if (advice) return `Nothing matched. ${advice}`;
  return relaxations.length > 1 && others === 0
    ? 'Nothing matched, and no single filter is the cause; drop two or more.'
    : 'Nothing matched.';
}

function describeScopedCause({ relaxations }: EmptySearch): string {
  // Without these two the search would cover announcements that were never read.
  const testable = relaxations.filter(({ param }) => param !== 'series' && param !== 'agencies');
  const advice = describeRelaxations(testable);
  return [
    'Nothing matched in this scope.',
    ...(advice ? [advice] : []),
    'Other series and agencies were not checked.',
  ].join(' ');
}

function describeUnknownCountry(
  country: string,
  countries: readonly string[],
  isScoped: boolean,
): string {
  // Puerto Rico is filed as a state, and Georgia is a state and a country.
  const hint = resolveState(country).resolved
    ? ' If you mean the US state or territory, use states.'
    : '';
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
