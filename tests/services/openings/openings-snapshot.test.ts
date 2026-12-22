/**
 * @fileoverview Tests for `OpeningsSnapshot` in one process: what a caller gets in each state and
 * how one state leads to the next, over stdio and over HTTP; the wait it is told; failures and
 * what is kept of them; callers that cancel; and shutdown at every stage.
 * @module tests/services/openings/openings-snapshot.test
 */

import { readdir } from 'node:fs/promises';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it, vi } from 'vitest';
import {
  disposeOpeningsSnapshot,
  getOpeningsSnapshot,
  initOpeningsSnapshot,
  type OpeningsSnapshot,
} from '@/services/openings/openings-snapshot.js';
import { Deadline } from '@/services/usajobs/deadline.js';
import { resultOf } from '../../helpers/clock.js';
import {
  type Call,
  HOUR,
  MINUTE,
  NOON,
  openingIn,
  type PageName,
  pageName,
  pagesOf,
  useOpenings,
} from '../../helpers/openings.js';
import { apologyPage, json, text } from '../../helpers/upstream.js';

const openings = useOpenings();
const { answerAtOnce, archive, ask, finish, load, open, started, timeline } = openings;

/** Ends a load at once: an answer that can't be read isn't asked for again. */
const unreadable = json({ unfamiliar: true });

/** Has these pages fail, and the others arrive as usual. */
function failing(...pages: PageName[]): void {
  archive.instead = (request) => (pages.includes(pageName(request)) ? unreadable : undefined);
}
const recovered = () => {
  archive.instead = () => undefined;
};

const clockTo = (ms: number) => vi.advanceTimersByTimeAsync(NOON + ms - Date.now());
const answerOf = ({ result }: Call) => (result?.status === 'fulfilled' ? result.value : undefined);
const names = (since = 0) => archive.requests.slice(since).map(pageName);

/** A snapshot whose listing is as of noon, with one announcement a window. */
async function loadedAtNoon(transport: 'http' | 'stdio' = 'stdio'): Promise<OpeningsSnapshot> {
  archive.records = pagesOf();
  const snapshot = open();
  snapshot.start(transport);
  await finish(snapshot);
  if (transport === 'stdio') await load(snapshot);
  expect(await snapshot.coverage()).toMatchObject({
    state: 'fresh',
    asOf: '2026-12-22T17:00:00.000Z',
  });
  return snapshot;
}

