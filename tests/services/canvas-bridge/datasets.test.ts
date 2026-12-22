/**
 * @fileoverview Tests for the life of a dataset: who finds it by which name, when it expires, what
 * goes at the ceiling, and that staging leaves either a whole dataset or nothing.
 * @module tests/services/canvas-bridge/datasets.test
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { MockContextLogger } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { HistoryResult } from '@/services/canvas-bridge/canvas-bridge.js';
import { inSeries, NAMES } from '../../helpers/announcements.js';
import { historyResult, useCanvas } from '../../helpers/canvas.js';
import { until } from '../../helpers/clock.js';
import { HOUR, MINUTE, NOON } from '../../helpers/openings.js';
import { announcement } from '../../helpers/usajobs-records.js';

const canvas = useCanvas();

const BOB = { tenantId: 'bob' };
const TABLES = ['announcements', 'locations', 'paths', 'series'] as const;

const find = (name: string, caller = {}) => canvas.bridge.describe(name, canvas.context(caller));
const query = (sql: string, caller = {}) => canvas.bridge.query(sql, 100, canvas.context(caller));
const drop = (name: string, caller = {}) => canvas.bridge.drop(name, canvas.context(caller));
const tablesOf = (...names: string[]) =>
  names.flatMap((name) => TABLES.map((table) => `${name}_${table}`)).sort();
const records = async (ctx: Context) => (await ctx.state.list('dataset/')).items;

const NOT_FOUND = { data: { reason: 'dataset_not_found' } };

/** The name with another last character. */
const oneOff = (name: string) => name.slice(0, -1) + (name.endsWith('A') ? 'B' : 'A');

describe('a name', () => {
  it('is new for every dataset, and long enough not to be guessed', async () => {
    const names = [await canvas.stage([{}]), await canvas.stage([{}])].map(({ name }) => name);

    for (const name of names) expect(name).toMatch(/^df_[A-Z0-9]{10}$/);
    expect(new Set(names).size).toBe(2);
  });

  it.each<[string, (name: string) => string]>([
    ['itself', (name) => name],
    ['itself in lowercase', (name) => name.toLowerCase()],
    ['itself between blanks', (name) => ` ${name}\n`],
    ['the name of its first table', (name) => `${name}_announcements`],
    ['the name of its last table, in another case', (name) => `${name.toLowerCase()}_SERIES`],
  ])('finds its dataset as %s', async (_, spell) => {
    const { name } = await canvas.stage([{}]);

    expect((await find(spell(name)))?.name).toBe(name);
  });

  it.each<[string, (name: string) => string]>([
    ['another last character', oneOff],
    ['one character less', (name) => name.slice(0, -1)],
    ['one character more', (name) => `${name}A`],
    ['another table', (name) => `${name}_agencies`],
    ['quotes', (name) => `"${name}"`],
    ['its schema', (name) => `main.${name}`],
    ['a wildcard', (name) => `${name.slice(0, -1)}%`],
    ['no name but its prefix', () => 'df_'],
    ['nothing', () => ''],
  ])('finds nothing with %s, and drops nothing', async (_, spell) => {
    const { name } = await canvas.stage([{}]);

    expect(await find(spell(name))).toBeUndefined();
    expect(await drop(spell(name))).toBeUndefined();
    expect(await canvas.tables()).toEqual(tablesOf(name));
  });

  it('is worth nothing to another tenant', async () => {
    const { name } = await canvas.stage([{}]);
    const attempts = async () => {
      expect(await find(name, BOB)).toBeUndefined();
      await expect(query(`FROM ${name}_announcements`, BOB)).rejects.toMatchObject(NOT_FOUND);
      expect(await drop(name, BOB)).toBeUndefined();
    };

    await attempts();
    await canvas.stage([{}], {}, BOB);
    await attempts();

    expect((await find(name))?.name).toBe(name);
  });
});

