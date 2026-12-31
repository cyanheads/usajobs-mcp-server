/**
 * @fileoverview One search of the open announcements: which match, on which groups, in what
 * order, and what the result leaves out. Works on announcements already in memory and asks for
 * nothing.
 * @module services/openings/search-openings
 */

import type { Announcement, Place } from '../announcements/announcement.js';
import { explainUnlistedCities } from '../announcements/city-notices.js';
import { explainDefaultPlan, filterRows } from '../announcements/filter-rows.js';
import {
  type AgencyTarget,
  type FilterQuery,
  judgeAgency,
  keywordFilter,
  placeFilter,
  type Subject,
} from '../announcements/filters.js';
import {
  explainKeywordInput,
  explainMinusKeywords,
  findWaysOut,
  suggestPlaceFilter,
} from '../announcements/keyword-advice.js';
import { buildPlaceTest } from '../announcements/place-filter.js';
import { rank } from '../announcements/rank.js';
import { type RowPosition, type SortOrder, takePage } from '../announcements/row-order.js';
import type { CodeNames } from '../reference/code-names.js';
import { INTERNAL_PATH, PUBLIC_PATH } from '../reference/hiring-paths.js';
import { isUmbrella } from '../windows/scope-pairs.js';
import { isOpening } from './listing.js';
import {
  explainNoMatches,
  explainOpenPlaces,
  explainRemote,
  PAST_THE_END,
} from './search-notices.js';

/** The value of `hiring_paths` that accepts every group. */
export const ANY_PATH = 'any';

const MAX_RELATED_SERIES = 3;

/** A search, resolved to what records hold. */
export interface OpeningsQuery extends FilterQuery {
  /** The applicant's own agency, whose internal announcements they can answer. */
  readonly current_agency?: AgencyTarget | undefined;
  /** Codes from the hiring-path table, or {@link ANY_PATH}. The public is always included. */
  readonly hiring_paths?: readonly string[] | undefined;
  readonly sort: SortOrder;
  /** Drops announcements that also accept the public. */
  readonly targeted_only?: boolean | undefined;
}

export interface OpeningsSearch {
  /** The place a cursor names. The page starts with the first row after it. */
  readonly after?: RowPosition | undefined;
  /** Whether `rows` were read for this query's series and agencies alone, so that others are unknown. */
  readonly isScoped: boolean;
  /** The most rows on a page. */
  readonly limit: number;
  readonly names: CodeNames;
  readonly query: OpeningsQuery;
  /** Each announcement once. Those not open today are left out here. */
  readonly rows: readonly Announcement[];
  /** `YYYY-MM-DD`, US Eastern. */
  readonly today: string;
  /** Count with every other filter kept. Needed only for advice on an empty first page. */
  readonly withoutPhrase?: () => number;
}

/** An announcement with the groups it was let through on. */
export interface OpeningMatch {
  readonly announcement: Announcement;
  readonly matchedPaths: readonly string[];
}

/** A series that is common among the matches of a keyword search. */
export interface RelatedSeries {
  readonly code: string;
  /** How many of the matches are in it. */
  readonly matches: number;
  /** Absent while the code list has not loaded. */
  readonly name?: string;
  /** How many announcements in it pass everything but the keywords. */
  readonly openings: number;
}

export interface OpeningsResult {
  /**
   * How many announcements nothing rules out but a filter can't judge, by what they don't
   * publish. One can count under two. Absent when there are none.
   */
  readonly couldNotCompare?: Partial<Readonly<Record<Subject, number>>>;
  /** Picks the locations a place filter asked for. Absent without one. */
  readonly isWantedPlace?: (place: Place) => boolean;
  /** Announcements that pass every filter but accept only other groups. One counts under each group it accepts. */
  readonly limitedToOthers: {
    readonly byPath: readonly { readonly code: string; readonly count: number }[];
    readonly count: number;
  };
  /** One page of the matches, in order. */
  readonly matches: readonly OpeningMatch[];
  /** The place of the last row on this page. Absent when no rows follow it. */
  readonly next?: RowPosition;
  /** What a caller should know about this result, as sentences. */
  readonly notices: readonly string[];
  /** The most common series among the matches. Only for keywords without a series. */
  readonly relatedSeries?: readonly RelatedSeries[];
  /** How many match, on all pages together. */
  readonly total: number;
}