describe('with a usable listing', () => {
  it.each(['stdio', 'http'] as const)(
    'answers at once over %s, and asks for nothing',
    async (transport) => {
      const snapshot = await loadedAtNoon(transport);
      const before = archive.requests.length;

      const answer = await answerAtOnce(snapshot);

      expect(answer).toMatchObject({ state: 'ready', refreshing: false });
      expect(answer).toHaveProperty('openings.rows.length', 6);
      expect(archive.requests).toHaveLength(before);
    },
  );

  it('is fresh for three hours over stdio. The first call after that gets it, and starts a load', async () => {
    const snapshot = await loadedAtNoon();

    vi.setSystemTime(NOON + 3 * HOUR - 1);
    expect(await answerAtOnce(snapshot)).toMatchObject({ state: 'ready', refreshing: false });

    vi.setSystemTime(NOON + 3 * HOUR);
    expect(await answerAtOnce(snapshot)).toMatchObject({
      state: 'ready',
      refreshing: true,
      openings: { asOf: '2026-12-22T17:00:00.000Z' },
    });
    await finish(snapshot);
    expect(names(6)).toEqual(['A1', 'B1', 'C1', 'D1', 'E1', 'F1']);
    expect(await answerAtOnce(snapshot)).toMatchObject({
      refreshing: false,
      openings: { asOf: '2026-12-22T20:00:00.000Z' },
    });
  });

  it('serves the old listing until the whole new one is in', async () => {
    const snapshot = await loadedAtNoon();
    archive.latency = () => 2000;
    archive.records = [openingIn('A', 9, { positionTitle: 'New since noon' })];
    vi.setSystemTime(NOON + 4 * HOUR);
    snapshot.refresh();
    await started();

    // Five of the six windows are in by 6 seconds, the one with the new announcement among them.
    await clockTo(4 * HOUR + 6249);
    expect(await snapshot.coverage()).toMatchObject({ loading: { pagesRead: 5 } });
    expect(await answerAtOnce(snapshot)).toMatchObject({
      refreshing: true,
      openings: { asOf: '2026-12-22T17:00:00.000Z', rows: { length: 6 } },
    });

    await clockTo(4 * HOUR + 6250);
    expect(await answerAtOnce(snapshot)).toMatchObject({
      refreshing: false,
      openings: { asOf: '2026-12-22T21:00:00.000Z', rows: [{ title: 'New since noon' }] },
    });
  });

  it('is usable for 36 hours, and then a call waits for a new one', async () => {
    const snapshot = await loadedAtNoon();
    failing('A1');

    vi.setSystemTime(NOON + 36 * HOUR - 1);
    expect(await answerAtOnce(snapshot)).toMatchObject({ state: 'ready' });
    await finish(snapshot);

    recovered();
    archive.latency = () => 2000;
    vi.setSystemTime(NOON + 36 * HOUR);
    expect(await snapshot.peek()).toBeUndefined();
    expect(await snapshot.coverage()).toEqual({ state: 'none' });
    const answer = await load(snapshot);
    expect(answer).toMatchObject({
      state: 'ready',
      openings: { asOf: '2026-12-24T05:00:00.000Z' },
    });
  });

  it('keeps it when a refresh fails, and tries again no sooner than five minutes later', async () => {
    const snapshot = await loadedAtNoon();
    failing('C1');
    vi.setSystemTime(NOON + 3 * HOUR);
    snapshot.refresh();
    await finish(snapshot);
    const failedAt = Date.now();
    const before = archive.requests.length;
    recovered();

    vi.setSystemTime(failedAt + 5 * MINUTE - 1);
    expect(await answerAtOnce(snapshot)).toMatchObject({
      state: 'ready',
      refreshing: false,
      openings: { asOf: '2026-12-22T17:00:00.000Z' },
    });
    expect(archive.requests).toHaveLength(before);

    vi.setSystemTime(failedAt + 5 * MINUTE);
    expect(await answerAtOnce(snapshot)).toMatchObject({ state: 'ready', refreshing: true });
    await finish(snapshot);
    expect(names(before)).toEqual(['C1', 'D1', 'E1', 'F1']);
  });
});

describe('over HTTP', () => {
  it('loads at launch, with no call', async () => {
    archive.records = pagesOf();
    archive.latency = () => 2000;
    const snapshot = open();

    snapshot.start('http');
    await finish(snapshot);

    expect(timeline()).toEqual([
      ['A1', 0],
      ['B1', 250],
      ['C1', 2000],
      ['D1', 2250],
      ['E1', 4000],
      ['F1', 4250],
    ]);
  });

  it('loads again three hours after the oldest page of the last load, and again after that', async () => {
    const snapshot = await loadedAtNoon('http');

    await clockTo(3 * HOUR - 1);
    expect(archive.requests).toHaveLength(6);
    await clockTo(3 * HOUR);
    await finish(snapshot);
    expect(archive.requests[6]?.at).toBe(NOON + 3 * HOUR);

    await clockTo(6 * HOUR - 1);
    expect(archive.requests).toHaveLength(12);
    await clockTo(6 * HOUR);
    await finish(snapshot);
    expect(archive.requests).toHaveLength(18);
  });

  it('tries again five minutes after a failure, for as long as it fails', async () => {
    failing('A1');
    archive.latency = () => 1000;
    const snapshot = open();
    snapshot.start('http');
    await finish(snapshot);

    // It failed at 1 second, so the next is due at 5:01 and the one after that at 10:02.
    await clockTo(5 * MINUTE + 999);
    expect(names()).toEqual(['A1', 'B1']);
    await clockTo(5 * MINUTE + 1000);
    await finish(snapshot);
    await clockTo(10 * MINUTE + 1999);
    expect(names()).toEqual(['A1', 'B1', 'A1', 'B1']);

    recovered();
    await clockTo(10 * MINUTE + 2000);
    await finish(snapshot);
    expect(await snapshot.coverage()).toMatchObject({
      state: 'fresh',
      asOf: '2026-12-22T17:10:02.000Z',
    });
  });

  it("doesn't make a call wait out those five minutes, and counts them anew if it fails too", async () => {
    failing('A1');
    archive.latency = () => 1000;
    const snapshot = open();
    snapshot.start('http');
    await finish(snapshot);
    await clockTo(2 * MINUTE);

    expect(await load(snapshot)).toMatchObject({ state: 'failed' });
    expect(names()).toEqual(['A1', 'B1', 'A1', 'B1', 'C1']);

    await clockTo(7 * MINUTE + 999);
    expect(archive.requests).toHaveLength(5);
    await clockTo(7 * MINUTE + 1000);
    await finish(snapshot);
    expect(archive.requests).toHaveLength(7);
  });
});

