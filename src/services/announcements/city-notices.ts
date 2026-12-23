/**
 * @fileoverview What a search says about cities that no announcement it searched lists. Among
 * several cities the others hide such a miss, and text for one city can be several.
 * @module services/announcements/city-notices
 */

import { MAX_LIST_VALUES } from '../../mcp-server/tools/shared/input-edges.js';
import type { Announcement } from './announcement.js';
import { joinBlanks } from './blank-text.js';
import { citiesOf, cityFinder, isRegion, type PlaceQuery } from './place-filter.js';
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

/**
 * Names the cities of a query that none of these announcements lists, whatever its other filters
 * leave of them. If one of those is several cities that are listed, the list to send comes with
 * it. The server doesn't split them itself, or `Walla Walla, Washington` would be two cities on a
 * day without a job there.
 *
 * Says nothing beside `remote`, which finds jobs in every city, nor when there was nothing to
 * search.
 *
 * @param rows - Every announcement that was searched, before any filter.
 */
export function explainUnlistedCities(rows: readonly Announcement[], query: PlaceQuery): string[] {
  const cities = citiesOf(query);
  if (cities.length === 0 || rows.length === 0 || query.remote) return [];

  const isListed = cityFinder(rows.flatMap(({ locations }) => locations));
  const unlisted = cities.filter((city) => !isListed(city));
  if (unlisted.length === 0) return [];
  const named = ANY_OF.format(unlisted.map((city) => `"${asCompared(city)}"`));
  const notices = [
    `No announcement here lists the ${unlisted.length > 1 ? 'cities' : 'city'} ${named}.`,
  ];

  const parts = new Map(unlisted.map((city) => [city, splitCities(city, isListed)]));
  // The whole list, so that sending it loses none of the cities that were found.
  const list = new Set(cities.flatMap((city) => parts.get(city) ?? [city]).map(asCompared));
  const isSeveral = [...parts.values()].some((several) => several.length > 0);
  if (isSeveral && list.size <= MAX_LIST_VALUES) {
    notices.push(`For several cities, pass a list: ${JSON.stringify([...list])}.`);
  }
  return notices;
}

/** The cities that text for one is made of. None unless there are several and all are listed. */
function splitCities(text: string, isListed: (city: string) => boolean): string[] {
  for (const joint of JOINTS) {
    const cities: string[] = [];
    for (const joined of joinBlanks(text).split(joint)) {
      const part = joined.replace(CONJUNCTION, '');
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