export function searchOpenings({
  after,
  isScoped,
  limit,
  names,
  query,
  rows,
  today,
  withoutPhrase,
}: OpeningsSearch): OpeningsResult {
  const openings = rows.filter((row) => isOpening(row, today));
  const filtered = filterRows(openings, query, names);

  const { isTooWide, pathsOf } = groupMatcher(query);
  const isAccepted = (row: Announcement) => pathsOf(row) !== undefined;
  const isWanted = (row: Announcement) => isAccepted(row) && !isTooWide(row);
  const matches = filtered.passed.filter(isWanted);
  const others = filtered.passed.filter((row) => !isAccepted(row));

  const page = takePage(matches, query.sort, limit, after);
  const notices = matches.length > 0 ? explainRemote(query) : [];
  const finished = { filtered, isWanted, names, query, rows: openings };
  if (after) {
    if (page.rows.length === 0) notices.push(PAST_THE_END);
  } else if (matches.length === 0) {
    const { relaxations: candidates, ...waysOut } = findWaysOut(finished);
    const relaxations = [...candidates];
    if (withoutPhrase) relaxations.push({ param: 'text_phrase', count: withoutPhrase() });
    // Nothing that passed is wanted, so whatever is accepted was too wide.
    const tooWide = { param: 'targeted_only', count: filtered.passed.length - others.length };
    if (query.targeted_only) relaxations.push(tooWide);
    notices.push(
      ...explainNoMatches({
        ...waysOut,
        phraseSearch: withoutPhrase !== undefined,
        isScoped,
        openings,
        others: others.length,
        query,
        relaxations,
      }),
    );
  } else {
    notices.push(...suggestPlaceFilter(finished));
  }
  if (!after) {
    const more = internalElsewhere(query.current_agency, others, names);
    if (more) notices.push(more);
    if (openings.length > 0) {
      notices.push(...explainKeywordInput(finished, matches.length, query.series === undefined));
    }
    // Those that also lack something else would stay out once the place is settled.
    const missedOnPlace = new Set(filtered.nearMisses.get(placeFilter)?.filter(isWanted));
    notices.push(
      ...(openings.length > 0 ? explainMinusKeywords(query, { hasSupervisoryFilter: true }) : []),
      ...explainUnlistedCities(openings, query, {
        filtered,
        hasCountryFilter: true,
        isWanted,
      }),
      ...explainOpenPlaces(
        filtered.unjudged.get('location')?.filter((row) => missedOnPlace.has(row)),
      ),
    );
  }
  notices.push(...explainDefaultPlan(query, filtered.unjudged.get('grade')?.filter(isWanted)));

  const judgePlace = buildPlaceTest(query);
  const couldNotCompare = countUnjudged(filtered.unjudged, isWanted);
  const missedOnKeywords = filtered.nearMisses.get(keywordFilter);
  const relatedSeries =
    missedOnKeywords && !query.series && matches.length > 0
      ? findRelatedSeries(matches, missedOnKeywords.filter(isWanted), names)
      : undefined;
  return {
    total: matches.length,
    matches: page.rows.map((announcement) => ({
      announcement,
      matchedPaths: pathsOf(announcement) ?? [],
    })),
    ...(page.next && { next: page.next }),
    limitedToOthers: {
      count: others.length,
      byPath: rank(others.flatMap(({ openTo }) => openTo)).map(([code, count]) => ({
        code,
        count,
      })),
    },
    ...(couldNotCompare && { couldNotCompare }),
    ...(relatedSeries && { relatedSeries }),
    ...(judgePlace && { isWantedPlace: (place: Place) => judgePlace(place) === 'pass' }),
    notices,
  };
}

/** Other paths already admitted some internal jobs. Only excluded rows can add to the result. */
function internalElsewhere(
  employer: AgencyTarget | undefined,
  others: readonly Announcement[],
  names: CodeNames,
): string | undefined {
  if (!employer || !('agencyCode' in employer)) return;
  const { parent } = employer;
  // The judicial branch groups independent courts, not offices of one employer.
  if (!parent || isUmbrella(parent) || parent === 'JL') return;
  const count = others.filter(
    (row) => row.departmentCode === parent && row.openTo.includes(INTERNAL_PATH),
  ).length;
  if (!count) return;
  const department = names.agency(parent);
  return `Passing ${parent} as current_agency would include ${count} more internal announcement${count === 1 ? '' : 's'}${department ? ` (${department})` : ''}. Some may accept employees across the department. Check each announcement’s agency clarification.`;
}

/** Which groups let an announcement through. */
function groupMatcher({
  current_agency: employer,
  hiring_paths: requested = [],
  targeted_only: isTargeted = false,
}: OpeningsQuery) {
  const wanted = new Set([PUBLIC_PATH, ...requested]);
  const isFromEmployer = (row: Announcement) =>
    employer !== undefined && judgeAgency(employer, row) === 'pass';

  /** The groups in `openTo` that were asked for, or `undefined` if there is none. */
  const pathsOf = (row: Announcement): readonly string[] | undefined => {
    if (wanted.has(ANY_PATH)) return row.openTo;
    const paths = row.openTo.filter(
      (code) => wanted.has(code) || (code === INTERNAL_PATH && isFromEmployer(row)),
    );
    return paths.length > 0 ? paths : undefined;
  };

  /** Whether it accepts the public when the caller wants only what is limited to the groups. */
  const isTooWide = ({ openTo }: Announcement) => isTargeted && openTo.includes(PUBLIC_PATH);

  return { pathsOf, isTooWide };
}

function countUnjudged(
  unjudged: ReadonlyMap<Subject, readonly Announcement[]>,
  isWanted: (row: Announcement) => boolean,
): OpeningsResult['couldNotCompare'] {
  const counts = [...unjudged]
    .map(([subject, rows]) => [subject, rows.filter(isWanted).length] as const)
    .filter(([, count]) => count > 0);
  return counts.length > 0 ? Object.fromEntries(counts) : undefined;
}

/**
 * The series keywords led to. Titles miss most of an occupation, and these say where the rest of
 * it is.
 */
function findRelatedSeries(
  matches: readonly Announcement[],
  missedOnKeywords: readonly Announcement[],
  names: CodeNames,
): RelatedSeries[] {
  const missed = new Map(rank(missedOnKeywords.flatMap(({ series }) => series)));
  return rank(matches.flatMap(({ series }) => series))
    .slice(0, MAX_RELATED_SERIES)
    .map(([code, count]) => {
      const name = names.series(code);
      return {
        code,
        ...(name !== undefined && { name }),
        matches: count,
        openings: count + (missed.get(code) ?? 0),
      };
    });
}
