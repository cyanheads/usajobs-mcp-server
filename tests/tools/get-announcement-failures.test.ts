/**
 * @fileoverview Tests for `usajobs_get_announcement` while USAJOBS is slow, fails, or sends what
 * can't be read: in what order the record and the text are asked for, what a call comes to when
 * either is missing, how long it takes, and what it stops when the caller cancels.
 * @module tests/tools/get-announcement-failures.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it, vi } from 'vitest';
import { getAnnouncementTool } from '@/mcp-server/tools/definitions/get-announcement.tool.js';
import { useAnnouncementTexts } from '../helpers/announcement-texts.js';
import { resultOf, track } from '../helpers/clock.js';
import { NOON, SECOND } from '../helpers/openings.js';
import { useServices } from '../helpers/services.js';
import { dataOf, errorIn, plainText } from '../helpers/tool-result.js';
import {
  type Answer,
  apologyPage,
  connectionLost,
  json,
  silence,
  stalledBody,
  text,
} from '../helpers/upstream.js';
import { announcement, announcementText, pageBody } from '../helpers/usajobs-records.js';

const services = useServices();
const { archive } = services;
const texts = useAnnouncementTexts(services);

type Data = z.infer<typeof getAnnouncementTool.output> & { notice?: string; retrieved_at: string };

const ID = '900000001';
const NINE_DIGITS = '123456789';
const URL_OF_JOB = `https://www.usajobs.gov/job/${ID}`;

const SLOW_HINT =
  'Wait about a minute, then repeat this call with the same id; USAJOBS is slow or not answering right now.';
const REFUSED_HINT =
  'USAJOBS refused this request and would refuse it again. Look on https://www.usajobs.gov instead.';
const UNREADABLE_HINT =
  'USAJOBS has changed the form of its answers and this server cannot read them, so repeating the call will not help. Look on https://www.usajobs.gov instead.';

/** A call from start to end, and how many milliseconds it took. */
async function call(id: string) {
  const askedAt = Date.now();
  const settled = await services.settle(runToolContract(getAnnouncementTool, { id }));
  if (settled.status === 'rejected') throw settled.reason;
  return { result: settled.value, took: Date.now() - askedAt };
}

/** One announcement and its text, which take a second each. */
function publish(announcementNumber = 'QX-1') {
  archive.records = [announcement({ announcementNumber })];
  archive.latency = () => SECOND;
  texts.records = [announcementText({ summary: 'Keep the tables.' })];
  texts.latency = SECOND;
}

const sentAt = (requests: readonly { at: number }[]) => requests.map(({ at }) => at - NOON);

describe('the record and the text', () => {
  it('are asked for together, the record first', async () => {
    publish();
    const { result, took } = await call(ID);
    expect(dataOf<Data>(result).text_status).toBe('complete');
    expect(sentAt(archive.requests)).toEqual([0]);
    expect(sentAt(texts.requests)).toEqual([250]);
    expect(took).toBe(1250);
  });

  it.each([
    ['the text', 3, 16],
    ['the record', 16, 3],
  ])('are both waited for, when %s takes longest', async (_what, record, textTime) => {
    publish();
    archive.latency = () => record * SECOND;
    texts.latency = textTime * SECOND;
    const { result, took } = await call(ID);
    const { retrieved_at, text: sections, text_status } = dataOf<Data>(result);
    expect(text_status).toBe('complete');
    expect(sections?.summary).toBe('Keep the tables.');
    expect(took).toBe(textTime > record ? 16_250 : 16_000);
    expect(Date.parse(retrieved_at) - NOON).toBe(took);
  });

  it('are asked for again under the other kind of number, once the first led nowhere', async () => {
    publish(NINE_DIGITS);
    archive.latency = () => 2 * SECOND;
    texts.latency = 10 * SECOND;
    const { result, took } = await call(NINE_DIGITS);
    expect(dataOf<Data>(result).text_status).toBe('complete');
    expect(sentAt(archive.requests)).toEqual([0, 2000]);
    expect(sentAt(texts.requests)).toEqual([250, 2250]);
    expect(texts.cancelled).toEqual([texts.requests[0]]);
    expect(took).toBe(12_250);
  });

  it('leave the text unasked for when the record is missing before its turn comes', async () => {
    archive.latency = () => 100;
    const { result, took } = await call('QX-NONE');
    expect(dataOf<Data>(result).found).toBe(false);
    expect(took).toBe(100);
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(texts.requests).toEqual([]);
  });

  it('are not waited for once there is no record', async () => {
    texts.latency = 40 * SECOND;
    archive.latency = () => 5 * SECOND;
    const { result, took } = await call('QX-NONE');
    expect(dataOf<Data>(result).found).toBe(false);
    expect(took).toBe(5 * SECOND);
    expect(texts.cancelled).toHaveLength(1);
  });
});