it('tells what was staged, when, and from what', async () => {
  const scope = { agencies: ['QXTB Bureau of Imaginary Tides'], keywords: 'tide', limit: 5 };
  const { expiresAt, name, tables } = await canvas.stage([announcement()], { scope });

  expect(await find(name)).toMatchObject({
    name,
    createdAt: '2026-12-22T17:00:00.000Z',
    expiresAt: '2026-12-22T23:00:00.000Z',
    retrievedAt: '2026-12-22T16:58:30.000Z',
    scope,
    tables,
  });
  expect(expiresAt).toBe('2026-12-22T23:00:00.000Z');
  expect(tables).toEqual([
    { name: `${name}_announcements`, rows: 1 },
    { name: `${name}_locations`, rows: 2 },
    { name: `${name}_paths`, rows: 2 },
    { name: `${name}_series`, rows: 2 },
  ]);
});

it('makes no canvas for a caller who only looks', async () => {
  const ctx = canvas.context();

  expect(await find('df_AAAAAAAAAA')).toBeUndefined();
  expect(await drop('df_AAAAAAAAAA')).toBeUndefined();
  await expect(query('SELECT 1')).rejects.toMatchObject(NOT_FOUND);

  expect(canvas.service.countForTenant(ctx)).toBe(0);
});

describe('dropping', () => {
  it('takes one dataset by the name of any of its tables, and leaves the others', async () => {
    const { name } = await canvas.stage([{}]);
    const other = await canvas.stage([{}]);

    expect(await drop(`${name}_paths`)).toBe(name);

    expect(await canvas.tables()).toEqual(tablesOf(other.name));
    expect(await find(name)).toBeUndefined();
    await expect(query(`FROM ${name}_series`)).rejects.toMatchObject(NOT_FOUND);
    expect(await drop(name)).toBeUndefined();
    expect((await find(other.name))?.name).toBe(other.name);
  });

  it('works out for two callers at once', async () => {
    const { name } = await canvas.stage([{}]);

    const outcomes = await Promise.allSettled([drop(name), drop(name)]);

    expect(outcomes.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await canvas.tables()).toEqual([]);
  });

  it('gives a query over the dataset all of its rows or none, whenever it comes', async () => {
    const rows = Array.from({ length: 50 }, () => announcement());
    // Each time a little later in the course of the query.
    for (let turns = 0; turns <= 16; turns += 4) {
      const { name } = await canvas.stage(
        rows.map((row, index) => ({ ...row, usajobsControlNumber: index + 1 })),
      );
      const answer = query(
        `SELECT count(*) AS n FROM ${name}_paths a, ${name}_series b, range(100)`,
      ).catch((error: unknown) => error);
      let left = turns;
      await until(() => left-- <= 0);

      expect(await drop(name)).toBe(name);

      const outcome = await answer;
      if (outcome instanceof Error) expect(outcome).toMatchObject(NOT_FOUND);
      else expect(outcome).toMatchObject({ rows: [{ n: '1000000' }] });
      expect(await canvas.tables()).toEqual([]);
    }
  });
});

