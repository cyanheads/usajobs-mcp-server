/**
 * @fileoverview Tests for one search over rows in memory: which groups an announcement is let
 * through on, what is counted beside the matches, and what a result says about itself, for the
 * whole listing and for a scope of it.
 * @module tests/services/openings/search-openings.test
 */

import { describe, expect, it } from 'vitest';
import type { AgencyTarget } from '@/services/announcements/filters.js';
import {
  type OpeningsQuery,
  type OpeningsSearch,
  searchOpenings,
} from '@/services/openings/search-openings.js';
import {
  inSeries,
  lettered,
  location,
  NAMES,
  NO_NAMES,
  openTo,
  toAnnouncement,
} from '../../helpers/announcements.js';
import type { AnnouncementRecord } from '../../helpers/usajobs-records.js';

type Records = Readonly<Record<string, Partial<AnnouncementRecord>>>;

const TIDES: AgencyTarget = { agencyCode: 'QXTB', parent: 'QX' };
const INVENTED_AFFAIRS: AgencyTarget = { departmentCode: 'QX' };

const PUBLIC = openTo('The public');
const VETERANS = openTo('Veterans');
const INTERNAL = openTo('Internal to an agency');

/** Searches lettered records. `found` spells the matches, in order. */
function search(
  records: Records,
  query: Partial<OpeningsQuery> = {},
  options: Partial<OpeningsSearch> = {},
) {
  const { rows, spell } = lettered(records);
  const result = searchOpenings({
    isScoped: false,
    limit: 100,
    names: NAMES,
    query: { sort: 'newest', ...query },
    rows,
    today: '2026-12-22',
    ...options,
  });
  const found = spell(result.matches.map(({ announcement }) => announcement));
  const matchedOn = Object.fromEntries(
    result.matches.map(({ announcement, matchedPaths }) => [spell([announcement]), matchedPaths]),
  );
  return { ...result, found, matchedOn };
}

const oregon = { positionlocations: [location('Astoria', 'Oregon')] };
const georgia = { positionlocations: [location('Savannah', 'Georgia')] };
const negotiable = { positionlocations: [location('Location Negotiable After Selection', null)] };
const gs = (grade: string) => ({ payScale: 'GS', minimumGrade: grade, maximumGrade: grade });

