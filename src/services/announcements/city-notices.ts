/**
 * @fileoverview What a search says about cities that no announcement it searched lists. Among
 * several cities the others hide such a miss, and text for one city can be several.
 * @module services/announcements/city-notices
 */

import { MAX_LIST_VALUES } from '../../mcp-server/tools/shared/input-edges.js';
import type { Announcement } from './announcement.js';
import { joinBlanks } from './blank-text.js';
import { type FilteredRows, matching } from './filter-rows.js';
import { placeFilter } from './filters.js';
import {
  bareRegion,
  buildPlaceTest,
  citiesOf,
  cityFinder,
  isRegion,
  type PlaceQuery,
} from './place-filter.js';
import { toWords } from './word-match.js';

const ANY_OF = new Intl.ListFormat('en-US', { type: 'disjunction' });

/**
 * What people put between two cities, the surest first. `or` can be Oregon, and "Winston-Salem"
 * is one city.
 */
const JOINTS = [
  / ?[,/&|+] ?| and /iu,
  / ?[,/&|+] ?| (?:and|or) (?!or )/iu,
  / ?[-–—,/&|+] ?| (?:and|or) (?!or )/iu,
];

/** A conjunction left at the start of a part, as in `Seattle, Tacoma, and Olympia`. */
const CONJUNCTION = /^(?:and|or) /iu;

/** Search context for computing exact `states`/`country` counts when `city` holds a bare region. */
export interface CityNoticeOptions {
  readonly filtered?: FilteredRows | undefined;
  /** Whether the calling tool has a `country` parameter (`usajobs_search_openings`, not history). */
  readonly hasCountryFilter?: boolean | undefined;
  /** Whether an announcement counts, for conditions that are not filters. Without it, all do. */
  readonly isWanted?: ((row: Announcement) => boolean) | undefined;
}

/**
 * Names the cities of a query that none of these announcements lists, whatever its other filters
 * leave of them, and points bare states, territories, postal codes, or countries in `city` to
 * `states` or `country` when that filter finds more. If an unlisted value is several cities that
 * are listed, the list to send comes with it.
 *
 * Says nothing beside `remote`, which finds jobs in every city, nor when there was nothing to
 * search.
 *
 * @param rows - Every announcement that was searched, before any filter.
 */
export function explainUnlistedCities(
  rows: readonly Announcement[],
  query: PlaceQuery,
  { filtered, hasCountryFilter = false, isWanted = () => true }: CityNoticeOptions = {},
): string[] {
  const cities = citiesOf(query);
  if (cities.length === 0 || rows.length === 0 || query.remote) return [];

  let pool: readonly Announcement[] | undefined;
  const getPool = () =>
    (pool ??= (
      filtered ? [...filtered.passed, ...(filtered.nearMisses.get(placeFilter) ?? [])] : rows
    ).filter(isWanted));

  const regionHints: string[] = [];
  const replaced = new Set<string>();
  for (const city of cities) {
    const hint = suggestRegionFilter(city, getPool, query, hasCountryFilter);
    if (!hint) continue;
    regionHints.push(hint);
    replaced.add(city);
  }

  const notices: string[] = [];
  const remaining = cities.filter((city) => !replaced.has(city));
  if (remaining.length > 0) {
    const isListed = cityFinder(rows.flatMap(({ locations }) => locations));
    const unlisted = remaining.filter((city) => !isListed(city));
    if (unlisted.length > 0) {
      const named = ANY_OF.format(unlisted.map((city) => `"${asCompared(city)}"`));
      notices.push(
        `No announcement here lists the ${unlisted.length > 1 ? 'cities' : 'city'} ${named}.`,
      );

      const parts = new Map(unlisted.map((city) => [city, splitCities(city, isListed)]));
      // The whole list, so that sending it loses none of the cities that were found.
      const list = new Set(cities.flatMap((city) => parts.get(city) ?? [city]).map(asCompared));
      const isSeveral = [...parts.values()].some((several) => several.length > 0);
      if (isSeveral && list.size <= MAX_LIST_VALUES) {
        notices.push(`For several cities, pass a list: ${JSON.stringify([...list])}.`);
      }
    }
  }
  notices.push(...regionHints);
  return notices;
}

/**
 * When a bare state, territory, postal code, or country is passed as `city`, counts how many
 * announcements in `pool` would match with `states` or `country` instead (keeping all other
 * filters and hiring paths). Returns a hint only when an unset parameter finds more than that
 * `city` value alone.
 */
function suggestRegionFilter(
  city: string,
  getPool: () => readonly Announcement[],
  query: PlaceQuery,
  hasCountryFilter: boolean,
): string | undefined {
  const region = bareRegion(city);
  if (!region) return;
  const state = query.states === undefined ? region.state : undefined;
  const country = hasCountryFilter && query.country === undefined ? region.country : undefined;
  if (state === undefined && country === undefined) return;

  const pool = getPool();
  const countWith = (candidate: PlaceQuery): number => {
    const judge = buildPlaceTest(candidate);
    if (!judge) return 0;
    return pool.filter(({ locations }) => locations.some((place) => judge(place) === 'pass'))
      .length;
  };
  const ownCount = countWith({ ...query, city });
  const options = [
    ...(state !== undefined
      ? [
          {
            param: 'states' as const,
            count: countWith({ ...query, city: undefined, states: [state] }),
          },
        ]
      : []),
    ...(country !== undefined
      ? [
          {
            param: 'country' as const,
            count: countWith({ ...query, city: undefined, country }),
          },
        ]
      : []),
  ]
    .filter(({ count }) => count > ownCount)
    .sort((a, b) => b.count - a.count);
  const [first, second] = options;
  if (!first) return;
  const also = second ? `; as ${second.param}, ${second.count}` : '';
  return `With "${asCompared(city)}" as ${first.param} instead, ${matching(first.count)}${also}.`;
}

/** The cities that text for one is made of. None unless there are several and all are listed. */
function splitCities(text: string, isListed: (city: string) => boolean): string[] {
  for (const joint of JOINTS) {
    const cities: string[] = [];
    for (const joined of joinBlanks(text).split(joint)) {
      // "OR USA" starts with Oregon, even though "or Tacoma" starts with a conjunction.
      const part =
        CONJUNCTION.test(joined) && !isRegion(joined) ? joined.replace(CONJUNCTION, '') : joined;
      if (toWords(part).length === 0) continue;
      const before = cities.pop();
      // A state or country belongs to the city in front of it.
      if (before === undefined) cities.push(part);
      else if (isRegion(part)) cities.push(`${before}, ${part}`);
      else cities.push(before, part);
    }
    if (cities.length > 1 && cities.every(isListed)) return cities;
  }
  return [];
}

/**
 * A city as it is compared, which finds the same jobs as the text it was typed in. Notices are
 * not escaped, and this leaves nothing in it that could be taken for Markdown or for their own words.
 */
function asCompared(city: string): string {
  return city
    .split(',')
    .map((part) => toWords(part).join(' '))
    .filter((part, index) => index === 0 || part !== '')
    .join(', ');
}
