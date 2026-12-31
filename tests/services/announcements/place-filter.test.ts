/**
 * @fileoverview Tests for the test of one location: cities as people type them, countries by
 * their other names, places that could be anywhere in the US, and remote jobs.
 * @module tests/services/announcements/place-filter.test
 */

import { describe, expect, it, vi } from 'vitest';
import type { Place } from '@/services/announcements/announcement.js';
import {
  bareRegion,
  buildPlaceTest,
  cityFinder,
  countryKey,
  isRegion,
  type NamedPlace,
  type PlaceQuery,
  placeNamer,
} from '@/services/announcements/place-filter.js';

const US = 'United States';
const REMOTE: Place = { city: 'Anywhere in the U.S. (remote job)', country: US };
const NEGOTIABLE: Place = { city: 'Location Negotiable After Selection', country: US };

const inUs = (city: string, state: string): Place => ({ city, state, country: US });
const abroad = (city: string, country: string): Place => ({ city, country });
const judge = (query: PlaceQuery, place: Place) => buildPlaceTest(query)?.(place);

it('makes no test of a query without a place', () => {
  expect(buildPlaceTest({})).toBeUndefined();
  expect(buildPlaceTest({ remote: false })).toBeUndefined();
});

describe('states', () => {
  it.each([
    ['the state', inUs('Astoria', 'Oregon'), 'pass'],
    ['another of those asked for', inUs('Fairbanks', 'Alaska'), 'pass'],
    ['another state', inUs('Savannah', 'Georgia'), 'fail'],
    ['a US place without a state', NEGOTIABLE, 'unknown'],
    ['a remote job', REMOTE, 'unknown'],
    ['a place abroad', abroad('Reykjavik', 'Iceland'), 'fail'],
    ['a place with nothing but a city', { city: 'Somewhere' }, 'unknown'],
  ])('%s', (_, place, outcome) => {
    expect(judge({ states: ['Oregon', 'Alaska'] }, place)).toBe(outcome);
  });
});

describe('Georgia', () => {
  const atlanta = inUs('Atlanta', 'Georgia');
  const tbilisi = abroad('Tbilisi', 'Georgia');

  it.each([
    ['states', { states: ['Georgia'] }, 'pass', 'fail'],
    ['country', { country: 'Georgia' }, 'fail', 'pass'],
    ['its two-letter code as a country', { country: 'GE' }, 'fail', 'pass'],
    ['the end of Atlanta', { city: 'Atlanta, Georgia' }, 'pass', 'fail'],
    ['the end of Tbilisi', { city: 'Tbilisi, Georgia' }, 'fail', 'pass'],
    ['the postal code behind Atlanta', { city: 'Atlanta, GA' }, 'pass', 'fail'],
    ['both a state and a country', { states: ['Georgia'], country: 'Georgia' }, 'fail', 'fail'],
  ])('as %s', (_, query, inAtlanta, inTbilisi) => {
    expect(judge(query, atlanta)).toBe(inAtlanta);
    expect(judge(query, tbilisi)).toBe(inTbilisi);
  });
});