describe('expiry', () => {
  it('comes six hours after staging, and takes the tables and the record', async () => {
    const { name } = await canvas.stage([{}]);

    vi.setSystemTime(NOON + 6 * HOUR - 1);
    expect((await find(name))?.name).toBe(name);
    expect((await query(`FROM ${name}_announcements`)).rows).toHaveLength(1);

    vi.setSystemTime(NOON + 6 * HOUR);
    expect(await find(name)).toBeUndefined();
    expect(await canvas.tables()).toEqual([]);
    expect(await records(canvas.context())).toEqual([]);
  });

  it('is not put off by use, and applies to SQL without a look by name first', async () => {
    const { name } = await canvas.stage([{}]);
    for (const hours of [1, 3, 5.9]) {
      vi.setSystemTime(NOON + hours * HOUR);
      await query(`FROM ${name}_announcements`);
    }

    vi.setSystemTime(NOON + 6 * HOUR);

    await expect(query(`FROM ${name}_announcements`)).rejects.toMatchObject(NOT_FOUND);
    expect(await canvas.tables()).toEqual([]);
  });

  // Each of these calls finds the expired dataset and clears it away. None of them asked about it.
  it.each<[string, (name: string) => Promise<unknown>]>([
    ['a look at', async (name) => (await find(name))?.name],
    ['a query over', async (name) => (await query(`FROM ${name}_announcements`)).rows.length],
    ['the staging of', () => canvas.stage([{}])],
  ])('does not disturb %s another dataset, three times at once', async (_, act) => {
    const { name: expired } = await canvas.stage([{}]);
    vi.setSystemTime(NOON + HOUR);
    const { name } = await canvas.stage([{}]);
    vi.setSystemTime(NOON + 6 * HOUR);

    const outcomes = await Promise.allSettled([act(name), act(name), act(name)]);

    expect(outcomes).toEqual(Array(3).fill({ status: 'fulfilled', value: expect.anything() }));
    expect(await canvas.tables()).not.toContain(`${expired}_announcements`);
  });

  it('leaves a younger dataset alone', async () => {
    const { name } = await canvas.stage([{}]);
    vi.setSystemTime(NOON + HOUR);
    const younger = await canvas.stage([{}]);

    vi.setSystemTime(NOON + 6 * HOUR);

    expect(await find(name)).toBeUndefined();
    expect((await find(younger.name))?.name).toBe(younger.name);
    expect(await canvas.tables()).toEqual(tablesOf(younger.name));
  });

  it('takes the tables even when nobody calls again', async () => {
    const { name } = await canvas.stage([{}]);
    expect(await canvas.tables()).toEqual(tablesOf(name));

    await vi.advanceTimersByTimeAsync(6 * HOUR + MINUTE);

    // Looking at a table while it goes fails, and says nothing about the others.
    const left = () => canvas.tables().catch(() => ['one that was just going']);
    await until(async () => (await left())?.length === 0);
  });

  it('finds the tables of a dataset that was used in its last minute, hours later', async () => {
    const { name } = await canvas.stage([{}]);
    vi.setSystemTime(NOON + 6 * HOUR - MINUTE);
    await query(`FROM ${tablesOf(name).join(', ')}`);

    vi.setSystemTime(NOON + 12 * HOUR - MINUTE - 1);

    expect(await canvas.tables()).toEqual(tablesOf(name));
    expect(await find('df_AAAAAAAAAA')).toBeUndefined();
    expect(await canvas.tables()).toEqual([]);
  });

  it('during a query lets it finish', async () => {
    const { name } = await canvas.stage([announcement()]);
    vi.setSystemTime(NOON + 6 * HOUR - 1);
    const { ctx, hasListed } = watchListing(canvas.context());
    const sql = `SELECT count(*) AS n FROM ${name}_paths, range(100000)`;
    const answer = canvas.bridge.query(sql, 5, ctx);
    await until(hasListed);

    vi.setSystemTime(NOON + 7 * HOUR);

    expect((await answer).rows).toEqual([{ n: '200000' }]);
    expect(await find(name)).toBeUndefined();
  });
});

describe('the ceiling', () => {
  it('is 200 datasets, and past it the oldest goes', async () => {
    const { name: oldest } = await canvas.stage([{}]);
    vi.setSystemTime(NOON + MINUTE);
    const { name: second } = await canvas.stage([{}]);
    await copyRecord(second, 197);

    vi.setSystemTime(NOON + 2 * MINUTE);
    const { name: last } = await canvas.stage([{}]);
    expect(await records(canvas.context())).toHaveLength(200);
    expect((await find(oldest))?.name).toBe(oldest);

    const { name: extra } = await canvas.stage([{}]);

    expect(await records(canvas.context())).toHaveLength(200);
    expect(await find(oldest)).toBeUndefined();
    expect(await canvas.tables()).toEqual(tablesOf(second, last, extra));
  });

  it.each([
    ['2,000,000 rows in all', 999_999, true],
    ['one row more', 1_000_000, false],
  ])('leaves the oldest dataset at %s: %d', async (_, rows, isKept) => {
    const { name: oldest } = await canvas.stage([{}]);
    await claimRows(oldest, 1_000_000);
    vi.setSystemTime(NOON + MINUTE);
    const { name: second } = await canvas.stage([{}]);
    await claimRows(second, rows);
    vi.setSystemTime(NOON + 2 * MINUTE);

    // One announcement, and nothing in the tables beside it.
    const { name: last } = await canvas.stage([{}]);

    expect((await find(oldest)) !== undefined).toBe(isKept);
    expect((await find(second))?.name).toBe(second);
    expect((await find(last))?.name).toBe(last);
  });

  it('does not keep searches that end together from staging', async () => {
    const { name: oldest } = await canvas.stage([{}]);
    vi.setSystemTime(NOON + MINUTE);
    const { name: second } = await canvas.stage([{}]);
    await copyRecord(second, 198);

    const outcomes = await Promise.allSettled([1, 2, 3].map(() => canvas.stage([{}])));

    expect(outcomes.map(({ status }) => status)).toEqual(Array(3).fill('fulfilled'));
    expect(await find(oldest)).toBeUndefined();
  });

  it('takes as many of the oldest as it needs to', async () => {
    const { name: small } = await canvas.stage([{}]);
    vi.setSystemTime(NOON + MINUTE);
    const { name: big } = await canvas.stage([{}]);
    await claimRows(big, 2_000_000);
    vi.setSystemTime(NOON + 2 * MINUTE);

    const { name: last } = await canvas.stage([{}]);

    expect(await canvas.tables()).toEqual(tablesOf(last));
    expect(await find(small)).toBeUndefined();
    expect(await find(big)).toBeUndefined();
  });

  it('counts each tenant by itself', async () => {
    const { name } = await canvas.stage([{}], {}, BOB);
    await claimRows(name, 2_000_000, BOB);

    await canvas.stage([{}]);

    expect((await find(name, BOB))?.name).toBe(name);
  });

  /** Makes the record of a dataset say that it has this many rows. */
  async function claimRows(name: string, rows: number, caller = {}) {
    const { state } = canvas.context(caller);
    const record = await state.get<object>(`dataset/${name}`);
    await state.set(`dataset/${name}`, { ...record, tables: [{ name, rows }] });
  }

  /** Adds this many records like that of a dataset, under other names and without tables. */
  async function copyRecord(like: string, count: number) {
    const { state } = canvas.context();
    const record = await state.get<object>(`dataset/${like}`);
    for (let index = 0; index < count; index++) {
      const name = `df_COPY${String(index).padStart(6, '0')}`;
      await state.set(`dataset/${name}`, { ...record, name, tables: [] });
    }
  }
});

