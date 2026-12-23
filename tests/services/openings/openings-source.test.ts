/**
 * @fileoverview Tests for where a search gets its announcements: the snapshot when there is one,
 * its own series and agencies read live when there is none, and the full listing for the rest.
 * @module tests/services/openings/openings-source.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { requestContextService } from '@cyanheads/mcp-ts-core/utils';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { FilterQuery } from '@/services/announcements/filters.js';
import { findOpenings, type OpeningsSource } from '@/services/openings/openings-source.js';
import { Deadline } from '@/services/usajobs/deadline.js';
import { inSeries, openTo } from '../../helpers/announcements.js';
import { isListing } from '../../helpers/archive.js';
import { track, until } from '../../helpers/clock.js';
import { HOUR, MINUTE, NOON, SECOND } from '../../helpers/openings.js';
import { useServices } from '../../helpers/services.js';
import { apologyPage, json, silence, text } from '../../helpers/upstream.js';
import { type AnnouncementRecord, sparseAnnouncement } from '../../helpers/usajobs-records.js';

const services = useServices();
const { archive, finishLoading, hold, settle } = services;

const TODAY = { EndPositionOpenDate: '2026-12-22', StartPositionCloseDate: '2026-12-22' };

/** A call for the openings of a query, as the tool makes it. */
function find(query: FilterQuery, owner = new AbortController()): Promise<OpeningsSource> {
  const deadline = new Deadline(owner.signal);
  onTestFinished(() => deadline[Symbol.dispose]());
  const context = requestContextService.createRequestContext({ operation: 'findOpenings' });
  return findOpenings(query, { context, deadline });
}

async function found(query: FilterQuery): Promise<OpeningsSource> {
  const result = await settle(find(query));
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}

async function failure(query: FilterQuery, owner?: AbortController): Promise<unknown> {
  const result = await settle(find(query, owner));
  if (result.status === 'fulfilled')
    throw new Error(`Expected an error, got ${result.value.state}`);
  return result.reason;
}

const numbered = (from: number, count: number, record: Partial<AnnouncementRecord> = {}) =>
  Array.from({ length: count }, (_, index) =>
    sparseAnnouncement({ usajobsControlNumber: from + index, ...record }),
  );

/** The scopes asked for, without the dates every one has. */
const scopesAsked = () =>
  archive.requests
    .filter((request) => !isListing(request))
    .map(({ page, query }) => {
      const { EndPositionOpenDate, StartPositionCloseDate, ...scope } = query;
      expect({ EndPositionOpenDate, StartPositionCloseDate }).toEqual(TODAY);
      return { ...scope, page };
    });
const listingAsked = () => archive.requests.filter(isListing);
const numbersOf = (source: OpeningsSource) =>
  source.state === 'ready' ? source.openings.rows.map((row) => Number(row.controlNumber)) : [];

const QX = { departmentCode: 'QX' } as const;
const TIDES = { agencyCode: 'QXTB', parent: 'QX' } as const;

describe('with a listing at hand', () => {
  it('serves every search from it, and asks for nothing', async () => {
    await hold([...numbered(1, 2, inSeries('1360')), ...numbered(3, 1, inSeries('0303'))]);
    const before = archive.requests.length;

    const source = await found({ series: ['1360'] });

    expect(source).toMatchObject({ state: 'ready', isScoped: false, refreshing: false });
    expect(numbersOf(source).sort()).toEqual([1, 2, 3]);
    expect(archive.requests).toHaveLength(before);
  });

  it('goes on with it past three hours, while a newer one loads', async () => {
    await hold(numbered(1, 1));
    vi.setSystemTime(NOON + 4 * HOUR);
    const source = await found({ series: ['1360'] });
    expect(source).toMatchObject({ state: 'ready', isScoped: false, refreshing: true });
    expect(scopesAsked()).toEqual([]);
  });
});