describe('city', () => {
  it.each<[typed: string, place: Place]>([
    ['San Diego', inUs('San Diego', 'California')],
    ['san diego, ca', inUs('San Diego', 'California')],
    ['San Diego CA', inUs('San Diego', 'California')],
    ['San Diego, California', inUs('San Diego', 'California')],
    ['San Diego, CA, USA', inUs('San Diego', 'California')],
    ['San Diego,', inUs('San Diego', 'California')],
    ['Diego', inUs('San Diego', 'California')],
    ['Washington DC', inUs('Washington', 'District of Columbia')],
    ['Washington, D.C.', inUs('Washington', 'District of Columbia')],
    ['Washington, District of Columbia', inUs('Washington', 'District of Columbia')],
    ['St. Louis', inUs('Saint Louis', 'Missouri')],
    ['Saint Louis MO', inUs('St. Louis', 'Missouri')],
    ['Ft Worth, TX', inUs('Fort Worth', 'Texas')],
    ['Mt. Vernon', inUs('Mount Vernon', 'Washington')],
    ['Sault Ste. Marie', inUs('Sault Sainte Marie', 'Michigan')],
    ['Eglin Air Force Base', inUs('Eglin AFB', 'Florida')],
    ['Eglin AFB, FL', inUs('Eglin AFB', 'Florida')],
    ['New York City', inUs('New York', 'New York')],
    ['NYC', inUs('New York', 'New York')],
    ['New York City, NY', inUs('New York', 'New York')],
    ['Winston Salem', inUs('Winston-Salem', 'North Carolina')],
    ['Pentagon, Arlington', inUs('Pentagon, Arlington', 'Virginia')],
    ['Pentagon, Arlington, Virginia', inUs('Pentagon, Arlington', 'Virginia')],
    ['Arlington, VA', inUs('Pentagon, Arlington', 'Virginia')],
    ['Zama, Camp Zama, Japan', abroad('Zama, Camp Zama', 'Japan')],
    ['Sasebo, Japan', abroad('Sasebo', 'Japan')],
    ['Sasebo, JP', abroad('Sasebo', 'Japan')],
    ['London, England', abroad('London', 'United Kingdom')],
    ['San José, Costa Rica', abroad('San Jose', 'Costa Rica')],
    ['Vancouver, CA', abroad('Vancouver', 'Canada')],
    ['Hagatna, Guam', inUs('Hagatna', 'Guam')],
  ])('"%s" is %o', (city, place) => {
    expect(judge({ city }, place)).toBe('pass');
  });

  it.each<[typed: string, place: Place]>([
    ['San Diego', inUs('San Antonio', 'Texas')],
    ['San Diego, CA', inUs('San Diego', 'Texas')],
    ['San Diego TX', inUs('San Diego', 'California')],
    ['Portland, OR', inUs('Portland', 'Maine')],
    ['Port', inUs('Portland', 'Maine')],
    ['Pentagon, Arlington', inUs('Arlington', 'Virginia')],
    ['Pentagon, Arlington, Texas', inUs('Pentagon, Arlington', 'Virginia')],
    ['Naples, Italy', inUs('Naples', 'Florida')],
    ['Naples, FL', abroad('Naples', 'Italy')],
    ['San Diego, CA, Japan', inUs('San Diego', 'California')],
    ['Astoria, OR', { state: 'Oregon', country: US }],
  ])('"%s" is not %o', (city, place) => {
    expect(judge({ city }, place)).toBe('fail');
  });

  it.each([
    ['San Diego', 'unknown'],
    ['San Diego, CA', 'unknown'],
    ['San Diego, USA', 'unknown'],
    ['Tbilisi, Georgia', 'unknown'],
    ['Pentagon, Arlington', 'unknown'],
    ['Tokyo, Japan', 'fail'],
    ['Tokyo, JP', 'fail'],
    ['London, UK', 'fail'],
    ['Seoul, Korea', 'fail'],
  ])('a US place without a state might be "%s": %s', (city, outcome) => {
    expect(judge({ city }, NEGOTIABLE)).toBe(outcome);
  });

  it('is found by its words even in a place without a state', () => {
    expect(judge({ city: 'Negotiable' }, NEGOTIABLE)).toBe('pass');
  });

  it.each<[typed: string, place: Place]>([
    ['A, B, C, D, E', inUs('A, B, C, D, E', 'Virginia')],
    ['A, B, C, D, E, Virginia', inUs('A, B, C, D, E', 'Virginia')],
    ['A, B, C, D, E, VA, USA', inUs('A, B, C, D, E', 'Virginia')],
    ['A, B, C, D, E, VA, Virginia, USA', inUs('A, B, C, D, E', 'Virginia')],
    ['A, B, C, D, E, Japan', abroad('A, B, C, D, E', 'Japan')],
  ])('with any number of commas in its name is found with what is behind it: %s', (city, place) => {
    expect(judge({ city }, place)).toBe('pass');
    expect(judge({ city: `${city}, Ohio` }, place)).toBe('fail');
  });

  it('has no more than what is behind its last three commas read as a state or country', () => {
    const names = vi.spyOn(Intl.DisplayNames.prototype, 'of');
    const countRead = (commas: number) => {
      names.mockClear();
      buildPlaceTest({ city: `Dayton${', OH'.repeat(commas)}` });
      return names.mock.calls.length;
    };
    const three = countRead(3);
    expect(three).toBeGreaterThan(0);
    expect(countRead(4)).toBe(three);
    expect(countRead(60)).toBe(three);
    names.mockRestore();
  });

  it('has to be in the state and the country asked for beside it', () => {
    const portland = inUs('Portland', 'Oregon');
    expect(judge({ city: 'Portland', states: ['Oregon'] }, portland)).toBe('pass');
    expect(judge({ city: 'Portland', states: ['Maine'] }, portland)).toBe('fail');
    expect(judge({ city: 'Portland, ME', states: ['Oregon'] }, portland)).toBe('fail');
    expect(judge({ city: 'Portland', country: 'US' }, portland)).toBe('pass');
    expect(judge({ city: 'Portland', country: 'Canada' }, portland)).toBe('fail');
  });
});