/** Ways to fail that another try would not mend. */
const UNREADABLE: [string, Answer][] = [
  ['a form it never had', json({ rows: [] })],
  ['a record it never had', json(pageBody([{ usajobsControlNumber: 'none' }]))],
];
const FOR_GOOD: [string, Answer][] = [
  ['a 400', text('Bad request', { status: 400 })],
  ['a 403', apologyPage(403)],
  ['a redirect', text('', { status: 302, headers: { location: 'https://www.usajobs.gov/' } })],
  ...UNREADABLE,
];
/** Ways to fail that pass. */
const FOR_NOW: [string, Answer][] = [
  ['a 503', apologyPage(503)],
  ['a 429', text('Slow down', { status: 429 })],
  ['a 500', text('Oops', { status: 500 })],
  ['a web page', apologyPage(200)],
  ['half an answer', text('{"data":[{"usajobs')],
  ['a broken connection', connectionLost],
];

describe('without the text', () => {
  /** The record is there in full, and nothing pretends that the text was read. */
  function expectRecordAlone({ result }: Awaited<ReturnType<typeof call>>) {
    const data = dataOf<Data>(result);
    expect(data).toMatchObject({
      found: true,
      announcement: { control_number: ID, title: 'Tide Table Clerk', location_count: 2 },
      text_status: 'unavailable',
    });
    expect(data.eligibility?.open_to.map(({ code }) => code)).toEqual(['public', 'vet']);
    expect(data).not.toHaveProperty('text');
    expect(data.eligibility).not.toHaveProperty('agency_clarification');
    const printed = plainText(result);
    expect(printed).toMatch(/^\*\*Text:\*\* unavailable$/m);
    expect(printed).toContain(data.notice);
    expect(printed).not.toContain('#### Summary');
    return data.notice;
  }

  it.each(FOR_NOW)(
    'after %s, the record comes alone, and a call can bring the rest',
    async (_what, answer) => {
      publish();
      texts.instead = () => answer;
      expect(expectRecordAlone(await call(ID))).toBe(
        'The text could not be read; call again for it.',
      );
      // It was given more than one try.
      expect(texts.requests).toHaveLength(3);
      expect(archive.requests).toHaveLength(1);

      texts.instead = () => undefined;
      await vi.advanceTimersByTimeAsync(60 * SECOND);
      expect(dataOf<Data>((await call(ID)).result).text_status).toBe('complete');
    },
  );

  it.each(FOR_GOOD)(
    'after %s, the record comes alone, and says where to read the rest',
    async (_what, answer) => {
      publish();
      texts.instead = () => answer;
      expect(expectRecordAlone(await call(ID))).toBe(
        `The text could not be read, and another call would not change that; read it at ${URL_OF_JOB}.`,
      );
      expect(texts.requests).toHaveLength(1);
    },
  );

  it.each<[string, Answer]>([
    ['is never answered', silence],
    ['stalls partway', stalledBody('{"data":[')],
  ])('which %s, the record comes alone when the time is up', async (_what, answer) => {
    publish();
    texts.instead = () => answer;
    const answered = await call(ID);
    expect(expectRecordAlone(answered)).toBe('The text could not be read; call again for it.');
    expect(answered.took).toBe(50 * SECOND);
  });

  it('whose second try would come too late, the record comes when the time is up', async () => {
    publish();
    archive.latency = () => 34 * SECOND;
    texts.instead = ({ at }) => (at - NOON < SECOND ? silence : undefined);
    texts.latency = 20 * SECOND;
    const answered = await call(ID);
    expect(expectRecordAlone(answered)).toBe('The text could not be read; call again for it.');
    expect(answered.took).toBe(50 * SECOND);
  });

  it('that failed before the record is in, the record is still waited for', async () => {
    publish();
    archive.latency = () => 20 * SECOND;
    texts.instead = () => text('Bad request', { status: 400 });
    const answered = await call(ID);
    expectRecordAlone(answered);
    expect(answered.took).toBe(20 * SECOND);
  });

  it('at first, a second try can bring it', async () => {
    publish();
    texts.instead = () => (texts.requests.length === 1 ? apologyPage(503) : undefined);
    const data = dataOf<Data>((await call(ID)).result);
    expect(data.text_status).toBe('complete');
    expect(texts.requests).toHaveLength(2);
  });

  it('for which USAJOBS asks to wait past the time limit, the record comes at once', async () => {
    publish();
    texts.instead = () => apologyPage(503, { 'retry-after': '28' });
    texts.latency = 25 * SECOND;
    const answered = await call(ID);
    expect(expectRecordAlone(answered)).toBe('The text could not be read; call again for it.');
    expect(answered.took).toBe(25_250);
    expect(texts.requests).toHaveLength(1);
  });

  it('under the other kind of number, the notice says both', async () => {
    publish(NINE_DIGITS);
    texts.instead = () => apologyPage(503);
    expect(expectRecordAlone(await call(NINE_DIGITS))).toBe(
      'Matched as an announcement number. The text could not be read; call again for it.',
    );
  });

  it('after a control-number or trailing-dot fallback, the notice omits the announcement-number line', async () => {
    publish('QX-1');
    texts.instead = () => apologyPage(503);
    expect(expectRecordAlone(await call(`#${ID}`))).toBe(
      'The text could not be read; call again for it.',
    );
    expect(expectRecordAlone(await call('QX-1.'))).toBe(
      'The text could not be read; call again for it.',
    );
  });
});

