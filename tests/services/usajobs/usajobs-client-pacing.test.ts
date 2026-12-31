/**
 * @fileoverview Tests for when `UsajobsClient` sends a request and when it gives up: the shared
 * queue, its cooldown, retries, time limits, cancellation, and shutdown.
 * @module tests/services/usajobs/usajobs-client-pacing.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND_BUDGET_MS, Deadline } from '@/services/usajobs/deadline.js';
import { isOutOfTime } from '@/services/usajobs/upstream-errors.js';
import {
  disposeUsajobsClient,
  getUsajobsClient,
  initUsajobsClient,
  type RequestOptions,
  UsajobsClient,
} from '@/services/usajobs/usajobs-client.js';
import { errorOf, resultOf, track } from '../../helpers/clock.js';
import {
  ANNOUNCEMENT_TEXT,
  type Answer,
  ARCHIVE,
  apologyPage,
  codeListPath,
  delayed,
  json,
  noMatches,
  silence,
  stalledBody,
  text,
  useUpstream,
} from '../../helpers/upstream.js';
import {
  announcementText,
  code,
  codeListBody,
  pageBody,
  sparseAnnouncement,
} from '../../helpers/usajobs-records.js';

const START = Date.parse('2026-12-21T15:00:00Z');

const upstream = useUpstream();
const deadlines: Deadline[] = [];
let client: UsajobsClient;

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  client = new UsajobsClient('0.0.0');
});

afterEach(() => {
  client.dispose();
  for (const deadline of deadlines.splice(0)) deadline[Symbol.dispose]();
  vi.useRealTimers();
});

/** Options with their own deadline: 50 seconds, unless the test says otherwise. */
function within(budgetMs?: number, owner = new AbortController().signal): RequestOptions {
  const deadline = new Deadline(owner, budgetMs);
  deadlines.push(deadline);
  return { context: createMockContext(), deadline };
}

const inBackground = (): RequestOptions => ({ ...within(BACKGROUND_BUDGET_MS), background: true });

/** One request the tests can tell from the others by its series. */
const ask = (series: string, options = within()) => client.fetchPage({ series }, options);
const sent = (series: string) => ({ PositionSeries: series });

/** Which series was asked for when, in milliseconds from the start of the test. */
const timeline = () =>
  upstream.requests.map(({ at, request }) => [
    new URL(request.url).searchParams.get('PositionSeries'),
    at - START,
  ]);
const sentAt = () => upstream.requests.map(({ at }) => at - START);

const oneRow = json(pageBody([sparseAnnouncement()]));
const page = { rows: [expect.objectContaining({ usajobsControlNumber: '900000001' })] };

describe('the queue', () => {
  it('starts requests a quarter of a second apart', async () => {
    for (const series of ['0001', '0002', '0003'])
      upstream.answer(ARCHIVE, sent(series), noMatches);

    await resultOf(Promise.all(['0001', '0002', '0003'].map((series) => ask(series))));

    expect(timeline()).toEqual([
      ['0001', 0],
      ['0002', 250],
      ['0003', 500],
    ]);
  });

  it('has four requests out at most', async () => {
    const series = ['0001', '0002', '0003', '0004', '0005', '0006'];
    for (const each of series) upstream.answer(ARCHIVE, sent(each), delayed(10_000, noMatches));

    await resultOf(Promise.all(series.map((each) => ask(each))));

    expect(sentAt()).toEqual([0, 250, 500, 750, 10_000, 10_250]);
  });

  it('counts a request as out until its body has arrived', async () => {
    for (const each of ['0001', '0002', '0003', '0004']) {
      upstream.answer(ARCHIVE, sent(each), stalledBody('{"data":['));
      track(ask(each, within(20_000)));
    }
    upstream.answer(ARCHIVE, sent('0005'), noMatches);

    await resultOf(ask('0005'));

    expect(timeline().at(-1)).toEqual(['0005', 20_000]);
  });

  it('turns a request away when a hundred are waiting, without sending it', async () => {
    upstream.always(ARCHIVE, sent('0001'), silence);
    const waiting = Array.from({ length: 101 }, () => track(ask('0001')));
    await vi.advanceTimersByTimeAsync(0);
    expect(waiting.every(({ result }) => result === undefined)).toBe(true);

    const turnedAway = track(ask('0002'));
    await vi.advanceTimersByTimeAsync(0);

    expect(turnedAway.result).toMatchObject({ status: 'rejected' });
    expect(isOutOfTime((turnedAway.result as PromiseRejectedResult).reason)).toBe(true);
    expect(upstream.requests).toHaveLength(1);
  });

  it('takes requests again once one has left the full queue', async () => {
    upstream.always(ARCHIVE, sent('0001'), silence);
    for (let i = 0; i < 101; i++) track(ask('0001'));

    await vi.advanceTimersByTimeAsync(250);
    const next = track(ask('0002'));
    await vi.advanceTimersByTimeAsync(0);

    expect(next.result).toBeUndefined();
  });
});