describe('staging', () => {
  /** A result of one announcement that calls `trip` while the rows of one of its tables are read. */
  function resultThat(table: (typeof TABLES)[number], trip: () => void): HistoryResult {
    const result = historyResult([{ hiringAgencyCode: 'QXTB', ...inSeries('1360') }]);
    const [row] = result.rows;
    if (!row) throw new Error('No row');
    const place = {
      city: 'Astoria',
      country: 'United States',
      get state() {
        if (table === 'locations') trip();
        return 'Oregon';
      },
    };
    const paths = Object.assign(['vet'], {
      *[Symbol.iterator]() {
        if (table === 'paths') trip();
        yield 'vet';
      },
    });
    return {
      ...result,
      names: {
        ...NAMES,
        agency: (code) => {
          if (table === 'announcements') trip();
          return NAMES.agency(code);
        },
        series: (code) => {
          if (table === 'series') trip();
          return NAMES.series(code);
        },
      },
      rows: [{ ...row, locations: [place], openTo: paths }],
    };
  }

  it('works with the records the failures below start from', async () => {
    const staged = await canvas.bridge.stage(
      resultThat('series', () => undefined),
      canvas.context(),
    );

    expect(staged?.tables.map(({ rows }) => rows)).toEqual([1, 1, 1, 1]);
  });

  it.each(TABLES)(
    'that fails at %s leaves nothing behind, and says so in the log',
    async (table) => {
      const { name: other } = await canvas.stage([{}]);
      const ctx = canvas.context();
      const failing = resultThat(table, () => {
        throw new Error('The tide went out.');
      });

      expect(await canvas.bridge.stage(failing, ctx)).toBeUndefined();

      expect(await canvas.tables()).toEqual(tablesOf(other));
      expect(await records(ctx)).toHaveLength(1);
      expect((ctx.log as MockContextLogger).calls).toMatchObject([
        { level: 'warning', data: { announcements: 1, error: 'The tide went out.' } },
      ]);
    },
  );

  it.each(TABLES)('that is cancelled at %s leaves nothing behind', async (table) => {
    const { name: other } = await canvas.stage([{}]);
    const owner = new AbortController();
    const reason = new Error('The caller left.');
    const cancelled = resultThat(table, () => owner.abort(reason));

    const staging = canvas.bridge.stage(cancelled, canvas.context({ signal: owner.signal }));

    await expect(staging).rejects.toBe(reason);
    expect(await canvas.tables()).toEqual(tablesOf(other));
    expect(await records(canvas.context())).toHaveLength(1);
  });

  it('does not begin for a caller who has already left', async () => {
    const reason = new Error('The caller left.');
    const ctx = canvas.context({ signal: AbortSignal.abort(reason) });

    await expect(canvas.bridge.stage(historyResult([{}]), ctx)).rejects.toBe(reason);

    expect(await canvas.tables()).toBeUndefined();
  });

  it('twice at once gives two datasets on one canvas', async () => {
    const [one, two] = await Promise.all([
      canvas.stage([{ positionTitle: 'One' }, {}]),
      canvas.stage([{ positionTitle: 'Two' }, {}]),
    ]);

    expect(canvas.service.countForTenant(canvas.context())).toBe(1);
    expect(await canvas.tables()).toEqual(tablesOf(one.name, two.name));
    const { rows } = await query(
      `SELECT a.title AS a, b.title AS b FROM ${one.name}_announcements a JOIN ${two.name}_announcements b USING (control_number) ORDER BY control_number`,
    );
    expect(rows).toEqual([
      { a: 'One', b: 'Two' },
      { a: 'Tide Table Clerk', b: 'Tide Table Clerk' },
    ]);
  });
});