describe('without the record', () => {
  it.each(FOR_NOW)('after %s, the call fails for now', async (_what, answer) => {
    publish();
    archive.instead = () => answer;
    const { result } = await call(ID);
    expect(errorIn(result)).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringContaining('USAJOBS'),
      data: { reason: 'upstream_unavailable', retryable: true, recovery: { hint: SLOW_HINT } },
    });
    expect(archive.requests).toHaveLength(3);
    expect(plainText(result)).not.toContain('Keep the tables.');
  });

  it.each(FOR_GOOD)('after %s, the call fails for good', async (what, answer) => {
    publish();
    archive.instead = () => answer;
    texts.latency = 40 * SECOND;
    const { result, took } = await call(ID);
    const isUnreadable = UNREADABLE.some(([name]) => name === what);
    expect(errorIn(result)).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: {
        reason: 'upstream_unavailable',
        retryable: false,
        recovery: { hint: isUnreadable ? UNREADABLE_HINT : REFUSED_HINT },
      },
    });
    // A text that nobody needs any more is not waited for.
    expect(took).toBe(SECOND);
    expect(texts.cancelled).toHaveLength(1);
  });

  it.each<[string, Answer]>([
    ['is never answered', silence],
    ['stalls partway', stalledBody('{"data":[')],
  ])('which %s, the call fails when the time is up', async (_what, answer) => {
    publish();
    archive.instead = () => answer;
    const { result, took } = await call(ID);
    expect(errorIn(result)).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: 'USAJOBS did not send this announcement in time.',
      data: { reason: 'upstream_unavailable', retryable: true, recovery: { hint: SLOW_HINT } },
    });
    expect(took).toBe(50 * SECOND);
    expect(plainText(result)).not.toContain('Keep the tables.');
  });

  it('or the text, the call fails once, when the time is up', async () => {
    publish();
    archive.instead = () => silence;
    texts.instead = () => silence;
    const { result, took } = await call(ID);
    expect(errorIn(result).data.reason).toBe('upstream_unavailable');
    expect(took).toBe(50 * SECOND);
  });

  it('for a failure, the number is not tried as the other kind', async () => {
    publish(NINE_DIGITS);
    archive.instead = ({ query }) =>
      'USAJOBSControlNumbers' in query ? text('Oops', { status: 400 }) : undefined;
    const { result } = await call(NINE_DIGITS);
    expect(errorIn(result).data.reason).toBe('upstream_unavailable');
    expect(archive.requests).toHaveLength(1);
  });

  it('in the time for both kinds of number together, the call fails', async () => {
    publish(NINE_DIGITS);
    archive.latency = ({ query }) => ('USAJOBSControlNumbers' in query ? 30 : 25) * SECOND;
    const { result, took } = await call(NINE_DIGITS);
    expect(errorIn(result)).toMatchObject({
      message: 'USAJOBS did not send this announcement in time.',
      data: { reason: 'upstream_unavailable', retryable: true },
    });
    expect(took).toBe(50 * SECOND);
    expect(archive.requests).toHaveLength(2);
  });
});