describe('the cooldown', () => {
  it.each([503, 429])('holds the other queued requests for two seconds on a %i', async (status) => {
    upstream.answer(ARCHIVE, sent('0001'), delayed(100, apologyPage(status)), noMatches);
    upstream.answer(ARCHIVE, sent('0002'), noMatches);
    upstream.answer(ARCHIVE, sent('0003'), noMatches);

    await resultOf(Promise.all([ask('0001'), ask('0002'), ask('0003')]));

    expect(timeline()).toEqual([
      ['0001', 0],
      ['0002', 2100],
      ['0003', 2350],
      ['0001', 2600],
    ]);
  });

  it('holds a request that arrives while it lasts', async () => {
    upstream.answer(ARCHIVE, sent('0001'), apologyPage(503), noMatches);
    upstream.answer(ARCHIVE, sent('0002'), noMatches);
    const first = ask('0001');
    await vi.advanceTimersByTimeAsync(500);

    await resultOf(Promise.all([first, ask('0002')]));

    expect(timeline()).toEqual([
      ['0001', 0],
      ['0002', 2000],
      ['0001', 2250],
    ]);
  });

  it.each<[string, Answer]>([
    ['a 500', text('', { status: 500 })],
    ['a refusal', text('', { status: 400 })],
    ['a web page with a 200', apologyPage(200)],
  ])('is not set off by %s', async (_, answer) => {
    upstream.answer(ARCHIVE, sent('0001'), delayed(100, answer));
    upstream.answer(ARCHIVE, sent('0002'), noMatches);
    track(ask('0001', within(500)));

    await resultOf(ask('0002'));

    expect(timeline()).toEqual([
      ['0001', 0],
      ['0002', 250],
    ]);
  });

  it('lasts 16 seconds when four requests fail together', async () => {
    const together = ['0001', '0002', '0003', '0004'];
    for (const [i, series] of together.entries()) {
      upstream.answer(ARCHIVE, sent(series), delayed(1000 - 250 * i, apologyPage(503)), noMatches);
    }
    upstream.answer(ARCHIVE, sent('0005'), noMatches);

    await resultOf(Promise.all([...together, '0005'].map((series) => ask(series))));

    expect(sentAt()).toEqual([0, 250, 500, 750, 17_000, 17_250, 17_500, 17_750, 18_000]);
    expect(timeline()[4]).toEqual(['0005', 17_000]);
  });

  it('starts over at two seconds after a success', async () => {
    upstream.answer(ARCHIVE, sent('0001'), apologyPage(503), noMatches);
    upstream.answer(ARCHIVE, sent('0002'), apologyPage(503), noMatches);
    await resultOf(ask('0001'));

    await resultOf(ask('0002'));

    expect(timeline()).toEqual([
      ['0001', 0],
      ['0001', 2000],
      ['0002', 2250],
      ['0002', 4250],
    ]);
  });

  it.each([429, 503])('honors Retry-After on HTTP %i for every request', async (status) => {
    upstream.answer(
      ARCHIVE,
      sent('0001'),
      delayed(100, apologyPage(status, { 'retry-after': '12' })),
      noMatches,
    );
    upstream.answer(ARCHIVE, sent('0002'), noMatches);

    await resultOf(Promise.all([ask('0001'), ask('0002')]));

    expect(timeline()).toEqual([
      ['0001', 0],
      ['0002', 12_100],
      ['0001', 12_350],
    ]);
  });
});