describe('several cities', () => {
  const PENTAGON = inUs('Pentagon, Arlington', 'Virginia');

  it.each<[cities: string[], place: Place, outcome: string]>([
    [['Seattle', 'Tacoma'], inUs('Tacoma', 'Washington'), 'pass'],
    [['Seattle', 'Tacoma'], inUs('Olympia', 'Washington'), 'fail'],
    // Each has a region of its own.
    [['Portland, OR', 'Astoria, NY'], inUs('Portland', 'Oregon'), 'pass'],
    [['Portland, OR', 'Astoria, NY'], inUs('Astoria', 'Oregon'), 'fail'],
    [['Portland, OR', 'Astoria, NY'], inUs('Portland', 'New York'), 'fail'],
    // A name with a comma of its own, beside one without.
    [['Pentagon, Arlington', 'Seattle'], PENTAGON, 'pass'],
    [['Seattle', 'Pentagon, Arlington'], PENTAGON, 'pass'],
    [['Pentagon, Arlington', 'Seattle'], inUs('Arlington', 'Virginia'), 'fail'],
    [['Seattle', 'Location Negotiable'], NEGOTIABLE, 'pass'],
    [['Tokyo, Japan', 'Seattle'], abroad('Tokyo', 'Japan'), 'pass'],
    [['Tokyo, Japan', 'Seattle'], abroad('Osaka', 'Japan'), 'fail'],
  ])('%j, against %o: %s', (city, place, outcome) => {
    expect(judge({ city }, place)).toBe(outcome);
  });

  it.each<[cities: string[], outcome: string]>([
    [['Seattle', 'Tacoma'], 'unknown'],
    // Every order, since one in the US is enough.
    [['Seattle', 'Tokyo, Japan'], 'unknown'],
    [['Tokyo, Japan', 'Seattle'], 'unknown'],
    [['Tokyo, Japan', 'London, UK'], 'fail'],
  ])('might be a US place without a state, unless all of %j are abroad: %s', (city, outcome) => {
    expect(judge({ city }, NEGOTIABLE)).toBe(outcome);
    expect(judge({ city }, REMOTE)).toBe(outcome);
    // A remote job is in any of them that is in the US.
    const remote = outcome === 'unknown' ? 'pass' : 'fail';
    expect(judge({ city, remote: true }, REMOTE)).toBe(remote);
    expect(judge({ city, remote: true }, NEGOTIABLE)).toBe('fail');
  });

  it('have to be in the state and the country asked for beside them', () => {
    const query = { city: ['Arlington', 'Alexandria'], states: ['Virginia'] };
    expect(judge(query, inUs('Arlington', 'Virginia'))).toBe('pass');
    expect(judge(query, inUs('Alexandria', 'Virginia'))).toBe('pass');
    expect(judge(query, inUs('Arlington', 'Texas'))).toBe('fail');
    expect(judge(query, inUs('Fairfax', 'Virginia'))).toBe('fail');
    const abroadToo = { city: ['Tokyo, Japan', 'Seattle'], country: 'Japan' };
    expect(judge(abroadToo, abroad('Tokyo', 'Japan'))).toBe('pass');
    expect(judge(abroadToo, inUs('Seattle', 'Washington'))).toBe('fail');
    expect(judge(abroadToo, NEGOTIABLE)).toBe('fail');
  });

  it('are what one city by itself is when there is one', () => {
    const places = [inUs('Seattle', 'Washington'), inUs('Tacoma', 'Washington'), NEGOTIABLE];
    for (const place of places) {
      expect(judge({ city: ['Seattle'] }, place)).toBe(judge({ city: 'Seattle' }, place));
    }
  });
});