describe('groups', () => {
  const tides = { hiringAgencyCode: 'QXTB' };
  // The numbers go up, so the matches come in reverse.
  const records: Records = {
    a: PUBLIC,
    b: VETERANS,
    c: openTo('Veterans', 'The public'),
    d: { ...INTERNAL, ...tides },
    e: { ...INTERNAL, hiringAgencyCode: 'QXHB' },
    f: { ...INTERNAL, hiringAgencyCode: null },
    g: {
      ...openTo('Internal to an agency', 'Federal employees - Competitive service'),
      ...tides,
    },
    h: openTo('Moon walkers'),
    i: {},
    j: openTo('Custom announcement', 'The public'),
    k: { ...INTERNAL, hiringAgencyCode: 'ZP01', hiringDepartmentCode: 'ZP' },
  };

  it('is the public alone when none is named, with the rest counted', () => {
    const result = search(records);
    expect(result.found).toBe('ca');
    expect(result.total).toBe(2);
    expect(result.matchedOn).toEqual({ a: ['public'], c: ['public'] });
    expect(result.limitedToOthers).toEqual({
      count: 8,
      byPath: [
        { code: 'fed-internal-search', count: 5 },
        { code: 'Moon walkers', count: 1 },
        { code: 'fed-competitive', count: 1 },
        { code: 'vet', count: 1 },
      ],
    });
  });

  it('adds the groups named to the public', () => {
    const result = search(records, { hiring_paths: ['vet', 'fed-competitive'] });
    expect(result.found).toBe('gcba');
    expect(result.matchedOn).toEqual({
      a: ['public'],
      b: ['vet'],
      c: ['public', 'vet'],
      g: ['fed-competitive'],
    });
    expect(result.limitedToOthers).toEqual({
      count: 6,
      byPath: [
        { code: 'fed-internal-search', count: 4 },
        { code: 'Moon walkers', count: 1 },
      ],
    });
  });

  it('adds what is internal to the agency worked for, and leaves other agencies closed', () => {
    const result = search(records, { current_agency: TIDES });
    expect(result.found).toBe('gdca');
    expect(result.matchedOn).toMatchObject({
      d: ['fed-internal-search'],
      g: ['fed-internal-search'],
    });
    // `f` names only the department, so it can't be told whether it is the agency's.
    expect(result.limitedToOthers).toMatchObject({ count: 6 });
    expect(result.limitedToOthers.byPath[0]).toEqual({ code: 'fed-internal-search', count: 3 });
  });

  it('adds what is internal anywhere in the department worked for', () => {
    expect(search(records, { current_agency: INVENTED_AFFAIRS }).found).toBe('gfedca');
  });

  it('takes the agency worked for as a group, not as a filter', () => {
    const both = { current_agency: TIDES, agencies: [{ departmentCode: 'ZP' }] };
    expect(search(records, both)).toMatchObject({ found: '', limitedToOthers: { count: 1 } });
  });

  it('accepts everything under any, but for custom announcements', () => {
    const result = search(records, { hiring_paths: ['any'] });
    expect(result.found).toBe('kihgfedcba');
    expect(result.matchedOn).toMatchObject({
      c: ['public', 'vet'],
      g: ['fed-competitive', 'fed-internal-search'],
      h: ['Moon walkers'],
      i: [],
    });
    expect(result.limitedToOthers).toEqual({ count: 0, byPath: [] });
  });

  it('drops what the public can get too when only the groups are wanted', () => {
    const veterans = search(records, { hiring_paths: ['vet'], targeted_only: true });
    expect(veterans.found).toBe('b');
    // Those dropped accept the public, so they are not limited to others.
    expect(veterans.limitedToOthers.count).toBe(7);

    const staff = search(records, { current_agency: TIDES, targeted_only: true });
    expect(staff.found).toBe('gd');
    const anyone = search(records, { hiring_paths: ['any'], targeted_only: true });
    expect(anyone.found).toBe('kihgfedb');
    expect(anyone.limitedToOthers.count).toBe(0);
  });

  it('counts only those limited to others that pass the filters', () => {
    const query = { agencies: [{ departmentCode: 'ZP' }] };
    expect(search(records, query).limitedToOthers).toEqual({
      count: 1,
      byPath: [{ code: 'fed-internal-search', count: 1 }],
    });
  });
});

describe('what counts as open', () => {
  it('is what accepts applications today', () => {
    const records: Records = {
      a: { ...PUBLIC, positionOpeningStatus: 'Accepting applications' },
      b: { ...PUBLIC, positionOpeningStatus: 'Job canceled' },
      c: { ...PUBLIC, positionCloseDate: '2026-12-21' },
      d: { ...PUBLIC, positionCloseDate: '2026-12-22' },
      e: { ...PUBLIC, positionOpenDate: '2026-12-22' },
      f: { ...PUBLIC, positionOpenDate: '2026-12-23' },
    };
    expect(search(records)).toMatchObject({
      found: 'eda',
      total: 3,
      limitedToOthers: { count: 0 },
    });
  });
});

