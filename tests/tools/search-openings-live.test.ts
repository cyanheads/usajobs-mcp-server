/**
 * @fileoverview Tests for `usajobs_search_openings` without a listing at hand: a scope read live
 * against the same search of the whole listing, calls that run out of time and what they are told
 * to do next, a failing USAJOBS, code lists that are late or never come, and cancellation.
 * @module tests/tools/search-openings-live.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchOpeningsTool } from '@/mcp-server/tools/definitions/search-openings.tool.js';
import { getCodeLists } from '@/services/reference/code-lists.js';
import { gs, inSeries, location, openTo } from '../helpers/announcements.js';
import { expectNoGroupAsked, isListing, type PageRequest } from '../helpers/archive.js';
import { track } from '../helpers/clock.js';
import { SECOND } from '../helpers/openings.js';
import { useServices } from '../helpers/services.js';
import { dataOf, errorIn } from '../helpers/tool-result.js';
import { apologyPage, silence, text } from '../helpers/upstream.js';
import { type AnnouncementRecord, sparseAnnouncement } from '../helpers/usajobs-records.js';

const { advance, archive, codeLists, finishLoading, hold, settle } = useServices();

type Input = z.input<typeof searchOpeningsTool.input>;
type Data = z.infer<typeof searchOpeningsTool.output> & {
  applied: Record<string, unknown>;
  as_of: string;
  notice?: string;
  totalCount: number;
};

async function call(input: Input, signal?: AbortSignal) {
  const running = runToolContract(searchOpeningsTool, input, signal && { context: { signal } });
  const result = await settle(running);
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}
const search = async (input: Input) => dataOf<Data>(await call(input));
const failed = async (input: Input) => errorIn(await call(input));

const numbersOf = ({ announcements }: Data) =>
  announcements.map(({ control_number }) => Number(control_number));

const PUBLIC = openTo('The public');
const VETERANS = openTo('Veterans');
const numbered = (from: number, count: number, record: Partial<AnnouncementRecord> = {}) =>
  Array.from({ length: count }, (_, index) =>
    sparseAnnouncement({ usajobsControlNumber: from + index, ...PUBLIC, ...record }),
  );

/** Has names at hand, which a row would otherwise go without, and a call straight to the archive. */
async function loadCodeLists() {
  const names = getCodeLists();
  names.agency('QX');
  names.series('1360');
  await advance(SECOND);
  expect([names.agency('QXTB'), names.series('1360')]).not.toContain(undefined);
}

afterEach(() => expectNoGroupAsked(archive.requests));

const recoveryOf = (reason: string) =>
  searchOpeningsTool.errors?.find((one) => one.reason === reason)?.recovery;