describe('cityFinder', () => {
  const isListed = cityFinder([
    inUs('Seattle', 'Washington'),
    inUs('Portland', 'Maine'),
    inUs('Portland', 'Maine'),
    inUs('Pentagon, Arlington', 'Virginia'),
    abroad('Tokyo', 'Japan'),
    { state: 'Oregon', country: US },
    NEGOTIABLE,
  ]);

  it.each([
    ['seattle', true],
    ['Seattle WA', true],
    ['Portland, ME', true],
    ['Portland, OR', false],
    ['Pentagon, Arlington', true],
    ['Arlington, VA', true],
    ['Tokyo, JP', true],
    ['Tokyo, Korea', false],
    ['Location Negotiable', true],
    ['Tacoma', false],
    ['Oregon', false],
  ])('%s: %s', (city, answer) => {
    expect(isListed(city)).toBe(answer);
  });

  it('finds nothing among no places', () => {
    expect(cityFinder([])('Seattle')).toBe(false);
  });
});

describe('text that names a place in full', () => {
  const places = [
    inUs('Seattle', 'Washington'),
    inUs('San Diego', 'California'),
    inUs('Saint Louis', 'Missouri'),
    inUs('Fort Belvoir', 'Virginia'),
    inUs('Eglin AFB', 'Florida'),
    inUs('New York', 'New York'),
    inUs('Kansas City', 'Missouri'),
    inUs('Washington', 'District of Columbia'),
    abroad('Landstuhl', 'Germany'),
    abroad('Tokyo', 'Japan'),
    NEGOTIABLE,
  ];
  const nameOf = placeNamer(places);

  it.each<[string, NamedPlace | undefined]>([
    ['seattle', { city: 'seattle' }],
    ['oregon', { states: 'oregon' }],
    ['or', { states: 'or' }],
    ['north carolina', { states: 'north carolina' }],
    ['puerto rico', { states: 'puerto rico' }],
    // A state and a city.
    ['new york', { states: 'new york', city: 'new york' }],
    ['washington', { states: 'washington', city: 'washington' }],
    ['kansas city', { city: 'kansas city' }],
    // As people write what USAJOBS spells out, and the other way round.
    ['st louis', { city: 'st louis' }],
    ['ft belvoir', { city: 'ft belvoir' }],
    ['eglin air force base', { city: 'eglin air force base' }],
    ['new york city', { city: 'new york city' }],
    ['nyc', { city: 'nyc' }],
    // With what stands behind it. The comma is what `city` needs.
    ['san diego california', { city: 'san diego, california' }],
    ['san diego ca', { city: 'san diego, ca' }],
    ['new york ny', { city: 'new york, ny' }],
    ['new york new york', { city: 'new york, new york' }],
    ['washington dc', { states: 'washington dc' }],
    ['washington district of columbia', { city: 'washington, district of columbia' }],
    ['landstuhl germany', { city: 'landstuhl, germany' }],
    ['tokyo jp', { city: 'tokyo, jp' }],
    ['seattle usa', { city: 'seattle, usa' }],
    ['seattle wa usa', { city: 'seattle wa usa' }],
    ['kansas city kansas usa', undefined],
    ['seattle wa japan', undefined],
    // No city of that name is there.
    ['seattle va', undefined],
    ['seattle oregon', undefined],
    ['tokyo korea', undefined],
    ['tacoma', undefined],
    // A part of a name, which `city` would find.
    ['belvoir', undefined],
    ['san', undefined],
    ['louis', undefined],
    // More than a name.
    ['nurse seattle', undefined],
    ['germany', undefined],
  ])('%s: %o', (text, place) => {
    expect(nameOf(text.split(' '))).toEqual(place);
  });

  it('gives a city in a form that finds it', () => {
    for (const { city, state, country } of places) {
      const typed = `${city} ${state ?? country}`.toLowerCase().split(' ');
      const { city: asked } = nameOf(typed) ?? {};
      if (asked === undefined) continue;
      expect(judge({ city: asked }, { city, state, country }), asked).toBe('pass');
    }
  });
});