describe('a scope read live', () => {
  it.each<[string, FilterQuery, Record<string, string>[]]>([
    ['a series', { series: ['1360'] }, [{ PositionSeries: '1360' }]],
    ['a department', { agencies: [QX] }, [{ HiringDepartmentCodes: 'QX' }]],
    ['an agency', { agencies: [TIDES] }, [{ HiringAgencyCodes: 'QXTB' }]],
    [
      'every combination',
      { series: ['1360', '0303'], agencies: [QX, TIDES] },
      [
        { PositionSeries: '1360', HiringDepartmentCodes: 'QX' },
        { PositionSeries: '1360', HiringAgencyCodes: 'QXTB' },
        { PositionSeries: '0303', HiringDepartmentCodes: 'QX' },
        { PositionSeries: '0303', HiringAgencyCodes: 'QXTB' },
      ],
    ],
    [
      'each combination once',
      { series: ['1360', '1360'], agencies: [TIDES, TIDES] },
      [{ PositionSeries: '1360', HiringAgencyCodes: 'QXTB' }],
    ],
    // USAJOBS answers a group's code as if it had no jobs, so none may ever be sent.
    [
      'the department alone when the series are a group',
      { series: ['1300'], agencies: [QX] },
      [{ HiringDepartmentCodes: 'QX' }],
    ],
    [
      'each agency once when a group is beside a series',
      { series: ['0303', '1300'], agencies: [QX, TIDES] },
      [{ HiringDepartmentCodes: 'QX' }, { HiringAgencyCodes: 'QXTB' }],
    ],
    [
      'an agency once for two groups and more series than fit',
      { series: ['1300', '0300', '1360', '0303', '0610', '1550'], agencies: [TIDES] },
      [{ HiringAgencyCodes: 'QXTB' }],
    ],
  ])('asks for %s', async (_, query, scopes) => {
    archive.records = numbered(1, 3, { hiringAgencyCode: 'QXTB', ...inSeries('1360', '0303') });

    const source = await found(query);

    expect(source).toMatchObject({ state: 'ready', isScoped: true, refreshing: false });
    expect(numbersOf(source).sort()).toEqual([1, 2, 3]);
    expect(scopesAsked()).toHaveLength(scopes.length);
    expect(scopesAsked()).toEqual(
      expect.arrayContaining(scopes.map((scope) => ({ ...scope, page: 1 }))),
    );
  });

  it('holds only what is in the scope, a second series included', async () => {
    archive.records = [
      ...numbered(1, 1, inSeries('0303', '1360')),
      ...numbered(2, 1, inSeries('1360')),
      ...numbered(3, 1, inSeries('0303')),
      ...numbered(4, 1, { ...inSeries('1360'), positionCloseDate: '2026-12-21' }),
      ...numbered(5, 1, { ...inSeries('1360'), positionOpenDate: '2026-12-23' }),
    ];
    expect(numbersOf(await found({ series: ['1360'] })).sort()).toEqual([1, 2]);
  });

  it('tells the time of its oldest page, and what it could not read', async () => {
    archive.records = [
      ...numbered(1, 700, inSeries('1360')),
      // Not a date to the server, though the archive fake sorts it among the open ones.
      ...numbered(701, 1, { ...inSeries('1360'), positionOpenDate: '2026-12-1' }),
    ];
    archive.latency = () => 3 * SECOND;

    const source = await found({ series: ['1360'] });

    expect(source).toMatchObject({
      state: 'ready',
      openings: { asOf: '2026-12-22T17:00:00.000Z', skipped: 1 },
    });
    expect(numbersOf(source)).toHaveLength(700);
  });

  it('starts the full listing once the scope is in, not before', async () => {
    archive.records = numbered(1, 501, inSeries('1360'));
    archive.latency = () => 5 * SECOND;

    await found({ series: ['1360'] });
    const answeredAt = Date.now();
    await finishLoading();

    expect(scopesAsked().map(({ page }) => page)).toEqual([1, 2]);
    expect(listingAsked().length).toBeGreaterThan(0);
    for (const { at } of listingAsked()) expect(at).toBeGreaterThanOrEqual(answeredAt);
  });

  it('leaves the next call the whole listing', async () => {
    archive.records = [...numbered(1, 1, inSeries('1360')), ...numbered(2, 1, inSeries('0303'))];
    await found({ series: ['1360'] });
    await finishLoading();

    const source = await found({ series: ['1360'] });
    expect(source).toMatchObject({ state: 'ready', isScoped: false });
    expect(numbersOf(source).sort()).toEqual([1, 2]);
  });
});