describe('retries', () => {
  const readers: [string, Answer, (options: RequestOptions) => Promise<unknown>][] = [
    [ARCHIVE, oneRow, (options) => client.fetchPage({ controlNumber: '900000001' }, options)],
    [
      ANNOUNCEMENT_TEXT,
      json(pageBody([announcementText()])),
      (options) => client.fetchText({ controlNumber: '900000001' }, options),
    ],
    [
      codeListPath('payplans'),
      json(codeListBody([code()])),
      (options) => client.fetchCodeList('payplans', options),
    ],
  ];
  const parametersOf = (path: string): Record<string, string> =>
    path === codeListPath('payplans') ? {} : { USAJOBSControlNumbers: '900000001' };

  it.each(readers)('tries %s three times for a caller', async (path, _, read) => {
    upstream.always(path, parametersOf(path), apologyPage(503));

    const error = await errorOf(read(within()));

    expect(sentAt()).toEqual([0, 2000, 6000]);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable', status: 503 },
    });
  });

  it.each(readers)('tries %s six times in the background', async (path, _, read) => {
    upstream.always(path, parametersOf(path), apologyPage(503));

    const error = await errorOf(read(inBackground()));

    expect(sentAt()).toEqual([0, 2000, 6000, 14_000, 30_000, 60_000]);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable', status: 503 },
    });
  });

  it.each(readers)('reads %s on the last background try', async (path, answer, read) => {
    const down = apologyPage(503);
    upstream.answer(path, parametersOf(path), down, down, down, down, down, answer);

    expect(await resultOf(read(inBackground()))).toBeTruthy();
    expect(upstream.requests).toHaveLength(6);
  });

  it('waits about one second, then two, after an error that closes nothing', async () => {
    upstream.always(ARCHIVE, sent('0001'), text('', { status: 500 }));

    await errorOf(ask('0001'));

    const [first = Number.NaN, second = Number.NaN, third = Number.NaN] = sentAt();
    expect(upstream.requests).toHaveLength(3);
    expect(second - first).toBeGreaterThanOrEqual(750);
    expect(second - first).toBeLessThanOrEqual(1250);
    expect(third - second).toBeGreaterThanOrEqual(1500);
    expect(third - second).toBeLessThanOrEqual(2500);
  });

  it('has room for one more try after a 503 that took 30 seconds', async () => {
    upstream.answer(
      ARCHIVE,
      sent('0001'),
      delayed(30_000, apologyPage(503)),
      delayed(17_000, oneRow),
    );

    expect(await resultOf(ask('0001'))).toMatchObject(page);
    expect(sentAt()).toEqual([0, 32_000]);
  });

  it('hands a waiting request the slot of one that is backing off', async () => {
    upstream.answer(ARCHIVE, sent('0001'), text('', { status: 502 }), noMatches);
    upstream.answer(ARCHIVE, sent('0002'), noMatches);

    await resultOf(Promise.all([ask('0001'), ask('0002')]));

    expect(timeline().map(([series]) => series)).toEqual(['0001', '0002', '0001']);
  });

  describe('Retry-After', () => {
    it.each([429, 503])('is honoured as a date on HTTP %i', async (status) => {
      const retryAfter = 'Mon, 21 Dec 2026 15:00:12 GMT';
      upstream.answer(
        ARCHIVE,
        sent('0001'),
        apologyPage(status, { 'retry-after': retryAfter }),
        noMatches,
      );

      await resultOf(ask('0001'));

      expect(sentAt()).toEqual([0, 12_000]);
    });

    it('counts as no wait when its date has passed, and does not shorten the cooldown', async () => {
      const retryAfter = 'Mon, 21 Dec 2026 14:59:00 GMT';
      upstream.always(ARCHIVE, sent('0001'), apologyPage(503, { 'retry-after': retryAfter }));

      const error = await errorOf(ask('0001'));

      expect(sentAt()).toEqual([0, 2000, 6000]);
      expect((error as McpError).data).toMatchObject({ retryAfter: 0 });
    });

    it('is ignored when it cannot be read', async () => {
      upstream.always(ARCHIVE, sent('0001'), apologyPage(503, { 'retry-after': 'soon' }));

      const error = await errorOf(ask('0001'));

      expect(sentAt()).toEqual([0, 2000, 6000]);
      expect((error as McpError).data).toEqual({ reason: 'upstream_unavailable', status: 503 });
    });

    it('is passed on once the tries are spent', async () => {
      upstream.always(
        ARCHIVE,
        sent('0001'),
        text('', { status: 429, headers: { 'retry-after': '7' } }),
      );

      const error = await errorOf(ask('0001'));

      expect(error).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
      expect((error as McpError).data).toEqual({
        reason: 'upstream_unavailable',
        retryAfter: 7,
        status: 429,
      });
      expect(upstream.requests).toHaveLength(3);
    });

    it.each([
      ['is longer than any wait here', '45', undefined],
      ['is longer than the call has left', '20', 10_000],
    ])('ends the request at once when it %s', async (_, seconds, budgetMs) => {
      upstream.answer(ARCHIVE, sent('0001'), apologyPage(503, { 'retry-after': seconds }));

      const error = await errorOf(ask('0001', within(budgetMs)));

      expect(Date.now()).toBe(START);
      expect((error as McpError).data).toEqual({
        reason: 'upstream_unavailable',
        retryAfter: Number(seconds),
        status: 503,
      });
    });
  });
});

