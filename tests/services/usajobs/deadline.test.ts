/**
 * @fileoverview Tests for `Deadline`: its clock, what it says ended the work, and shared waits.
 * @module tests/services/usajobs/deadline.test
 */

import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND_BUDGET_MS, Deadline } from '@/services/usajobs/deadline.js';
import { track } from '../../helpers/clock.js';

const left = new Error('The caller left');

let caller: AbortController;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-21T15:00:00Z') });
  caller = new AbortController();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the clock', () => {
  it('gives a call 50 seconds', () => {
    using deadline = new Deadline(caller.signal);

    expect(deadline.remainingMs()).toBe(50_000);
    vi.advanceTimersByTime(49_999);
    expect(deadline.remainingMs()).toBe(1);
    expect(deadline.signal.aborted).toBe(false);
    expect(deadline.expired).toBe(false);

    vi.advanceTimersByTime(1);
    expect(deadline.remainingMs()).toBe(0);
    expect(deadline.signal.aborted).toBe(true);
    expect(deadline.signal.reason).toMatchObject({ name: 'TimeoutError' });
    expect(deadline.expired).toBe(true);
  });

  it('gives background work ten minutes', () => {
    using deadline = new Deadline(caller.signal, BACKGROUND_BUDGET_MS);

    vi.advanceTimersByTime(599_999);
    expect(deadline.expired).toBe(false);
    vi.advanceTimersByTime(1);
    expect(deadline.expired).toBe(true);
  });

  it('never has less than nothing left', () => {
    using deadline = new Deadline(caller.signal, 1000);

    vi.advanceTimersByTime(5000);

    expect(deadline.remainingMs()).toBe(0);
  });

  it('stops when disposed', () => {
    let signal: AbortSignal;
    {
      using deadline = new Deadline(caller.signal);
      signal = deadline.signal;
    }

    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(signal.aborted).toBe(false);
  });
});

describe('what ended the work', () => {
  it('is a cancellation when the owner cancels first, however late it gets', () => {
    using deadline = new Deadline(caller.signal, 1000);

    caller.abort(left);
    vi.advanceTimersByTime(5000);

    expect(deadline.signal.aborted).toBe(true);
    expect(deadline.signal.reason).toBe(left);
    expect(deadline.expired).toBe(false);
  });

  it('is the clock when it runs out first, even if the owner cancels later', () => {
    using deadline = new Deadline(caller.signal, 1000);

    vi.advanceTimersByTime(1000);
    caller.abort(left);

    expect(deadline.expired).toBe(true);
  });

  it('is a cancellation when the owner had already cancelled', () => {
    using deadline = new Deadline(AbortSignal.abort(left), 1000);

    expect(deadline.signal.reason).toBe(left);
    expect(deadline.expired).toBe(false);
  });

  it("is not the clock when the owner's own signal timed out", () => {
    using deadline = new Deadline(caller.signal, 1000);

    caller.abort(new DOMException('The time budget ran out.', 'TimeoutError'));

    expect(deadline.expired).toBe(false);
  });
});

describe('waitFor', () => {
  it('gives the value of the shared work', async () => {
    using deadline = new Deadline(caller.signal);

    await expect(deadline.waitFor(Promise.resolve('loaded'))).resolves.toBe('loaded');
  });

  it('gives the failure of the shared work', async () => {
    using deadline = new Deadline(caller.signal);
    const failure = new Error('The load failed');

    await expect(deadline.waitFor(Promise.reject(failure))).rejects.toBe(failure);
  });

  it('stops one waiter at its deadline while another goes on to the result', async () => {
    using hurried = new Deadline(caller.signal, 1000);
    using patient = new Deadline(new AbortController().signal, 10_000);
    const load = Promise.withResolvers<string>();
    setTimeout(() => load.resolve('loaded'), 5000);
    const first = track(hurried.waitFor(load.promise));
    const second = track(patient.waitFor(load.promise));

    await vi.advanceTimersByTimeAsync(1000);
    expect(first.result).toEqual({ status: 'rejected', reason: hurried.signal.reason });
    expect(hurried.expired).toBe(true);
    expect(second.result).toBeUndefined();

    await vi.advanceTimersByTimeAsync(4000);
    expect(second.result).toEqual({ status: 'fulfilled', value: 'loaded' });
  });

  it("stops with the owner's reason when the owner cancels", async () => {
    using deadline = new Deadline(caller.signal);
    const wait = track(deadline.waitFor(new Promise(() => {})));

    caller.abort(left);
    await vi.advanceTimersByTimeAsync(0);

    expect(wait.result).toEqual({ status: 'rejected', reason: left });
  });

  it('does not wait at all once the signal has fired', async () => {
    using deadline = new Deadline(AbortSignal.abort(left));

    await expect(deadline.waitFor(new Promise(() => {}))).rejects.toBe(left);
  });

  it('swallows a failure of the shared work that comes after it stopped waiting', async () => {
    using deadline = new Deadline(caller.signal, 1000);
    const load = Promise.withResolvers<string>();
    const wait = track(deadline.waitFor(load.promise));
    await vi.advanceTimersByTimeAsync(1000);

    // Vitest fails the run on an unhandled rejection, which is what this would be.
    load.reject(new Error('The load failed'));
    await vi.advanceTimersByTimeAsync(0);

    expect(wait.result).toMatchObject({ status: 'rejected', reason: { name: 'TimeoutError' } });
  });

  it('leaves no listener behind, so many waits can share a deadline', async () => {
    using deadline = new Deadline(caller.signal);

    await deadline.waitFor(Promise.resolve());
    await deadline.waitFor(Promise.reject(new Error('The load failed'))).catch(() => {});
    await vi.advanceTimersByTimeAsync(0);

    expect(getEventListeners(deadline.signal, 'abort')).toHaveLength(0);
  });
});