describe('its timers', () => {
  it("don't keep the process up", async () => {
    using timers = vi.spyOn(globalThis, 'setTimeout');
    /** Whether each timer set for this long keeps the process up. */
    const holding = (ms: number) =>
      timers.mock.results
        .filter((_, index) => timers.mock.calls[index]?.[1] === ms)
        .map(({ value }) => (value as NodeJS.Timeout).hasRef());
    failing('F1');
    const snapshot = open();
    snapshot.start('http');
    await finish(snapshot);
    // One for the next try, and one for the pages kept until then.
    expect([holding(5 * MINUTE), holding(15 * MINUTE)]).toEqual([[false], [false]]);

    recovered();
    await load(snapshot);
    const age = Date.now() - Date.parse((await snapshot.peek())?.asOf ?? '');
    expect(holding(3 * HOUR - age)).toEqual([false]);
  });
});

describe('over stdio', () => {
  it('loads nothing until a call needs it, and nothing after that without one', async () => {
    archive.records = pagesOf();
    const snapshot = open();

    snapshot.start('stdio');
    await clockTo(4 * HOUR);
    expect(await snapshot.peek()).toBeUndefined();
    expect(await snapshot.coverage()).toEqual({ state: 'none' });
    expect(archive.requests).toEqual([]);

    expect(await load(snapshot)).toMatchObject({ state: 'ready', refreshing: false });
    expect(vi.getTimerCount()).toBe(0);
    await clockTo(48 * HOUR);
    expect(archive.requests).toHaveLength(6);
  });
});

