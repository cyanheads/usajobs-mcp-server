/**
 * @fileoverview One load of every open announcement. Pages of one query can only be read in
 * turn, so the set is cut by opening date into windows that are read side by side, a few pages
 * at a time. A load that fails keeps its pages, and running it again reads only the missing ones.
 * @module services/openings/openings-load
 */

import type { RequestContext } from '@cyanheads/mcp-ts-core/utils';
import type { Announcement } from '../announcements/announcement.js';
import { BACKGROUND_BUDGET_MS, Deadline } from '../usajobs/deadline.js';
import { todayEastern } from '../usajobs/eastern-date.js';
import { isOutOfTime, upstreamUnavailable } from '../usajobs/upstream-errors.js';
import type { RequestOptions, UsajobsClient } from '../usajobs/usajobs-client.js';
import type { PageProgress } from '../windows/page-progress.js';
import { WindowReader } from '../windows/window-reader.js';
import { isOpening, type Listing } from './listing.js';

/**
 * How many days before today the opening dates of each window end and start. Cut so that none
 * holds more than about seven pages, since the longest one bounds how fast a load can be.
 */
const WINDOWS: readonly (readonly [end: number, start?: number])[] = [
  [0, 4],
  [5, 6],
  [7, 13],
  [14, 31],
  [32, 112],
  [113],
];

/** Rows on every page but a query's last. USAJOBS sets it. */
const PAGE_ROWS = 500;

/** How many pages are read at once. The client's queue has room for four, so callers always find a place. */
const PAGES_AT_ONCE = { awaited: 3, alone: 2, besideCallers: 1 } as const;

/** A load, from its first page to its last, over as many runs as it takes. */
export class OpeningsLoad {
  readonly #client: UsajobsClient;
  /** By control number. A record that changes windows during the load comes twice, and the last read counts. */
  readonly #rows = new Map<string, Announcement>();
  /**
   * The pages read in this run and the time spent on them, retries included. A window's first page
   * isn't counted: it takes two or three times as long as the others, and those are what is left.
   */
  #timed = { ms: 0, pages: 0 };
  #waiting = 0;
  readonly #windows: readonly LoadWindow[];

