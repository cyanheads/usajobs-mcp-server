/**
 * @fileoverview Tests for `CodeLists`: how a list is read, one load for all who want it, the day
 * a copy is kept and what happens after it, loads that fail or take too long, names that never
 * wait, and callers that leave.
 * @module tests/services/reference/code-lists.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CodeListName,
  CodeLists,
  disposeCodeLists,
  getCodeLists,
  initCodeLists,
} from '@/services/reference/code-lists.js';
import { Deadline } from '@/services/usajobs/deadline.js';
import { UsajobsClient } from '@/services/usajobs/usajobs-client.js';
import { errorOf, resultOf, track } from '../../helpers/clock.js';
import { HOUR, MINUTE, SECOND } from '../../helpers/openings.js';
import {
  type Answer,
  codeListPath,
  delayed,
  json,
  silence,
  text,
  useUpstream,
} from '../../helpers/upstream.js';
import { type CodeRecord, code, codeListBody } from '../../helpers/usajobs-records.js';

const upstream = useUpstream();
const deadlines: Deadline[] = [];
let client: UsajobsClient;
let lists: CodeLists;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-22T17:00:00Z') });
  client = new UsajobsClient('0.0.0');
  lists = new CodeLists(client);
});

afterEach(async () => {
  await lists.dispose();
  client.dispose();
  for (const deadline of deadlines.splice(0)) deadline[Symbol.dispose]();
  vi.useRealTimers();
});

const AGENCIES = 'agencysubelements';
const SERIES = 'occupationalseries';
const PAY_PLANS = 'payplans';

/** How long an answer takes here. */
const LATENCY = 400;

/** Gives one request for a list each of these answers, in turn. */
const answer = (list: string, ...answers: Answer[]) =>
  upstream.answer(codeListPath(list), {}, ...answers.map((one) => delayed(LATENCY, one)));
const listed = (...entries: CodeRecord[]) => json(codeListBody(entries));
/** A series list with one entry, told from another by the name. */
const named = (Value: string) => listed(code({ Code: '1360', Value }));
/** An answer that is not worth asking for again. */
const refusal = text('No', { status: 404 });

/** The lists asked for, in the order sent. */
const asked = () => upstream.requests.map(({ request }) => request.url.split('/').at(-1));

function deadlineOf(owner = new AbortController(), budgetMs?: number): Deadline {
  const deadline = new Deadline(owner.signal, budgetMs);
  deadlines.push(deadline);
  return deadline;
}
const read = (name: CodeListName, budgetMs?: number) =>
  lists.read(name, deadlineOf(undefined, budgetMs));
const labelsOf = async (reading: ReturnType<typeof read>) =>
  (await reading).entries.map(({ label }) => label);

/** What a promise comes to without the clock moving. Fails if it is still pending then. */
async function atOnce<T>(promise: Promise<T>): Promise<T> {
  const tracked = track(promise);
  await vi.advanceTimersByTimeAsync(0);
  expect(tracked.result, 'an answer at once').toBeDefined();
  return promise;
}