describe('a scope read live, against the whole listing', () => {
  const oregon = { positionlocations: [location('Astoria', 'Oregon')] };
  const negotiable = { positionlocations: [location('Location Negotiable', null)] };
  const records = [
    ...[inSeries('1360'), inSeries('0303', '1360'), inSeries('0303')].flatMap((series, s) =>
      [PUBLIC, VETERANS, openTo('The public', 'Veterans')].flatMap((group, g) =>
        [oregon, negotiable].flatMap((place, p) =>
          [gs('09'), gs('13'), { payScale: 'WG', minimumGrade: '10' }].map((grade, n) =>
            sparseAnnouncement({
              usajobsControlNumber: 1000 + s * 100 + g * 30 + p * 10 + n,
              positionTitle: n === 1 ? 'Tide Analyst' : 'Moon Clerk',
              hiringAgencyCode: p === 0 ? 'QXTB' : 'QXHB',
              ...series,
              ...group,
              ...place,
              ...grade,
            }),
          ),
        ),
      ),
    ),
  ];

  it.each<Input>([
    { series: ['1360'] },
    { series: ['1360'], hiring_paths: ['vet'], targeted_only: true },
    { series: ['1360'], states: ['OR'], grade_min: '12' },
    { series: ['1360', '0303'], agencies: ['BIT', 'HLA'], keywords: 'tide' },
    { agencies: ['DIVA'], grade_max: '9', sort: 'closing_soon', limit: 5 },
    { agencies: ['BIT'], hiring_paths: ['any'], pay_plan: 'WG' },
    { agencies: ['PPB'] },
    { series: ['1300'], agencies: ['BIT'] },
    { series: ['0610', '1300'], agencies: ['BIT', 'HLA'], keywords: 'tide', grade_min: '12' },
    { series: ['1300', '1360'], agencies: ['DIVA'], states: ['OR'], limit: 5 },
    { series: ['0600'], agencies: ['DIVA'] },
  ])('finds and counts the same for %o', async (input) => {
    archive.records = records;
    await loadCodeLists();
    const live = await search(input);
    expect(archive.requests.some((request) => !isListing(request))).toBe(true);
    await finishLoading();
    const before = archive.requests.length;
    const whole = await search(input);
    expect(archive.requests).toHaveLength(before);

    const { as_of: liveTime, notice: _live, ...found } = live;
    const { as_of: wholeTime, notice: _whole, ...expected } = whole;
    expect(found).toEqual(expected);
    expect(liveTime < wholeTime).toBe(true);
  });

  it('says why nothing matched as far as it can tell, and the listing tells the rest', async () => {
    archive.records = records;
    const input: Input = { series: ['1360'], states: ['AK'], keywords: 'tide', grade_min: '13' };
    expect((await search(input)).notice).toBe(
      'Nothing matched in this scope. Without states, 8 match. Other series and agencies were not checked.',
    );
    await finishLoading();
    expect((await search(input)).notice).toBe('Nothing matched. Without states, 8 match.');
  });

  it('answers page one from the scope and page two from the listing, without a gap', async () => {
    archive.records = numbered(1, 5, inSeries('1360'));
    const first = await search({ series: ['1360'], limit: 2 });
    expect(numbersOf(first)).toEqual([5, 4]);

    archive.records = [
      ...archive.records.filter(({ usajobsControlNumber }) => usajobsControlNumber !== 4),
      ...numbered(6, 1, inSeries('1360')),
      ...numbered(7, 1, inSeries('0303')),
    ];
    await finishLoading();
    const before = archive.requests.length;
    const second = await search({ series: ['1360'], limit: 5, cursor: first.next_cursor });

    expect(archive.requests).toHaveLength(before);
    expect(numbersOf(second)).toEqual([3, 2, 1]);
    expect(second).toMatchObject({ totalCount: 5 });
  });

  it('keeps the series of a group alone, and goes on however the group is written', async () => {
    archive.records = [
      ...numbered(1, 3, { ...inSeries('1360'), hiringAgencyCode: 'QXTB' }),
      ...numbered(4, 1, { ...inSeries('0303', '1399'), hiringAgencyCode: 'QXTB' }),
      ...numbered(5, 1, { ...inSeries('0303'), hiringAgencyCode: 'QXTB' }),
      ...numbered(6, 1, { ...inSeries('1360'), hiringAgencyCode: 'QXHB' }),
    ];
    const agencies = ['BIT'];
    const first = await search({ series: ['1300', '0610'], agencies, limit: 2 });
    expect(numbersOf(first)).toEqual([4, 3]);
    expect(first).toMatchObject({
      totalCount: 4,
      applied: { series: ['1300 Group of 1 series', '0610 Nurse'] },
    });
    expect(archive.requests.filter((request) => !isListing(request))).toHaveLength(1);

    await finishLoading();
    // As one text, the way `content[]` prints it, and with a count from before a reload.
    for (const series of [
      '1300 Group of 1 series; 0610 Nurse',
      ['1300 Group of 4 series', 'GS-610'],
    ]) {
      const second = await search({ series, agencies, limit: 5, cursor: first.next_cursor });
      expect(numbersOf(second)).toEqual([2, 1]);
      expect(second).toMatchObject({ totalCount: 4, applied: first.applied });
    }
  });

  it('answers page two from the pages it kept while the listing is still loading', async () => {
    archive.records = numbered(1, 5, inSeries('1360'));
    archive.latency = (request) => (isListing(request) ? 300 * SECOND : 1);
    const first = await search({ series: ['1360'], limit: 2 });
    const second = await search({ series: ['1360'], limit: 2, cursor: first.next_cursor });
    expect(numbersOf(second)).toEqual([3, 2]);
    expect(archive.requests.filter((request) => !isListing(request))).toHaveLength(1);
  });
});