describe('a scope that takes the full listing instead', () => {
  const codes = ['1360', '0303', '0610', '1550', '2210', '0801'];
  const everything = () => codes.flatMap((code, index) => numbered(1 + index, 1, inSeries(code)));

  it('five combinations are read live, and a sixth is one too many', async () => {
    archive.records = everything();
    const five = await found({ series: codes.slice(0, 5) });
    expect(five).toMatchObject({ isScoped: true });
    expect(scopesAsked()).toHaveLength(5);
  });

  it('six combinations', async () => {
    archive.records = everything();
    const six = await found({ series: codes });
    expect(six).toMatchObject({ state: 'ready', isScoped: false });
    expect(numbersOf(six)).toHaveLength(6);
    expect(scopesAsked()).toEqual([]);
  });

  it('a group of agencies, even beside one that could be read', async () => {
    archive.records = everything();
    const source = await found({ agencies: [QX, { departmentName: 'Assorted Invented Boards' }] });
    expect(source).toMatchObject({ state: 'ready', isScoped: false });
    expect(scopesAsked()).toEqual([]);
  });

  it.each<[string, FilterQuery]>([
    ['a group of series', { series: ['1300'] }],
    ['a group beside a series that could be read', { series: ['1360', '1300'] }],
    [
      'a group of series with more agencies than are read',
      {
        series: ['1300'],
        agencies: ['QXTB', 'QXHB', 'QXIG', 'QXAA', 'QXAB', 'QXAC'].map((agencyCode) => ({
          agencyCode,
          parent: 'QX',
        })),
      },
    ],
  ])('%s', async (_, query) => {
    archive.records = everything();
    const source = await found(query);
    expect(source).toMatchObject({ state: 'ready', isScoped: false });
    expect(numbersOf(source)).toHaveLength(6);
    expect(scopesAsked()).toEqual([]);
  });

  it('no series or agency at all', async () => {
    archive.records = everything();
    expect(await found({ states: ['Oregon'] })).toMatchObject({ isScoped: false });
    expect(scopesAsked()).toEqual([]);
  });

  it('2,000 announcements are read live', async () => {
    archive.thin = true;
    archive.records = numbered(1, 2000, inSeries('1360'));
    expect(await found({ series: ['1360'] })).toMatchObject({ isScoped: true });
    expect(scopesAsked().map(({ page }) => page)).toHaveLength(4);
  });

  it('2,001 are not, over all the combinations together', async () => {
    archive.thin = true;
    archive.records = [
      ...numbered(1, 1500, inSeries('1360')),
      ...numbered(2001, 501, inSeries('0303')),
    ];
    const source = await found({ series: ['1360', '0303'] });
    expect(source).toMatchObject({ state: 'ready', isScoped: false });
    // Their first pages told the size, and no more were asked for.
    expect(scopesAsked()).toHaveLength(2);
    expect(listingAsked().length).toBeGreaterThan(0);
  });

  it('for a group of series what counts is all that the agency has', async () => {
    archive.thin = true;
    archive.records = [
      ...numbered(1, 1, { ...inSeries('1360'), hiringAgencyCode: 'QXTB' }),
      ...numbered(2, 2000, { ...inSeries('0303'), hiringAgencyCode: 'QXTB' }),
    ];
    const source = await found({ series: ['1300'], agencies: [TIDES] });
    expect(source).toMatchObject({ state: 'ready', isScoped: false });
    expect(scopesAsked()).toEqual([{ HiringAgencyCodes: 'QXTB', page: 1 }]);
  });
});