describe('with nothing to serve', () => {
  it('has every caller wait for the same load', async () => {
    archive.records = pagesOf();
    archive.latency = () => 2000;
    const snapshot = open();
    const calls = [await ask(snapshot), await ask(snapshot)];
    await started();
    await clockTo(3000);
    calls.push(await ask(snapshot));

    const answers = await resultOf(Promise.all(calls.map(({ promise }) => promise)));

    for (const answer of answers) {
      expect(answer).toMatchObject({ state: 'ready', refreshing: false });
      expect(answer).toHaveProperty('openings.rows.length', 6);
    }
    expect(names()).toEqual(['A1', 'B1', 'C1', 'D1', 'E1', 'F1']);
    expect(calls.map(({ answeredAt }) => answeredAt)).toEqual([
      NOON + 4500,
      NOON + 4500,
      NOON + 4500,
    ]);
  });

  describe('and pages that take 11 seconds', () => {
    /*
     * Three at a time, A1, B1, and C1 are in by 11.5 seconds and D1, E1, and F1 by 22.5. A2 goes
     * out at 22, E2 at 22.25, F2 at 22.5, and A3 at 33, when the first call gives up. From then on
     * it is two at a time: nothing takes the place of E2 at 33.25, and E3 goes out at 33.5.
     */
    async function slowLoad(): Promise<{ first: Call; snapshot: OpeningsSnapshot }> {
      archive.records = pagesOf({ A: 3, B: 1, C: 2, D: 2, E: 7, F: 4 });
      archive.latency = () => 11_000;
      const snapshot = open();
      const first = await ask(snapshot);
      await started();
      return { first, snapshot };
    }

    it('says it is loading as soon as the pace shows that the rest will come too late', async () => {
      const { first } = await slowLoad();
      await clockTo(32_999);
      expect(first.result).toBeUndefined();

      /*
       * A2 sets the pace at 33 seconds. Left are A 1, C 1, D 1, E 6, and F 3 pages, 132 seconds,
       * less 10.75 for E2 and 10.5 for F2. Window E alone needs 55.25, and the call has 17. Two
       * at a time, all of it takes 110.75 / 2 = 55.375.
       */
      await clockTo(33_000);
      expect(answerOf(first)).toEqual({
        state: 'loading',
        retryAfter: 56,
        pagesRead: 7,
        pagesTotal: 19,
      });
    });

    it('is done by the time it told the caller to come back', async () => {
      const { snapshot } = await slowLoad();
      await clockTo(33_000 + 56_000);

      expect(await answerAtOnce(snapshot)).toMatchObject({ state: 'ready', refreshing: false });
      expect(archive.requests).toHaveLength(19);
    });

    it('says so at once to a call that comes when it is already plain', async () => {
      const { snapshot } = await slowLoad();
      await clockTo(34_000);

      // E3 has half a second behind it: 55 less 0.5. That is more than half of what all have left, 108.5.
      expect(await answerAtOnce(snapshot)).toEqual({
        state: 'loading',
        retryAfter: 55,
        pagesRead: 9,
        pagesTotal: 19,
      });
    });

    it('has a call wait that comes late enough for the rest to arrive in its time', async () => {
      const { snapshot } = await slowLoad();
      await clockTo(45_000);
      const call = await ask(snapshot);

      await resultOf(call.promise);

      // Window E takes longest: E4 went out at 44.5, and E5 to E7 follow. The call had until 95.
      expect(answerOf(call)).toMatchObject({ state: 'ready' });
      expect(call.answeredAt).toBe(NOON + 88_500);
    });
  });

  it('says to come back in a minute when the time runs out before there is a pace', async () => {
    archive.records = pagesOf();
    archive.latency = () => 30_000;
    const call = await ask(open());
    await started();

    // A1, B1, and C1 are in by 30.5 seconds. No other page can be by 50.
    expect(await resultOf(call.promise)).toEqual({
      state: 'loading',
      retryAfter: 60,
      pagesRead: 3,
    });
    expect(call.answeredAt).toBe(NOON + 50_000);
  });

  it('never says to come back in less than ten seconds', async () => {
    archive.records = pagesOf({ A: 3, B: 1, C: 2, D: 2, E: 7, F: 4 });
    archive.latency = () => 2000;
    const snapshot = open();
    const first = await ask(snapshot);
    await started();
    // Only E7 is missing. It went out at 14.25 and will be in at 16.25.
    await clockTo(14_500);

    const hurried = await ask(snapshot, 1000);

    expect(await hurried.promise).toEqual({
      state: 'loading',
      retryAfter: 10,
      pagesRead: 18,
      pagesTotal: 19,
    });
    expect(hurried.answeredAt).toBe(NOON + 14_500);
    expect(await resultOf(first.promise)).toMatchObject({ state: 'ready' });
    expect(first.answeredAt).toBe(NOON + 16_250);
  });

  it('never says to come back in more than two minutes', async () => {
    archive.records = pagesOf({ E: 12 });
    archive.latency = ({ page }) => (page === 1 ? 5000 : 25_000);
    const call = await ask(open());
    await started();

    // E1 is in at 10.25 seconds and E2 at 35.25. Ten more follow, 250 seconds.
    expect(await resultOf(call.promise)).toEqual({
      state: 'loading',
      retryAfter: 120,
      pagesRead: 7,
      pagesTotal: 17,
    });
    expect(call.answeredAt).toBe(NOON + 35_250);
  });
});

