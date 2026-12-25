/**
 * @fileoverview Where a job has to be. State, city, and country are one test of a single
 * location, so that an announcement can't pass with the city of one and the state of another.
 * @module services/announcements/place-filter
 */

import { stateNamed } from '../reference/resolve.js';
import { isRemotePlace, type Place } from './announcement.js';
import { type Outcome, passIf } from './filter-outcome.js';
import { toWords } from './word-match.js';

/** The place filters of a search. Unset ones are absent. */
export interface PlaceQuery {
  /**
   * A city as a caller types it, with or without its state or country: `San Diego, CA`. Or
   * several, of which a location needs to be in one.
   */
  readonly city?: string | readonly string[] | undefined;
  readonly country?: string | undefined;
  /** Keeps only jobs that can be done from anywhere in the US. */
  readonly remote?: boolean | undefined;
  /** Names as records spell them, which `UsState.label` has. */
  readonly states?: readonly string[] | undefined;
}

const US_KEY = 'united states';

/** Other names of countries, and the key each one stands for. */
const COUNTRY_ALIASES = new Map([
  ['usa', US_KEY],
  ['united states of america', US_KEY],
  ['great britain', 'united kingdom'],
  ['england', 'united kingdom'],
  ['korea', 'south korea'],
  ['republic of korea', 'south korea'],
  ['turkiye', 'turkey'],
  ['uae', 'united arab emirates'],
]);

/** Names of regions by their two-letter ISO codes, `UK` included. Unknown codes return `undefined`. */
const REGION_NAMES = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];

/** CLDR macro/pseudo/unknown codes and US territories (filed as US states by USAJOBS, never countries). */
const NON_COUNTRY_CODES: ReadonlySet<string> = new Set([
  'AS',
  'EU',
  'EZ',
  'GU',
  'MP',
  'PR',
  'QO',
  'UN',
  'VI',
  'XA',
  'XB',
  'ZZ',
]);

/**
 * Single words that modify a place name rather than naming a city on their own. Keeps
 * `Port Washington`, `Mount Lebanon`, and `West Jordan` from splitting into a modifier word plus
 * a state or country.
 */
const PLACE_PREFIXES: ReadonlySet<string> = new Set([
  'camp',
  'cape',
  'central',
  'east',
  'fort',
  'lake',
  'little',
  'lower',
  'mount',
  'new',
  'north',
  'old',
  'point',
  'port',
  'saint',
  'sainte',
  'san',
  'santa',
  'south',
  'upper',
  'west',
]);

/** USAJOBS writes "Saint Louis" and "Fort Worth", but "Eglin AFB". */
const LONG_FORMS = new Map([
  ['st', 'saint'],
  ['ste', 'sainte'],
  ['ft', 'fort'],
  ['mt', 'mount'],
  ['afb', 'air force base'],
  ['nyc', 'new york'],
]);

/** A country's name in a form to compare: `UK`, `GB`, and `The United Kingdom` are one. */
export function countryKey(country: string): string {
  const words = toWords(country).join(' ');
  const name = /^[a-z]{2}$/.test(words) ? REGION_NAMES.of(words.toUpperCase()) : undefined;
  const key = (name === undefined ? words : toWords(name).join(' ')).replace(/^the /, '');
  return COUNTRY_ALIASES.get(key) ?? key;
}

/** Every recognized country's normalized key, excluding non-country CLDR codes and US territories. */
const COUNTRY_KEYS: ReadonlySet<string> = new Set(
  LETTERS.flatMap((first) =>
    LETTERS.flatMap((second) => {
      const code = first + second;
      if (NON_COUNTRY_CODES.has(code) || REGION_NAMES.of(code) === undefined) return [];
      return [countryKey(code)];
    }),
  ),
);

/**
 * The test of one location, or `undefined` when no place filter is set. A US location without a
 * state, such as "Location Negotiable After Selection", might be the place asked for, so it is
 * unknown. Locations abroad never have a state, and simply fail one. A location without a country
 * is unknown for any `country`, unless its state says that it is in the US.
 *
 * With `remote`, a job that can be done from anywhere in the US is in every US state and city.
 */
