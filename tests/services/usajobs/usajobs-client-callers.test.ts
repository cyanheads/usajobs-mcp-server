/**
 * @fileoverview Tests for how `UsajobsClient` tells that it is serving callers, which is what the
 * server's own loads slow down for.
 * @module tests/services/usajobs/usajobs-client-callers.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Deadline } from '@/services/usajobs/deadline.js';
import { type RequestOptions, UsajobsClient } from '@/services/usajobs/usajobs-client.js';
import { errorOf, resultOf, track } from '../../helpers/clock.js';
import {
  ANNOUNCEMENT_TEXT,
  ARCHIVE,
  codeListPath,
  delayed,
  json,
  noMatches,
  silence,
  text,
  useUpstream,
} from '../../helpers/upstream.js';
import { code, codeListBody } from '../../helpers/usajobs-records.js';

const upstream = useUpstream();
const deadlines: Deadline[] = [];
let client: UsajobsClient;
let served: number;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-22T17:00:00Z') });
  client = new UsajobsClient('0.0.0');
  served = 0;
  client.onCallersServed(() => {
    // It is told once there is nobody left, not just before.
    expect(client.isServingCallers).toBe(false);
    served += 1;
  });
});

afterEach(() => {
  client.dispose();
  for (const deadline of deadlines.splice(0)) deadline[Symbol.dispose]();
  vi.useRealTimers();
});

function options(overrides: Partial<RequestOptions> = {}, owner = new AbortController()) {
  const deadline = new Deadline(owner.signal);
  deadlines.push(deadline);
  return { context: createMockContext(), deadline, ...overrides };
}

/** One request, told from the others by its series. */
const ask = (series: string, given = options()) => client.fetchPage({ series }, given);
const sent = (series: string) => ({ PositionSeries: series });

describe('isServingCallers', () => {
  it('is true from the call until its answer', async () => {
    upstream.answer(ARCHIVE, sent('0001'), delayed(3000, noMatches));
    expect(client.isServingCallers).toBe(false);

    const request = track(ask('0001'));
    expect(client.isServingCallers).toBe(true);
    await vi.advanceTimersByTimeAsync(2999);
    expect(client.isServingCallers).toBe(true);
    expect(served).toBe(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(request.result?.status).toBe('fulfilled');
    expect(client.isServingCallers).toBe(false);
    expect(served).toBe(1);
  });

  it('is true for every kind of request', async () => {
    upstream.answer(ANNOUNCEMENT_TEXT, { USAJOBSControlNumbers: '1' }, noMatches);
    upstream.answer(codeListPath('payplans'), {}, json(codeListBody([code()])));

    const reads = [
      () => client.fetchText({ controlNumber: '1' }, options()),
      () => client.fetchCodeList('payplans', options()),
    ];
    for (const read of reads) {
      const request = read();
      expect(client.isServingCallers).toBe(true);
      await resultOf<unknown>(request);
      expect(client.isServingCallers).toBe(false);
    }
    expect(served).toBe(2);
  });

  it('is true while a request waits for its turn', async () => {
    // Four of the server's own fill the queue for ten seconds.
    for (const each of ['0001', '0002', '0003', '0004']) {
      upstream.answer(ARCHIVE, sent(each), delayed(10_000, noMatches));
      track(ask(each, options({ background: true })));
    }
    upstream.answer(ARCHIVE, sent('0005'), noMatches);
    expect(client.isServingCallers).toBe(false);

    const request = ask('0005');
    await vi.advanceTimersByTimeAsync(9000);
    expect(upstream.requests).toHaveLength(4);
    expect(client.isServingCallers).toBe(true);

    await resultOf(request);
    expect(client.isServingCallers).toBe(false);
  });

  it('is true between a failed try and the next', async () => {
    upstream.answer(ARCHIVE, sent('0001'), text('Internal error', { status: 500 }), noMatches);
    const request = ask('0001');
    // The first has failed, and the next is due in about a second.
    await vi.advanceTimersByTimeAsync(500);
    expect(upstream.requests).toHaveLength(1);

    expect(client.isServingCallers).toBe(true);
    expect(served).toBe(0);

    await resultOf(request);
    expect(client.isServingCallers).toBe(false);
    expect(served).toBe(1);
  });

  it('is false again after a failure', async () => {
    upstream.answer(ARCHIVE, sent('0001'), text('Bad request', { status: 400 }));

    await errorOf(ask('0001'));

    expect(client.isServingCallers).toBe(false);
    expect(served).toBe(1);
  });

  it('is false again after a cancellation', async () => {
    upstream.answer(ARCHIVE, sent('0001'), silence);
    const owner = new AbortController();
    const request = track(ask('0001', options({}, owner)));
    await vi.advanceTimersByTimeAsync(1000);

    owner.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect(request.result?.status).toBe('rejected');
    expect(client.isServingCallers).toBe(false);
    expect(served).toBe(1);
  });

  it("is false for the server's own work", async () => {
    upstream.answer(ARCHIVE, sent('0001'), delayed(3000, noMatches));

    const request = ask('0001', options({ background: true }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(client.isServingCallers).toBe(false);

    await resultOf(request);
    expect(served).toBe(0);
  });
});

describe('onCallersServed', () => {
  it('waits for the last of several requests', async () => {
    upstream.answer(ARCHIVE, sent('0001'), delayed(1000, noMatches));
    upstream.answer(ARCHIVE, sent('0002'), delayed(5000, noMatches));
    const requests = Promise.all([ask('0001'), ask('0002')]);

    await vi.advanceTimersByTimeAsync(5249);
    expect(client.isServingCallers).toBe(true);
    expect(served).toBe(0);

    await resultOf(requests);
    expect(served).toBe(1);
  });

  it('tells each time, and every listener, until that one is disposed', async () => {
    for (const each of ['0001', '0002', '0003']) upstream.answer(ARCHIVE, sent(each), noMatches);
    let others = 0;
    const other = client.onCallersServed(() => {
      others += 1;
    });

    await resultOf(ask('0001'));
    await resultOf(ask('0002'));
    other[Symbol.dispose]();
    await resultOf(ask('0003'));

    expect(served).toBe(3);
    expect(others).toBe(2);
  });
});
