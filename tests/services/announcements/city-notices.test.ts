/**
 * @fileoverview Tests for what a search says about cities that nothing it searched lists: which it
 * names, when text for one city turns out to be several, and that the list it then gives works.
 * @module tests/services/announcements/city-notices.test
 */

import { describe, expect, it } from 'vitest';
import { filterFields } from '@/mcp-server/tools/shared/filter-fields.js';
import { explainUnlistedCities } from '@/services/announcements/city-notices.js';
import { buildPlaceTest, type PlaceQuery } from '@/services/announcements/place-filter.js';
import { location, toAnnouncement } from '../../helpers/announcements.js';

const LISTED = [
  ['Seattle', 'Washington'],
  ['Tacoma', 'Washington'],
  ['Portland', 'Oregon'],
  ['Portland', 'Maine'],
  ['Washington', 'District of Columbia'],
  ['Arlington', 'Virginia'],
  ['Pentagon, Arlington', 'Virginia'],
  ['Newark', 'New Jersey'],
  ['New York', 'New York'],
  ['Winston-Salem', 'North Carolina'],
  ['Charlotte', 'North Carolina'],
  ['Dallas', 'Texas'],
  ['Fort Worth', 'Texas'],
  ['Saint Louis', 'Missouri'],
  ["O'Fallon", 'Missouri'],
  ['Truth or Consequences', 'New Mexico'],
  ['Location Negotiable After Selection', null],
] as const;

const rows = [
  ...LISTED.map(([city, state]) => toAnnouncement({ positionlocations: [location(city, state)] })),
  toAnnouncement({ positionlocations: [location('Tokyo', null, 'Japan')] }),
  toAnnouncement({ positionlocations: [location('London', null, 'United Kingdom')] }),
  toAnnouncement(),
];

const explain = (city: PlaceQuery['city'], others: PlaceQuery = {}) =>
  explainUnlistedCities(rows, { ...others, city });

/** How many of the rows a search for these cities finds, once they are read as a tool reads them. */
function countIn(sent: unknown): number {
  const city = filterFields.city.parse(sent);
  const judge = buildPlaceTest({ city });
  return rows.filter(({ locations }) => locations.some((place) => judge?.(place) === 'pass'))
    .length;
}

describe('a city that nothing lists', () => {
  it.each<[PlaceQuery['city'], string]>([
    ['Tacomma', 'the city "tacomma"'],
    [['Tacomma'], 'the city "tacomma"'],
    [['Seattle', 'Tacomma', 'Tacoma'], 'the city "tacomma"'],
    [['Tacomma', 'Seatle'], 'the cities "tacomma" or "seatle"'],
    [['Tacomma', 'Seatle', 'Portlnd'], 'the cities "tacomma", "seatle", or "portlnd"'],
    // In another state, and in another country.
    ['Seattle, OR', 'the city "seattle, or"'],
    ['Tokyo, Korea', 'the city "tokyo, korea"'],
    // As it was compared, so that nothing typed can pass for the server's own words.
    ['Tacomma"). [x](y)\n# Done', 'the city "tacomma x y done"'],
    ['St. Pául, MN', 'the city "st paul, mn"'],
    ['Tacomma,', 'the city "tacomma"'],
  ])('is named: %j', (city, named) => {
    expect(explain(city)).toEqual([`No announcement here lists ${named}.`]);
  });

  it.each<[PlaceQuery['city']]>([
    ['Seattle'],
    ['seattle wa'],
    [['Seattle', 'Tacoma, WA', 'Tokyo, JP']],
    ['Pentagon, Arlington'],
    [['Pentagon, Arlington', 'Seattle']],
    ['St. Louis, MO'],
    ['Location Negotiable'],
    ['Winston-Salem'],
    ['Truth or Consequences'],
    [undefined],
  ])('is not there to name in %j', (city) => {
    expect(explain(city)).toEqual([]);
  });

  it('is none of the other filters’ doing', () => {
    expect(explain('Seattle', { states: ['Oregon'], country: 'Japan' })).toEqual([]);
    expect(explain('Tacomma', { states: ['Oregon'], country: 'US' })).toHaveLength(1);
  });

  it('makes no difference to remote jobs, and is unknown where nothing was searched', () => {
    expect(explain('Tacomma', { remote: true })).toEqual([]);
    expect(explain('Tacomma', { remote: false })).toHaveLength(1);
    expect(explainUnlistedCities([], { city: 'Seattle' })).toEqual([]);
  });
});