describe('a load that fails', () => {
  it('is over at once for every caller that waits, and the next call starts another', async () => {
    archive.records = pagesOf();
    archive.latency = () => 2000;
    failing('B1');
    const snapshot = open();
    const calls = [await ask(snapshot), await ask(snapshot)];
    await started();

    const answers = await resultOf(Promise.all(calls.map(({ promise }) => promise)));

    for (const answer of answers) {
      expect(answer).toMatchObject({
        state: 'failed',
        error: { data: { reason: 'upstream_unavailable', retryable: false } },
      });
    }
    expect(calls.map(({ answeredAt }) => answeredAt)).toEqual([NOON + 2250, NOON + 2250]);
    expect(await snapshot.coverage()).toEqual({ state: 'none' });

    recovered();
    const before = archive.requests.length;
    expect(await load(snapshot)).toMatchObject({ state: 'ready' });
    expect(archive.requests[before]?.at).toBe(NOON + 2250);
  });

  it('holds off the loads that nobody waits for, for five minutes', async () => {
    archive.records = pagesOf();
    failing('A1');
    const snapshot = open();
    expect(await load(snapshot)).toMatchObject({ state: 'failed' });
    const failedAt = Date.now();

    vi.setSystemTime(failedAt + 5 * MINUTE - 1);
    snapshot.refresh();
    expect(await snapshot.coverage()).toEqual({ state: 'none' });

    vi.setSystemTime(failedAt + 5 * MINUTE);
    snapshot.refresh();
    expect(await snapshot.coverage()).toEqual({ state: 'none', loading: { pagesRead: 0 } });
    await finish(snapshot);
    expect(archive.requests).toHaveLength(2);
  });

  it.each([
    ['are kept until just before 15 minutes have passed', 15 * MINUTE - 1, ['F1']],
    ['are gone after 15 minutes', 15 * MINUTE, ['A1', 'B1', 'C1', 'D1', 'E1', 'F1']],
  ])('has pages that %s', async (_, waitMs, asked) => {
    archive.records = pagesOf();
    failing('F1');
    const snapshot = open();
    expect(await load(snapshot)).toMatchObject({ state: 'failed' });
    recovered();
    const before = archive.requests.length;

    await vi.advanceTimersByTimeAsync(waitMs);
    const answer = await load(snapshot);

    expect(names(before)).toEqual(asked);
    expect(answer).toHaveProperty('openings.rows.length', 6);
  });

  it.each([
    [
      'still used just before the oldest is three hours old',
      3 * HOUR - 1,
      ['F1'],
      '2026-12-22T17:00:00.000Z',
    ],
    [
      'not used once the oldest is three hours old',
      3 * HOUR,
      ['A1', 'B1', 'C1', 'D1', 'E1', 'F1'],
      '2026-12-22T20:00:00.000Z',
    ],
  ])(
    'has pages, carried from one failure to the next, that are %s',
    async (_, ageMs, asked, asOf) => {
      archive.records = pagesOf();
      failing('F1');
      const snapshot = open();
      for (let minutes = 0; minutes < 180; minutes += 14) {
        await clockTo(minutes * MINUTE + (minutes && 5000));
        expect(await load(snapshot)).toMatchObject({ state: 'failed' });
      }
      expect(names().slice(5)).toEqual(Array(13).fill('F1'));
      recovered();
      const before = archive.requests.length;

      await clockTo(ageMs);
      const answer = await load(snapshot);

      expect(names(before)).toEqual(asked);
      expect(answer).toMatchObject({ state: 'ready', openings: { asOf } });
    },
  );

  it('is a failure after ten minutes, for whoever waits by then', async () => {
    archive.records = pagesOf({ A: 20 });
    archive.latency = (request) => (pageName(request).startsWith('A') ? 30_001 : 1000);
    const snapshot = open();
    snapshot.refresh();
    await started();
    // A20 is out by now, and should be in after 30 seconds. It is, 20 milliseconds too late.
    await clockTo(9.75 * MINUTE);
    const call = await ask(snapshot);

    expect(await resultOf(call.promise)).toMatchObject({
      state: 'failed',
      error: {
        message: 'USAJOBS did not send the full listing in time.',
        data: { reason: 'upstream_unavailable' },
      },
    });
    expect(call.answeredAt).toBe(NOON + 10 * MINUTE);
  });

  it('saves nothing', async () => {
    archive.records = pagesOf();
    failing('F1');
    const snapshot = open();
    await load(snapshot);
    await snapshot.dispose();

    expect(await readdir(openings.directory)).toEqual([]);
  });
});