describe('country', () => {
  it.each([
    ['Japan', 'Japan'],
    ['jp', 'Japan'],
    ['US', US],
    ['U.S.', US],
    ['USA', US],
    ['U.S.A.', US],
    ['the United States', US],
    ['United States of America', US],
    ['UK', 'United Kingdom'],
    ['GB', 'United Kingdom'],
    ['Great Britain', 'United Kingdom'],
    ['England', 'United Kingdom'],
    ['The United Kingdom', 'United Kingdom'],
    ['KR', 'South Korea'],
    ['Korea', 'South Korea'],
    ['Republic of Korea', 'South Korea'],
    ['TR', 'Turkey'],
    ['Türkiye', 'Turkey'],
    ['UAE', 'United Arab Emirates'],
    ['AE', 'United Arab Emirates'],
    ['CA', 'Canada'],
    ['bahamas', 'The Bahamas'],
  ])('%s is %s', (country, published) => {
    expect(judge({ country }, abroad('Anytown', published))).toBe('pass');
  });

  it.each([
    ['Japan', 'South Korea'],
    ['Korea', 'North Korea'],
    ['ZQ', 'Japan'],
    ['Guinea', 'Papua New Guinea'],
  ])('%s is not %s', (country, published) => {
    expect(judge({ country }, abroad('Anytown', published))).toBe('fail');
  });

  it('is unknown only where none is given', () => {
    expect(judge({ country: 'US' }, NEGOTIABLE)).toBe('pass');
    expect(judge({ country: 'Japan' }, NEGOTIABLE)).toBe('fail');
    for (const nowhere of [{}, { city: 'Somewhere' }]) {
      expect(judge({ country: 'US' }, nowhere)).toBe('unknown');
      expect(judge({ country: 'Japan' }, nowhere)).toBe('unknown');
      expect(judge({ country: 'US', states: ['Ohio'] }, nowhere)).toBe('unknown');
      expect(judge({ country: 'US', city: 'Dayton' }, nowhere)).toBe('unknown');
      expect(judge({ country: 'US', remote: true }, nowhere)).toBe('fail');
    }
    const dayton = { city: 'Dayton', state: 'Ohio' };
    expect(judge({ country: 'US' }, dayton)).toBe('pass');
    expect(judge({ country: 'Japan' }, dayton)).toBe('fail');
  });

  it('decides whether a place without a state might be in the state or city asked for', () => {
    expect(judge({ country: 'US', states: ['Ohio'] }, NEGOTIABLE)).toBe('unknown');
    expect(judge({ country: 'US', city: 'Dayton' }, NEGOTIABLE)).toBe('unknown');
    expect(judge({ country: 'Japan', states: ['Ohio'] }, NEGOTIABLE)).toBe('fail');
    expect(judge({ country: 'Japan', city: 'Dayton' }, NEGOTIABLE)).toBe('fail');
  });

  it('gives an unknown code back as it is', () => {
    expect(countryKey('ZQ')).toBe('zq');
  });

  it.each([
    ['FE', false],
    ['ZQ', false],
    ['ZZ', false],
    ['XA', false],
    ['XB', false],
    ['EU', false],
    ['EZ', false],
    ['UN', false],
    ['QO', false],
    ['DC', true],
    ['PR', true],
    ['Puerto Rico', true],
    ['GU', true],
    ['VI', true],
    ['AS', true],
    ['MP', true],
    ['JP', true],
    ['Germany', true],
    ['USA', true],
  ])('isRegion(%j) is %s', (name, expected) => {
    expect(isRegion(name)).toBe(expected);
  });

  it.each<[string, { state: string | undefined; country: string | undefined } | undefined]>([
    ['DC', { state: 'District of Columbia', country: undefined }],
    ['D.C.', { state: 'District of Columbia', country: undefined }],
    ['District of Columbia', { state: 'District of Columbia', country: undefined }],
    ['PR', { state: 'Puerto Rico', country: undefined }],
    ['Puerto Rico', { state: 'Puerto Rico', country: undefined }],
    ['GU', { state: 'Guam', country: undefined }],
    ['Guam', { state: 'Guam', country: undefined }],
    ['VI', { state: 'Virgin Islands', country: undefined }],
    ['US Virgin Islands', { state: 'Virgin Islands', country: undefined }],
    ['U.S. Virgin Islands', { state: 'Virgin Islands', country: undefined }],
    ['AS', { state: 'American Samoa', country: undefined }],
    ['MP', { state: 'Northern Mariana Islands', country: undefined }],
    ['DE', { state: 'Delaware', country: 'germany' }],
    ['CA', { state: 'California', country: 'canada' }],
    ['Georgia', { state: 'Georgia', country: 'georgia' }],
    ['Germany', { state: undefined, country: 'germany' }],
    ['US', { state: undefined, country: 'united states' }],
    ['USA', { state: undefined, country: 'united states' }],
    ['United States', { state: undefined, country: 'united states' }],
    ['West Virginia', { state: 'West Virginia', country: undefined }],
    ['New Mexico', { state: 'New Mexico', country: undefined }],
    ['South Korea', { state: undefined, country: 'south korea' }],
    // Exclusions: city+code, comma forms, city+region, non-regions.
    ['Washington DC', undefined],
    ['Washington D.C.', undefined],
    ['Washington, DC', undefined],
    ['New York, NY', undefined],
    ['Portland Oregon', undefined],
    ['Kansas City', undefined],
    ['Santa Fe', undefined],
    ['ZQ', undefined],
    ['ZZ', undefined],
    ['EU', undefined],
  ])('bareRegion(%j) is %o', (city, expected) => {
    expect(bareRegion(city)).toEqual(expected);
  });
});

