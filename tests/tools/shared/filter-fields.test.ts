/**
 * @fileoverview Tests for the filter inputs that search and history share: what a client is told of
 * each, and where each stops taking text.
 * @module tests/tools/shared/filter-fields.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { filterFields } from '@/mcp-server/tools/shared/filter-fields.js';
import {
  APPOINTMENT_TYPES,
  CLEARANCES,
  SHORTENED_CLEARANCES,
  STATUSES,
  WORK_SCHEDULES,
} from '@/services/announcements/filters.js';
import { HIRING_PATH_ALIASES, HIRING_PATHS } from '@/services/reference/hiring-paths.js';
import { US_STATES } from '@/services/reference/us-states.js';

const filters = z.object(filterFields);
const LONGEST = 'x'.repeat(200);

const TEXTS = ['keywords', 'pay_plan'] as const;
const GRADES = ['grade_min', 'grade_max'] as const;
const LISTS = ['series', 'agencies', 'states'] as const;

it('are advertised as text, lists of text, or either, each with a limit and a description', () => {
  const { properties = {}, required } = z.toJSONSchema(filters, { io: 'input' });
  const text = { type: 'string', maxLength: 200 };
  const list = { type: 'array', items: text, maxItems: 60 };
  const description = expect.stringMatching(/^[A-Z].{20,}\.$/);
  expect(properties).toEqual({
    ...Object.fromEntries([...TEXTS, ...GRADES].map((name) => [name, { ...text, description }])),
    ...Object.fromEntries(LISTS.map((name) => [name, { ...list, description }])),
    city: { anyOf: [text, list], description },
  });
  expect(required).toBeUndefined();
});

describe.each([...TEXTS, 'city'] as const)('%s', (name) => {
  it('takes text of 200 characters and no more', () => {
    expect(filters.parse({ [name]: ` ${LONGEST} ` })).toEqual({ [name]: LONGEST });
    expect(filters.safeParse({ [name]: `${LONGEST}x` }).error?.issues).toMatchObject([
      { path: [name], code: 'too_big', maximum: 200 },
    ]);
  });
});

describe.each(GRADES)('%s', (name) => {
  it('takes one grade as it is typed, and nothing else', () => {
    expect(filters.parse({ [name]: ' wg-10 ' })).toEqual({ [name]: 'wg-10' });
    expect(filters.parse({ [name]: ' ' })).toEqual({});
    for (const text of ['-', '12-13', LONGEST]) {
      expect(filters.safeParse({ [name]: text }).error?.issues).toMatchObject([
        {
          path: [name],
          message: expect.stringContaining('grade_min and the highest in grade_max'),
        },
      ]);
    }
  });
});

describe.each([...LISTS, 'city'] as const)('%s', (name) => {
  it('takes 60 members of 200 characters, and no more of either', () => {
    const members = Array.from({ length: 60 }, (_, index) => LONGEST.slice(2) + (index + 10));
    expect(filters.parse({ [name]: members })).toEqual({ [name]: members });
    expect(filters.parse({ [name]: JSON.stringify(members) })).toEqual({ [name]: members });
    expect(filters.safeParse({ [name]: [...members, 'x'] }).error?.issues).toMatchObject([
      { path: [name], code: 'too_big', maximum: 60 },
    ]);
    expect(filters.safeParse({ [name]: ['x', `${LONGEST}x`] }).error?.issues).toMatchObject([
      { path: [name, 1], code: 'too_big', maximum: 200 },
    ]);
  });
});

it('take a lone * for no words, and for a code where a code belongs', () => {
  expect(filters.parse({ keywords: '*', city: '*', pay_plan: '*', series: '*' })).toEqual({
    pay_plan: '*',
    series: ['*'],
  });
});

it('refuse words without a letter or digit', () => {
  const { issues } = filters.safeParse({ keywords: '***', city: ['Astoria', '?!'] }).error ?? {};
  expect(issues).toMatchObject([
    { path: ['keywords'], message: expect.stringContaining('no letter or digit') },
    { path: ['city', 1], message: expect.stringContaining('no letter or digit') },
  ]);
});

it.each<[string, readonly string[]]>([
  ['states', US_STATES.flatMap(({ aliases = [], code, label }) => [code, label, ...aliases])],
  ['hiring_paths', HIRING_PATHS.flatMap(({ code, label }) => [code, label])],
  ['hiring_paths, by another name', HIRING_PATH_ALIASES.map(([name]) => name)],
  ['appointment_types', APPOINTMENT_TYPES],
  ['work_schedules', WORK_SCHEDULES],
  ['clearances', [...CLEARANCES, ...SHORTENED_CLEARANCES.flat()]],
  ['statuses', STATUSES],
])('have no semicolon in a value of %s, since text is split there', (_, names) => {
  expect(names.length).toBeGreaterThan(5);
  expect(names.filter((name) => name.includes(';'))).toEqual([]);
});
