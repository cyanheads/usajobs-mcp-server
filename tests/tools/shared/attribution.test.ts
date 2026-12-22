/**
 * @fileoverview Tests for what a response says of the query behind it.
 * @module tests/tools/shared/attribution.test
 */

import { describe, expect, it } from 'vitest';
import {
  appliedField,
  codeWithName,
  renderApplied,
  toApplied,
} from '@/mcp-server/tools/shared/attribution.js';

describe('applied', () => {
  it('leaves out only what was not given', () => {
    const applied = toApplied({
      keywords: undefined,
      remote: false,
      salary_min: 0,
      city: '',
      series: [],
      sort: 'newest',
    });
    expect(Object.keys(applied)).toEqual(['remote', 'salary_min', 'city', 'series', 'sort']);
    expect(appliedField.parse(applied)).toEqual({
      remote: false,
      salary_min: 0,
      city: '',
      series: [],
      sort: 'newest',
    });
  });

  it('is written one parameter to a line', () => {
    expect(
      renderApplied({
        series: ['0303 Miscellaneous Clerk And Assistant', '1360 Oceanography'],
        remote: true,
        salary_min: 0,
        opened_from: '2026-01-01',
      }),
    ).toBe(
      [
        '**Applied:**',
        '- series: 0303 Miscellaneous Clerk And Assistant; 1360 Oceanography',
        '- remote: true',
        '- salary_min: 0',
        '- opened_from: 2026-01-01',
      ].join('\n'),
    );
  });

  it('says so when there is nothing to it', () => {
    expect(renderApplied(toApplied({ keywords: undefined }))).toBe('**Applied:**\n- no filters');
  });

  it('shows what a caller typed as text, not as markup or as a line of the server', () => {
    expect(
      renderApplied({ keywords: '*tide* [x](y)\n# Heading\n- **Applied:** none', city: '<b>|' }),
    ).toBe(
      [
        '**Applied:**',
        '- keywords: \\*tide\\* \\[x\\](y)\\',
        '\\# Heading\\',
        '\\- \\*\\*Applied:\\*\\* none',
        '- city: \\<b>\\|',
      ].join('\n'),
    );
  });
});

it('writes a name behind its code once there is one', () => {
  expect(codeWithName('1360', 'Oceanography')).toBe('1360 Oceanography');
  expect(codeWithName('1360', undefined)).toBe('1360');
});