describe('time limits', () => {
  it('gives up on a body that stalls after 35 seconds, and asks again', async () => {
    upstream.answer(ARCHIVE, sent('0001'), stalledBody('{"data":['), oneRow);

    expect(await resultOf(ask('0001'))).toMatchObject(page);

    const [, second = Number.NaN] = sentAt();
    expect(second).toBeGreaterThanOrEqual(35_750);
    expect(second).toBeLessThanOrEqual(36_250);
  });

  it.each<[string, Answer]>([
    ['no answer', silence],
    ['a stalled body', stalledBody('{"data":[')],
  ])('reports %s in every background try as an upstream failure', async (_, answer) => {
    upstream.always(ARCHIVE, sent('0001'), answer);

    const error = await errorOf(ask('0001', inBackground()));

    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringContaining('did not answer in 35 s'),
    });
    expect((error as McpError).data).toEqual({ reason: 'upstream_unavailable' });
    expect(upstream.requests).toHaveLength(6);
  });

  it('counts an apology page that stalls as the 503 it came with', async () => {
    const stalledPage: Answer = async (request) =>
      new Response((await stalledBody('<html>')(request)).body, { status: 503 });
    upstream.answer(ARCHIVE, sent('0001'), stalledPage, noMatches);

    await resultOf(ask('0001'));

    expect(sentAt()).toEqual([0, 37_000]);
  });

  it.each<[string, Answer]>([
    ['no answer', silence],
    ['a stalled body', stalledBody('{"data":[')],
  ])('ends a call that gets %s when its 50 seconds are up', async (_, answer) => {
    upstream.always(ARCHIVE, sent('0001'), answer);

    const error = await errorOf(ask('0001'));

    expect(Date.now() - START).toBe(50_000);
    expect(isOutOfTime(error)).toBe(true);
    expect(error).toMatchObject({ code: JsonRpcErrorCode.Timeout });
    expect(upstream.requests).toHaveLength(2);
    expect(upstream.requests[1]?.request.signal.aborted).toBe(true);
  });

  it('is out of time, not failed, when a second slow 503 outlasts the call', async () => {
    upstream.always(ARCHIVE, sent('0001'), delayed(30_000, apologyPage(503)));

    const error = await errorOf(ask('0001'));

    expect(Date.now() - START).toBe(50_000);
    expect(isOutOfTime(error)).toBe(true);
  });

  it('is out of time at once when another try no longer fits', async () => {
    upstream.answer(ARCHIVE, sent('0001'), delayed(9900, text('', { status: 500 })));

    const error = await errorOf(ask('0001', within(10_000)));

    expect(Date.now() - START).toBe(9900);
    expect(isOutOfTime(error)).toBe(true);
  });

  it('refuses a wait longer than the call has left, without waiting it out', async () => {
    upstream.answer(ARCHIVE, sent('0001'), apologyPage(503, { 'retry-after': '20' }), noMatches);
    const patient = ask('0001');
    await vi.advanceTimersByTimeAsync(1000);

    const error = await errorOf(ask('0002', within(10_000)));

    expect(Date.now() - START).toBe(1000);
    expect(isOutOfTime(error)).toBe(true);
    await resultOf(patient);
  });

  it('drops a queued request as soon as a cooldown outlasts its call', async () => {
    upstream.answer(
      ARCHIVE,
      sent('0001'),
      delayed(100, apologyPage(503, { 'retry-after': '20' })),
      noMatches,
    );
    const patient = ask('0001');

    const error = await errorOf(ask('0002', within(10_000)));

    expect(Date.now() - START).toBe(100);
    expect(isOutOfTime(error)).toBe(true);
    await resultOf(patient);
  });

  it('sends nothing for a deadline that has passed', async () => {
    const options = within(1000);
    await vi.advanceTimersByTimeAsync(1000);

    expect(isOutOfTime(await errorOf(ask('0001', options)))).toBe(true);
  });

  it('shares one deadline between the requests of a call', async () => {
    const options = within(10_000);
    upstream.answer(ARCHIVE, sent('0001'), delayed(8000, noMatches));
    upstream.answer(ARCHIVE, sent('0002'), delayed(8000, noMatches));
    await resultOf(ask('0001', options));

    const error = await errorOf(ask('0002', options));

    expect(Date.now() - START).toBe(10_000);
    expect(isOutOfTime(error)).toBe(true);
  });
});