describe('comma-less city with state, territory, or country', () => {
  it.each<[typed: string, place: Place]>([
    ['Portland Oregon', inUs('Portland', 'Oregon')],
    ['Kansas City Missouri', inUs('Kansas City', 'Missouri')],
    ['San Antonio Texas', inUs('San Antonio', 'Texas')],
    ['San Juan Puerto Rico', inUs('San Juan', 'Puerto Rico')],
    ['San Juan PR', inUs('San Juan', 'Puerto Rico')],
    ['Hagatna Guam', inUs('Hagatna', 'Guam')],
    ['Hagatna GU', inUs('Hagatna', 'Guam')],
    ['Saint Thomas US Virgin Islands', inUs('Saint Thomas', 'Virgin Islands')],
    ['Saint Thomas VI', inUs('Saint Thomas', 'Virgin Islands')],
    ['Pago Pago American Samoa', inUs('Pago Pago', 'American Samoa')],
    ['Saipan Northern Mariana Islands', inUs('Saipan, Mariana Island', 'Northern Mariana Islands')],
    ['Washington District of Columbia', inUs('Washington', 'District of Columbia')],
    ['Washington District of Columbia', inUs('Washington Navy Yard', 'District of Columbia')],
    ['Charleston South Carolina', inUs('Charleston', 'South Carolina')],
    ['Albuquerque New Mexico', inUs('Albuquerque', 'New Mexico')],
    ['Atlanta Georgia', inUs('Atlanta', 'Georgia')],
    ['Tbilisi Georgia', abroad('Tbilisi', 'Georgia')],
    ['Seattle USA', inUs('Seattle', 'Washington')],
    ['Seattle US', inUs('Seattle', 'Washington')],
    ['Seattle United States', inUs('Seattle', 'Washington')],
    ['Seattle the United States', inUs('Seattle', 'Washington')],
    ['Vicenza Italy', abroad('Vicenza', 'Italy')],
    ['Vicenza IT', abroad('Vicenza', 'Italy')],
    ['Ramstein Germany', abroad('Ramstein', 'Germany')],
    ['Ramstein DE', abroad('Ramstein', 'Germany')],
    ['Yokosuka Japan', abroad('Yokosuka', 'Japan')],
    ['Yokosuka JP', abroad('Yokosuka Naval Base', 'Japan')],
    ['Kadena Japan', abroad('Kadena Air Base Okinawa', 'Japan')],
    ['Misawa Japan', abroad('Misawa AFB', 'Japan')],
    ['Sigonella Italy', abroad('Sigonella Sicily', 'Italy')],
    ['Camp Humphreys South Korea', abroad('Camp Humphreys', 'South Korea')],
    ['Lakenheath UK', abroad('Lakenheath', 'United Kingdom')],
    ['St. Louis Missouri', inUs('Saint Louis', 'Missouri')],
    ['Fort Worth Texas', inUs('Fort Worth', 'Texas')],
    ['Mount Vernon Washington', inUs('Mount Vernon', 'Washington')],
    ['Port Angeles Washington', inUs('Port Angeles', 'Washington')],
    ['West Palm Beach Florida', inUs('West Palm Beach', 'Florida')],
    ['New York New York', inUs('New York', 'New York')],
    ['Virginia Beach Virginia', inUs('Virginia Beach', 'Virginia')],
    ['California, MD', inUs('California', 'Maryland')],
    ['Indiana, PA', inUs('Indiana', 'Pennsylvania')],
    ['California MD', inUs('California', 'Maryland')],
    ['Indiana PA', inUs('Indiana', 'Pennsylvania')],
  ])('"%s" matches %o', (city, place) => {
    expect(judge({ city }, place)).toBe('pass');
  });

  it.each<[typed: string, place: Place]>([
    ['Portland Oregon', inUs('Portland', 'Maine')],
    ['Vicenza Italy', inUs('Vicenza', 'Texas')],
    ['New York New York', inUs('New York', 'California')],
    ['Virginia Beach Virginia', inUs('Virginia Beach', 'Texas')],
    // Single generic modifier prefixes never split.
    ['Port Washington', inUs('Port Angeles', 'Washington')],
    ['Mount Washington', inUs('Mount Vernon', 'Washington')],
    ['Mt. Washington', inUs('Mount Vernon', 'Washington')],
    ['Fort Washington', inUs('Fort Lewis', 'Washington')],
    ['Ft. Washington', inUs('Fort Lewis', 'Washington')],
    ['Lake Washington', inUs('Lake Stevens', 'Washington')],
    ['North Washington', inUs('North Bonneville', 'Washington')],
    ['East Washington', inUs('East Wenatchee', 'Washington')],
    ['Camp Washington', inUs('Camp Murray', 'Washington')],
    ['West Florida', inUs('West Palm Beach', 'Florida')],
    ['South Florida', inUs('South Miami', 'Florida')],
    ['West Jordan', abroad('West Amman', 'Jordan')],
    ['South Jordan', abroad('South Amman', 'Jordan')],
    ['Mount Lebanon', abroad('Mount Beirut', 'Lebanon')],
    ['Santa Fe', inUs('Santa Ana', 'California')],
    // Bare multi-word regions never split.
    ['West Virginia', inUs('West Point', 'Virginia')],
    ['New Mexico', abroad('New Town', 'Mexico')],
    ['New Jersey', inUs('New Brunswick', 'New Jersey')],
    ['South Korea', abroad('South Seoul', 'South Korea')],
  ])('"%s" does not falsely match %o', (city, place) => {
    expect(judge({ city }, place)).toBe('fail');
  });

  it.each<[typed: string, negotiableOutcome: 'fail' | 'unknown']>([
    ['Tokyo Japan', 'fail'],
    ['Tokyo JP', 'fail'],
    ['Vicenza Italy', 'fail'],
    ['Vicenza IT', 'fail'],
    ['Ramstein Germany', 'fail'],
    ['Yokosuka Japan', 'fail'],
    ['Yokosuka JP', 'fail'],
    ['Lakenheath UK', 'fail'],
    ['Camp Humphreys South Korea', 'fail'],
    // Domestic states, territories, US country, and unsplit modifier cities stay domestic.
    ['Portland Oregon', 'unknown'],
    ['Seattle USA', 'unknown'],
    ['Seattle US', 'unknown'],
    ['Portland, Oregon USA', 'unknown'],
    ['Portland, Oregon Japan', 'fail'],
    ['San Juan Puerto Rico', 'unknown'],
    ['San Juan PR', 'unknown'],
    ['Hagatna Guam', 'unknown'],
    ['Hagatna GU', 'unknown'],
    ['Saint Thomas US Virgin Islands', 'unknown'],
    ['West Jordan', 'unknown'],
    ['South Jordan', 'unknown'],
    ['Mount Lebanon', 'unknown'],
    ['Tbilisi Georgia', 'unknown'],
    ['Ramstein DE', 'unknown'],
    ['Washington DC', 'unknown'],
    ['Washington District of Columbia', 'unknown'],
    ['West Virginia', 'unknown'],
    ['New Mexico', 'unknown'],
    ['New Jersey', 'unknown'],
  ])('"%s" treats a US negotiable place as %s (and remote accordingly)', (city, outcome) => {
    expect(judge({ city }, NEGOTIABLE)).toBe(outcome);
    expect(judge({ city, remote: true }, REMOTE)).toBe(outcome === 'fail' ? 'fail' : 'pass');
  });
});

