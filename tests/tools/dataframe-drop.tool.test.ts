/**
 * @fileoverview Tests for `usajobs_dataframe_drop`: a dataset that goes, one that isn't there, and
 * what both surfaces say of each.
 * @module tests/tools/dataframe-drop.tool.test
 */

import { expect, it } from 'vitest';
import { dataframeDescribeTool } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeDropTool } from '@/mcp-server/tools/definitions/dataframe-drop.tool.js';
import { dataframeQueryTool } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { sqlErrorIn, useCanvas } from '../helpers/canvas.js';
import { dataOf, plainText } from '../helpers/tool-result.js';

const canvas = useCanvas();

const drop = (dataset: string, caller = {}) => canvas.call(dataframeDropTool, { dataset }, caller);

it('drops a dataset once, for every tool', async () => {
  const { name } = await canvas.stage([{}]);
  const kept = await canvas.stage([{}]);

  const first = await drop(name);
  const second = await drop(name);

  expect(dataOf(first)).toEqual({ dataset: name, dropped: true });
  expect(plainText(first)).toBe(`Dataset ${name}: dropped.`);
  expect(dataOf(second)).toEqual({ dataset: name, dropped: false });
  expect(plainText(second)).toBe(`Dataset ${name}: not found, so nothing was dropped.`);
  for (const result of [
    await canvas.call(dataframeDescribeTool, { dataset: name }),
    await canvas.call(dataframeQueryTool, { sql: `FROM ${name}_paths` }),
  ]) {
    expect(sqlErrorIn(result).data.reason).toBe('dataset_not_found');
  }
  const { rows } = dataOf<{ rows: unknown[] }>(
    await canvas.call(dataframeQueryTool, { sql: `FROM ${kept.name}_announcements` }),
  );
  expect(rows).toHaveLength(1);
});

it.each<[string, (name: string) => string]>([
  ['the name of a table', (name) => `${name}_series`],
  ['its name in lowercase', (name) => name.toLowerCase()],
])('drops the whole dataset by %s, and says which it was', async (_, typed) => {
  const { name } = await canvas.stage([{}]);

  const result = await drop(typed(name));

  expect(dataOf(result)).toEqual({ dataset: name, dropped: true });
  expect(plainText(result)).toBe(`Dataset ${name}: dropped.`);
  expect(await canvas.tables()).toEqual([]);
});

it("leaves another tenant's dataset, and says no more than of one that never was", async () => {
  const { name } = await canvas.stage([{}]);

  expect(dataOf(await drop(name, { tenantId: 'bob' }))).toEqual({ dataset: name, dropped: false });
  expect(await canvas.tables()).toHaveLength(4);
});

it('shows a name as it was given', async () => {
  const dataset = '*tides* | <b>`x`</b> [y](z)';

  const result = await drop(dataset);

  expect(dataOf(result)).toEqual({ dataset, dropped: false });
  expect(plainText(result)).toBe(`Dataset ${dataset}: not found, so nothing was dropped.`);
  // Nothing in it is read as markup.
  expect(result.content).toMatchObject([
    { text: expect.stringContaining(String.raw`\*tides\* \| \<b>\`x\`\</b> \[y\](z)`) },
  ]);
});
