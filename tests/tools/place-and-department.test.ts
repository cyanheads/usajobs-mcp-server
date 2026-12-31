/**
 * @fileoverview City and department inputs through both searches and the reference list.
 * @module tests/tools/place-and-department.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect, it } from 'vitest';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { searchHistoryTool } from '@/mcp-server/tools/definitions/search-history.tool.js';
import { searchOpeningsTool } from '@/mcp-server/tools/definitions/search-openings.tool.js';
import { explainUnlistedCities } from '@/services/announcements/city-notices.js';
import { buildPlaceTest } from '@/services/announcements/place-filter.js';
import { buildCodeList } from '@/services/reference/code-lists.js';
import { resolveAgency } from '@/services/reference/resolve.js';
import { location, openTo, toAnnouncement } from '../helpers/announcements.js';
import { AGENCIES, useServices } from '../helpers/services.js';
import { dataOf, errorIn, plainText } from '../helpers/tool-result.js';
import { json } from '../helpers/upstream.js';
import { code, codeListBody, sparseAnnouncement } from '../helpers/usajobs-records.js';

const { codeLists, hold, settle } = useServices();

async function resultOf(pending: ReturnType<typeof runToolContract>) {
  const result = await settle(pending);
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}

it('keeps real region constraints and literal commas', () => {
  const yard = { city: 'Washington Navy Yard', state: 'District of Columbia' };
  expect(buildPlaceTest({ city: 'Washington Navy Yard, Washington' })?.(yard)).toBe('fail');
  expect(buildPlaceTest({ city: 'Washington Navy Yard, DC' })?.(yard)).toBe('pass');
  expect(
    buildPlaceTest({ city: 'Naval Medical Center San Diego, Tijuana' })?.({
      city: 'Naval Medical Center, San Diego',
      state: 'California',
    }),
  ).toBe('fail');
  expect(
    buildPlaceTest({ city: 'Panama City, Panama' })?.({
      city: 'Panama City',
      state: 'Florida',
    }),
  ).toBe('fail');
});

it('leaves non-department names alone and keeps ambiguous acronyms unresolved', async () => {
  const result = await resultOf(
    runToolContract(listReferenceTool, {
      topic: 'agencies',
      parent: 'Harbor Lights Administration Department',
    }),
  );
  expect(errorIn(result).data.reason).toBe('unknown_agency');
  const list = buildCodeList(
    [
      { code: 'AA', label: 'First', active: true, acronym: 'DOW' },
      { code: 'BB', label: 'Second', active: true, acronym: 'DOW' },
      { code: 'DD', label: 'Department of Defense', active: true, acronym: 'DOD' },
    ],
    '2026-12-01',
  );
  expect(resolveAgency('DOW', list)).toMatchObject({ resolved: false, ambiguous: true, total: 2 });
});

it.each([
  ['Naval Medical Center San Diego, San Diego', 'Naval Medical Center, San Diego', 'United States'],
  ['Yokosuka Naval Base, Yokosuka', 'Yokosuka Naval Base', 'Japan'],
  ['Camp Zama, Zama', 'Zama, Camp Zama', 'Japan'],
])('keeps repeated words in %s', (city, listed, country) => {
  expect(buildPlaceTest({ city })?.({ city: listed, country })).toBe('pass');
});

it.each([
  ['Portland', 'OR', 'Oregon'],
  ['Washington', 'DC', 'District of Columbia'],
  ['San Juan', 'Puerto Rico', 'Puerto Rico'],
  ['Kansas City', 'Kansas', 'Kansas'],
  ['New York', 'New York', 'New York'],
  ['Port Washington', 'WI', 'Wisconsin'],
  ['Pentagon, Arlington', 'Virginia', 'Virginia'],
  ['Seattle', 'WA, Washington', 'Washington'],
])('keeps both regions for %s', (name, region, state) => {
  for (const first of [', ', ' ']) {
    for (const second of [', ', ' ']) {
      const city = `${name}${first}${region}${second}United States`;
      const judge = buildPlaceTest({ city });
      expect(judge?.({ city: name, state }), city).toBe('pass');
      expect(judge?.({ city: name, state: 'Missouri' }), city).toBe('fail');
      expect(judge?.({ city: name, country: 'Canada' }), city).toBe('fail');
    }
  }
});

it('does not suggest the state and country as a second city when the city is in another state', () => {
  const rows = ['Portland', 'Oregon City'].map((city) =>
    toAnnouncement({ positionlocations: [location(city, 'Maine')] }),
  );
  expect(explainUnlistedCities(rows, { city: 'Portland, Oregon USA' })).toEqual([
    'No announcement here lists the city "portland, oregon usa".',
  ]);
});

it('keeps Oregon attached to Portland when suggesting a list', () => {
  const rows = [
    toAnnouncement({ positionlocations: [location('Portland', 'Oregon')] }),
    toAnnouncement({ positionlocations: [location('Tacoma', 'Washington')] }),
  ];
  expect(explainUnlistedCities(rows, { city: 'Portland, OR USA, Tacoma' })).toContain(
    'For several cities, pass a list: ["portland, or usa","tacoma"].',
  );
});

it.each([
  ['Department of War', true],
  ['U.S. Department of War', false],
  ['War Department', true],
  ['D.O.W.', false],
  ['Defense Dept', false],
] as const)('keeps word results and published names for %s', async (filter, findsSchool) => {
  const school = code({
    Code: 'DD16',
    Value: 'Department of War Education Activity',
    ParentCode: 'DD',
  });
  codeLists.instead = () => json(codeListBody([...AGENCIES, school]));
  const input = { topic: 'agencies' as const, filter };
  const result = await resultOf(runToolContract(listReferenceTool, input));
  expect(result.structuredContent).toMatchObject({
    entries: expect.arrayContaining([
      expect.objectContaining({
        code: 'DD',
        label: 'Department of Defense',
        acronym: 'DOD',
      }),
    ]),
  });
  expect(plainText(result)).toContain('Department of Defense');
  const within = await resultOf(runToolContract(listReferenceTool, { ...input, parent: 'DOW' }));
  expect(within.structuredContent).toMatchObject({
    entries: findsSchool ? [{ code: 'DD16' }] : [],
  });
  if (findsSchool) expect(plainText(result)).toContain(school.Value);
});

it('keeps code order when word matches occur on either side of the department', async () => {
  codeLists.instead = () =>
    json(
      codeListBody([
        ...AGENCIES,
        code({ Code: 'AA01', Value: 'Office of War Department Files' }),
        code({ Code: 'DD16', Value: 'Department of War Education Activity', ParentCode: 'DD' }),
      ]),
    );
  const request = { topic: 'agencies' as const, filter: 'War Department', limit: 1 };
  let cursor: string | undefined;
  for (const expected of ['AA01', 'DD', 'DD16']) {
    const page = await resultOf(runToolContract(listReferenceTool, { ...request, cursor }));
    expect(page.structuredContent).toMatchObject({ totalCount: 3, entries: [{ code: expected }] });
    expect(plainText(page)).toContain(expected);
    cursor = dataOf<{ next_cursor?: string }>(page).next_cursor;
  }
  expect(cursor).toBeUndefined();
});

it('resolves only the corresponding departments by their names in reverse order', () => {
  const list = buildCodeList(
    [
      { code: 'ST', label: 'Department of State', active: true },
      { code: 'TR', label: 'Department of the Treasury', active: true },
      { code: 'NV', label: 'Department of the Navy', active: true },
      { code: 'DD16', label: 'Department of War Education Activity', active: true },
    ],
    '2026-12-01',
  );
  for (const [name, expected] of [
    ['State Department', 'ST'],
    ['U.S. Treasury Dept.', 'TR'],
    ['Navy Department', 'NV'],
    ['DD16', 'DD16'],
    ['Department of War Education Activity', 'DD16'],
  ] as const) {
    expect(resolveAgency(name, list)).toMatchObject({ resolved: true, entry: { code: expected } });
  }
  expect(resolveAgency('Department of War', list)).toMatchObject({ resolved: false });
});

it('applies the same names and city list to both searches', async () => {
  await hold([
    sparseAnnouncement({
      hiringDepartmentCode: 'DD',
      hiringDepartmentName: 'Department of Defense',
      positionlocations: [location('Naval Medical Center, San Diego', 'California')],
      ...openTo('Internal to an agency'),
    }),
    sparseAnnouncement({
      usajobsControlNumber: 900000002,
      hiringDepartmentCode: 'DD',
      hiringDepartmentName: 'Department of Defense',
      positionlocations: [location('Kansas City', 'Missouri')],
      ...openTo('Internal to an agency'),
    }),
  ]);
  const city = ['Naval Medical Center San Diego, San Diego', 'Kansas City Kansas USA'];
  const agencies = ['War Department'];
  const openings = await resultOf(
    runToolContract(searchOpeningsTool, {
      agencies,
      city,
      current_agency: 'DOW',
      targeted_only: true,
    }),
  );
  const history = await resultOf(runToolContract(searchHistoryTool, { agencies, city }));
  for (const result of [openings, history]) {
    expect(result.structuredContent).toMatchObject({
      announcements: [{ control_number: '900000001' }],
      applied: { agencies: ['DD Department of Defense'], city },
    });
    const text = plainText(result);
    expect(text).toContain('900000001');
    expect(text).not.toContain('900000002');
    expect(text).toContain('No announcement here lists the city "kansas city kansas usa".');
    expect(text).not.toContain('lists the city "naval');
    expect(text).toContain('Army');
  }
});
