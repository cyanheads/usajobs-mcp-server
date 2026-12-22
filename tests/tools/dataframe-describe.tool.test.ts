/**
 * @fileoverview Tests for `usajobs_dataframe_describe`: a dataset on both surfaces, columns that
 * can be queried as they are described, and one answer for every name that finds nothing.
 * @module tests/tools/dataframe-describe.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it, vi } from 'vitest';
import { dataframeDescribeTool } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeQueryTool } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { useCanvas } from '../helpers/canvas.js';
import { tablesIn } from '../helpers/markdown-table.js';
import { HOUR, NOON } from '../helpers/openings.js';
import { dataOf, errorIn, leavesOf, plainText } from '../helpers/tool-result.js';
import { announcement } from '../helpers/usajobs-records.js';

const canvas = useCanvas();

type Data = z.infer<typeof dataframeDescribeTool.output> & { source: string };

const describeIt = (dataset: string, caller = {}) =>
  canvas.call(dataframeDescribeTool, { dataset }, caller);

it('says the same on both surfaces', async () => {
  const scope = {
    series: ['1360 Oceanography', '0303 Clerk | *Assistant*'],
    keywords: 'tide <b>tables</b>',
    salary_min: 50_000,
    current: true,
  };
  const { name } = await canvas.stage([announcement(), {}], { scope });

  const result = await describeIt(name);

  const data = dataOf<Data>(result);
  expect(data).toMatchObject({
    dataset: name,
    created_at: '2026-12-22T17:00:00.000Z',
    expires_at: '2026-12-22T23:00:00.000Z',
    retrieved_at: '2026-12-22T16:58:30.000Z',
    scope,
    source:
      'USAJOBS (https://www.usajobs.gov), US Office of Personnel Management. Unofficial service, not endorsed by OPM.',
  });
  expect(data.tables.map((table) => [table.name, table.row_count, table.columns.length])).toEqual([
    [`${name}_announcements`, 2, 38],
    [`${name}_locations`, 2, 4],
    [`${name}_paths`, 2, 3],
    [`${name}_series`, 2, 3],
  ]);
  const text = plainText(result);
  for (const [path, value] of leavesOf(data)) {
    expect(text, path).toContain(String(value));
  }
  const raw = result.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
  expect(tablesIn(raw)).toEqual(
    data.tables.map(({ columns }) => [
      ['Column', 'Type', 'Description'],
      ...columns.map(({ description, name: column, type }) => [column, type, description]),
    ]),
  );
});

it('describes columns that SQL can use as they are written', async () => {
  const { name } = await canvas.stage([announcement()]);
  const { tables } = dataOf<Data>(await describeIt(name));

  for (const table of tables) {
    const list = table.columns.map((column) => `typeof(${column.name}) AS ${column.name}`);
    const { structuredContent } = await canvas.call(dataframeQueryTool, {
      sql: `SELECT ${list.join(', ')} FROM ${table.name} LIMIT 1`,
    });
    expect(structuredContent).toMatchObject({
      rows: [Object.fromEntries(table.columns.map((column) => [column.name, column.type]))],
    });
  }
});

it('takes the name of a table, in any case', async () => {
  const { name } = await canvas.stage([{}]);

  const result = await describeIt(`${name.toLowerCase()}_locations`);

  expect(dataOf<Data>(result)).toMatchObject({ dataset: name, tables: { length: 4 } });
});

describe('a name that finds nothing', () => {
  it('gets one answer, whatever the reason', async () => {
    const { name } = await canvas.stage([{}]);
    const near = name.slice(0, -1) + (name.endsWith('A') ? 'B' : 'A');
    const answerTo = async (dataset: string, caller = {}) => {
      const { code, data, message } = errorIn(await describeIt(dataset, caller));
      expect(message).toBe(`There is no dataset "${dataset}".`);
      return { code, data };
    };

    const answers = [
      await answerTo('tides'),
      await answerTo(''),
      await answerTo(near),
      await answerTo(name, { tenantId: 'bob' }),
    ];
    vi.setSystemTime(NOON + 6 * HOUR);
    answers.push(await answerTo(name));

    for (const answer of answers) {
      expect(answer).toEqual({
        code: JsonRpcErrorCode.NotFound,
        data: {
          reason: 'dataset_not_found',
          retryable: false,
          recovery: { hint: dataframeDescribeTool.errors?.[0]?.recovery },
        },
      });
    }
  });

  it('may be as odd as it likes, up to 100 characters', async () => {
    const odd = `"; DROP TABLE x; -- | *b* <i>\n${'x'.repeat(70)}`;
    expect(odd).toHaveLength(100);

    expect((await describeIt(odd)).structuredContent).toMatchObject({
      error: { data: { reason: 'dataset_not_found' }, message: `There is no dataset "${odd}".` },
    });
    expect((await describeIt(`${odd}x`)).structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams },
    });
  });
});