describe('what could not be compared', () => {
  it('counts by what is missing, twice for one that lacks two things', () => {
    const records: Records = {
      a: { ...PUBLIC, ...oregon, maximumSalary: 90_000, salaryType: 'Per Year' },
      b: { ...PUBLIC, ...negotiable, maximumSalary: 90_000, salaryType: 'Per Year' },
      c: { ...PUBLIC, ...negotiable },
      d: { ...PUBLIC, ...oregon },
      e: { ...PUBLIC, ...georgia },
    };
    const result = search(records, { states: ['Oregon'], salary_min: 80_000 });
    expect(result).toMatchObject({ found: 'a', total: 1 });
    expect(result.couldNotCompare).toEqual({ location: 2, salary: 2 });
  });

  it('leaves out those the groups would not let through', () => {
    const records: Records = { a: { ...VETERANS, ...negotiable }, b: { ...PUBLIC, ...oregon } };
    expect(search(records, { states: ['Oregon'] })).not.toHaveProperty('couldNotCompare');
    expect(search(records, { states: ['Oregon'], hiring_paths: ['vet'] }).couldNotCompare).toEqual({
      location: 1,
    });
  });

  it('leaves out those too wide for a search of the groups alone', () => {
    const both = openTo('The public', 'Veterans');
    const records: Records = { a: { ...both, ...negotiable }, b: { ...VETERANS, ...negotiable } };
    const query = { states: ['Oregon'], hiring_paths: ['vet'], targeted_only: true };
    expect(search(records, query).couldNotCompare).toEqual({ location: 1 });
  });

  it('covers grades in other plans and agencies known only by department', () => {
    const records: Records = {
      a: { ...PUBLIC, ...gs('12'), hiringAgencyCode: 'QXTB' },
      b: { ...PUBLIC, ...gs('12') },
      c: { ...PUBLIC, payScale: 'WG', minimumGrade: '10', hiringAgencyCode: 'QXTB' },
      d: { ...PUBLIC, payScale: 'WG', minimumGrade: '10', hiringAgencyCode: 'QXHB' },
    };
    const result = search(records, { agencies: [TIDES], grade_min: '11' });
    expect(result).toMatchObject({ found: 'a', couldNotCompare: { agency: 1, grade: 1 } });
  });
});

describe('related series', () => {
  const records: Records = {
    a: { ...PUBLIC, ...inSeries('2210'), positionTitle: 'Tide Analyst' },
    b: { ...PUBLIC, ...inSeries('2210', '1360'), positionTitle: 'Tide Analyst' },
    c: { ...PUBLIC, ...inSeries('0303'), positionTitle: 'Tide Clerk' },
    d: { ...PUBLIC, ...inSeries('1550'), positionTitle: 'Tide Modeler' },
    e: { ...PUBLIC, ...inSeries('2210'), positionTitle: 'Moon Analyst' },
    f: { ...PUBLIC, ...inSeries('2210', '0303'), positionTitle: 'Moon Clerk' },
    g: { ...VETERANS, ...inSeries('2210'), positionTitle: 'Moon Watcher' },
    h: { ...PUBLIC, ...inSeries('0610'), positionTitle: 'Moon Nurse' },
  };

  it('are the three most common among the matches, with all their openings', () => {
    const result = search(records, { keywords: 'tide' });
    expect(result.found).toBe('dcba');
    expect(result.relatedSeries).toEqual([
      { code: '2210', name: 'Information Technology Management', matches: 2, openings: 4 },
      { code: '0303', name: 'Miscellaneous Clerk And Assistant', matches: 1, openings: 2 },
      { code: '1360', name: 'Oceanography', matches: 1, openings: 1 },
    ]);
  });

  it('count openings that pass the other filters and accept the groups', () => {
    const query = { keywords: 'tide', hiring_paths: ['vet'], targeted_only: true };
    const veterans: Records = { ...records, i: { ...records.a, ...VETERANS } };
    expect(search(veterans, query).relatedSeries).toMatchObject([
      { code: '2210', matches: 1, openings: 2 },
    ]);
  });

  it('go without a name the list does not have', () => {
    const [first] =
      search(records, { keywords: 'modeler' }, { names: NO_NAMES }).relatedSeries ?? [];
    expect(first).toEqual({ code: '1550', matches: 1, openings: 1 });
  });

  it.each<[string, Partial<OpeningsQuery>]>([
    ['no keywords', {}],
    ['a series beside the keywords', { keywords: 'tide', series: ['2210'] }],
    ['keywords that match nothing', { keywords: 'zebra' }],
  ])('are absent with %s', (_, query) => {
    expect(search(records, query)).not.toHaveProperty('relatedSeries');
  });
});