describe('a list', () => {
  it('is asked for when it is first needed, and no other with it', async () => {
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(asked()).toEqual([]);

    answer(SERIES, named('Oceanography'));
    await resultOf(read('series'));
    expect(asked()).toEqual([SERIES]);

    answer(AGENCIES, listed(code()));
    answer(PAY_PLANS, listed(code({ Code: 'GS', Value: 'General Schedule' })));
    expect((await resultOf(read('agencies'))).entries[0]?.code).toBe('QXTB');
    expect((await resultOf(read('pay_plans'))).entries[0]?.code).toBe('GS');
    expect(asked()).toEqual([SERIES, AGENCIES, PAY_PLANS]);
  });

  it('has every entry in the order of the codes as text, without what USAJOBS left blank', async () => {
    answer(
      AGENCIES,
      listed(
        { Code: 'QXTB', Value: ' Bureau of Imaginary Tides ', IsDisabled: 'No', Acronym: ' BIT ' },
        { Code: 'QX', Value: 'Department of Invented Affairs', IsDisabled: 'No', Acronym: ' ' },
        { Code: 'QX00', Value: 'Headquarters', IsDisabled: 'No', Acronym: '', ParentCode: 'QX ' },
        { Code: 'QX1', Value: 'Old Tides', IsDisabled: 'Yes', Acronym: null, ParentCode: null },
        { Code: ' EOP', Value: 'Office of the Lighthouse', IsDisabled: 'No', ParentCode: ' ' },
      ),
    );

    const list = await resultOf(read('agencies'));

    expect(list.entries).toStrictEqual([
      { code: 'EOP', label: 'Office of the Lighthouse', active: true },
      { code: 'QX', label: 'Department of Invented Affairs', active: true },
      { code: 'QX00', label: 'Headquarters', active: true, parent: 'QX' },
      { code: 'QX1', label: 'Old Tides', active: false },
      { code: 'QXTB', label: 'Bureau of Imaginary Tides', active: true, acronym: 'BIT' },
    ]);
    expect([...list.byCode.keys()]).toEqual(['EOP', 'QX', 'QX00', 'QX1', 'QXTB']);
    expect(list.byCode.get('QX1')?.active).toBe(false);
    // When it came, not when it was asked for.
    expect(list.loadedAt).toBe('2026-12-22T17:00:00.400Z');
  });

  it('comes from one load for everyone who wants it meanwhile', async () => {
    answer(SERIES, named('Oceanography'));

    const first = read('series');
    await vi.advanceTimersByTimeAsync(LATENCY / 2);
    expect(lists.series('1360')).toBeUndefined();
    const second = read('series');

    expect(await resultOf(second)).toBe(await first);
    expect(await atOnce(read('series'))).toBe(await first);
    expect(asked()).toEqual([SERIES]);
  });
});

describe('a copy', () => {
  /** Has a list loaded, and moves the clock to `ms` before or after the end of its day. */
  async function loadThenPass(ms: number) {
    answer(SERIES, named('First'));
    await resultOf(read('series'));
    vi.setSystemTime(Date.now() + 24 * HOUR + ms);
  }

  it('answers for a day with no request', async () => {
    await loadThenPass(-1);
    expect(await atOnce(labelsOf(read('series')))).toEqual(['First']);
    expect(lists.series('1360')).toBe('First');
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toHaveLength(1);
  });

  it('goes on answering at once while a single load renews it', async () => {
    await loadThenPass(0);
    answer(SERIES, named('Second'));

    expect(await atOnce(labelsOf(read('series')))).toEqual(['First']);
    expect(lists.series('1360')).toBe('First');
    expect(await atOnce(labelsOf(read('series')))).toEqual(['First']);
    await vi.advanceTimersByTimeAsync(LATENCY);

    expect(lists.series('1360')).toBe('Second');
    expect((await atOnce(read('series'))).loadedAt).toBe('2026-12-23T17:00:00.800Z');
    expect(asked()).toHaveLength(2);

    // The new one has a day of its own.
    vi.setSystemTime(Date.now() + 24 * HOUR - 1);
    await atOnce(read('series'));
    expect(asked()).toHaveLength(2);
  });

  it('is renewed by a name that is asked for, too', async () => {
    await loadThenPass(0);
    answer(SERIES, named('Second'));

    expect(lists.series('1360')).toBe('First');
    await vi.advanceTimersByTimeAsync(LATENCY);

    expect(lists.series('1360')).toBe('Second');
  });

  it('outlives a load that fails, and the next one starts no sooner than five minutes later', async () => {
    await loadThenPass(0);
    answer(SERIES, refusal, named('Second'));
    await atOnce(read('series'));
    await vi.advanceTimersByTimeAsync(LATENCY);

    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    expect(await atOnce(labelsOf(read('series')))).toEqual(['First']);
    expect(lists.series('1360')).toBe('First');
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(1);
    expect(await atOnce(labelsOf(read('series')))).toEqual(['First']);
    await vi.advanceTimersByTimeAsync(LATENCY);
    expect(await atOnce(labelsOf(read('series')))).toEqual(['Second']);
    expect(asked()).toHaveLength(3);
  });

  it('is as good a week later, when USAJOBS is gone', async () => {
    await loadThenPass(6 * 24 * HOUR);
    upstream.always(codeListPath(SERIES), {}, silence);

    expect(await atOnce(labelsOf(read('series')))).toEqual(['First']);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(await atOnce(labelsOf(read('series')))).toEqual(['First']);
  });
});