describe('a scope that takes too long', () => {
  it('says how far it got, and the next call goes on from there', async () => {
    archive.records = numbered(1, 1200, inSeries('1360'));
    archive.latency = (request) => (isListing(request) ? 1 : 20 * SECOND);

    const first = await found({ series: ['1360'] });
    expect(first).toEqual({ state: 'loading', reading: 'scope', pagesRead: 2, pagesTotal: 3 });
    expect(Date.now()).toBe(NOON + 50 * SECOND);
  });

  it('does not ask again for the pages it has', async () => {
    archive.records = numbered(1, 1200, inSeries('1360'));
    archive.latency = (request) => (isListing(request) ? 60 * MINUTE : 20 * SECOND);
    await found({ series: ['1360'] });

    const second = await found({ series: ['1360'] });

    expect(second).toMatchObject({ state: 'ready', isScoped: true });
    expect(numbersOf(second)).toHaveLength(1200);
    // The third was cut off by the first call.
    expect(scopesAsked().map(({ page }) => page)).toEqual([1, 2, 3, 3]);
    if (second.state === 'ready') expect(second.openings.asOf).toBe('2026-12-22T17:00:00.000Z');
  });

  it('leaves the number of pages out until each combination has its first', async () => {
    archive.records = numbered(1, 600, inSeries('1360'));
    archive.instead = ({ query }) => (query.PositionSeries === '0303' ? silence : undefined);

    expect(await found({ series: ['1360', '0303'] })).toEqual({
      state: 'loading',
      reading: 'scope',
      pagesRead: 1,
      pagesTotal: undefined,
    });
  });

  it('is a failure when no page came at all', async () => {
    archive.instead = () => silence;
    expect(await failure({ series: ['1360'] })).toMatchObject({
      message: 'USAJOBS sent nothing in the time this call has.',
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('is a failure too when a later call gets no further', async () => {
    archive.records = numbered(1, 600, inSeries('1360'));
    archive.instead = ({ page, query }) =>
      page === 2 || !('PositionSeries' in query) ? silence : undefined;
    expect(await found({ series: ['1360'] })).toMatchObject({ pagesRead: 1, pagesTotal: 2 });
    expect(await failure({ series: ['1360'] })).toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });
});

describe('failures', () => {
  it('of the scope end the call, and the full listing is tried all the same', async () => {
    archive.records = numbered(1, 1, inSeries('1360'));
    archive.instead = (request) => (isListing(request) ? undefined : text('No', { status: 400 }));

    expect(await failure({ series: ['1360'] })).toMatchObject({
      message: 'USAJOBS answered with HTTP 400.',
      data: { reason: 'upstream_unavailable', retryable: false },
    });
    await finishLoading();
    expect(await found({ series: ['1360'] })).toMatchObject({ state: 'ready', isScoped: false });
  });

  it('of the listing hold the next one back for five minutes, but not a scope', async () => {
    archive.records = numbered(1, 1, inSeries('1360'));
    archive.instead = (request) => (isListing(request) ? json({ unfamiliar: true }) : undefined);
    await failure({});
    const failedAt = Date.now();
    const tries = listingAsked().length;

    expect(await found({ series: ['1360'] })).toMatchObject({ isScoped: true });
    await finishLoading();
    expect(listingAsked()).toHaveLength(tries);

    archive.instead = () => undefined;
    vi.setSystemTime(failedAt + 5 * MINUTE);
    expect(await found({ series: ['1360'] })).toMatchObject({ isScoped: true });
    await finishLoading();
    expect(listingAsked().length).toBeGreaterThan(tries);
  });

  it('of the listing end a call that waits for it', async () => {
    archive.instead = () => json({ unfamiliar: true });
    expect(await failure({})).toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });

  it('that pass on their own are waited out', async () => {
    let sent = 0;
    archive.records = numbered(1, 1, inSeries('1360'));
    archive.instead = (request) =>
      isListing(request) || ++sent > 1 ? undefined : apologyPage(503);
    expect(await found({ series: ['1360'] })).toMatchObject({ state: 'ready', isScoped: true });
    expect(sent).toBe(2);
  });
});

describe('the full listing under way', () => {
  it('is reported with a wait, and how much of it is in', async () => {
    archive.records = numbered(1, 1, openTo('The public'));
    archive.latency = () => 45 * SECOND;
    const source = await found({});
    expect(source).toMatchObject({ state: 'loading', reading: 'listing', pagesRead: 0 });
    expect(source).toHaveProperty('retryAfter', 60);
  });
});

describe('a caller that cancels', () => {
  /** Cancels a call two seconds into an answer that takes ten, and gives what the call rejects with. */
  async function cancelled(query: FilterQuery, reason: Error): Promise<unknown> {
    archive.records = numbered(1, 1, inSeries('1360'));
    archive.latency = () => 10 * SECOND;
    const owner = new AbortController();
    const call = track(find(query, owner));
    await until(() => archive.inFlight.length > 0);
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    expect(call.result).toBeUndefined();
    owner.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    return call.result?.status === 'rejected' && call.result.reason;
  }

  it('ends its own read of a scope, and is not told of a failure', async () => {
    const error = await cancelled({ series: ['1360'] }, new Error('Changed my mind'));
    expect(error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(archive.cancelled.map(({ query }) => query.PositionSeries)).toEqual(['1360']);
  });

  it('gets its reason back from a wait for the full listing, which goes on', async () => {
    const reason = new Error('Changed my mind');
    expect(await cancelled({}, reason)).toBe(reason);
    expect(archive.cancelled).toEqual([]);
    await finishLoading();
    expect(await found({})).toMatchObject({ state: 'ready', isScoped: false });
  });
});