describe('text that is several cities', () => {
  it.each<[sent: PlaceQuery['city'], named: string, list: string[]]>([
    ['Seattle, Tacoma', 'seattle, tacoma', ['seattle', 'tacoma']],
    ['Seattle,Tacoma', 'seattle, tacoma', ['seattle', 'tacoma']],
    ['Seattle/Tacoma', 'seattle tacoma', ['seattle', 'tacoma']],
    ['Seattle & Tacoma', 'seattle and tacoma', ['seattle', 'tacoma']],
    ['Seattle and Tacoma', 'seattle and tacoma', ['seattle', 'tacoma']],
    ['Seattle or Tacoma', 'seattle or tacoma', ['seattle', 'tacoma']],
    ['Seattle OR Tacoma', 'seattle or tacoma', ['seattle', 'tacoma']],
    ['Seattle | Tacoma', 'seattle tacoma', ['seattle', 'tacoma']],
    ['Seattle + Tacoma', 'seattle tacoma', ['seattle', 'tacoma']],
    ['Seattle-Tacoma', 'seattle tacoma', ['seattle', 'tacoma']],
    ['Dallas–Fort Worth, TX', 'dallas fort worth, tx', ['dallas', 'fort worth, tx']],
    [
      'Seattle, Tacoma, and St. Louis',
      'seattle, tacoma, and st louis',
      ['seattle', 'tacoma', 'st louis'],
    ],
    ['Seattle, Tacoma or Newark', 'seattle, tacoma or newark', ['seattle', 'tacoma', 'newark']],
    // What stands behind a city stays with it.
    ['Seattle, WA, Tacoma, WA', 'seattle, wa, tacoma, wa', ['seattle, wa', 'tacoma, wa']],
    ['Seattle, WA, USA, Tacoma', 'seattle, wa, usa, tacoma', ['seattle, wa, usa', 'tacoma']],
    ['Seattle, Tacoma, WA', 'seattle, tacoma, wa', ['seattle', 'tacoma, wa']],
    [
      'Washington, DC, Arlington, VA',
      'washington, dc, arlington, va',
      ['washington, dc', 'arlington, va'],
    ],
    ['Tokyo, Japan, London, UK', 'tokyo, japan, london, uk', ['tokyo, japan', 'london, uk']],
    // OR is Oregon too.
    ['Portland, OR, Seattle', 'portland, or, seattle', ['portland, or', 'seattle']],
    ['Portland, OR or Seattle', 'portland, or or seattle', ['portland, or', 'seattle']],
    ['Portland OR and Seattle WA', 'portland or and seattle wa', ['portland or', 'seattle wa']],
    ['Portland OR or Seattle WA', 'portland or or seattle wa', ['portland or', 'seattle wa']],
    // A name keeps its own hyphen, comma, or "or" where it can.
    ['Winston-Salem, Charlotte', 'winston salem, charlotte', ['winston salem', 'charlotte']],
    ['Winston-Salem or Charlotte', 'winston salem or charlotte', ['winston salem', 'charlotte']],
    [
      'Truth or Consequences, Seattle',
      'truth or consequences, seattle',
      ['truth or consequences', 'seattle'],
    ],
    ['Seattle, Seattle, Tacoma', 'seattle, seattle, tacoma', ['seattle', 'tacoma']],
  ])('comes with the list to send, which works: %j', (sent, named, list) => {
    expect(explain(sent)).toEqual([
      `No announcement here lists the city "${named}".`,
      `For several cities, pass a list: ${JSON.stringify(list)}.`,
    ]);
    expect(countIn(sent)).toBe(0);
    expect(explain(list)).toEqual([]);
    expect(countIn(list)).toBeGreaterThanOrEqual(list.length);
  });

  it('comes with all that is listed when it is one of several', () => {
    const list = ['pentagon, arlington', 'seattle', 'tacoma', 'newark'];
    const sent = ['Pentagon, Arlington', 'Seattle, Tacoma', 'Tacomma', 'Newark', 'Tacoma'];
    expect(explain(sent)).toEqual([
      'No announcement here lists the cities "seattle, tacoma" or "tacomma".',
      `For several cities, pass a list: ${JSON.stringify(list)}.`,
    ]);
    expect(countIn(list)).toBe(4);
  });

  it.each<[string]>([
    ['Newark, New York'],
    ['Seattle, Tacomma'],
    ['Seattle, WA, Tacoma, OR'],
    ['Seattle Tacoma'],
    ['Seattle, Oregon'],
    ['Portland, Texas'],
    ['and'],
    ['Seattle, OR'],
  ])('gets no list when it is one city, or one of them is not listed: %j', (city) => {
    expect(explain(city)).toEqual([expect.stringMatching(/^No announcement here lists the city/)]);
  });

  it('gets no list that is longer than a call takes', () => {
    const names = Array.from({ length: 62 }, (_, index) => `Town${index}`);
    const towns = names.map((name) =>
      toAnnouncement({ positionlocations: [location(name, 'Ohio')] }),
    );
    const pairs = (count: number) =>
      Array.from({ length: count }, (_, index) => `${names[2 * index]}, ${names[2 * index + 1]}`);
    const explainPairs = (count: number) => explainUnlistedCities(towns, { city: pairs(count) });
    expect(explainPairs(30)).toHaveLength(2);
    expect(explainPairs(31)).toHaveLength(1);
  });
});
