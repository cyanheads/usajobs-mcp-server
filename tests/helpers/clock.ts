/**
 * @fileoverview Follows promises under Vitest's fake timers.
 * @module tests/helpers/clock
 */

import { onTestFinished, vi } from 'vitest';

/** Taken before a test can replace it. */
const { setImmediate: realSetImmediate } = globalThis;

/** Where a promise stands. `result` stays undefined while it is pending. */
export interface Tracked<T> {
  result: PromiseSettledResult<T> | undefined;
}

/** Watches a promise without awaiting it, so a test can look at it between clock steps. */
export function track<T>(promise: Promise<T>): Tracked<T> {
  const tracked: Tracked<T> = { result: undefined };
  promise.then(
    (value) => {
      tracked.result = { status: 'fulfilled', value };
    },
    (reason: unknown) => {
      tracked.result = { status: 'rejected', reason };
    },
  );
  return tracked;
}

/** Steps the fake clock from timer to timer until the promise settles, and no further. */
async function runUntilSettled<T>(promise: Promise<T>): Promise<PromiseSettledResult<T>> {
  const tracked = track(promise);
  await vi.advanceTimersByTimeAsync(0);
  while (!tracked.result) {
    if (vi.getTimerCount() === 0) throw new Error('Still pending, with no timer left to end it');
    await vi.advanceTimersToNextTimerAsync();
  }
  return tracked.result;
}

/** The value of a promise that needs the fake clock to move. */
export async function resultOf<T>(promise: Promise<T>): Promise<T> {
  const result = await runUntilSettled(promise);
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}

/** The error of a promise that needs the fake clock to move, and has to reject. */
export async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  const result = await runUntilSettled(promise);
  if (result.status === 'fulfilled') throw new Error('Expected a rejection, got a value');
  return result.reason;
}

/**
 * Lets real work, such as reading a file, go on until `condition` holds. The fake clock stands
 * still meanwhile, so it makes no difference how long the work takes. Only the test's own time
 * limit ends a wait for something that never happens. Call it from a test, not from a hook.
 */
export async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  let isOver = false;
  onTestFinished(() => {
    isOver = true;
  });
  while (!isOver && !(await condition())) {
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  }
}