it.each([
  ['before', 1, [2, 1]],
  ['after', 30 * SECOND, [2]],
])('has what closes today when it is read %s midnight in Washington', async (_, latency, open) => {
  archive.records = ['2026-12-22', '2026-12-23'].flatMap((positionCloseDate, index) =>
    numbered(1 + index, 1, { ...inSeries('1360'), positionCloseDate }),
  );
  await loadCodeLists();
  archive.latency = () => latency;
  vi.setSystemTime(Date.parse('2026-12-23T04:59:40Z'));

  const data = await search({ series: ['1360'] });

  expect(archive.requests[0]?.query).toMatchObject({ StartPositionCloseDate: '2026-12-22' });
  expect(numbersOf(data)).toEqual(open);
});

describe('what a live read says about itself', () => {
  const unchecked = (agencies: string) =>
    `Read live for ${agencies}; the few announcements USAJOBS published without an agency code were not checked.`;

  it.each<[Input, string | undefined]>([
    [{ agencies: ['BIT'] }, unchecked('this agency')],
    [{ agencies: ['BIT', 'HLA'] }, unchecked('these agencies')],
    [{ agencies: ['BIT', 'PPB'] }, unchecked('this agency')],
    [{ agencies: ['DIVA'] }, undefined],
    [{ agencies: ['PPB'] }, undefined],
    [{ series: ['1360'] }, undefined],
  ])('for %o', async (input, notice) => {
    archive.records = ['QXTB', 'QXHB', 'ZP01'].flatMap((hiringAgencyCode, index) =>
      numbered(1 + index, 1, {
        hiringAgencyCode,
        hiringDepartmentCode: hiringAgencyCode.slice(0, 2),
        ...inSeries('1360'),
      }),
    );
    expect((await search(input)).notice).toBe(notice);
    // The whole listing has those announcements too.
    await finishLoading();
    expect(await search(input)).not.toHaveProperty('notice');
  });

  it.each([
    [1, '1 announcement in this scope could not be read and is missing here.'],
    [2, '2 announcements in this scope could not be read and are missing here.'],
  ])('with %i records it could not read', async (count, notice) => {
    archive.records = [
      ...numbered(1, 3, inSeries('1360')),
      ...numbered(4, count, { ...inSeries('1360'), positionOpenDate: '2026-12-1' }),
    ];
    expect(await search({ series: ['1360'] })).toMatchObject({ totalCount: 3, notice });
    // How many of those in the whole listing were in this scope can't be told.
    await finishLoading();
    expect(await search({ series: ['1360'] })).not.toHaveProperty('notice');
  });

  it.each([
    [1, '1 announcement could not be read; if it is in the series asked for, it is missing here.'],
    [2, '2 announcements could not be read; any in the series asked for are missing here.'],
  ])('with %i it could not read beside a group of series', async (count, notice) => {
    archive.records = [
      ...numbered(1, 3, inSeries('1360')),
      ...numbered(4, count, { ...inSeries('0303'), positionOpenDate: '2026-12-1' }),
    ];
    const data = await search({ series: ['1300'], agencies: ['DIVA'] });
    expect(data).toMatchObject({ totalCount: 3, notice });
  });
});