describe('without a copy', () => {
  it('a load that fails is over for everyone who waits, and the next caller starts another at once', async () => {
    answer(SERIES, refusal);
    const waiting = [track(read('series')), track(read('series'))];
    await vi.advanceTimersByTimeAsync(LATENCY);

    for (const { result } of waiting) {
      expect(result).toMatchObject({
        status: 'rejected',
        reason: { data: { reason: 'upstream_unavailable', retryable: false, status: 404 } },
      });
    }

    // Nobody waits for a name, so it holds off.
    expect(lists.series('1360')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(LATENCY);
    expect(asked()).toHaveLength(1);

    answer(SERIES, named('Oceanography'));
    expect(await labelsOf(resultOf(read('series')))).toEqual(['Oceanography']);
    expect(lists.series('1360')).toBe('Oceanography');
    expect(asked()).toHaveLength(2);
  });

  it('a name starts the next load five minutes after one that failed', async () => {
    answer(SERIES, refusal, named('Oceanography'));
    lists.series('1360');
    await vi.advanceTimersByTimeAsync(LATENCY + 5 * MINUTE - 1);
    lists.series('1360');
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    lists.series('1360');
    await vi.advanceTimersByTimeAsync(LATENCY);
    expect(lists.series('1360')).toBe('Oceanography');
  });

  it('one list that fails holds back no other', async () => {
    answer(SERIES, refusal);
    answer(AGENCIES, listed(code()));
    await errorOf(read('series'));

    lists.agency('QXTB');
    await vi.advanceTimersByTimeAsync(LATENCY);

    expect(lists.agency('QXTB')).toBe('Bureau of Imaginary Tides');
  });

  it.each<[CodeListName, string, string]>([
    ['agencies', AGENCIES, 'agencies'],
    ['series', SERIES, 'series'],
    ['pay_plans', PAY_PLANS, 'pay plans'],
  ])('a caller out of time hears so of %s, and the load goes on', async (name, path, words) => {
    upstream.answer(codeListPath(path), {}, delayed(8 * SECOND, listed(code())));
    const hurried = track(read(name, 5 * SECOND));
    const patient = track(read(name));

    await vi.advanceTimersByTimeAsync(5 * SECOND - 1);
    expect(hurried.result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(hurried.result).toMatchObject({
      status: 'rejected',
      reason: {
        message: `USAJOBS did not send its list of ${words} in time.`,
        data: { reason: 'upstream_unavailable' },
      },
    });
    expect(patient.result).toBeUndefined();

    await vi.advanceTimersByTimeAsync(3 * SECOND);
    expect(patient.result?.status).toBe('fulfilled');
    expect(asked()).toEqual([path]);
  });

  it('a load has 50 seconds of its own, however long the caller has', async () => {
    upstream.always(codeListPath(SERIES), {}, silence);
    const caller = track(read('series', 5 * MINUTE));

    await vi.advanceTimersByTimeAsync(30 * SECOND);
    expect(caller.result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(20 * SECOND);

    expect(caller.result).toMatchObject({
      status: 'rejected',
      reason: {
        message: 'USAJOBS did not send its list of series in time.',
        data: { reason: 'upstream_unavailable' },
      },
    });
  });

  it('a caller that cancels gets its own reason back, and the other gets the list', async () => {
    answer(SERIES, named('Oceanography'));
    const owner = new AbortController();
    const leaving = track(lists.read('series', deadlineOf(owner)));
    const staying = track(read('series'));
    await vi.advanceTimersByTimeAsync(LATENCY / 2);

    const reason = new Error('Changed my mind');
    owner.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    expect(leaving.result).toEqual({ status: 'rejected', reason });
    expect(staying.result).toBeUndefined();

    await vi.advanceTimersByTimeAsync(LATENCY / 2);
    expect(staying.result?.status).toBe('fulfilled');
    expect(asked()).toHaveLength(1);
  });

  it('the load goes on when the only caller cancels, and the next one has its list', async () => {
    answer(SERIES, named('Oceanography'));
    const owner = new AbortController();
    const leaving = track(lists.read('series', deadlineOf(owner)));
    await vi.advanceTimersByTimeAsync(LATENCY / 2);
    owner.abort();
    await vi.advanceTimersByTimeAsync(LATENCY / 2);

    expect(leaving.result?.status).toBe('rejected');
    expect(await atOnce(labelsOf(read('series')))).toEqual(['Oceanography']);
    expect(asked()).toHaveLength(1);
  });
});

describe('names', () => {
  it('never wait, and asking for one starts the load of its list', async () => {
    answer(AGENCIES, listed(code({ Acronym: 'BIT' })));

    expect(lists.agencyAcronym('QXTB')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(LATENCY);

    expect(lists.agencyAcronym('QXTB')).toBe('BIT');
    expect(lists.agency('QXTB')).toBe('Bureau of Imaginary Tides');
    expect(asked()).toEqual([AGENCIES]);
  });

  it('are found for a department that the list has only by its 00', async () => {
    answer(
      AGENCIES,
      listed(
        code({ Code: 'ZP00', Value: 'Pretend Postal Board', Acronym: 'PPB' }),
        code({ Code: 'QX', Value: 'Department of Invented Affairs' }),
        code({ Code: 'QX00', Value: 'Invented Affairs Headquarters', Acronym: 'DIVA' }),
        code({ Code: 'E00', Value: 'Office of the Lighthouse' }),
      ),
    );
    await resultOf(read('agencies'));

    expect([lists.agency('ZP'), lists.agencyAcronym('ZP')]).toEqual([
      'Pretend Postal Board',
      'PPB',
    ]);
    expect([lists.agency('QX'), lists.agencyAcronym('QX')]).toEqual([
      'Department of Invented Affairs',
      undefined,
    ]);
    expect(lists.agency('QXZZ')).toBeUndefined();
    // Only two letters are a department.
    expect(lists.agency('E')).toBeUndefined();
  });

  it('are found for a retired code', async () => {
    answer(SERIES, listed(code({ Code: '0099', Value: 'Lamplighting', IsDisabled: 'Yes' })));
    await resultOf(read('series'));
    expect(lists.series('0099')).toBe('Lamplighting');
    expect(lists.series('99')).toBeUndefined();
  });
});

describe('waiting for names', () => {
  it('takes the agencies and the series, and not the pay plans', async () => {
    answer(AGENCIES, listed(code()));
    upstream.answer(codeListPath(SERIES), {}, delayed(3 * SECOND, named('Oceanography')));
    const waiting = track(lists.loadNames(deadlineOf()));

    await vi.advanceTimersByTimeAsync(3 * SECOND - 1);
    expect(lists.agency('QXTB')).toBe('Bureau of Imaginary Tides');
    expect(waiting.result).toBeUndefined();
    expect(lists.hasNames).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    // The pacer lets the second request go a moment after the first.
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(waiting.result?.status).toBe('fulfilled');
    expect(lists.hasNames).toBe(true);
    expect(asked().sort()).toEqual([AGENCIES, SERIES]);
  });

  it('ends after ten seconds without an error, and the names can still come', async () => {
    answer(AGENCIES, listed(code()));
    upstream.answer(codeListPath(SERIES), {}, delayed(12 * SECOND, named('Oceanography')));
    const waiting = track(lists.loadNames(deadlineOf()));

    await vi.advanceTimersByTimeAsync(10 * SECOND - 1);
    expect(waiting.result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(waiting.result).toEqual({ status: 'fulfilled', value: undefined });
    expect(lists.hasNames).toBe(false);

    await vi.advanceTimersByTimeAsync(3 * SECOND);
    expect(lists.hasNames).toBe(true);
  });

  it('ends without an error when the call itself runs out of time', async () => {
    upstream.always(codeListPath(AGENCIES), {}, silence);
    upstream.always(codeListPath(SERIES), {}, silence);
    const waiting = track(lists.loadNames(deadlineOf(undefined, 4 * SECOND)));

    await vi.advanceTimersByTimeAsync(4 * SECOND);
    expect(waiting.result).toEqual({ status: 'fulfilled', value: undefined });
  });

  it('ends as soon as one of them has failed, without an error', async () => {
    answer(AGENCIES, refusal);
    upstream.always(codeListPath(SERIES), {}, silence);
    const waiting = track(lists.loadNames(deadlineOf()));

    await vi.advanceTimersByTimeAsync(LATENCY);
    expect(waiting.result).toEqual({ status: 'fulfilled', value: undefined });
    expect(lists.hasNames).toBe(false);
  });

  it("ends with the caller's reason when it cancels", async () => {
    upstream.always(codeListPath(AGENCIES), {}, silence);
    upstream.always(codeListPath(SERIES), {}, silence);
    const owner = new AbortController();
    const waiting = track(lists.loadNames(deadlineOf(owner)));
    await vi.advanceTimersByTimeAsync(3 * SECOND);

    const reason = new Error('Changed my mind');
    owner.abort(reason);
    await vi.advanceTimersByTimeAsync(0);

    expect(waiting.result).toEqual({ status: 'rejected', reason });
  });

  it('is not needed when they are there, however old', async () => {
    answer(AGENCIES, listed(code()));
    answer(SERIES, named('Oceanography'));
    await resultOf(lists.loadNames(deadlineOf()));
    vi.setSystemTime(Date.now() + 3 * 24 * HOUR);
    upstream.always(codeListPath(AGENCIES), {}, silence);
    upstream.always(codeListPath(SERIES), {}, silence);

    await atOnce(lists.loadNames(deadlineOf()));
    expect(lists.hasNames).toBe(true);
  });
});

describe('having names', () => {
  it.each([
    ['agencies', AGENCIES],
    ['series', SERIES],
  ] as const)('takes more than the %s', async (name, path) => {
    answer(path, listed(code()));
    await resultOf(read(name));
    expect(lists.hasNames).toBe(false);
  });
});

describe('disposal', () => {
  it('cancels the loads under way and is done when they are', async () => {
    upstream.always(codeListPath(AGENCIES), {}, silence);
    upstream.always(codeListPath(SERIES), {}, silence);
    lists.agency('QX');
    lists.series('1360');
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(upstream.requests.map(({ request }) => request.signal.aborted)).toEqual([false, false]);

    await atOnce(lists.dispose());

    expect(upstream.requests.map(({ request }) => request.signal.aborted)).toEqual([true, true]);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(upstream.requests).toHaveLength(2);
  });

  it('leaves no request behind that the client still has to serve', async () => {
    upstream.always(codeListPath(SERIES), {}, silence);
    lists.series('1360');
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(client.isServingCallers).toBe(true);

    await lists.dispose();

    expect(client.isServingCallers).toBe(false);
  });

  it('ends the wait of a caller with the cancellation, not with an upstream failure', async () => {
    upstream.always(codeListPath(SERIES), {}, silence);
    const caller = track(read('series'));
    await vi.advanceTimersByTimeAsync(SECOND);

    await atOnce(lists.dispose());

    expect(caller.result).toMatchObject({
      status: 'rejected',
      reason: { code: JsonRpcErrorCode.RequestCancelled },
    });
  });
});

describe('the one instance of the server', () => {
  it('is there from its creation to its disposal', async () => {
    expect(() => getCodeLists()).toThrow(/initCodeLists/);
    const created = initCodeLists(client);
    expect(getCodeLists()).toBe(created);

    await disposeCodeLists();
    expect(() => getCodeLists()).toThrow(/initCodeLists/);
    // Harmless when there is none.
    await disposeCodeLists();
  });
});