describe('remote', () => {
  it.each<[query: PlaceQuery, outcome: string]>([
    [{ remote: true }, 'pass'],
    [{ remote: true, states: ['Ohio'] }, 'pass'],
    [{ remote: true, city: 'Dayton' }, 'pass'],
    [{ remote: true, city: 'Dayton, OH' }, 'pass'],
    [{ remote: true, country: 'USA' }, 'pass'],
    [{ remote: true, country: 'Japan' }, 'fail'],
    [{ remote: true, city: 'Tokyo, Japan' }, 'fail'],
  ])('a job from anywhere in the US, against %o: %s', (query, outcome) => {
    expect(judge(query, REMOTE)).toBe(outcome);
  });

  it('leaves out every other place, even one that might be anywhere', () => {
    expect(judge({ remote: true }, inUs('Dayton', 'Ohio'))).toBe('fail');
    expect(judge({ remote: true, states: ['Ohio'] }, inUs('Dayton', 'Ohio'))).toBe('fail');
    expect(judge({ remote: true, states: ['Ohio'] }, NEGOTIABLE)).toBe('fail');
  });
});

it('keeps places apart that share all but one part', () => {
  const test = buildPlaceTest({ city: 'Naples', states: ['Florida'] });
  const places = [
    inUs('Naples', 'Florida'),
    inUs('Naples', 'Maine'),
    abroad('Naples', 'Italy'),
    abroad('Naples', US),
    inUs('Naples', 'Florida'),
  ];
  expect(places.map((place) => test?.(place))).toEqual(['pass', 'fail', 'fail', 'unknown', 'pass']);
});

it('matches repeated-word city and state identically with or without a comma', () => {
  for (const city of ['Kansas City, Kansas', 'Kansas City Kansas']) {
    expect(judge({ city }, inUs('Kansas City', 'Kansas'))).toBe('pass');
    expect(judge({ city }, inUs('Kansas City', 'Missouri'))).toBe('fail');
  }
  for (const city of ['New York, New York', 'New York New York']) {
    expect(judge({ city }, inUs('New York', 'New York'))).toBe('pass');
    expect(judge({ city }, inUs('New York', 'California'))).toBe('fail');
  }
  expect(judge({ city: 'Pentagon, Arlington' }, inUs('Pentagon, Arlington', 'Virginia'))).toBe(
    'pass',
  );
});