describe('snapshot_loading', () => {
  const wait =
    'Repeat this call after the wait given; this scope needs the full listing, which keeps loading meanwhile.';
  const slowListing = (request: PageRequest) => (isListing(request) ? 45 * SECOND : 1);

  it('without a scope suggests one, and gives a wait after which the call works', async () => {
    archive.records = numbered(1, 501);
    archive.latency = () => 20 * SECOND;

    const error = await failed({ keywords: 'tide' });

    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: {
        reason: 'snapshot_loading',
        retryable: true,
        recovery: { hint: recoveryOf('snapshot_loading') },
      },
    });
    const { pages_read, pages_total, retryAfter } = error.data;
    expect(error.message).toBe(
      `The listing of open announcements is still loading: ${pages_read} of ${pages_total} pages are in.`,
    );
    expect(pages_total).toBe(7);
    await vi.advanceTimersByTimeAsync(Number(retryAfter) * SECOND);
    expect(await search({ keywords: 'tide' })).toMatchObject({ totalCount: 501 });
  });

  it('before every part has a page leaves out how many there are', async () => {
    archive.latency = () => 45 * SECOND;
    const { data, message } = await failed({});
    expect(message).toBe('The listing of open announcements is still loading: 0 pages are in.');
    expect(data).toMatchObject({ pages_read: 0, retryAfter: 60 });
    expect(data).not.toHaveProperty('pages_total');
  });

  it('in a scope of its own says to repeat the call now, which goes on from there', async () => {
    archive.records = numbered(1, 1100, inSeries('1360'));
    archive.latency = (request) => (isListing(request) ? 3600 * SECOND : 20 * SECOND);

    const error = await failed({ series: ['1360'] });

    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: 'USAJOBS did not send these announcements in time: 2 of 3 pages are in.',
      data: {
        reason: 'snapshot_loading',
        retryable: true,
        pages_read: 2,
        pages_total: 3,
        recovery: {
          hint: 'Repeat this call now; pages already read are kept for 15 minutes, so it continues where this one stopped.',
        },
      },
    });
    expect(error.data).not.toHaveProperty('retryAfter');
    expect(await search({ series: ['1360'] })).toMatchObject({ totalCount: 1100 });
    expect(archive.requests.filter((one) => !isListing(one)).map(({ page }) => page)).toEqual([
      1, 2, 3, 3,
    ]);
  });

  it.each<[string, Input, number]>([
    [
      'with more than five combinations',
      { series: ['1360', '0303', '0610'], agencies: ['BIT', 'HLA'] },
      0,
    ],
    ['of a group of agencies', { agencies: ['OT'] }, 0],
    ['of a group of series', { series: ['1300'] }, 0],
    ['of a group beside a series', { series: ['1360', '1300'] }, 0],
    ['with over 2,000 announcements', { series: ['1360'] }, 1],
  ])('in a scope %s says that this one needs the listing', async (_, input, scoped) => {
    archive.thin = true;
    archive.records = numbered(1, 2001, inSeries('1360'));
    archive.latency = slowListing;

    const { data } = await failed(input);

    expect(data).toMatchObject({ reason: 'snapshot_loading', recovery: { hint: wait } });
    expect(data.retryAfter).toBeGreaterThanOrEqual(10);
    expect(archive.requests.filter((one) => !isListing(one))).toHaveLength(scoped);
  });
});

describe('upstream_unavailable', () => {
  const expected = {
    code: JsonRpcErrorCode.ServiceUnavailable,
    data: {
      reason: 'upstream_unavailable',
      recovery: { hint: recoveryOf('upstream_unavailable') },
    },
  };

  it('when a scope gets no page before the time is up', async () => {
    archive.instead = () => silence;
    expect(await failed({ series: ['1360'] })).toMatchObject({
      ...expected,
      message: 'USAJOBS sent nothing in the time this call has.',
    });
  });

  it('when the scope can not be read', async () => {
    archive.instead = () => apologyPage(503);
    const { data, message } = await failed({ series: ['1360'] });
    expect(data).toMatchObject({ ...expected.data, status: 503 });
    expect(message).toBe('USAJOBS answered with HTTP 503 (failed after 3 attempts).');
  });

  it('when the listing can not be read', async () => {
    archive.instead = () => text('No', { status: 400 });
    expect(await failed({})).toMatchObject({
      message: 'USAJOBS answered with HTTP 400.',
      data: { reason: 'upstream_unavailable', retryable: false },
    });
  });

  it.each<[string, Input]>([
    ['agencies', { agencies: ['BIT'] }],
    ['agencies', { current_agency: 'BIT' }],
    ['series', { series: ['1360'] }],
    ['pay plans', { grade_min: 'WG-10' }],
  ])('when the list of %s never comes: %o', async (list, input) => {
    codeLists.instead = () => silence;
    expect(await failed(input)).toMatchObject({
      ...expected,
      message: `USAJOBS did not send its list of ${list} in time.`,
    });
    expect(archive.requests).toEqual([]);
  });

  it('is no answer to a call that needs no list', async () => {
    await hold(numbered(1, 1, { payScale: 'GS', minimumGrade: '12', maximumGrade: '12' }));
    codeLists.instead = () => text('No', { status: 400 });
    expect(await search({ grade_min: 'GS-12', hiring_paths: ['vet'] })).toMatchObject({
      totalCount: 1,
    });
  });
});