describe('a caller that cancels', () => {
  it('gets its own reason back, while another waits on and gets the openings', async () => {
    archive.records = pagesOf();
    archive.latency = () => 2000;
    const snapshot = open();
    const [leaving, staying] = [await ask(snapshot), await ask(snapshot)];
    await started();
    await clockTo(3000);
    const reason = new Error('The user pressed stop');

    leaving.cancel(reason);
    await vi.advanceTimersByTimeAsync(0);

    expect(leaving.result).toEqual({ status: 'rejected', reason });
    expect(staying.result).toBeUndefined();
    expect(await resultOf(staying.promise)).toMatchObject({ state: 'ready' });
    expect(staying.answeredAt).toBe(NOON + 4500);
    expect(names()).toEqual(['A1', 'B1', 'C1', 'D1', 'E1', 'F1']);
    expect(archive.cancelled).toEqual([]);
  });

  it('gets it back even when it cancels before anything has begun', async () => {
    const owner = new AbortController();
    using deadline = new Deadline(owner.signal);
    const reason = new Error('The user pressed stop');

    const reading = open().read(deadline);
    owner.abort(reason);

    await expect(reading).rejects.toBe(reason);
  });

  it("doesn't end the load when it was the only one", async () => {
    archive.records = pagesOf();
    archive.latency = () => 2000;
    const snapshot = open();
    const call = await ask(snapshot);
    await started();
    call.cancel();
    await finish(snapshot);

    expect(archive.cancelled).toEqual([]);
    expect(await answerAtOnce(snapshot)).toMatchObject({ state: 'ready' });
    expect(archive.requests).toHaveLength(6);
  });
});

describe('midnight in Washington', () => {
  it('takes away what closed, from everyone who asks', async () => {
    archive.thin = false;
    archive.records = [
      openingIn('A', 1, { positionTitle: 'Closes on the 22nd', positionCloseDate: '2026-12-22' }),
      openingIn('A', 2, { positionTitle: 'Closes on the 23rd', positionCloseDate: '2026-12-23' }),
    ];
    const snapshot = open();
    await load(snapshot);
    failing('A1');

    vi.setSystemTime(Date.parse('2026-12-23T04:59:59.999Z'));
    expect((await snapshot.peek())?.rows.map(({ title }) => title)).toEqual([
      'Closes on the 22nd',
      'Closes on the 23rd',
    ]);

    vi.setSystemTime(Date.parse('2026-12-23T05:00:00Z'));
    expect((await snapshot.peek())?.rows.map(({ title }) => title)).toEqual(['Closes on the 23rd']);
    expect(await snapshot.coverage()).toMatchObject({ state: 'aging', announcements: 1 });
    expect(await answerAtOnce(snapshot)).toHaveProperty('openings.rows.length', 1);
    await finish(snapshot);
  });
});

