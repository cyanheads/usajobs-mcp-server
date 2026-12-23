/**
 * @fileoverview Runs the window store over the simulated archive: calls that read windows the way
 * a tool does, on a stopped clock, and the pages they asked for by name.
 * @module tests/helpers/windows
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { Deadline } from '@/services/usajobs/deadline.js';
import { isOutOfTime, isUpstreamUnavailable } from '@/services/usajobs/upstream-errors.js';
import { UsajobsClient } from '@/services/usajobs/usajobs-client.js';
import type { WindowQuery } from '@/services/windows/window-cache.js';
import {
  type WindowReading,
  type WindowRows,
  WindowStore,
} from '@/services/windows/window-store.js';
import { inSeries } from './announcements.js';
import { type Archive, type PageRequest, useArchive } from './archive.js';
import { NOON } from './openings.js';
import { useUpstream } from './upstream.js';
import { type AnnouncementRecord, sparseAnnouncement } from './usajobs-records.js';

const DAY_MS = 24 * 60 * 60_000;

/** One series from January 1 three years back until the day of {@link NOON}: 1,452 days. */
export const SCOPE = {
  series: '1360',
  openedFrom: '2023-01-01',
  openedTo: '2026-12-22',
} as const satisfies WindowQuery;

/** The date so many days after another. */
export const daysAfter = (date: string, days: number) =>
  new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);

/** How many days a range has, its first and last included. */
export const daysIn = (from: string, to: string) =>
  (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;

/**
 * Records that match a query, numbered from `first`. Their opening dates go through the days of
 * the query out of order and use every one of them when there are enough records.
 */
export function postedIn(
  { openedFrom = '2026-11-02', openedTo, series }: WindowQuery,
  count: number,
  { first = 1, ...overrides }: Partial<AnnouncementRecord> & { first?: number } = {},
): AnnouncementRecord[] {
  const days = daysIn(openedFrom, openedTo);
  return Array.from({ length: count }, (_, index) =>
    sparseAnnouncement({
      usajobsControlNumber: first + index,
      // 7,919 is prime, so its multiples meet every remainder.
      positionOpenDate: daysAfter(openedFrom, (index * 7919) % days),
      ...(series && inSeries(series)),
      ...overrides,
    }),
  );
}

/**
 * What a request asked for: `1360 2023-01-01..2026-12-22 #2` is the second page of that window.
 * One for every series and agency begins with `all`.
 */
export function pageName({ page, query }: PageRequest): string {
  const { HiringAgencyCodes: agency, HiringDepartmentCodes: department, PositionSeries } = query;
  const scope = PositionSeries ?? department ?? agency ?? 'all';
  return `${scope} ${query.StartPositionOpenDate ?? ''}..${query.EndPositionOpenDate} #${page}`;
}

/** How far a call has got. */
export type Progress = Pick<WindowReading, 'advanced' | 'complete' | 'pagesRead' | 'pagesTotal'>;

export const progressOf = ({ advanced, complete, pagesRead, pagesTotal }: WindowReading) => ({
  advanced,
  complete,
  pagesRead,
  pagesTotal,
});

/** How one call went, as its tool sees it just before letting go of the windows. */
export interface Outcome {
  /** What came of it. Undefined when it failed. */
  readonly answer: WindowRows | undefined;
  /** Why it failed. Undefined when it didn't. */
  readonly error: unknown;
  readonly progress: Progress;
  /** What the first pages told, if they all came. */
  readonly totals: readonly number[] | undefined;
}

export interface CallOptions {
  /** 50 seconds unless given. */
  budgetMs?: number;
  /** Cancels the call. */
  owner?: AbortController;
}

export interface Windows {
  readonly archive: Archive;
  /** Opens windows and keeps them until the end of the test, or until it disposes them. */
  hold(queries: readonly WindowQuery[], options?: CallOptions): WindowReading;
  /** The names of the pages asked for since the last look, in the order sent. */
  newPages(): string[];
  /** One tool call: measures its windows, reads them, and lets go. Never rejects. */
  read(queries: readonly WindowQuery[], options?: CallOptions): Promise<Outcome>;
}

/** Sets up a stopped clock, the archive, a client, and an empty store around every test. */
export function useWindows(): Windows {
  const archive = useArchive(useUpstream());
  const open: Disposable[] = [];
  let client: UsajobsClient;
  let looked = 0;
  let store: WindowStore;

  beforeEach(() => {
    vi.useFakeTimers({ now: NOON });
    client = new UsajobsClient('0.0.0');
    store = new WindowStore(client);
    looked = 0;
  });

  afterEach(() => {
    for (const each of open.splice(0)) each[Symbol.dispose]();
    client.dispose();
    vi.useRealTimers();
  });

  return {
    archive,
    hold(queries, { budgetMs, owner = new AbortController() } = {}) {
      const deadline = new Deadline(owner.signal, budgetMs);
      const reading = store.open(queries, { context: createMockContext(), deadline });
      open.push(deadline, reading);
      return reading;
    },
    newPages() {
      const names = archive.requests.slice(looked).map(pageName);
      looked = archive.requests.length;
      return names;
    },
    async read(queries, { budgetMs, owner = new AbortController() } = {}) {
      using deadline = new Deadline(owner.signal, budgetMs);
      using reading = store.open(queries, { context: createMockContext(), deadline });
      let totals: number[] | undefined;
      try {
        ({ totals } = await reading.measure());
        const answer = await reading.readAll();
        return { answer, error: undefined, progress: progressOf(reading), totals };
      } catch (error) {
        return { answer: undefined, error, progress: progressOf(reading), totals };
      }
    },
  };
}

/** The control numbers a call answered with, ascending. Fails the test if it didn't answer. */
export function numbersIn({ answer, error }: Outcome): number[] {
  if (!answer) throw new Error('The call failed', { cause: error });
  return answer.rows.map(({ controlNumber }) => Number(controlNumber)).sort((a, b) => a - b);
}

/** The control numbers of records, ascending. */
export const numbersOf = (records: readonly AnnouncementRecord[]) =>
  records.map(({ usajobsControlNumber }) => Number(usajobsControlNumber)).sort((a, b) => a - b);

/** Expects the end of a call that its caller cancelled for this reason: neither of the two endings a tool reports. */
export function expectCancelled(error: unknown, reason: Error): void {
  expect(isOutOfTime(error) || isUpstreamUnavailable(error)).toBe(false);
  // A request that was under way ends with the fetch helper's own error.
  if (error !== reason) expect(error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
}

/**
 * Gives answers this latency, and counts the most pages of one window that were under way at
 * once. More than one would mean two readers, which can only ask for the same page twice.
 */
export function watchReaders(archive: Archive, latency: Archive['latency']) {
  const watch = { mostAtOnce: 0 };
  archive.latency = (request) => {
    const window = JSON.stringify(request.query);
    const readers = archive.inFlight.filter(({ query }) => JSON.stringify(query) === window);
    watch.mostAtOnce = Math.max(watch.mostAtOnce, readers.length);
    return latency(request);
  };
  return watch;
}