describe('why nothing matched', () => {
  const records: Records = {
    a: { ...PUBLIC, ...oregon, ...gs('09'), ...inSeries('1360') },
    b: { ...PUBLIC, ...oregon, ...gs('11'), ...inSeries('0303') },
    c: { ...PUBLIC, ...georgia, ...gs('13'), ...inSeries('1360') },
    d: { ...PUBLIC, ...georgia, ...gs('14'), ...inSeries('1360') },
    e: { ...VETERANS, ...oregon, ...gs('15'), ...inSeries('1360') },
  };

  it('names what frees the most, and how much', () => {
    const { notices, total } = search(records, { states: ['Oregon'], grade_min: '12' });
    expect(total).toBe(0);
    expect(notices).toEqual([
      'Nothing matched. Without grade_min, 2 match; without states, 2.',
      '1 announcement matches but accepts only other groups; see limited_to_others.',
    ]);
  });

  it('tests series and agencies like any other filter', () => {
    const { notices } = search(records, { series: ['0303'], states: ['Georgia'] });
    expect(notices).toEqual(['Nothing matched. Without series, 2 match; without states, 1.']);
  });

  it('says so when no single filter is the cause', () => {
    const query = { states: ['Alaska'], keywords: 'zebra' };
    expect(search(records, query).notices).toEqual([
      'Nothing matched, and no single filter is the cause; drop two or more.',
    ]);
  });

  it('has nothing to advise when there was nothing to find', () => {
    expect(search({ e: records.e ?? {} }, { keywords: 'zebra' }).notices).toEqual([
      'Nothing matched.',
    ]);
    expect(search({}).notices).toEqual(['Nothing matched.']);
  });

  it('points at the other groups instead when those have the matches', () => {
    const query = {
      states: ['Oregon'],
      grade_min: '15',
      series: ['1360'],
      opened_since: '2026-12-15',
    };
    const one = search({ e: { ...records.e, positionOpenDate: '2026-12-15' } }, query);
    expect(one.notices).toEqual([
      'Nothing matched.',
      '1 announcement matches but accepts only other groups; see limited_to_others.',
    ]);
    const two = search({ e: { ...records.e }, f: { ...records.e } }, { grade_min: '15' });
    expect(two.notices).toEqual([
      'Nothing matched.',
      '2 announcements match but accept only other groups; see limited_to_others.',
    ]);
  });

  it('tests targeted_only, and with it off counts what the public can get too', () => {
    const both = openTo('The public', 'Veterans');
    const wide: Records = { a: both, b: both, c: PUBLIC, d: openTo('Students') };
    const query = { hiring_paths: ['vet'], targeted_only: true };
    expect(search(wide, query).notices).toEqual([
      'Nothing matched. Without targeted_only, 3 match.',
      '1 announcement matches but accepts only other groups; see limited_to_others.',
    ]);
    expect(search(wide, { ...query, states: ['Oregon'] }).notices).toEqual([
      'Nothing matched, and no single filter is the cause; drop two or more.',
    ]);
  });

  it('leaves series and agencies untested in a scope, and says so', () => {
    const query = { series: ['1360'], states: ['Alaska'], keywords: 'zebra' };
    expect(search(records, query, { isScoped: true }).notices).toEqual([
      'Nothing matched in this scope. Other series and agencies were not checked.',
    ]);
    const near = { series: ['1360'], agencies: [INVENTED_AFFAIRS], states: ['Alaska'] };
    expect(search(records, near, { isScoped: true }).notices).toEqual([
      'Nothing matched in this scope. Without states, 3 match. Other series and agencies were not checked.',
    ]);
  });

  it('does not offer a series as the way out of a scope that was read for it', () => {
    // An announcement of the scope in two series, asked for under one that rules it out here.
    const query = { series: ['0610'], grade_min: '9' };
    expect(search(records, query, { isScoped: true }).notices).toEqual([
      'Nothing matched in this scope. Other series and agencies were not checked.',
    ]);
  });

  it('counts the other groups of a scope too', () => {
    const query = { series: ['1360'], states: ['Oregon'], grade_min: '15' };
    expect(search(records, query, { isScoped: true }).notices).toEqual([
      'Nothing matched in this scope. Without grade_min, 1 matches. Other series and agencies were not checked.',
      '1 announcement matches but accepts only other groups; see limited_to_others.',
    ]);
  });

  it('says nothing when something matched', () => {
    expect(search(records, { states: ['Oregon'] }).notices).toEqual([]);
  });
});

