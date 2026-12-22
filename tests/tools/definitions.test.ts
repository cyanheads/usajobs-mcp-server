/**
 * @fileoverview Tests for the tool list under every combination of gates: what is offered, what
 * is not and why, and that nothing a client reads names a tool it wasn't given.
 * @module tests/tools/definitions.test
 */

import { existsSync } from 'node:fs';
import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { buildInstructions } from '@/mcp-server/server-instructions.js';
import { buildToolDefinitions } from '@/mcp-server/tools/definitions/index.js';

type Definition = ReturnType<typeof buildToolDefinitions>[number];

/** What the framework has instead of a tool that is turned off. It doesn't register those. */
const turnedOff = (definition: Definition) =>
  (definition as { __mcpDisabled?: { hint?: string; reason: string } }).__mcpDisabled;

const ALWAYS = [
  'usajobs_search_openings',
  'usajobs_get_announcement',
  'usajobs_search_history',
  'usajobs_list_reference',
];
const DESCRIBE = 'usajobs_dataframe_describe';
const QUERY = 'usajobs_dataframe_query';
const DROP = 'usajobs_dataframe_drop';

const BOTH = [true, false];
const COMBINATIONS = BOTH.flatMap((canvas) =>
  BOTH.flatMap((dataframeDrop) =>
    BOTH.map((clampLimits) => ({ canvas, clampLimits, dataframeDrop })),
  ),
);

describe.each(COMBINATIONS)(
  'with SQL $canvas, dropping $dataframeDrop, clamping $clampLimits',
  (gates) => {
    const definitions = buildToolDefinitions(gates);
    const offered = definitions.filter((definition) => !turnedOff(definition));
    const names = offered.map(({ name }) => name);

    it('offers the tools whose gates are open', () => {
      expect(definitions.map(({ name }) => name)).toEqual([...ALWAYS, DESCRIBE, QUERY, DROP]);
      const sql = gates.canvas ? [DESCRIBE, QUERY] : [];
      expect(names).toEqual([
        ...ALWAYS,
        ...sql,
        ...(gates.canvas && gates.dataframeDrop ? [DROP] : []),
      ]);
    });

    it('names no other tool in what a client reads', () => {
      const texts = [
        buildInstructions(gates),
        ...offered.map(({ description, errors, input, output }) =>
          JSON.stringify([
            description,
            errors,
            z.toJSONSchema(input, { io: 'input' }),
            z.toJSONSchema(output),
          ]),
        ),
      ];

      const named = new Set(texts.flatMap((text) => text.match(/usajobs_\w+/g) ?? []));

      expect([...named].filter((name) => !names.includes(name))).toEqual([]);
    });

    it('caps the limit of every tool that has one, and says so only when it rejects more', () => {
      const maximums = definitions.flatMap(({ input, name }) => {
        const limit = z.toJSONSchema(input, { io: 'input' }).properties?.limit;
        return typeof limit === 'object' ? [[name, limit.maximum]] : [];
      });

      const maximum = gates.clampLimits ? undefined : 1000;
      expect(maximums).toEqual([
        ['usajobs_search_openings', maximum],
        ['usajobs_search_history', maximum],
        ['usajobs_list_reference', maximum],
        [QUERY, maximum],
      ]);
    });
  },
);

it('tells an operator which setting turns a tool on', () => {
  const hintsFor = (canvas: boolean, dataframeDrop: boolean) =>
    Object.fromEntries(
      buildToolDefinitions({ canvas, clampLimits: true, dataframeDrop }).flatMap((definition) => {
        const off = turnedOff(definition);
        return off ? [[definition.name, off.hint]] : [];
      }),
    );

  const needsCanvas = 'CANVAS_PROVIDER_TYPE=duckdb';
  const all = { [DESCRIBE]: needsCanvas, [QUERY]: needsCanvas, [DROP]: needsCanvas };
  expect(hintsFor(false, false)).toEqual(all);
  // Dropping can't be turned on alone, so its own setting is no way out here.
  expect(hintsFor(false, true)).toEqual(all);
  expect(hintsFor(true, false)).toEqual({ [DROP]: 'USAJOBS_DATAFRAME_DROP_ENABLED=true' });
  expect(hintsFor(true, true)).toEqual({});
});

it('says that a search is staged only where it is', () => {
  const history = (canvas: boolean) =>
    buildToolDefinitions({ canvas, clampLimits: true, dataframeDrop: false }).find(
      ({ name }) => name === 'usajobs_search_history',
    )?.description;

  expect(history(true)).toContain('SQL tables');
  expect(history(false)).not.toContain('SQL');
});

it('links every tool to its own source', () => {
  const root = 'https://github.com/cyanheads/usajobs-mcp-server/blob/main/';
  const definitions = buildToolDefinitions({
    canvas: true,
    clampLimits: true,
    dataframeDrop: true,
  });

  for (const { name, sourceUrl = '' } of definitions) {
    expect(sourceUrl.startsWith(root), name).toBe(true);
    const file = sourceUrl.slice(root.length);
    expect(file).toContain(name.replace('usajobs_', '').replaceAll('_', '-'));
    expect(existsSync(new URL(`../../${file}`, import.meta.url)), file).toBe(true);
  }
});
