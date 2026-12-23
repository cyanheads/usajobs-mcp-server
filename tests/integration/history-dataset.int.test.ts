/**
 * @fileoverview Tests for what `usajobs_search_history` says about the SQL tables of its result,
 * with the real engine behind it.
 * @module tests/integration/history-dataset.int.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { expect, it } from 'vitest';
import { searchHistoryTool } from '@/mcp-server/tools/definitions/search-history.tool.js';
import { inSeries } from '../helpers/announcements.js';
import { useCanvas } from '../helpers/canvas.js';
import { useServices } from '../helpers/services.js';
import { dataOf, leavesOf, plainText } from '../helpers/tool-result.js';
import { announcement, sparseAnnouncement } from '../helpers/usajobs-records.js';

const { archive } = useServices();
const canvas = useCanvas();

type Data = z.infer<typeof searchHistoryTool.output> & { notice?: string; totalCount: number };

it('names the tables on both surfaces, after all else there is to say', async () => {
  archive.records = [
    announcement({ usajobsControlNumber: 1, ...inSeries('1360') }),
    announcement({ usajobsControlNumber: 2, ...inSeries('1360'), positionTitle: 'Moon Clerk' }),
  ];

  const result = await canvas.callWithUpstream(searchHistoryTool, {
    series: ['1360'],
    opened_from: '2016-01-01',
    keywords: 'moon',
  });

  const { dataset, notice } = dataOf<Data>(result);
  if (!dataset) throw new Error('No dataset');
  expect(notice).toBe(
    `Announcements before 2017 are stray records. Most announcements that closed before March 2017 are missing, so counts for earlier months and for 2017 as a whole are too low; from March 2017 on they are reliable. The one match is staged as ${dataset.name}. Call usajobs_dataframe_describe with it for the columns, then usajobs_dataframe_query.`,
  );
  const printed = plainText(result);
  expect(printed).toContain(`- SQL dataset: ${dataset.name} | Tables: `);
  for (const [path, value] of leavesOf(dataset)) expect(printed, path).toContain(String(value));
  expect(printed).toContain(`${dataset.name}_announcements (1 rows)`);
  expect(printed).toContain(`${dataset.name}_locations (2 rows)`);
});

it('has them for the whole government over a few days', async () => {
  archive.records = [
    announcement({ usajobsControlNumber: 1, positionOpenDate: '2025-12-31' }),
    announcement({ usajobsControlNumber: 2, positionOpenDate: '2026-01-01', ...inSeries('0610') }),
  ];

  const { dataset } = dataOf<Data>(
    await canvas.callWithUpstream(searchHistoryTool, {
      opened_from: '2025-12-31',
      opened_to: '2026-01-01',
    }),
  );

  expect(dataset?.tables).toContainEqual({ name: `${dataset?.name}_announcements`, rows: 2 });
});

it('has no tables for a scope that was only counted', async () => {
  archive.thin = true;
  archive.records = Array.from({ length: 10_001 }, (_, index) =>
    sparseAnnouncement({ usajobsControlNumber: 1 + index, ...inSeries('1360') }),
  );

  const data = dataOf<Data>(
    await canvas.callWithUpstream(searchHistoryTool, {
      series: ['1360'],
      opened_from: '2026-01-01',
    }),
  );

  expect(data).toMatchObject({ status: 'too_broad', totalCount: 10_001 });
  expect(data).not.toHaveProperty('dataset');
  expect(data.notice).not.toContain('staged');
  expect(await canvas.tables()).toBeUndefined();
});
