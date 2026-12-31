/**
 * @fileoverview Suggestions when one opening filter hides otherwise matching jobs.
 * @module tests/services/openings/opening-advice.test
 */

import { expect, it } from 'vitest';
import { searchOpenings } from '@/services/openings/search-openings.js';
import { NAMES, openTo, toAnnouncement } from '../../helpers/announcements.js';

const base = { isScoped: true, limit: 10, today: '2026-12-22', names: NAMES };

it('counts matches without the phrase even when no text contained it', () => {
  const result = searchOpenings({
    ...base,
    rows: [],
    query: { sort: 'newest', country: 'USA', series: ['0800'] },
    withoutPhrase: () => 4,
  });
  expect(result.notices.join(' ')).toContain('Without text_phrase, 4 match');
  expect(result.notices.join(' ')).not.toContain('lists that country');
  expect(result.notices.join(' ')).toContain('Other series and agencies were not checked.');
});

it.each(['QX', 'OT', 'LL', 'JL', 'EOP', undefined])(
  'limits employer suggestions to actual departments (%s)',
  (parent) => {
    const record = toAnnouncement({
      ...openTo('Internal to an agency'),
      hiringDepartmentCode: parent ?? 'QX',
      hiringAgencyCode: 'QXHB',
    });
    const result = searchOpenings({
      ...base,
      rows: [record],
      query: { sort: 'newest', current_agency: { agencyCode: 'QXTB', parent } },
    });
    expect(result.total).toBe(0);
    expect(result.notices.join(' ').includes('1 more internal announcement')).toBe(parent === 'QX');
  },
);
