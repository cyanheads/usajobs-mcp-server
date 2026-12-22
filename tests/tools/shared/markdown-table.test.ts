/**
 * @fileoverview Tests for lists of records as Markdown tables.
 * @module tests/tools/shared/markdown-table.test
 */

import { expect, it } from 'vitest';
import { renderTable } from '@/mcp-server/tools/shared/markdown-table.js';
import { tablesIn } from '../../helpers/markdown-table.js';

interface Tide {
  harbor?: string;
  height?: number;
}

const columns = {
  Harbor: ({ harbor }: Tide) => harbor,
  'Height in feet': ({ height }: Tide) => height,
};

it('has a title, the headings, and a row for each record in the order given', () => {
  const tides = [
    { harbor: 'Newport', height: 8.5 },
    { harbor: 'Astoria', height: 9 },
  ];
  expect(renderTable('Tides (2 of 7)', tides, columns)).toBe(
    [
      '**Tides (2 of 7)**',
      '',
      '| Harbor | Height in feet |',
      '| --- | --- |',
      '| Newport | 8.5 |',
      '| Astoria | 9 |',
    ].join('\n'),
  );
});

it('leaves the cell of a missing value blank, and not that of a zero', () => {
  const tides = [{ height: 0 }, { harbor: 'Astoria' }, {}];
  expect(tablesIn(renderTable('Tides', tides, columns))).toEqual([
    [
      ['Harbor', 'Height in feet'],
      ['', '0'],
      ['Astoria', ''],
      ['', ''],
    ],
  ]);
});

it('says so when there are no records', () => {
  expect(renderTable('Tides', [], columns)).toBe('**Tides:** none');
});

it.each([
  'a | b',
  '|',
  'a \\| b',
  '*a* [b](c) `d`',
  '<b>x</b>',
  '&amp; &#124;',
  ' edges ',
  '---',
  '\\',
  'one\n| two |',
])('keeps %j in its cell as it is', (harbor) => {
  const [table] = tablesIn(renderTable('Tides', [{ harbor, height: 1 }], columns));
  expect(table).toEqual([
    ['Harbor', 'Height in feet'],
    [harbor, '1'],
  ]);
});
