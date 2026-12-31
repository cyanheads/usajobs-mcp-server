/**
 * @fileoverview Keyword matching and notices across openings, reference, and series recovery.
 * @module tests/tools/keyword-search.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, expect, it } from 'vitest';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { searchOpeningsTool } from '@/mcp-server/tools/definitions/search-openings.tool.js';
import { inSeries } from '../helpers/announcements.js';
import { useServices } from '../helpers/services.js';
import { errorIn, plainText } from '../helpers/tool-result.js';
import { announcement } from '../helpers/usajobs-records.js';

const { hold, settle } = useServices();

async function call(request: ReturnType<typeof runToolContract>) {
  const result = await settle(request);
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}

beforeEach(async () => {
  await hold([
    announcement({ positionTitle: 'Firefighter', ...inSeries('0303') }),
    announcement({
      positionTitle: 'Fire Fighter',
      usajobsControlNumber: 900000002,
      ...inSeries('0303'),
    }),
  ]);
});

it('reports the actual compound, literal OR and series advice in both outputs', async () => {
  for (const [keywords, message] of [
    ['fire fighter AND -"fire fighter"', '"fire fighter" was required'],
    ['firefighter OR nurse', 'separate searches'],
    ['fire fighter GS-0303', 'With "0303" as series instead, 2 match.'],
  ] as const) {
    const result = await call(runToolContract(searchOpeningsTool, { keywords }));
    expect(result.structuredContent).toMatchObject({ notice: expect.stringContaining(message) });
    expect(plainText(result)).toContain(message);
  }
});

it('finds a reference name and ranks matching titles with the same word rules', async () => {
  const name = await call(
    runToolContract(listReferenceTool, { topic: 'series', filter: 'computerscience' }),
  );
  expect(name.structuredContent).toMatchObject({ entries: [{ code: '1550' }] });
  expect(plainText(name)).toContain('Computer Science');
  const result = await call(
    runToolContract(listReferenceTool, { topic: 'series', filter: 'fire fighter' }),
  );
  expect(result.structuredContent).toMatchObject({
    related_series: [{ code: '0303', matches: 2, openings: 2 }],
  });
  expect(plainText(result)).toContain('0303');
  const miss = await call(runToolContract(searchOpeningsTool, { series: ['fire fighter'] }));
  expect(errorIn(miss).data).toMatchObject({
    reason: 'unknown_series',
    candidates: [{ code: '0303' }],
  });
});