describe('a country without openings', () => {
  const at = (...countries: string[]) => ({
    ...PUBLIC,
    positionlocations: countries.map((country) => location('Anytown', null, country)),
  });
  const records: Records = {
    a: at('Iceland', 'Iceland', 'Japan'),
    b: at('Japan'),
    c: { ...at('Peru'), ...VETERANS },
    d: { ...PUBLIC, ...oregon },
  };

  it('is answered with the countries that have some, the most common first', () => {
    const { notices } = search(records, { country: 'Atlantis', keywords: 'zebra' });
    expect(notices).toEqual([
      'No opening lists that country. Countries with openings now: Japan, Iceland, Peru, United States.',
    ]);
  });

  it('names ten at most', () => {
    const names = [...'ABCDEFGHIJKL'].map((letter) => `${letter}land`);
    const { notices } = search({ a: at(...names), b: at('Lland') }, { country: 'Atlantis' });
    expect(notices).toEqual([
      'No opening lists that country. Countries with openings now: Lland, Aland, Bland, Cland, Dland, Eland, Fland, Gland, Hland, Iland.',
    ]);
  });

  it.each([
    ['Georgia', true],
    ['Puerto Rico', true],
    ['PR', true],
    ['Atlantis', false],
  ])('%s might be meant as a state: %s', (country, isState) => {
    const hint = isState ? ' If you mean the US state or territory, use states.' : '';
    expect(search(records, { country }, { isScoped: true }).notices).toEqual([
      `No opening in this scope lists that country.${hint}`,
    ]);
    expect(search(records, { country }).notices).toEqual([
      `No opening lists that country. Countries with openings now: Japan, Iceland, Peru, United States.${hint}`,
    ]);
  });

  it('is not the reason when some other group has openings there', () => {
    expect(search(records, { country: 'PE' }).notices).toEqual([
      'Nothing matched. Without country, 3 match.',
      '1 announcement matches but accepts only other groups; see limited_to_others.',
    ]);
  });
});

describe('remote', () => {
  const remote = {
    positionlocations: [location('Anywhere in the U.S. (remote job)', null)],
  };
  const records: Records = {
    a: { ...PUBLIC, ...remote },
    b: { ...PUBLIC, ...oregon },
    c: {
      ...PUBLIC,
      positionlocations: [...oregon.positionlocations, ...remote.positionlocations],
    },
  };

  it.each<[Partial<OpeningsQuery>, string | undefined]>([
    [{ states: ['Oregon'] }, 'states'],
    [{ city: 'Astoria' }, 'city'],
    [{ states: ['Oregon'], city: 'Astoria' }, 'states and city'],
    [{}, undefined],
    [{ country: 'US' }, undefined],
  ])('beside %o', (place, idle) => {
    const result = search(records, { remote: true, ...place });
    expect(result.found).toBe('ca');
    expect(result).not.toHaveProperty('couldNotCompare');
    expect(result.notices).toEqual(
      idle === undefined
        ? []
        : [`A remote job can be done from anywhere in the US, so ${idle} left none of them out.`],
    );
  });

  it('can be what keeps everything out', () => {
    expect(search(records, { remote: true, country: 'US', keywords: 'zebra' }).notices).toEqual([
      'Nothing matched. Without keywords, 2 match.',
    ]);
    expect(search({ b: { ...PUBLIC, ...oregon } }, { remote: true }).notices).toEqual([
      'Nothing matched. Without remote, 1 matches.',
    ]);
    // That the state makes no difference is no news where nothing is left.
    const { notices } = search(records, { remote: true, states: ['Oregon'], keywords: 'zebra' });
    expect(notices).toEqual([expect.stringMatching(/^Nothing matched\./)]);
  });
});