describe('keywords and names that are late', () => {
  const missing =
    'keywords were compared with titles and organizations only: USAJOBS did not send its series names and agency acronyms in time, so matches on those are missing. Repeat the search to include them, or pass series in place of keywords.';
  const records = [
    ...numbered(1, 1, { positionTitle: 'Oceanography Intern' }),
    ...numbered(2, 1, inSeries('1360')),
  ];

  it('are waited for', async () => {
    await hold(records);
    codeLists.latency = 9 * SECOND;
    const data = await search({ keywords: 'oceanography' });
    expect(numbersOf(data)).toEqual([2, 1]);
    expect(data).not.toHaveProperty('notice');
  });

  it('are given up on after ten seconds, and there for the next call', async () => {
    await hold(records);
    codeLists.latency = 12 * SECOND;
    const askedAt = Date.now();

    const early = await search({ keywords: 'oceanography' });

    expect(Date.now() - askedAt).toBe(10 * SECOND);
    expect(numbersOf(early)).toEqual([1]);
    expect(early).toMatchObject({ notice: missing });
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    const later = await search({ keywords: 'oceanography' });
    expect(numbersOf(later)).toEqual([2, 1]);
    expect(later).not.toHaveProperty('notice');
  });

  it('are not waited for once they have failed', async () => {
    await hold(records);
    codeLists.instead = (list) =>
      list === 'occupationalseries' ? text('No', { status: 400 }) : undefined;
    const askedAt = Date.now();
    expect(await search({ keywords: 'oceanography' })).toMatchObject({
      totalCount: 1,
      notice: missing,
    });
    expect(Date.now() - askedAt).toBeLessThan(SECOND);
  });

  it('are said to be missing only if the search went without them', async () => {
    archive.records = numbered(3, 1, { ...inSeries('0303'), hiringAgencyCode: 'QXTB' });
    // The list of agencies comes after the call gave up on it, and before the scope is read.
    codeLists.latency = 12 * SECOND;
    archive.latency = () => 20 * SECOND;

    const data = await search({ series: ['0303'], keywords: 'bit' });

    // The title has no such word, so the acronym was there to match.
    expect(numbersOf(data)).toEqual([3]);
    expect(data.notice ?? '').not.toContain('USAJOBS did not send its series names');
  });

  it('are not needed without keywords, and rows go without them', async () => {
    await hold(records);
    codeLists.latency = 60 * SECOND;
    const askedAt = Date.now();
    const { announcements } = await search({});
    expect(Date.now()).toBe(askedAt);
    expect(announcements[0]?.series).toEqual([{ code: '1360' }]);
  });
});

describe('a caller that cancels', () => {
  /** Cancels a call after `ms`, and gives the error it ends with. */
  async function cancelledAfter(ms: number, input: Input) {
    const owner = new AbortController();
    const running = track(
      runToolContract(searchOpeningsTool, input, { context: { signal: owner.signal } }),
    );
    await advance(ms);
    expect(running.result).toBeUndefined();
    owner.abort(new Error('Changed my mind'));
    await advance(1);
    if (running.result?.status !== 'fulfilled') throw new Error('Still running');
    return errorIn(running.result.value);
  }

  it.each<[string, Input]>([
    ['waits for a code list', { series: ['1360'] }],
    ['waits for names', { keywords: 'tide' }],
  ])('while it %s is told that it did', async (_, input) => {
    await hold(numbered(1, 1));
    codeLists.latency = 8 * SECOND;
    expect(await cancelledAfter(3 * SECOND, input)).toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
      message: expect.stringContaining('Changed my mind'),
    });
  });

  it('while it waits for the listing is told that it did, and the listing goes on', async () => {
    archive.records = numbered(1, 1);
    archive.latency = () => 5 * SECOND;
    expect(await cancelledAfter(2 * SECOND, {})).toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
    });
    expect(archive.cancelled).toEqual([]);
    await finishLoading();
    const before = archive.requests.length;
    expect(await search({})).toMatchObject({ totalCount: 1 });
    expect(archive.requests).toHaveLength(before);
  });

  it('while its scope is read stops that read', async () => {
    archive.records = numbered(1, 1, inSeries('1360'));
    await loadCodeLists();
    archive.latency = () => 5 * SECOND;
    expect(await cancelledAfter(2 * SECOND, { series: ['1360'] })).toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
    });
    expect(archive.cancelled.map(({ query }) => query.PositionSeries)).toEqual(['1360']);
  });
});