describe('cancellation', () => {
  const left = new Error('The caller left');

  /** Neither ending of this service: the caller cancelled, and is told so. */
  function expectCancelled(error: unknown) {
    expect(isOutOfTime(error)).toBe(false);
    expect(error).not.toMatchObject({ data: { reason: 'upstream_unavailable' } });
  }

  it.each<[string, Answer]>([
    ['before an answer', silence],
    ['in the middle of a body', stalledBody('{"data":[')],
  ])('ends a request %s, and does not try again', async (_, answer) => {
    const caller = new AbortController();
    upstream.answer(ARCHIVE, sent('0001'), answer);
    const request = track(ask('0001', within(undefined, caller.signal)));
    await vi.advanceTimersByTimeAsync(5000);

    caller.abort(left);
    await vi.advanceTimersByTimeAsync(0);

    expect(request.result).toMatchObject({
      status: 'rejected',
      reason: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expectCancelled((request.result as PromiseRejectedResult).reason);
    expect(upstream.requests[0]?.request.signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(upstream.requests).toHaveLength(1);
  });

  it('takes a queued request out of line, with the reason the caller gave', async () => {
    const caller = new AbortController();
    upstream.answer(ARCHIVE, sent('0001'), noMatches);
    upstream.answer(ARCHIVE, sent('0003'), noMatches);
    const first = ask('0001');
    const second = track(ask('0002', within(undefined, caller.signal)));
    const third = ask('0003');

    caller.abort(left);
    await resultOf(Promise.all([first, third]));

    expect(second.result).toEqual({ status: 'rejected', reason: left });
    expect(timeline()).toEqual([
      ['0001', 0],
      ['0003', 250],
    ]);
  });

  it('ends a wait between two tries', async () => {
    const caller = new AbortController();
    upstream.answer(ARCHIVE, sent('0001'), text('', { status: 500 }));
    const request = track(ask('0001', within(undefined, caller.signal)));
    await vi.advanceTimersByTimeAsync(500);

    caller.abort(left);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(request.result).toEqual({ status: 'rejected', reason: left });
    expect(upstream.requests).toHaveLength(1);
  });

  it('stays a cancellation when the time runs out right after it', async () => {
    const caller = new AbortController();
    upstream.answer(ARCHIVE, sent('0001'), silence);
    const request = track(ask('0001', within(10_000, caller.signal)));
    await vi.advanceTimersByTimeAsync(9999);

    caller.abort(left);
    await vi.advanceTimersByTimeAsync(1);

    expectCancelled((request.result as PromiseRejectedResult).reason);
  });

  it('sends nothing for a caller that has already left', async () => {
    expect(await errorOf(ask('0001', within(undefined, AbortSignal.abort(left))))).toBe(left);
  });
});

describe('shutdown', () => {
  it('rejects what is queued and lets what was sent finish', async () => {
    upstream.answer(ARCHIVE, sent('0001'), delayed(5000, oneRow));
    const underway = ask('0001');
    const queued = track(ask('0002'));

    client.dispose();
    await vi.advanceTimersByTimeAsync(0);

    expect(queued.result).toMatchObject({
      status: 'rejected',
      reason: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(await resultOf(underway)).toMatchObject(page);
    expect(upstream.requests).toHaveLength(1);
  });

  it('sends nothing afterwards', async () => {
    client.dispose();

    const error = await errorOf(ask('0001'));

    expect(error).toBeInstanceOf(McpError);
    expect(error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });

  it.each<[string, Answer]>([
    ['a page', oneRow],
    ['a 204', noMatches],
    ['a refusal', text('', { status: 400 })],
    ['an unfamiliar form', json({})],
  ])('leaves no timer running after %s', async (_, answer) => {
    upstream.answer(ARCHIVE, sent('0001'), answer);
    const options = within();
    const request = track(ask('0001', options));
    await vi.advanceTimersByTimeAsync(0);
    expect(request.result).toBeDefined();

    options.deadline[Symbol.dispose]();

    expect(vi.getTimerCount()).toBe(0);
  });

  it('hands out the client only between init and dispose', () => {
    expect(() => getUsajobsClient()).toThrow('initUsajobsClient()');

    const shared = initUsajobsClient('1.2.3');
    expect(getUsajobsClient()).toBe(shared);

    disposeUsajobsClient();
    expect(() => getUsajobsClient()).toThrow('initUsajobsClient()');
    expect(() => disposeUsajobsClient()).not.toThrow();
  });
});