describe('the place a filter asked for', () => {
  it('picks the locations that match, and not those that only might', () => {
    const { isWantedPlace } = search({ a: { ...PUBLIC, ...oregon } }, { states: ['Oregon'] });
    const places = toAnnouncement({
      positionlocations: [
        ...negotiable.positionlocations,
        ...georgia.positionlocations,
        ...oregon.positionlocations,
      ],
    }).locations;
    expect(places.filter((place) => isWantedPlace?.(place))).toMatchObject([{ city: 'Astoria' }]);
  });

  it('is absent without a place filter', () => {
    expect(search({}, { keywords: 'tide' })).not.toHaveProperty('isWantedPlace');
  });
});

describe('pages', () => {
  const records: Records = { a: PUBLIC, b: PUBLIC, c: VETERANS, d: PUBLIC, e: PUBLIC };

  it('hold the limit, and describe all of the result', () => {
    const first = search(records, {}, { limit: 3 });
    expect(first).toMatchObject({ found: 'edb', total: 4, limitedToOthers: { count: 1 } });
    expect(first.next).toEqual({ k: '2026-12-14', c: '2' });

    const second = search(records, {}, { limit: 3, after: first.next });
    expect(second).toMatchObject({
      found: 'a',
      total: 4,
      notices: [],
      limitedToOthers: { count: 1 },
    });
    expect(second).not.toHaveProperty('next');
  });

  it('say when they are past the end, in place of what else there is to say', () => {
    const after = { k: '2026-12-14', c: '1' };
    expect(search(records, {}, { after })).toMatchObject({
      found: '',
      total: 4,
      notices: ['This cursor is past the last match.'],
    });
    expect(search(records, { keywords: 'zebra' }, { after }).notices).toEqual([
      'This cursor is past the last match.',
    ]);
  });
});

describe('the advice, tried out', () => {
  const kinds = {
    place: [oregon, georgia, negotiable, {}],
    grade: [gs('09'), gs('12'), { payScale: 'WG', minimumGrade: '10', maximumGrade: '12' }, {}],
    group: [PUBLIC, VETERANS, openTo('The public', 'Veterans'), openTo('Students')],
    work: [
      { ...inSeries('1360'), workSchedule: 'Full-time' },
      { ...inSeries('2210', '1360'), workSchedule: 'Part-time' },
      { ...inSeries('0303'), maximumSalary: 90_000, salaryType: 'Per Year' },
    ],
  };
  /** One of every combination. */
  const records: Records = Object.fromEntries(
    kinds.place
      .flatMap((place) => kinds.grade.map((grade) => ({ ...place, ...grade })))
      .flatMap((half) => kinds.group.map((group) => ({ ...half, ...group })))
      .flatMap((most) => kinds.work.map((work) => ({ ...most, ...work })))
      .map((record, index) => [`${index}`, record]),
  );

  it.each<Partial<OpeningsQuery>>([
    { states: ['Alaska'] },
    { states: ['Oregon'], city: 'Savannah' },
    { states: ['Oregon'], city: 'Savannah', country: 'US', keywords: 'clerk' },
    { series: ['1360'], salary_min: 80_000, states: ['Oregon'] },
    { series: ['0303'], work_schedules: ['part-time'], hiring_paths: ['vet'] },
    { pay_plan: 'WG', grade_min: '13', states: ['Oregon'] },
    { pay_plan: 'WG', grade_min: '5', grade_max: '9' },
    { grade_min: '13', hiring_paths: ['vet'], targeted_only: true },
    { hiring_paths: ['graduates'], targeted_only: true, states: ['Georgia'], grade_max: '9' },
    { remote: true, states: ['Oregon'], series: ['1360'] },
    { opened_since: '2026-12-15', closes_by: '2027-01-08', agencies: [INVENTED_AFFAIRS] },
  ])('finds what it promises: %o', (query) => {
    const result = search(records, query);
    expect(result.total).toBe(0);
    const promised = [...result.notices.join(' ').matchAll(/[Ww]ithout (\w+), (\d+)/g)].map(
      ([, param = '', count]) => [param, Number(count)] as const,
    );
    expect(promised.length).toBeGreaterThan(0);
    for (const [param, count] of promised) {
      const { total } = search(records, { ...query, [param]: undefined });
      expect(total, `without ${param}`).toBe(count);
    }
  });
});