  constructor(client: UsajobsClient) {
    this.#client = client;
    // One date for all, so that midnight can't open a gap between two windows.
    const today = todayEastern();
    this.#windows = WINDOWS.map(
      ([end, start]) =>
        new LoadWindow(
          new WindowReader(client, {
            closesFrom: today,
            openedTo: daysBefore(today, end),
            ...(start !== undefined && { openedFrom: daysBefore(today, start) }),
          }),
        ),
    );
  }

  /**
   * Reads the missing pages and calls `onPage` after each. It gives up at the first page that
   * fails for good, or after ten minutes, and keeps what it has. One run at a time.
   *
   * @throws {McpError} `upstream_unavailable`, or a cancellation once `owner` is aborted.
   */
  async run(owner: AbortSignal, context: RequestContext, onPage: () => void): Promise<Listing> {
    const failure = new AbortController();
    using deadline = new Deadline(AbortSignal.any([owner, failure.signal]), BACKGROUND_BUDGET_MS);
    // Put off for a moment, because a call that reads page after page has none under way between two.
    using _served = this.#client.onCallersServed(() => setTimeout(() => this.#fillPlaces(), 0));

    const options: RequestOptions = { background: true, context, deadline };
    const reads = this.#windows.map((window) => this.#readWindow(window, options, onPage));
    try {
      await Promise.all(reads);
    } catch (error) {
      failure.abort();
      await Promise.allSettled(reads);
      // USAJOBS may be faster or slower by the next run, which has to find its own pace.
      this.#timed = { ms: 0, pages: 0 };
      if (deadline.expired || isOutOfTime(error)) {
        throw upstreamUnavailable('USAJOBS did not send the full listing in time.', {}, error);
      }
      throw error;
    }
    return this.#toListing();
  }

  /** Reads faster while a caller waits for the load. Dispose the result when the caller leaves. */
  attend(): Disposable {
    this.#waiting += 1;
    this.#fillPlaces();
    return {
      [Symbol.dispose]: () => {
        this.#waiting -= 1;
      },
    };
  }

  get progress(): PageProgress {
    const pagesRead = this.#windows.reduce((sum, { reader }) => sum + reader.pages, 0);
    let pagesTotal = pagesRead;
    for (const { pagesLeft } of this.#windows) {
      if (pagesLeft === undefined) return { pagesRead };
      pagesTotal += pagesLeft;
    }
    return { pagesRead, pagesTotal };
  }

  /** Whether the rest can still arrive in this time, with a caller waiting. Yes until there is a pace to judge by. */
  canFinishIn(ms: number): boolean {
    const rest = this.#restMs(PAGES_AT_ONCE.awaited);
    return rest === undefined || rest <= ms;
  }

  /** How long the rest should take with no caller waiting. Unknown until every window has its first page, and this run one more. */
  get restMs(): number | undefined {
    return this.#restMs(PAGES_AT_ONCE.alone);
  }

  /** Whether there are pages worth going on from, none of them older than this. */
  canResume(maxAgeMs: number): boolean {
    const times = this.#readTimes();
    return times.length > 0 && Date.now() - Math.min(...times) < maxAgeMs;
  }

  async #readWindow(window: LoadWindow, options: RequestOptions, onPage: () => void) {
    const { reader } = window;
    while (!reader.complete) {
      const { pages, rows: before } = reader;
      const known = before.length;
      try {
        await options.deadline.waitFor(this.#place(window));
        const startedAt = Date.now();
        await reader.readPage(options);
        if (pages > 0) {
          this.#timed.ms += Date.now() - startedAt;
          this.#timed.pages += 1;
        }
      } finally {
        window.leave();
      }
      const startedOver = reader.pages <= pages;
      // What the query had before can be gone from USAJOBS by now. A copy from another window stays.
      if (startedOver) {
        for (const row of before) {
          if (this.#rows.get(row.controlNumber) === row) this.#rows.delete(row.controlNumber);
        }
      }
      for (const row of reader.rows.slice(startedOver ? 0 : known)) {
        this.#rows.set(row.controlNumber, row);
      }
      onPage();
    }
    this.#fillPlaces();
  }

  /** Resolves when this window may read a page. */
  #place(window: LoadWindow): Promise<void> {
    const place = window.queue();
    this.#fillPlaces();
    return place;
  }

  #fillPlaces(): void {
    const reading = this.#windows.filter(({ readingSince }) => readingSince !== undefined).length;
    // First the windows without a page, because until then nobody knows how much there is to
    // read. Then the longest, because its pages can't be read side by side.
    const rank = ({ pagesLeft }: LoadWindow) => pagesLeft ?? Number.MAX_SAFE_INTEGER;
    const next = this.#windows
      .filter(({ isQueued }) => isQueued)
      .sort((a, b) => rank(b) - rank(a))
      .slice(0, Math.max(0, this.#places() - reading));
    for (const window of next) window.enter();
  }

  #places(): number {
    if (this.#waiting > 0) return PAGES_AT_ONCE.awaited;
    return this.#client.isServingCallers ? PAGES_AT_ONCE.besideCallers : PAGES_AT_ONCE.alone;
  }

  /**
   * The least time the rest can take at the pace so far. The windows share the places, but one
   * window can't be split, so it is the longer of the two: the longest window, or all by turns.
   */
  #restMs(places: number): number | undefined {
    if (this.#timed.pages === 0) return;
    const pace = this.#timed.ms / this.#timed.pages;
    let longest = 0;
    let all = 0;
    for (const { pagesLeft, readingSince } of this.#windows) {
      if (pagesLeft === undefined) return;
      const spent = readingSince === undefined ? 0 : Math.min(pace, Date.now() - readingSince);
      const rest = pagesLeft * pace - spent;
      longest = Math.max(longest, rest);
      all += rest;
    }
    return Math.max(longest, all / places);
  }

  #readTimes(): number[] {
    return this.#windows.flatMap(({ reader }) => reader.readAt ?? []);
  }

  #toListing(): Listing {
    const today = todayEastern();
    return {
      asOf: new Date(Math.min(...this.#readTimes())).toISOString(),
      rows: [...this.#rows.values()].filter((row) => isOpening(row, today)),
      skipped: this.#windows.reduce((sum, { reader }) => sum + reader.skipped, 0),
    };
  }
}

/** One window, and where it stands: waiting for a place, reading a page, or neither. */
class LoadWindow {
  readonly reader: WindowReader;
  #admit: (() => void) | undefined;
  #readingSince: number | undefined;

  constructor(reader: WindowReader) {
    this.reader = reader;
  }

  /** Pages still to come, at least one until the last is in. Unknown before the first. */
  get pagesLeft(): number | undefined {
    const { complete, pages, total } = this.reader;
    if (complete) return 0;
    return total === undefined ? undefined : Math.max(1, Math.ceil(total / PAGE_ROWS) - pages);
  }

  get isQueued(): boolean {
    return this.#admit !== undefined;
  }

  /** When it got its place. Undefined unless it is reading a page. */
  get readingSince(): number | undefined {
    return this.#readingSince;
  }

  queue(): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#admit = resolve;
    return promise;
  }

  enter(): void {
    this.#readingSince = Date.now();
    this.#admit?.();
    this.#admit = undefined;
  }

  leave(): void {
    this.#readingSince = undefined;
    this.#admit = undefined;
  }
}

/** The date so many days before another, both `YYYY-MM-DD`. */
function daysBefore(day: string, count: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - count);
  return date.toISOString().slice(0, 10);
}
