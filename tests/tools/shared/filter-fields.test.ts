/**
 * @fileoverview Tests for the filter inputs that search and history share: what a client is told of
 * each, and where each stops taking text.
 * @module tests/tools/shared/filter-fields.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { filterFields } from '@/mcp-server/tools/shared/filter-fields.js';

const filters = z.object(filterFields);
const LONGEST = 'x'.repeat(200);

const TEXTS = ['keywords', 'pay_plan'] as const;
const GRADES = ['grade_min', 'grade_max'] as const;
const LISTS = ['series', 'agencies', 'states'] as const;

it('are advertised as text or lists of text, each with a limit and a description', () => {
  const { properties = {}, required } = z.toJSONSchema(filters, { io: 'input' });
  const text = { type: 'string', maxLength: 200 };
  const description = expect.stringMatching(/^[A-Z].{20,}\.$/);
  expect(properties).toEqual({
    ...Object.fromEntries([...TEXTS, ...GRADES].map((name) => [name, { ...text, description }])),
    ...Object.fromEntries(
      LISTS.map((name) => [name, { type: 'array', items: text, maxItems: 60, description }]),
    ),
  });
  expect(required).toBeUndefined();
});

describe.each(TEXTS)('%s', (name) => {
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

describe.each(LISTS)('%s', (name) => {
  it('takes 60 members of 200 characters, and no more of either', () => {
    const members = Array.from({ length: 60 }, () => LONGEST);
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

it('take a keyword without a letter or digit for none, and a code without one for a code', () => {
  expect(filters.parse({ keywords: '*', pay_plan: '*', series: '*' })).toEqual({
    pay_plan: '*',
    series: ['*'],
  });
});