describe('coverage', () => {
  it('tells how the listing stands and how far a load has come, without starting one', async () => {
    archive.records = [...pagesOf({ A: 2 }), openingIn('C', 5, { positionTitle: 7 as never })];
    archive.latency = () => 2000;
    const snapshot = open();
    expect(await snapshot.coverage()).toEqual({ state: 'none' });

    snapshot.refresh();
    await started();
    await clockTo(4249);
    expect(await snapshot.coverage()).toEqual({ state: 'none', loading: { pagesRead: 3 } });
    await clockTo(6250);
    expect(await snapshot.coverage()).toEqual({
      state: 'none',
      loading: { pagesRead: 6, pagesTotal: 7 },
    });
    await finish(snapshot);
    const loaded = {
      asOf: '2026-12-22T17:00:00.000Z',
      announcements: 8,
      skipped: 1,
    };
    expect(await snapshot.coverage()).toEqual({ state: 'fresh', ...loaded });

    vi.setSystemTime(NOON + 3 * HOUR - 1);
    expect(await snapshot.coverage()).toEqual({ state: 'fresh', ...loaded });
    vi.setSystemTime(NOON + 3 * HOUR);
    expect(await snapshot.coverage()).toEqual({ state: 'aging', ...loaded });
    expect(archive.requests).toHaveLength(7);

    snapshot.refresh();
    expect(await snapshot.coverage()).toEqual({
      state: 'aging',
      ...loaded,
      loading: { pagesRead: 0 },
    });
  });
});

describe('disposal', () => {
  const inTheMiddle = async (snapshot: OpeningsSnapshot) => {
    const call = await ask(snapshot);
    await started();
    await clockTo(3000);
    return call;
  };

  /** Each stage it can be stopped at, and the files it may leave. */
  it.each<[string, string[], (snapshot: OpeningsSnapshot) => unknown]>([
    ['before any call', [], () => {}],
    ['while it looks for a copy on disk', [], (snapshot) => snapshot.refresh()],
    ['with pages under way', [], inTheMiddle],
    [
      'between two tries of a page',
      [],
      async (snapshot) => {
        archive.instead = () => text('Internal error', { status: 500 });
        await ask(snapshot);
        await started();
        // The three pages have failed by 2.5 seconds, and none is tried again before 2.75.
        await clockTo(2600);
        expect(archive.requests).toHaveLength(3);
        expect(archive.inFlight).toEqual([]);
      },
    ],
    [
      'while USAJOBS is given a rest',
      [],
      async (snapshot) => {
        archive.instead = () => apologyPage(503);
        await inTheMiddle(snapshot);
      },
    ],
    ['while it saves the copy', ['openings.json.gz'], (snapshot) => load(snapshot)],
    [
      'over HTTP, until the next load',
      ['openings.json.gz'],
      async (snapshot) => {
        snapshot.start('http');
        await finish(snapshot);
      },
    ],
    [
      'over HTTP, after a load that failed',
      [],
      async (snapshot) => {
        failing('F1');
        snapshot.start('http');
        await finish(snapshot);
      },
    ],
  ])('%s leaves no timer, request, or temporary file', async (_, files, reach) => {
    archive.records = pagesOf();
    archive.latency = () => 2000;
    const snapshot = open();
    await reach(snapshot);

    // The clock stands still, so nothing here may wait for it.
    await snapshot.dispose();

    expect(archive.inFlight).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(await readdir(openings.directory)).toEqual(files);
    const before = archive.requests.length;
    await vi.advanceTimersByTimeAsync(4 * HOUR);
    expect(archive.requests).toHaveLength(before);
  });

  it('ends the wait of a caller with the cancellation, not with an upstream failure', async () => {
    archive.records = pagesOf();
    archive.latency = () => 2000;
    const snapshot = open();
    const call = await inTheMiddle(snapshot);

    await snapshot.dispose();

    const answer = await call.promise;
    expect(answer).toMatchObject({
      state: 'failed',
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(call.answeredAt).toBe(NOON + 3000);
  });
});

describe('the one snapshot of the server', () => {
  it('is there from its creation to its disposal', async () => {
    expect(() => getOpeningsSnapshot()).toThrow('initOpeningsSnapshot()');

    const snapshot = initOpeningsSnapshot(openings.client, openings.directory);
    expect(getOpeningsSnapshot()).toBe(snapshot);
    snapshot.start('http');

    await disposeOpeningsSnapshot();
    expect(() => getOpeningsSnapshot()).toThrow('initOpeningsSnapshot()');
    expect(vi.getTimerCount()).toBe(0);
    await disposeOpeningsSnapshot();
  });
});
