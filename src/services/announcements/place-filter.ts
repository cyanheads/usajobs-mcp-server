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
  /** A city as a caller types it, with or without its state or country: `San Diego, CA`. */
  readonly city?: string | undefined;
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

/** Names of countries by their two-letter ISO codes, `UK` included. An unknown code names itself. */
const REGION_NAMES = new Intl.DisplayNames('en', { type: 'region' });
const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];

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

/**
 * The test of one location, or `undefined` when no place filter is set. A US location without a
 * state, such as "Location Negotiable After Selection", might be the place asked for, so it is
 * unknown. Locations abroad never have a state, and simply fail one. A location without a country
 * is unknown for any `country`, unless its state says that it is in the US.
 *
 * With `remote`, a job that can be done from anywhere in the US is in every US state and city.
 */
export function buildPlaceTest({
  city,
  country,
  remote,
  states,
}: PlaceQuery): ((place: Place) => Outcome) | undefined {
  if (city === undefined && country === undefined && states === undefined && !remote) return;
  const wantedCountry = country === undefined ? undefined : countryKey(country);
  const isWantedCity = city === undefined ? () => true : cityMatcher(city);
  const isCityAbroad = city !== undefined && namesPlaceAbroad(city);

  const judge = (place: Place): Outcome => {
    const placeCountry =
      place.country === undefined ? place.state && US_KEY : countryKey(place.country);
    const isWantedCountry = wantedCountry === undefined || placeCountry === wantedCountry;
    if (remote) return passIf(isWantedCountry && isRemotePlace(place) && !isCityAbroad);
    if (!isWantedCountry) return placeCountry === undefined ? 'unknown' : 'fail';

    const isWantedState =
      states === undefined || (place.state !== undefined && states.includes(place.state));
    if (isWantedState && isWantedCity(place, placeCountry)) return 'pass';
    const isSomewhereInUs = place.state === undefined && (placeCountry ?? US_KEY) === US_KEY;
    return isSomewhereInUs && !isCityAbroad ? 'unknown' : 'fail';
  };

  // The open announcements list 37,000 locations, but only 3,000 different ones.
  const judged = new Map<string, Outcome>();
  return (place) => {
    const key = [place.city, place.state, place.country].join('|');
    const outcome = judged.get(key) ?? judge(place);
    judged.set(key, outcome);
    return outcome;
  };
}

/** What stands behind a city: a state, a country, or either (`Georgia`, `CA`). */
interface Region {
  readonly country: string;
  readonly state: string | undefined;
}

function toRegion(name: string): Region {
  return { state: stateNamed(name)?.label, country: countryKey(name) };
}

/** The most that a caller has reason to put behind a city: its state's code, its state, and its country. */
const MAX_REGIONS = 3;

/**
 * Matches a city by whole words. Some names have commas of their own (`Pentagon, Arlington`), so
 * each of the last three commas is tried as the one before the state or country, and so is none.
 */
function cityMatcher(city: string) {
  const parts = city.split(',');
  const behind = parts.slice(1).slice(-MAX_REGIONS).map(toRegion);
  const readings = [[], ...behind.map((_, first) => behind.slice(first))].map((regions) => ({
    words: toPlaceWords(parts.slice(0, parts.length - regions.length).join(' ')),
    regions,
  }));
  const words = toWords(city);
  const code = words.at(-1);
  if (parts.length === 1 && words.length > 1 && code?.length === 2) {
    // "Washington DC", without its comma.
    const { state } = toRegion(code);
    const name = words.slice(0, -1).join(' ');
    if (state) readings.push({ words: toPlaceWords(name), regions: [{ state, country: '' }] });
  }
  return (place: Place, placeCountry: string | undefined): boolean => {
    const placeWords = toPlaceWords(place.city ?? '');
    return readings.some(
      ({ regions, words }) =>
        words.every((word) => placeWords.includes(word)) &&
        regions.every(
          ({ country, state }) =>
            (state !== undefined && place.state === state) || placeCountry === country,
        ),
    );
  };
}

/** Whether the city comes with a country other than the US, as in `Tokyo, Japan`. */
function namesPlaceAbroad(city: string): boolean {
  if (!city.includes(',')) return false;
  const { country, state } = toRegion(city.slice(city.lastIndexOf(',') + 1));
  return state === undefined && country !== US_KEY && isCountry(country);
}

function isCountry(key: string): boolean {
  return LETTERS.some((first) => LETTERS.some((second) => countryKey(first + second) === key));
}

function toPlaceWords(name: string): string[] {
  const text = toWords(name)
    .map((word) => LONG_FORMS.get(word) ?? word)
    .join(' ')
    .replace('new york city', 'new york');
  return text === '' ? [] : text.split(' ');
}
