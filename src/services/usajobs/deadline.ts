/**
 * @fileoverview One time budget for a piece of work: a tool call's upstream reads, or a load
 * several calls share. It joins the owner's cancellation with a clock and can tell the two
 * apart, since running out of time is reported to the caller and a cancellation is not.
 * @module services/usajobs/deadline
 */

/** A tool call's whole upstream budget. It leaves room for the response inside a 60-second client timeout. */
const CALL_BUDGET_MS = 50_000;

/** The budget of a load that no caller is waiting on. */
export const BACKGROUND_BUDGET_MS = 10 * 60_000;

/**
 * A running budget. Dispose it when the work ends (`using deadline = new Deadline(ctx.signal)`),
 * or its timer runs on.
 *
 * Built on `setTimeout`, never `AbortSignal.timeout()`, which fake timers don't reach.
 */
export class Deadline implements Disposable {
  /** Fires when the time runs out or the owner cancels, whichever comes first. */
  readonly signal: AbortSignal;
  readonly #endsAt: number;
  readonly #outOfTime = new DOMException('The time budget ran out.', 'TimeoutError');
  readonly #timer: ReturnType<typeof setTimeout>;

  constructor(owner: AbortSignal, budgetMs: number = CALL_BUDGET_MS) {
    const clock = new AbortController();
    this.#endsAt = Date.now() + budgetMs;
    this.#timer = setTimeout(() => clock.abort(this.#outOfTime), budgetMs);
    this.signal = AbortSignal.any([owner, clock.signal]);
  }

  /** Whether the time ran out. False when the owner cancelled first. */
  get expired(): boolean {
    return this.signal.reason === this.#outOfTime;
  }

  /** Milliseconds left, never negative. */
  remainingMs(): number {
    return Math.max(0, this.#endsAt - Date.now());
  }

  /**
   * Waits for work that others may be waiting on too. When the signal fires it stops waiting
   * and rejects with the signal's reason; the work itself carries on.
   */
  waitFor<T>(shared: Promise<T>): Promise<T> {
    const { signal } = this;
    return new Promise<T>((resolve, reject) => {
      const stop = () => reject(signal.reason);
      if (signal.aborted) stop();
      else signal.addEventListener('abort', stop, { once: true });
      shared.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    });
  }

  [Symbol.dispose](): void {
    clearTimeout(this.#timer);
  }
}