export function buildPlaceTest(query: PlaceQuery): ((place: Place) => Outcome) | undefined {
  const { country, remote, states } = query;
  const cities = citiesOf(query);
  if (cities.length === 0 && country === undefined && states === undefined && !remote) return;
  const wantedCountry = country === undefined ? undefined : countryKey(country);
  const isWantedCity = cities.length === 0 ? () => true : cityMatcher(cities);
  // One city in the US is enough for a job that could be anywhere in it.
  const isAbroad = cities.length > 0 && cities.every(namesPlaceAbroad);

  const judge = (place: Place): Outcome => {
    const spot = toSpot(place);
    const isWantedCountry = wantedCountry === undefined || spot.country === wantedCountry;
    if (remote) return passIf(isWantedCountry && isRemotePlace(place) && !isAbroad);
    if (!isWantedCountry) return spot.country === undefined ? 'unknown' : 'fail';

    const isWantedState =
      states === undefined || (place.state !== undefined && states.includes(place.state));
    if (isWantedState && isWantedCity(spot)) return 'pass';
    const isSomewhereInUs = place.state === undefined && (spot.country ?? US_KEY) === US_KEY;
    return isSomewhereInUs && !isAbroad ? 'unknown' : 'fail';
  };

  // The open announcements list 37,000 locations, but only 3,000 different ones.
  const judged = new Map<string, Outcome>();
  return (place) => {
    const key = placeKey(place);
    const outcome = judged.get(key) ?? judge(place);
    judged.set(key, outcome);
    return outcome;
  };
}

/** The cities of a query, as the caller typed them. */
export function citiesOf({ city = [] }: PlaceQuery): readonly string[] {
  return typeof city === 'string' ? [city] : city;
}

/** Tells whether any of these places is in a city, the way a search for that city alone does. */
export function cityFinder(places: Iterable<Place>): (city: string) => boolean {
  const spots = toSpots(places);
  return (city) => spots.some(cityMatcher([city]));
}

/** What to pass as `city`, as `states`, or as either, to ask for a place that text names. */
export interface NamedPlace {
  readonly city?: string;
  readonly states?: string;
}

/**
 * Tells whether words, as `toWords` cuts them, are the full name of a state or of a city among
 * these places, the city with or without the state or country it is in. {@link cityFinder} takes a
 * part of a name too, and so would find a city in "air" and in "force".
 */
export function placeNamer(
  places: Iterable<Place>,
): (words: readonly string[]) => NamedPlace | undefined {
  /** For the name of a city, the states and the keys of the countries that have one. */
  const regionsOf = new Map<string, Set<string>>();
  for (const { country, state, words } of toSpots(places)) {
    const name = words.join(' ');
    const regions = regionsOf.get(name) ?? new Set();
    regionsOf.set(name, regions);
    for (const region of [state, country]) if (region !== undefined) regions.add(region);
  }
  const regionsNamed = (words: readonly string[]) =>
    regionsOf.get(toPlaceWords(words.join(' ')).join(' '));

  return (words) => {
    const name = words.join(' ');
    const isState = stateNamed(name) !== undefined;
    const isCity = regionsNamed(words) !== undefined;
    if (isState || isCity)
      return { ...(isState && { states: name }), ...(isCity && { city: name }) };
    for (let end = words.length - 1; end > 0; end--) {
      const regions = regionsNamed(words.slice(0, end));
      if (!regions) continue;
      const behind = words.slice(end).join(' ');
      const { country, state } = toRegion(behind);
      if (
        (country !== undefined && regions.has(country)) ||
        (state !== undefined && regions.has(state))
      ) {
        return { city: `${words.slice(0, end).join(' ')}, ${behind}` };
      }
    }
    return;
  };
}

/** Whether text names what can stand behind a city: a US state, territory, or country. */
export function isRegion(name: string): boolean {
  return knownRegion(name) !== undefined;
}

/**
 * What a bare region name in `city` stands for: a US state/territory, a country, or both
 * (`Georgia`, `DE`, `CA`). Returns `undefined` for comma forms and `Washington DC` (city + code).
 */
export function bareRegion(city: string): Region | undefined {
  return city.includes(',') ? undefined : knownRegion(city);
}

function placeKey({ city, country, state }: Place): string {
  return [city, state, country].join('|');
}

/** A location in the form cities are compared with. */
interface Spot {
  /** A {@link countryKey}. Absent when the location gives no country and no state. */
  readonly country: string | undefined;
  readonly state: string | undefined;
  /** The words of its city. */
  readonly words: readonly string[];
}

function toSpot({ city = '', country, state }: Place): Spot {
  return {
    country: country === undefined ? state && US_KEY : countryKey(country),
    state,
    words: toPlaceWords(city),
  };
}

/** Each different place once: thousands of announcements share them. */
function toSpots(places: Iterable<Place>): Spot[] {
  const spots = new Map<string, Spot>();
  for (const place of places) {
    const key = placeKey(place);
    if (!spots.has(key)) spots.set(key, toSpot(place));
  }
  return [...spots.values()];
}