describe('a canvas that was replaced', () => {
  /** Has the framework throw the tenant's canvas away, as it does at the end of a canvas's life. */
  async function loseCanvas() {
    const ctx = canvas.context();
    const instance = await canvas.service.acquireShared(ctx, { create: false });
    if (!instance) throw new Error('There is no canvas');
    await canvas.service.drop(instance.canvasId, ctx);
  }

  it('takes its datasets and their records with it', async () => {
    const { name } = await canvas.stage([{}]);
    await loseCanvas();

    expect(await find(name)).toBeUndefined();
    expect(await records(canvas.context())).toEqual([]);
    await expect(query(`FROM ${name}_paths`)).rejects.toMatchObject(NOT_FOUND);
    expect(await drop(name)).toBeUndefined();
  });

  it('is followed by a new one for the next dataset', async () => {
    const { name } = await canvas.stage([{}]);
    await loseCanvas();

    const next = await canvas.stage([{}]);

    expect(await canvas.tables()).toEqual(tablesOf(next.name));
    expect(await find(name)).toBeUndefined();
    expect((await query(`FROM ${next.name}_announcements`)).rows).toHaveLength(1);
  });

  it('leaves no dataset behind that was still being recorded', async () => {
    const { name } = await canvas.stage([{}]);
    const { state } = canvas.context();
    const record = await state.get<object>(`dataset/${name}`);
    await loseCanvas();
    await canvas.stage([{}]);

    await state.set(`dataset/${name}`, record);

    expect(await find(name)).toBeUndefined();
    expect(await records(canvas.context())).toHaveLength(1);
  });
});

describe('the time of the data', () => {
  it('is that of the oldest dataset the SQL names, in any case', async () => {
    const at = (retrievedAt: string) => canvas.stage([{}], { retrievedAt });
    const early = await at('2026-12-22T09:00:00.000Z');
    const middle = await at('2026-12-22T10:00:00.000Z');
    const late = await at('2026-12-22T11:00:00.000Z');
    const timeOf = async (sql: string) => (await query(sql)).retrievedAt;

    expect(await timeOf(`FROM ${late.name}_paths`)).toBe('2026-12-22T11:00:00.000Z');
    expect(await timeOf(`FROM ${late.name}_paths, ${middle.name.toLowerCase()}_series`)).toBe(
      '2026-12-22T10:00:00.000Z',
    );
    expect(await timeOf(`FROM "${early.name}_paths" UNION ALL FROM ${late.name}_paths`)).toBe(
      '2026-12-22T09:00:00.000Z',
    );
    expect(await timeOf('SELECT 1')).toBeUndefined();
  });
});

/** Tells when the bridge has read the list of datasets for a call, which is before it runs any SQL. */
function watchListing(ctx: Context) {
  let hasListed = false;
  const { state } = ctx;
  const list: typeof state.list = async (...args) => {
    const page = await state.list(...args);
    hasListed = true;
    return page;
  };
  return {
    ctx: Object.assign(ctx, { state: Object.create(state, { list: { value: list } }) }),
    hasListed: () => hasListed,
  };
}
