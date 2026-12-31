/**
 * @fileoverview Checks opening-only grade and hiring path filters across both result formats.
 * @module tests/tools/opening-filters.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { searchOpeningsTool } from '@/mcp-server/tools/definitions/search-openings.tool.js';
import { openTo } from '../helpers/announcements.js';
import { useServices } from '../helpers/services.js';
import { dataOf, errorIn, plainText } from '../helpers/tool-result.js';
import { type AnnouncementRecord, announcement } from '../helpers/usajobs-records.js';

const { hold, settle } = useServices();
type Data = z.infer<typeof searchOpeningsTool.output> & {
  totalCount: number;
  applied: Record<string, unknown>;
  notice?: string;
};

async function call(filters: z.input<typeof searchOpeningsTool.input>) {
  const result = await settle(runToolContract(searchOpeningsTool, filters));
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}

const list = (...records: Partial<AnnouncementRecord>[]) =>
  hold(records.map((record, i) => announcement({ usajobsControlNumber: 100 - i, ...record })));

describe('promotion_min', () => {
  it('compares the reachable grade independently of the hiring range and pages the matches', async () => {
    await list(
      {
        minimumGrade: '05',
        maximumGrade: '07',
        promotionPotential: 'GS11',
        disableAppyOnline: 'Y',
      },
      { minimumGrade: '07', maximumGrade: '12', promotionPotential: 'None' },
      { minimumGrade: '05', maximumGrade: '07', promotionPotential: 'NA' },
      { minimumGrade: '09', maximumGrade: '12', promotionPotential: '13' },
      { minimumGrade: '05', maximumGrade: '07', payScale: 'WG' },
    );
    const filters = { grade_max: '7', promotion_min: '11', limit: 1 };
    const result = await call(filters);
    const page = dataOf<Data>(result);
    expect(page).toMatchObject({
      announcements: [{ control_number: '100', apply_on_usajobs: false }],
      applied: { pay_plan: 'GS', grade_max: '7', promotion_min: '11' },
      totalCount: 2,
      could_not_compare: { grade: 1 },
    });
    expect(plainText(result)).toContain('promotion_min');
    expect(plainText(result)).toContain('USAJOBS application enabled: no');
    expect(page.next_cursor).toBeTruthy();
    const next = dataOf<Data>(await call({ ...filters, cursor: page.next_cursor }));
    expect(next.announcements.map((a) => a.control_number)).toEqual(['99']);
    expect(
      errorIn(await call({ ...filters, promotion_min: '12', cursor: page.next_cursor })),
    ).toMatchObject({ data: { reason: 'invalid_cursor' } });
  });

  it('resolves explicit pay plans, unknown grades and contradictory inputs', async () => {
    await list(
      { promotionPotential: 'WG12', payScale: 'WG' },
      { maximumGrade: null, promotionPotential: 'No' },
    );
    expect(dataOf<Data>(await call({ promotion_min: 'WG-12' })).totalCount).toBe(1);
    const none = dataOf<Data>(await call({ promotion_min: 'GS-15' }));
    expect(none.totalCount).toBe(0);
    expect(none.could_not_compare?.grade).toBe(1);
    expect(none.notice).toContain('Without promotion_min, 2 match');
    expect(errorIn(await call({ promotion_min: 'WG-12', grade_min: 'GS-05' }))).toMatchObject({
      data: { reason: 'mixed_pay_plans' },
    });
    expect((await call({ promotion_min: '11-12' })).isError).toBe(true);
  });
});

describe('department-wide internal postings', () => {
  it('counts only the additional jobs and leaves the page and path breakdown alone', async () => {
    const internal = openTo('Internal to an agency');
    await list(
      { ...internal },
      { ...internal, hiringAgencyCode: 'QXHB' },
      { ...internal, hiringAgencyCode: 'QX' },
      { ...openTo('Internal to an agency', 'Veterans'), hiringAgencyCode: 'QXHB' },
      { ...internal, hiringAgencyCode: 'QXHB', maximumGrade: '03', promotionPotential: 'No' },
      { ...internal, hiringDepartmentCode: 'NV', hiringAgencyCode: 'NV11' },
    );
    const input = { targeted_only: true, hiring_paths: ['vet'], promotion_min: '11', limit: 1 };
    const result = await call({ ...input, current_agency: 'BIT' });
    const first = dataOf<Data>(result);
    expect(first).toMatchObject({ totalCount: 2, limited_to_others: { count: 3 } });
    expect(first.notice).toContain('2 more internal announcements');
    expect(plainText(result)).toContain('QX');
    const next = dataOf<Data>(
      await call({ ...input, current_agency: 'BIT', cursor: first.next_cursor }),
    );
    expect(next.notice ?? '').not.toContain('internal announcements');
    const department = dataOf<Data>(await call({ ...input, current_agency: 'QX' }));
    expect(department.totalCount).toBe(4);
    expect(department.notice ?? '').not.toContain('internal announcements');
  });
});