/** What stands behind a city: a state, a country, or either (`Georgia`, `CA`). */
export interface Region {
  readonly country: string | undefined;
  readonly state: string | undefined;
}

function toRegion(name: string): Region {
  const country = countryKey(name);
  return { state: stateNamed(name)?.label, country: country === '' ? undefined : country };
}

/** A known US state/territory or country (never an arbitrary string, and never `Washington DC`). */
function knownRegion(name: string): Region | undefined {
  const normalized = toWords(name).join(' ');
  if (normalized === '' || normalized === 'washington dc') return;
  const state = stateNamed(normalized)?.label;
  const key = countryKey(normalized);
  const country = COUNTRY_KEYS.has(key) ? key : undefined;
  return state !== undefined || country !== undefined ? { state, country } : undefined;
}

/**
 * Splits a comma-less `<city> <state|territory|country|ISO>` string into its city words and
 * trailing region. Skips bare regions, comma forms, and single generic modifier prefixes.
 */
function splitTrailingRegion(
  city: string,
): { readonly region: Region; readonly words: readonly string[] } | undefined {
  if (city.includes(',') || bareRegion(city) !== undefined) return;
  const words = toWords(city);
  for (let end = 1; end < words.length; end++) {
    const region = knownRegion(words.slice(end).join(' '));
    if (!region) continue;
    const prefix = toPlaceWords(words.slice(0, end).join(' '));
    const [only] = prefix;
    if (
      prefix.length === 0 ||
      (prefix.length === 1 && only !== undefined && PLACE_PREFIXES.has(only))
    ) {
      return;
    }
    return { words: prefix, region };
  }
  return;
}

/** The most that a caller has reason to put behind a city: its state's code, its state, and its country. */
const MAX_REGIONS = 3;

/** One way to take a typed city apart. */
interface CityReading {
  readonly regions: readonly Region[];
  readonly words: readonly string[];
}

/** Matches any of the cities, by whole words. */
function cityMatcher(cities: readonly string[]): (spot: Spot) => boolean {
  const readings = cities.flatMap(toReadings);
  return (spot) =>
    readings.some(
      ({ regions, words }) =>
        words.every((word) => spot.words.includes(word)) &&
        regions.every(
          ({ country, state }) =>
            (state !== undefined && spot.state === state) ||
            (country !== undefined && spot.country === country),
        ),
    );
}

/**
 * Every way to read a city. Some names have commas of their own (`Pentagon, Arlington`), so each
 * of the last three commas is tried as the one before the state or country, and so is none.
 * Comma-less `<city> <state|territory|country|ISO>` forms are split as well.
 */
function toReadings(city: string): CityReading[] {
  const parts = city.split(',');
  const behind = parts.slice(1).slice(-MAX_REGIONS).map(toRegion);
  const readings: CityReading[] = [[], ...behind.map((_, first) => behind.slice(first))].map(
    (regions) => ({
      words: toPlaceWords(parts.slice(0, parts.length - regions.length).join(' ')),
      regions,
    }),
  );
  const split = splitTrailingRegion(city);
  if (split) readings.push({ words: split.words, regions: [split.region] });
  const [unsplit, ...withRegions] = readings;
  // When the region repeats words already in the city ("Kansas City, Kansas", "New York, New York",
  // "New York New York", "Virginia Beach Virginia"), the unsplit reading would match that city in
  // any state because word matching is set-based.
  if (
    unsplit !== undefined &&
    withRegions.some(
      ({ regions, words }) =>
        regions.length > 0 &&
        words.length > 0 &&
        regions.every(({ country, state }) => state !== undefined || country !== undefined) &&
        unsplit.words.every((word) => words.includes(word)),
    )
  ) {
    return withRegions;
  }
  return readings;
}

/** Whether the city comes with a country other than the US, as in `Tokyo, Japan` or `Tokyo Japan`. */
function namesPlaceAbroad(city: string): boolean {
  const region = city.includes(',')
    ? toRegion(city.slice(city.lastIndexOf(',') + 1))
    : splitTrailingRegion(city)?.region;
  return (
    region !== undefined &&
    region.state === undefined &&
    region.country !== undefined &&
    region.country !== US_KEY &&
    COUNTRY_KEYS.has(region.country)
  );
}

function toPlaceWords(name: string): string[] {
  const text = toWords(name)
    .map((word) => LONG_FORMS.get(word) ?? word)
    .join(' ')
    .replace('new york city', 'new york');
  return text === '' ? [] : text.split(' ');
}
