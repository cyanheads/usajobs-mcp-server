/**
 * @fileoverview Tests for the page size every listing tool shares, served at the cap or refused
 * above it.
 * @module tests/tools/shared/page-limit.test
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { pageLimit, rowCount } from '@/mcp-server/tools/shared/page-limit.js';
import { dataOf, errorIn } from '../../helpers/tool-result.js';

/** A tool that returns the page size it settled on. */
function lister(clamp: boolean) {
  const size = pageLimit({ cap: 40, clamp, rows: 'tides' });
  return tool('usajobs_probe', {
    description: 'Returns a page size.',
    annotations: { readOnlyHint: true },
    input: z.object({ limit: size.field }),
    output: z.object({
      limit: z.number().describe('The size.'),
      notice: z.string().optional().describe('What became of it.'),
    }),
    handler: ({ limit }) => size.apply(limit),
    format: ({ limit, notice }) => [{ type: 'text', text: `${limit} ${notice}` }],
  });
}

const clamping = lister(true);
const strict = lister(false);

const ask = async (probe: typeof clamping, limit?: unknown) =>
  dataOf(await runToolContract(probe, { limit } as never));
const refused = async (probe: typeof clamping, limit: unknown) =>
  errorIn(await runToolContract(probe, { limit } as never)).data.issues;

describe.each([
  ['served at the cap', clamping],
  ['refused above it', strict],
])('a limit that is %s', (_, probe) => {
  it.each<[unknown, number]>([
    [undefined, 25],
    [null, 25],
    [1, 1],
    [39, 39],
    [40, 40],
    ['12', 12],
  ])('of %j comes to %i, without a word about it', async (limit, applied) => {
    expect(await ask(probe, limit)).toEqual({ limit: applied });
  });

  it.each([0, -5, 1.5, '1.5', 'all', true, [10]])('of %j is no page size', async (limit) => {
    expect(await refused(probe, limit)).toMatchObject([{ path: ['limit'] }]);
  });

  it('says what it counts and how many there can be', () => {
    expect(z.toJSONSchema(probe.input, { io: 'input' }).properties?.limit).toMatchObject({
      type: 'integer',
      minimum: 1,
      default: 25,
      description: 'How many tides to return, 40 at most.',
    });
  });
});

it.each([
  [41, 'limit 41 was reduced to 40, the most one call returns.'],
  ['5000', 'limit 5000 was reduced to 40, the most one call returns.'],
  [Number.MAX_SAFE_INTEGER, 'limit 9007199254740991 was reduced to 40, the most one call returns.'],
])('serves %j at the cap and says so', async (limit, notice) => {
  expect(await ask(clamping, limit)).toEqual({ limit: 40, notice });
});

it.each([41, '5000'])('refuses %j when told to', async (limit) => {
  expect(await refused(strict, limit)).toMatchObject([{ path: ['limit'], maximum: 40 }]);
});

it('calls another number of rows by its own name', () => {
  const { apply } = rowCount('tide_limit', { cap: 40, clamp: true });
  expect(apply(40)).toEqual({ limit: 40 });
  expect(apply(41)).toEqual({
    limit: 40,
    notice: 'tide_limit 41 was reduced to 40, the most one call returns.',
  });
});

it('advertises the cap only where it is enforced', () => {
  const limitOf = (probe: typeof clamping) =>
    z.toJSONSchema(probe.input, { io: 'input' }).properties?.limit;
  expect(limitOf(clamping)).not.toHaveProperty('maximum');
  expect(limitOf(strict)).toHaveProperty('maximum', 40);
});
