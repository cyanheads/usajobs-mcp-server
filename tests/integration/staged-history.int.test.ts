/**
 * @fileoverview Tests for the way from a history search to SQL over what it found: the dataset it
 * names, looked at and queried by that name, through the tools and services of a whole server.
 * @module tests/integration/staged-history.int.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { expect, it } from 'vitest';
import { dataframeDescribeTool } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeQueryTool } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { searchHistoryTool } from '@/mcp-server/tools/definitions/search-history.tool.js';
import { inSeries, openTo } from '../helpers/announcements.js';
import { useCanvas } from '../helpers/canvas.js';
import { useServices } from '../helpers/services.js';
import { dataOf } from '../helpers/tool-result.js';
import { announcement, sparseAnnouncement } from '../helpers/usajobs-records.js';

const { archive } = useServices();
const canvas = useCanvas();

type History = z.infer<typeof searchHistoryTool.output> & {
  applied: Record<string, unknown>;
  notice?: string;
  retrieved_at: string;
};
type Described = z.infer<typeof dataframeDescribeTool.output>;
type Queried = z.infer<typeof dataframeQueryTool.output> & { retrieved_at?: string };

const search = async (input: Record<string, unknown>) =>
  dataOf<History>(await canvas.callWithUpstream(searchHistoryTool, input));

it('leads from a search to its rows in SQL, by the name it gave', async () => {
  const opened = (positionOpenDate: string, number: number) =>
    announcement({
      usajobsControlNumber: number,
      positionOpenDate,
      ...inSeries('1360'),
      ...openTo(number === 3 ? 'Veterans' : 'The public'),
      ...(number === 4 && { positionOpeningStatus: 'Job canceled' }),
    });
  archive.records = [
    opened('2025-03-03', 1),
    opened('2025-11-10', 2),
    opened('2026-02-02', 3),
    opened('2026-05-05', 4),
    announcement({ usajobsControlNumber: 5, positionOpenDate: '2026-05-06', ...inSeries('0303') }),
  ];

  const found = await search({ series: ['1360'], opened_from: '2025-01-01', limit: 2 });

  const { dataset } = found;
  if (!dataset) throw new Error('No dataset');
  expect(found.announcements).toHaveLength(2);
  expect(dataset.tables).toEqual([
    { name: `${dataset.name}_announcements`, rows: 4 },
    { name: `${dataset.name}_locations`, rows: 8 },
    { name: `${dataset.name}_paths`, rows: 4 },
    { name: `${dataset.name}_series`, rows: 4 },
  ]);
  expect(found.notice).toContain(`All 4 matches are staged as ${dataset.name}.`);

  const described = dataOf<Described>(
    await canvas.call(dataframeDescribeTool, { dataset: dataset.name }),
  );
  expect(described).toMatchObject({
    dataset: dataset.name,
    expires_at: dataset.expires_at,
    retrieved_at: found.retrieved_at,
    scope: found.applied,
  });

  const queried = dataOf<Queried>(
    await canvas.call(dataframeQueryTool, {
      sql: `SELECT open_year AS year, count(*)::INTEGER AS announcements, count(*) FILTER (open_to_public)::INTEGER AS open_to_public, count(*) FILTER (canceled)::INTEGER AS canceled FROM ${dataset.name}_announcements GROUP BY ALL ORDER BY ALL`,
    }),
  );
  expect(queried.rows).toEqual([
    { year: 2025, announcements: 2, open_to_public: 2, canceled: 0 },
    { year: 2026, announcements: 2, open_to_public: 1, canceled: 1 },
  ]);
  expect(found.by_year).toMatchObject(queried.rows);
  expect(queried.retrieved_at).toBe(found.retrieved_at);

  // The next page is of the same matches, which are staged already.
  const next = await search({
    series: ['1360'],
    opened_from: '2025-01-01',
    limit: 2,
    cursor: found.next_cursor,
  });
  expect(next.announcements).toHaveLength(2);
  expect(next.dataset).toBeUndefined();
  expect(await canvas.tables()).toHaveLength(4);
});

it('stages nothing for a search without a match', async () => {
  archive.records = [];

  const found = await search({ series: ['1360'] });

  expect(found).toMatchObject({ status: 'complete', announcements: [] });
  expect(found.dataset).toBeUndefined();
  expect(await canvas.tables()).toBeUndefined();
});

it('stages NULL open_to_public for no-group records and matches by_year.groups_not_published', async () => {
  archive.records = [
    // Shape of VA 2018 record 497093100: hiringpaths null, serviceType/closingType/promotionPotential null.
    sparseAnnouncement({
      usajobsControlNumber: 497093100,
      positionTitle: 'Advanced Medical Support Assistant',
      hiringAgencyCode: 'QXTB',
      hiringAgencyName: 'Bureau of Imaginary Tides',
      positionOpenDate: '2018-04-17',
      positionCloseDate: '2018-05-02',
      positionOpeningStatus: 'Candidate selected',
      ...inSeries('1360'),
      hiringpaths: null,
    }),
    announcement({
      usajobsControlNumber: 497093101,
      positionOpenDate: '2018-04-18',
      ...inSeries('1360'),
      ...openTo('Veterans'),
    }),
    announcement({
      usajobsControlNumber: 497093102,
      positionOpenDate: '2018-04-19',
      ...inSeries('1360'),
      ...openTo('The public'),
    }),
  ];

  const found = await search({
    series: ['1360'],
    opened_from: '2018-01-01',
    opened_to: '2018-12-31',
  });

  const { dataset } = found;
  if (!dataset) throw new Error('No dataset');
  expect(found.by_year).toMatchObject([
    { year: 2018, announcements: 3, open_to_public: 1, groups_not_published: 1 },
  ]);

  const byRow = dataOf<Queried>(
    await canvas.call(dataframeQueryTool, {
      sql: `SELECT control_number, open_to_public FROM ${dataset.name}_announcements ORDER BY control_number`,
    }),
  );
  expect(byRow.rows).toEqual([
    { control_number: '497093100', open_to_public: null },
    { control_number: '497093101', open_to_public: false },
    { control_number: '497093102', open_to_public: true },
  ]);

  const counts = dataOf<Queried>(
    await canvas.call(dataframeQueryTool, {
      sql: `SELECT count(*) FILTER (WHERE open_to_public)::INTEGER AS to_public, count(*) FILTER (WHERE NOT open_to_public)::INTEGER AS to_others, count(*) FILTER (WHERE open_to_public IS NULL)::INTEGER AS groups_not_published FROM ${dataset.name}_announcements`,
    }),
  );
  expect(counts.rows).toEqual([{ to_public: 1, to_others: 1, groups_not_published: 1 }]);

  const described = dataOf<Described>(
    await canvas.call(dataframeDescribeTool, { dataset: dataset.name }),
  );
  const announcementsCols = described.tables.find((t) =>
    t.name.endsWith('_announcements'),
  )?.columns;
  const pathsCols = described.tables.find((t) => t.name.endsWith('_paths'))?.columns;
  expect(announcementsCols?.find((c) => c.name === 'open_to_public')?.description).toContain(
    'NULL',
  );
  expect(announcementsCols?.find((c) => c.name === 'service_type')?.description).toContain('2018');
  expect(pathsCols?.find((c) => c.name === 'path')?.description).toContain('May 2018');
});
