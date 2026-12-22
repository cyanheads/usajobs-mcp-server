/**
 * @fileoverview Tests for a server whose SQL engine can't be loaded, as on a platform it has no
 * build for. In a file of its own, since a process loads the engine once.
 * @module tests/tools/no-sql-engine.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { dataframeDescribeTool } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeDropTool } from '@/mcp-server/tools/definitions/dataframe-drop.tool.js';
import { dataframeQueryTool } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { searchHistoryTool } from '@/mcp-server/tools/definitions/search-history.tool.js';
import { inSeries } from '../helpers/announcements.js';
import { sqlErrorIn, useCanvas } from '../helpers/canvas.js';
import { useServices } from '../helpers/services.js';
import { dataOf } from '../helpers/tool-result.js';
import { announcement } from '../helpers/usajobs-records.js';

// The engine picks its build by this when it is first needed.
const arch = Object.getOwnPropertyDescriptor(process, 'arch');
beforeAll(() => {
  Object.defineProperty(process, 'arch', { ...arch, value: 'abacus' });
});
afterAll(() => {
  if (arch) Object.defineProperty(process, 'arch', arch);
});

const { archive } = useServices();
const canvas = useCanvas();

it('answers a history search whole, and says that there are no tables', async () => {
  archive.records = [1, 2].map((usajobsControlNumber) =>
    announcement({ usajobsControlNumber, ...inSeries('1360') }),
  );

  for (let time = 0; time < 2; time++) {
    const result = await canvas.callWithUpstream(searchHistoryTool, { series: ['1360'] });

    const data = dataOf<z.infer<typeof searchHistoryTool.output> & { notice?: string }>(result);
    expect(data).toMatchObject({ status: 'complete', announcements: { length: 2 } });
    expect(data.dataset).toBeUndefined();
    expect(data.notice).toContain(
      'SQL tables could not be staged for this result; the summary and rows are complete.',
    );
  }
});

it('finds no dataset with the SQL tools', async () => {
  const name = 'df_AAAAAAAAAA';

  for (const result of [
    await canvas.call(dataframeDescribeTool, { dataset: name }),
    await canvas.call(dataframeQueryTool, { sql: 'SELECT 1' }),
  ]) {
    expect(sqlErrorIn(result).data.reason).toBe('dataset_not_found');
  }
  expect(dataOf(await canvas.call(dataframeDropTool, { dataset: name }))).toEqual({
    dataset: name,
    dropped: false,
  });
});