describe('a caller that cancels', () => {
  /** Cancels a call after `ms`, and gives the error it ends with. */
  async function cancelledAfter(ms: number, id = ID) {
    const owner = new AbortController();
    const running = track(
      runToolContract(getAnnouncementTool, { id }, { context: { signal: owner.signal } }),
    );
    await vi.advanceTimersByTimeAsync(ms);
    expect(running.result).toBeUndefined();
    owner.abort(new Error('Changed my mind'));
    await vi.advanceTimersByTimeAsync(1);
    if (running.result?.status !== 'fulfilled') throw new Error('Still running');
    const requests = archive.requests.length + texts.requests.length;
    // Nothing goes on behind its back.
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    expect(archive.requests.length + texts.requests.length).toBe(requests);
    return errorIn(running.result.value);
  }
  const CANCELLED = { code: JsonRpcErrorCode.RequestCancelled };

  it('while both are on their way stops both', async () => {
    publish();
    archive.latency = () => 10 * SECOND;
    texts.latency = 10 * SECOND;
    expect(await cancelledAfter(3 * SECOND)).toMatchObject(CANCELLED);
    expect(archive.cancelled).toHaveLength(1);
    expect(texts.cancelled).toHaveLength(1);
  });

  it('while only the text is on its way gets no record either', async () => {
    publish();
    texts.latency = 10 * SECOND;
    expect(await cancelledAfter(3 * SECOND)).toMatchObject(CANCELLED);
    expect(archive.cancelled).toEqual([]);
    expect(texts.cancelled).toHaveLength(1);
  });

  it('while only the record is on its way stops it', async () => {
    publish();
    archive.latency = () => 10 * SECOND;
    expect(await cancelledAfter(3 * SECOND)).toMatchObject(CANCELLED);
    expect(archive.cancelled).toHaveLength(1);
    expect(texts.cancelled).toEqual([]);
  });

  it('while a failed text waits for its next try is not given the record', async () => {
    publish();
    texts.instead = () => apologyPage(503, { 'retry-after': '20' });
    expect(await cancelledAfter(3 * SECOND)).toMatchObject(CANCELLED);
  });

  it('after the text has failed for good, but before the record, is told so', async () => {
    publish();
    archive.latency = () => 10 * SECOND;
    texts.instead = () => text('Bad request', { status: 400 });
    expect(await cancelledAfter(3 * SECOND)).toMatchObject(CANCELLED);
    expect(archive.cancelled).toHaveLength(1);
  });

  it('during the second kind of number stops that one', async () => {
    publish(NINE_DIGITS);
    archive.latency = () => 2 * SECOND;
    texts.latency = 10 * SECOND;
    expect(await cancelledAfter(3 * SECOND, NINE_DIGITS)).toMatchObject(CANCELLED);
    expect(archive.cancelled.map(({ query }) => query)).toEqual([
      { AnnouncementNumbers: NINE_DIGITS },
    ]);
    expect(texts.cancelled).toHaveLength(2);
  });

  it('before it began has nothing asked', async () => {
    publish();
    const owner = new AbortController();
    owner.abort(new Error('Changed my mind'));
    const result = await resultOf(
      runToolContract(getAnnouncementTool, { id: ID }, { context: { signal: owner.signal } }),
    );
    expect(errorIn(result)).toMatchObject(CANCELLED);
    expect(archive.requests).toEqual([]);
    expect(texts.requests).toEqual([]);
  });
});
