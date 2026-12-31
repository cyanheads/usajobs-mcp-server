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
  gs,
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

describe('keyword interpretations', () => {
  const nurses = {
    a: { ...PUBLIC, ...inSeries('0610'), positionTitle: 'Nurse 0610' },
    b: { ...PUBLIC, ...inSeries('0610'), positionTitle: 'Nurse Practitioner' },
    c: { ...VETERANS, ...inSeries('0610'), positionTitle: 'IT Nurse' },
  };

  it('preserves paths and remaining terms when suggesting a listed series', () => {
    expect(search(nurses, { keywords: '0610' }).notices).toEqual([
      'With "0610" as series instead, 2 match.',
    ]);
    const hiring_paths = ['any'];
    expect(search(nurses, { keywords: 'GS-0610', hiring_paths }).notices).toContain(
      'With "0610" as series instead, 3 match.',
    );
    expect(search(nurses, { keywords: 'IT 0610', hiring_paths }).notices).toContain(
      'With "0610" as series instead, 1 matches.',
    );
    for (const keywords of ['GS-0610-12', '1000', '2026', '4100', 'GS-13', 'remote', 'IT 0610']) {
      expect(search(nurses, { keywords }).notices.join(' ')).not.toContain('as series');
    }
    expect(search(nurses, { keywords: '0610', series: ['0600'] }).notices).toEqual([]);
    expect(search(nurses, { keywords: '0610' }, { names: NO_NAMES }).notices).toEqual([]);
    expect(search({ a: nurses.a }, { keywords: '0610' }).notices).toEqual([]);
  });

  it('omits operator and series hints after page one', () => {
    const records = {
      a: { ...nurses.a, positionTitle: 'Nurse or Clinician 0610' },
      b: { ...nurses.b, positionTitle: 'Nurse or Practitioner 0610' },
      c: { ...nurses.b, positionTitle: 'Nurse or Instructor' },
    };
    const query = { keywords: 'nurse OR 0610' };
    const first = search(records, query, { limit: 1 });
    expect(first.notices.join(' ')).toContain('separate searches');
    expect(first.notices).toContain('With "0610" as series instead, 3 match.');
    expect(first.next).toBeDefined();
    expect(search(records, query, { after: first.next }).notices).toEqual([]);
  });

  it('does not join across fields or invent neighbors when a word repeats', () => {
    const records = {
      a: { ...PUBLIC, positionTitle: 'Health', hiringAgencyName: 'Care' },
      b: { ...PUBLIC, positionTitle: 'Team Health Team Care' },
      c: { ...PUBLIC, positionTitle: 'Health Service Health Care' },
      d: { ...PUBLIC, positionTitle: 'Health', ...inSeries('0610') },
      e: { ...PUBLIC, positionTitle: 'Health - Care' },
    };
    expect(search(records, { keywords: 'healthcare' }).found).toBe('c');
    expect(search(records, { keywords: 'healthnurse' }).found).toBe('');
    expect(search(records, { keywords: 'informationtechnology' }).total).toBe(0);
    expect(
      search({ a: { ...PUBLIC, ...inSeries('2210') } }, { keywords: 'informationtechnology' })
        .total,
    ).toBe(1);
  });

  it('rechecks adjacency after removing a term', () => {
    const jobs = { a: { ...PUBLIC, positionTitle: 'Firefighter' } };
    expect(search(jobs, { keywords: 'fire zebra fighter' }).notices).toContain(
      'Nothing matched. Without "zebra", 1 matches.',
    );
  });

  it('uses effective terms for advice and gives the minus hint for quoted supervisory', () => {
    expect(search(nurses, { keywords: 'nurse AND zebra' }).notices).toContain(
      'Nothing matched. Without "zebra", 2 match.',
    );
    expect(search(nurses, { keywords: 'nurse AND -"supervisory"' }).notices.join(' ')).toContain(
      'set supervisory to false',
    );
    expect(search(nurses, { keywords: 'nurse AND practitioner' }).found).toBe('b');
  });

  it('distinguishes literal titles from attempted operators', () => {
    const records = {
      a: { ...PUBLIC, positionTitle: 'Licensed Practical or Vocational Nurse' },
      b: { ...PUBLIC, positionTitle: 'Nurse or Practitioner' },
    };
    for (const keywords of [
      'OR nurse',
      'nurse OR',
      'Licensed Practical or Vocational Nurse',
      'nurse or practitioner',
      'NURSE OR PRACTITIONER',
    ]) {
      expect(search(records, { keywords }).notices).toEqual([]);
    }
    for (const keywords of ['nurse OR practitioner', 'nurse or surgeon']) {
      expect(search(records, { keywords }).notices.join(' ')).toContain('separate searches');
    }
    for (const keywords of ['NOT nurse', 'nurse not supervisory']) {
      expect(search(records, { keywords }).notices.join(' ')).toContain('NOT');
    }
  });

  it('keeps literal title words, punctuation and unconnected prefixes', () => {
    const records = {
      a: { ...PUBLIC, positionTitle: 'Health & Psychology Careers' },
      b: { ...PUBLIC, positionTitle: 'Health Care' },
    };
    for (const keywords of ['health & care', 'HEALTH AND CARE', 'health and care']) {
      expect(search(records, { keywords }).found).toBe('a');
    }
    expect(search(records, { keywords: 'care health' }).found).toBe('ba');
    expect(search(records, { keywords: 'healthcare' }).found).toBe('b');
  });
});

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

  it('names the keywords that no opening has', () => {
    expect(search(records, { keywords: 'clerk zebra moth moth' }).notices).toEqual([
      'Nothing matched, and no single filter or keyword is the cause; drop two or more. Of the keywords, "clerk" alone matches 4.',
      'No announcement here has the keywords "zebra" or "moth".',
    ]);
    // The other groups have the answer, so no keyword is to blame.
    const { notices } = search({ e: records.e ?? {} }, { keywords: 'tide clerk' });
    expect(notices).toEqual([
      'Nothing matched.',
      '1 announcement matches but accepts only other groups; see limited_to_others.',
    ]);
  });

  it('says which keyword does it, in one sentence with the other filters', () => {
    const query = { keywords: 'clerk zebra', states: ['Oregon'], grade_min: '9' };
    expect(search(records, query).notices).toEqual(['Nothing matched. Without "zebra", 2 match.']);
    const moon = { ...records.c, positionTitle: 'Moon Watcher' };
    expect(
      search({ ...records, f: moon, g: moon }, { ...query, keywords: 'moon watcher clerk' })
        .notices,
    ).toEqual([
      'Nothing matched, and no single filter or keyword is the cause; drop two or more. Of the keywords, "clerk" alone matches 2.',
    ]);
    expect(
      search(
        { ...records, f: moon, g: { ...moon, ...oregon } },
        { ...query, keywords: 'moon clerk' },
      ).notices,
    ).toEqual(['Nothing matched. Without "moon", 2 match; without "clerk", 1.']);
  });

  it('says what a place among the keywords finds as a filter, with the counts it belongs to', () => {
    const notices = (options: Partial<OpeningsSearch>, more: Records = {}) =>
      search({ ...records, ...more }, { keywords: 'clerk oregon' }, options).notices;
    expect(notices({})).toEqual([
      'Nothing matched. Without "oregon", 4 match. With "oregon" as states instead, 2 match.',
    ]);
    expect(notices({ isScoped: true })).toEqual([
      'Nothing matched in this scope. Without "oregon", 4 match. With "oregon" as states instead, 2 match. Other series and agencies were not checked.',
    ]);
    const office = { ...VETERANS, hiringSubelementName: 'Oregon Office' };
    expect(notices({}, { f: office })).toEqual([
      'Nothing matched. Without "oregon", 4 match. With "oregon" as states instead, 2 match.',
      '1 announcement matches but accepts only other groups; see limited_to_others.',
    ]);
  });

  it('says it of a short result too, on the first page alone', () => {
    const office = { ...PUBLIC, hiringSubelementName: 'Oregon Office' };
    const query = { keywords: 'clerk oregon' };
    const short = { ...records, f: office };
    expect(search(short, query)).toMatchObject({
      found: 'f',
      notices: ['With "oregon" as states instead, 2 match.'],
    });
    const two = { ...short, g: { ...PUBLIC, ...oregon } };
    expect(search(two, query, { limit: 1 }).notices).toEqual([
      'With "oregon" as states instead, 3 match.',
    ]);
    const after = { k: '2026-12-14', c: '7' };
    expect(search(two, query, { after }).notices).toEqual([]);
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

  it('counts the other series of a scope that was read for a group of them', () => {
    const query = { series: ['0600'], agencies: [INVENTED_AFFAIRS], grade_min: '9' };
    expect(search(records, query, { isScoped: true }).notices).toEqual([
      'Nothing matched in this scope. Without series, 4 match. Other agencies were not checked.',
    ]);
    const none = { ...query, states: ['Alaska'] };
    expect(search(records, none, { isScoped: true }).notices).toEqual([
      'Nothing matched in this scope. Other agencies were not checked.',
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

describe('comma-less city with state, territory, or country', () => {
  const at = (city: string, state: string | null, country = 'United States') => ({
    ...PUBLIC,
    positionlocations: [location(city, state, country)],
  });
  const records: Records = {
    a: at('Seattle', 'Washington'),
    b: at('Portland', 'Oregon'),
    c: at('San Juan', 'Puerto Rico'),
    d: at('Washington Navy Yard', 'District of Columbia'),
    e: at('Vicenza', null, 'Italy'),
    f: { ...PUBLIC, ...negotiable },
    g: { ...PUBLIC, positionlocations: [location('Anywhere in the U.S. (remote job)', null)] },
  };

  it('matches comma-less state, territory, and country forms with no unlisted-city notice', () => {
    const portland = search(records, { city: 'Portland Oregon' });
    expect(portland).toMatchObject({ found: 'b', total: 1, couldNotCompare: { location: 2 } });
    expect(portland.notices.join(' ')).not.toContain('lists the city');

    const pair = search(records, { city: ['Seattle', 'Portland Oregon'] });
    expect(pair).toMatchObject({ found: 'ba', total: 2 });
    expect(pair.notices.join(' ')).not.toContain('lists the city');

    const pr = search(records, { city: 'San Juan Puerto Rico' });
    expect(pr).toMatchObject({ found: 'c', total: 1, couldNotCompare: { location: 2 } });
    expect(pr.notices.join(' ')).not.toContain('lists the city');

    expect(search(records, { city: 'Washington District of Columbia' }).found).toBe('d');

    const italy = search(records, { city: 'Vicenza Italy' });
    expect(italy).toMatchObject({ found: 'e', total: 1 });
    expect(italy).not.toHaveProperty('couldNotCompare');
    expect(italy.notices).toEqual([]);

    expect(search(records, { city: 'Vicenza Italy', remote: true }).found).toBe('');
    expect(search(records, { city: 'San Juan Puerto Rico', remote: true }).found).toBe('g');
  });
});

describe('bare region given as city', () => {
  const at = (city: string, state: string | null, country = 'United States', title = 'Clerk') => ({
    ...PUBLIC,
    positionTitle: title,
    positionlocations: [location(city, state, country)],
  });
  const records: Records = {
    a: at('Seattle', 'Washington', 'United States', 'Nurse'),
    b: at('Tacoma', 'Washington', 'United States', 'Nurse'),
    c: at('Washington', 'District of Columbia', 'United States', 'Nurse'),
    d: at('Washington', 'District of Columbia', 'United States', 'Clerk'),
    e: at('Washington', 'District of Columbia', 'United States', 'Clerk'),
    f: at('San Juan', 'Puerto Rico'),
    g: at('Dover', 'Delaware'),
    h: at('Ramstein', null, 'Germany'),
    i: at('Landstuhl', null, 'Germany'),
    j: at('Hawaii National Park', 'Hawaii'),
    k: at('Hawaii National Park', 'Hawaii'),
    l: at('Honolulu', 'Hawaii'),
    m: at('Hilo', 'Hawaii'),
    n: { ...VETERANS, positionlocations: [location('Miami', 'Florida')] },
  };

  it('suggests states or country when it finds more, replacing unlisted-city notices', () => {
    const dc = search(records, { city: 'DC' });
    expect(dc.notices).toEqual([
      'Nothing matched. Without city, 13 match.',
      'With "dc" as states instead, 3 match.',
    ]);

    const pr = search(records, { city: 'Puerto Rico' });
    expect(pr.notices).toEqual([
      'Nothing matched. Without city, 13 match.',
      'With "puerto rico" as states instead, 1 matches.',
    ]);

    const de = search(records, { city: 'DE' });
    expect(de.notices).toEqual([
      'Nothing matched. Without city, 13 match.',
      'With "de" as country instead, 2 match; as states, 1.',
    ]);

    const hawaii = search(records, { city: 'Hawaii' }, { limit: 1 });
    expect(hawaii.total).toBe(2);
    expect(hawaii.next).toBeDefined();
    expect(hawaii.notices).toEqual(['With "hawaii" as states instead, 4 match.']);
    expect(search(records, { city: 'Hawaii' }, { limit: 1, after: hawaii.next }).notices).toEqual(
      [],
    );
  });

  it('compares against current matches for Washington, multi-city lists, and hiring paths', () => {
    // Without keywords: Washington city (3) >= Washington state (2) -> no hint.
    expect(search(records, { city: 'Washington' }).notices).toEqual([]);
    // With nurse: Washington city (1) < Washington state (2) -> states hint.
    expect(search(records, { city: 'Washington', keywords: 'nurse' }).notices).toEqual([
      'With "washington" as states instead, 2 match.',
    ]);

    // Multi-city list keeps non-region unlisted notice and replaces only the bare region.
    expect(search(records, { city: ['Seattle', 'DC', 'Tacomma'] }).notices).toEqual([
      'No announcement here lists the city "tacomma".',
      'With "dc" as states instead, 3 match.',
    ]);

    // Florida only has a veteran-only opening, so public search gets no states hint.
    expect(search(records, { city: 'Florida' }).notices).toEqual([
      'Nothing matched. Without city, 13 match.',
      'No announcement here lists the city "florida".',
    ]);
    expect(search(records, { city: 'Florida', hiring_paths: ['vet'] }).notices).toEqual([
      'Nothing matched. Without city, 14 match.',
      'With "florida" as states instead, 1 matches.',
    ]);

    // Suppressed when the suggested filter is already set or beside remote: true.
    expect(search(records, { city: 'DC', states: ['District of Columbia'] }).notices).toEqual([
      'Nothing matched. Without city, 3 match.',
      'No announcement here lists the city "dc".',
    ]);
    expect(search(records, { city: 'Germany', country: 'Germany' }).notices).toEqual([
      'Nothing matched. Without city, 2 match.',
      'No announcement here lists the city "germany".',
    ]);
  });
});

describe('minus-prefixed keywords', () => {
  const titled = (...titles: string[]): Records =>
    Object.fromEntries(
      titles.map((positionTitle, index) => [
        String.fromCharCode(97 + index),
        { ...PUBLIC, positionTitle },
      ]),
    );
  const records = titled(
    'Physician (Psychiatry)',
    'Physician (Psychiatry)',
    'Physician (Internal Medicine)',
    'Supervisory Engineer',
    'Engineer',
    'Diagnostic Radiologic Technologist -Computed Tomography',
  );

  it('keeps matching unchanged and warns on page 1 for -, −, and – prefixes', () => {
    const expected =
      'Every keyword has to match; a minus sign doesn\'t leave a word out, so "psychiatry" was required.';
    for (const keywords of [
      'physician -psychiatry',
      'physician \u2212psychiatry',
      'physician \u2013psychiatry',
    ]) {
      const first = search(records, { keywords }, { limit: 1 });
      expect(first.total).toBe(2);
      expect(first.notices).toEqual([expected]);
      expect(search(records, { keywords }, { limit: 1, after: first.next }).notices).toEqual([]);
    }
  });

  it('lists distinct normalized terms on empty results and adds the supervisory hint only when unset', () => {
    const empty = search(records, { keywords: 'physician -psychiatry -pediatrics' });
    expect(empty.total).toBe(0);
    expect(empty.notices).toContain(
      'Every keyword has to match; a minus sign doesn\'t leave a word out, so "psychiatry" and "pediatrics" were required.',
    );

    const supUnset = search(records, { keywords: 'engineer -supervisory' });
    expect(supUnset.total).toBe(1);
    expect(supUnset.notices).toEqual([
      'Every keyword has to match; a minus sign doesn\'t leave a word out, so "supervisory" was required. To exclude supervisory jobs, set supervisory to false.',
    ]);

    const supSet = search(records, { keywords: 'engineer -supervisory', supervisory: false });
    expect(supSet.notices).toContain(
      'Every keyword has to match; a minus sign doesn\'t leave a word out, so "supervisory" was required.',
    );
    expect(supSet.notices.join(' ')).not.toContain('set supervisory to false');
  });

  it('keeps pasted hyphenated titles matching and ignores non-negation hyphens', () => {
    expect(
      search(records, { keywords: 'Diagnostic Radiologic Technologist -Computed Tomography' })
        .total,
    ).toBe(1);
    for (const keywords of ['physician - psychiatry', 'engineer -', 'full-time', 'GS-13']) {
      expect(search(records, { keywords }).notices.join(' ')).not.toContain('minus sign');
    }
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

describe('jobs without a place of their own', () => {
  const remote = {
    positionlocations: [location('Anywhere in the U.S. (remote job)', null)],
  };
  const records: Records = {
    a: { ...PUBLIC, ...oregon },
    b: { ...PUBLIC, ...remote },
    c: { ...PUBLIC, ...negotiable },
    d: { ...PUBLIC, ...negotiable },
    e: { ...VETERANS, ...negotiable },
    f: { ...PUBLIC, positionlocations: [location('Harbor Sector', null)] },
  };
  const REMOTE =
    '1 more is a remote job, which can be done from anywhere in the US: set remote to true to list it.';
  const NEGOTIABLE =
    '2 more settle their place after selection: set city to "Location Negotiable", without states, to list them.';

  it.each<Partial<OpeningsQuery>>([{ states: ['Oregon'] }, { city: 'Astoria' }])(
    'come with the way to list them, beside %o',
    (place) => {
      const result = search(records, place, { limit: 1 });
      expect(result).toMatchObject({ found: 'a', couldNotCompare: { location: 4 } });
      expect(result.notices).toEqual([REMOTE, NEGOTIABLE]);
      // What it says works.
      expect(search(records, { ...place, remote: true }).found).toBe('b');
      expect(search(records, { city: 'Location Negotiable' }).found).toBe('dc');
    },
  );

  it('are left out of the count when something else about them is unknown too', () => {
    const wage = { payScale: 'WG', minimumGrade: '10', maximumGrade: '10' };
    const graded: Records = {
      a: { ...PUBLIC, ...oregon, ...gs('12') },
      b: { ...PUBLIC, ...remote, ...gs('12') },
      c: { ...PUBLIC, ...remote, ...wage },
      d: { ...PUBLIC, ...negotiable, ...gs('12') },
      e: { ...PUBLIC, ...negotiable, ...wage },
    };
    const query = { city: 'Astoria', grade_min: '12' };
    const { couldNotCompare, notices } = search(graded, query);
    expect(couldNotCompare).toEqual({ grade: 2, location: 4 });
    expect(notices.slice(0, 2)).toEqual([
      REMOTE,
      '1 more settles its place after selection: set city to "Location Negotiable", without states, to list it.',
    ]);
    expect(search(graded, { ...query, remote: true }).found).toBe('b');
    expect(search(graded, { ...query, city: 'Location Negotiable' }).found).toBe('d');
  });

  it('are not mentioned again on a later page, or when no place was asked for', () => {
    const after = { k: '2026-12-14', c: '2' };
    expect(search(records, { states: ['Oregon'] }, { after }).notices).toEqual([]);
    expect(search(records).notices).toEqual([]);
  });
});

describe('several cities', () => {
  const inCities = (...cities: string[]) => ({
    ...PUBLIC,
    positionlocations: cities.map((city) => location(city, 'Washington')),
  });
  const records: Records = {
    a: inCities('Seattle'),
    b: inCities('Seattle', 'Tacoma'),
    c: inCities('Tacoma', 'Yakima'),
    d: inCities('Yakima'),
    e: { ...inCities('Olympia'), ...VETERANS },
    f: { ...PUBLIC, ...negotiable },
    // Closed, so it is not among what is searched.
    g: { ...inCities('Spokane'), positionCloseDate: '2026-12-21' },
  };
  const NEGOTIABLE =
    '1 more settles its place after selection: set city to "Location Negotiable", without states, to list it.';

  it('find each job once, and count once what could be in any of them', () => {
    const result = search(records, { city: ['Seattle', 'Tacoma'] });
    expect(result).toMatchObject({ found: 'cba', total: 3, couldNotCompare: { location: 1 } });
    expect(result.notices).toEqual([NEGOTIABLE]);
    const places = result.matches.flatMap(({ announcement }) => announcement.locations);
    const wanted = places.filter((place) => result.isWantedPlace?.(place));
    expect(wanted.map(({ city }) => city)).toEqual(['Tacoma', 'Seattle', 'Tacoma', 'Seattle']);
  });

  it('can have the jobs without a place among them, as the advice for those says', () => {
    const { couldNotCompare, found, notices } = search(records, {
      city: ['Seattle', 'Location Negotiable'],
    });
    expect({ couldNotCompare, found, notices }).toEqual({ found: 'fba', notices: [] });
  });

  it('are named where nothing lists them, on the first page and with other matches too', () => {
    const query = { city: ['Seattle', 'Tacomma'] };
    const first = search(records, query, { limit: 1 });
    expect(first).toMatchObject({ found: 'b', total: 2 });
    expect(first.notices).toEqual(['No announcement here lists the city "tacomma".', NEGOTIABLE]);
    expect(search(records, query, { limit: 1, after: first.next })).toMatchObject({
      found: 'a',
      notices: [],
    });
  });

  it('are named after what freed nothing, in a scope too', () => {
    expect(search(records, { city: 'Seattle, Tacoma' }).notices).toEqual([
      'Nothing matched. Without city, 5 match.',
      'No announcement here lists the city "seattle, tacoma".',
      'For several cities, pass a list: ["seattle","tacoma"].',
      NEGOTIABLE,
    ]);
    expect(search(records, { city: 'Spokane' }, { isScoped: true }).notices).toEqual([
      'Nothing matched in this scope. Without city, 5 match. Other series and agencies were not checked.',
      'No announcement here lists the city "spokane".',
      NEGOTIABLE,
    ]);
  });

  it('are listed when a job for some other group is there, or another filter leaves it out', () => {
    expect(search(records, { city: 'Olympia' }).notices.join(' ')).not.toContain('No announcement');
    const { notices } = search(records, { city: 'Yakima', states: ['Oregon'] });
    expect(notices.join(' ')).not.toContain('No announcement');
  });

  it('leave no remote job out unless all are abroad', () => {
    const remote = {
      ...PUBLIC,
      positionlocations: [location('Anywhere in the U.S. (remote job)', null)],
    };
    const everywhere: Records = { ...records, r: remote };
    const find = (...city: string[]) => search(everywhere, { city, remote: true });
    expect(find('Tacomma', 'Tokyo, Japan')).toMatchObject({
      found: 'r',
      notices: ['A remote job can be done from anywhere in the US, so city left none of them out.'],
    });
    expect(find('Tokyo, Japan', 'London, UK')).toMatchObject({
      found: '',
      notices: ['Nothing matched. Without city, 1 matches.'],
    });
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
    { states: ['Alaska'], city: ['Savannah', 'Astoria'] },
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
    { keywords: 'clerk oregon' },
    { keywords: 'oceanography zebra', hiring_paths: ['vet'], work_schedules: ['part-time'] },
    { keywords: 'clerk computer', states: ['Oregon'], targeted_only: true, hiring_paths: ['vet'] },
  ])('finds what it promises: %o', (query) => {
    const result = search(records, query);
    expect(result.total).toBe(0);
    const promised = [
      ...result.notices.join(' ').matchAll(/[Ww]ithout (?:"([^"]+)"|(\w+)), (\d+)/g),
    ];
    expect(promised.length).toBeGreaterThan(0);
    for (const [phrase, keyword, param = '', count] of promised) {
      const rest = keyword
        ? { keywords: query.keywords?.replace(keyword, '').trim() }
        : { [param]: undefined };
      const { total } = search(records, { ...query, ...rest });
      expect(total, phrase).toBe(Number(count));
    }
  });
});
