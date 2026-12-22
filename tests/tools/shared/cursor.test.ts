/**
 * @fileoverview Tests for page cursors: what one holds, which are refused and why, and what makes
 * two queries the same.
 * @module tests/tools/shared/cursor.test
 */

import { describe, expect, it } from 'vitest';
import {
  type CursorPosition,
  cursorField,
  decodeCursor,
  encodeCursor,
  hashQuery,
  type QueryParts,
} from '@/mcp-server/tools/shared/cursor.js';

const QUERY = '0123456789abcdef';
const OTHER_QUERY = 'fedcba9876543210';

/** A cursor as another program would write one. */
const written = (content: unknown) =>
  Buffer.from(typeof content === 'string' ? content : JSON.stringify(content)).toString(
    'base64url',
  );

const GOOD = { v: 1, q: QUERY, k: '2026-12-18', c: '900000001' };

const UNREADABLE = { ok: false, problem: 'This cursor cannot be read.' };
const ANOTHER_QUERY = { ok: false, problem: 'This cursor was made by a different query.' };

describe('a cursor', () => {
  it.each<[string, CursorPosition]>([
    ['a date', { k: '2026-12-18', c: '900000001' }],
    ['an amount', { k: 94_500.5, c: '900000001' }],
    ['no pay at all', { k: 0, c: '900000001' }],
    ['no sort key', { k: null, c: '900000001' }],
    ['a window', { k: '2026-12-18', c: '1', from: '2024-02-29', to: '2026-12-22' }],
    ['one end of a window', { k: '2026-12-18', c: '1', to: '2026-12-22' }],
    // These bring out the two signs that plain base64 has and a URL can't.
    ['signs of every kind', { k: '~~~???>>>\u00ff\u00fe', c: 'Ünï "\\' }],
  ])('with %s comes back as it went', (_, position) => {
    const cursor = encodeCursor(QUERY, position);
    expect(cursor).toMatch(/^[\w-]+$/);
    expect(decodeCursor(cursor, QUERY)).toEqual({ ok: true, position });
  });

  it('holds its version, its query, and its place, and no window unless there is one', () => {
    const read = (cursor: string) => JSON.parse(Buffer.from(cursor, 'base64url').toString());
    const place = { k: '2026-12-18', c: '900000001' };
    expect(read(encodeCursor(QUERY, { ...place, from: undefined, to: undefined }))).toEqual(GOOD);
    expect(read(encodeCursor(QUERY, { ...place, from: '2026-01-01', to: '2026-12-22' }))).toEqual({
      ...GOOD,
      from: '2026-01-01',
      to: '2026-12-22',
    });
  });

  it('that says the same in another order of keys is as good', () => {
    const { c, k, q, v } = GOOD;
    expect(decodeCursor(written({ c, k, q, v }), QUERY)).toEqual({ ok: true, position: { k, c } });
  });

  it.each<[string, unknown]>([
    ['a later version', { ...GOOD, v: 2 }],
    ['its version as text', { ...GOOD, v: '1' }],
    ['no version', { ...GOOD, v: undefined }],
    ['no query', { ...GOOD, q: undefined }],
    ['a hash that is too short', { ...GOOD, q: QUERY.slice(1) }],
    ['a hash that is too long', { ...GOOD, q: `${QUERY}0` }],
    ['no sort key, not even null', { ...GOOD, k: undefined }],
    ['a sort key of another kind', { ...GOOD, k: true }],
    ['a list for a sort key', { ...GOOD, k: ['2026-12-18'] }],
    ['a sort key past every number', JSON.stringify(GOOD).replace('"2026-12-18"', '1e999')],
    ['no row', { ...GOOD, c: undefined }],
    ['a blank row', { ...GOOD, c: '' }],
    ['a number for a row', { ...GOOD, c: 900000001 }],
    ['a day that does not exist', { ...GOOD, from: '2026-02-30' }],
    ['a time for a day', { ...GOOD, to: '2026-12-22T00:00:00Z' }],
    ['null for a day', { ...GOOD, from: null }],
    ['something more', { ...GOOD, limit: 25 }],
    ['a list', [GOOD]],
    ['null', null],
    ['text', JSON.stringify('cursor')],
    ['half of its JSON', JSON.stringify(GOOD).slice(0, 40)],
    ['no JSON', 'page 2'],
  ])('with %s cannot be read', (_, content) => {
    expect(decodeCursor(written(content), QUERY)).toEqual(UNREADABLE);
  });

  it.each(['', 'abc', '2', 'null', '!!!!', '\u0000', '900000001', JSON.stringify(GOOD)])(
    'can not be read from %j',
    (cursor) => {
      expect(decodeCursor(cursor, QUERY)).toEqual(UNREADABLE);
    },
  );

  it('of another query is told from one that cannot be read', () => {
    expect(decodeCursor(written(GOOD), OTHER_QUERY)).toEqual(ANOTHER_QUERY);
    expect(decodeCursor(written({ ...GOOD, v: 2 }), OTHER_QUERY)).toEqual(UNREADABLE);
  });

  it('can have 512 characters and no more', () => {
    // Three bytes make four characters.
    const room = 384 - JSON.stringify({ ...GOOD, c: '' }).length;
    const longest = written({ ...GOOD, c: 'x'.repeat(room) });
    expect(longest).toHaveLength(512);
    expect(decodeCursor(longest, QUERY)).toMatchObject({ ok: true });
    expect(cursorField.parse(` ${longest}\n`)).toBe(longest);
    // The sign that pads base64 changes nothing but the length.
    expect(cursorField.safeParse(`${longest}=`).error?.issues).toMatchObject([
      { code: 'too_big', maximum: 512 },
    ]);
  });
});

describe('the hash of a query', () => {
  const parts = { series: ['2210', '1550'], sort: 'newest', remote: true, salary_min: 90_000 };
  const hash = hashQuery('usajobs_search_openings', parts);

  it('is sixteen hexadecimal digits', () => {
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it.each<[string, QueryParts]>([
    ['its parts come in another order', Object.fromEntries(Object.entries(parts).toReversed())],
    ['a list comes in another order', { ...parts, series: ['1550', '2210'] }],
    ['a part that was not given is named', { ...parts, city: undefined }],
  ])('is the same when %s', (_, same) => {
    expect(hashQuery('usajobs_search_openings', same)).toBe(hash);
  });

  it.each<[string, QueryParts]>([
    ['a part less', { ...parts, remote: undefined }],
    ['a part more', { ...parts, city: 'Astoria' }],
    ['another value', { ...parts, sort: 'salary' }],
    ['a value of another kind', { ...parts, salary_min: '90000' }],
    ['null for a value', { ...parts, city: null }],
    ['a member less', { ...parts, series: ['2210'] }],
    ['the members in one', { ...parts, series: ['1550,2210'] }],
    ['text for a list', { ...parts, series: '1550,2210' }],
    ['the value under another name', { ...parts, series: undefined, agencies: parts.series }],
    ['false for true', { ...parts, remote: false }],
  ])('is another with %s', (_, other) => {
    expect(hashQuery('usajobs_search_openings', other)).not.toBe(hash);
  });

  it('is another for another tool', () => {
    expect(hashQuery('usajobs_search_history', parts)).not.toBe(hash);
  });

  it('leaves the lists it was given as they were', () => {
    const series = Object.freeze(['2210', '1550']);
    hashQuery('usajobs_search_openings', { series });
    expect(series).toEqual(['2210', '1550']);
  });
});
