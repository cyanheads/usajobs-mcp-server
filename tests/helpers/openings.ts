/**
 * @fileoverview Runs the openings snapshot over the simulated archive, with a real directory for
 * its copy on disk. Names its six windows, fills them page by page, and reads the requests back
 * as a timeline.
 * @module tests/helpers/openings
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { type OpeningsAnswer, OpeningsSnapshot } from '@/services/openings/openings-snapshot.js';
import { Deadline } from '@/services/usajobs/deadline.js';
import {
  disposeUsajobsClient,
  initUsajobsClient,
  type UsajobsClient,
} from '@/services/usajobs/usajobs-client.js';
import { type Archive, type PageRequest, useArchive } from './archive.js';
import { resultOf, type Tracked, track, until } from './clock.js';
import { type Upstream, useUpstream } from './upstream.js';
import { type AnnouncementRecord, sparseAnnouncement } from './usajobs-records.js';

/** Noon in Washington on the day the windows below are for. */
export const NOON = Date.parse('2026-12-22T17:00:00Z');

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

/** Moves the fake clock to this many milliseconds after {@link NOON}. */
export const clockTo = (ms: number) => vi.advanceTimersByTimeAsync(NOON + ms - Date.now());

/** The windows, newest first: how many days before today each ends, and a day inside it on 2026-12-22. */
const WINDOWS = {
  A: { endsDaysAgo: 0, opens: '2026-12-20' },
  B: { endsDaysAgo: 5, opens: '2026-12-17' },
  C: { endsDaysAgo: 7, opens: '2026-12-12' },
  D: { endsDaysAgo: 14, opens: '2026-12-01' },
  E: { endsDaysAgo: 32, opens: '2026-10-15' },
  F: { endsDaysAgo: 113, opens: '2026-07-04' },
} as const;

export type WindowName = keyof typeof WINDOWS;
export const WINDOW_NAMES = Object.keys(WINDOWS) as WindowName[];

/** A page by its window and number, such as `E3`. */
export type PageName = `${WindowName}${number}`;

export function pageName({ page, query }: PageRequest): PageName {
  const { EndPositionOpenDate: end = '', StartPositionCloseDate: today = '' } = query;
  const daysAgo = (Date.parse(today) - Date.parse(end)) / (24 * HOUR);
  const name = WINDOW_NAMES.find((each) => WINDOWS[each].endsDaysAgo === daysAgo);
  if (!name) throw new Error(`No window of the load ends on ${end}`);
  return `${name}${page}`;
}

/** An open announcement in this window. Its control number tells it from the window's others. */
export function openingIn(
  name: WindowName,
  number: number,
  overrides: Partial<AnnouncementRecord> = {},
): AnnouncementRecord {
  return sparseAnnouncement({
    usajobsControlNumber: (WINDOW_NAMES.indexOf(name) + 1) * 1_000_000 + number,
    positionOpenDate: WINDOWS[name].opens,
    ...overrides,
  });
}

/** Announcements that fill so many pages of each window, with one alone on the last. A window left out has one page. */
export function pagesOf(pages: Partial<Record<WindowName, number>> = {}): AnnouncementRecord[] {
  return WINDOW_NAMES.flatMap((name) => {
    const count = pages[name] ?? 1;
    const rows = count === 0 ? 0 : (count - 1) * 500 + 1;
    return Array.from({ length: rows }, (_, index) => openingIn(name, index + 1));
  });
}

/** One call for the openings, as a tool makes it. */
export interface Call extends Tracked<OpeningsAnswer> {
  /** `Date.now()` when it was answered. */
  answeredAt: number | undefined;
  cancel(reason?: Error): void;
  readonly promise: Promise<OpeningsAnswer>;
}

export interface Openings {
  /** The answer of a call that doesn't have to wait. Fails if the clock had to move for it. */
  answerAtOnce(snapshot: OpeningsSnapshot): Promise<OpeningsAnswer>;
  readonly archive: Archive;
  /**
   * Asks a snapshot for the openings, with 50 seconds unless told otherwise. By the time this
   * resolves, the clock hasn't moved, and the call has looked for a copy on disk and either has
   * its answer or waits for a load.
   */
  ask(snapshot: OpeningsSnapshot, budgetMs?: number): Promise<Call>;
  /** The one client of the process, as `getUsajobsClient()` has it. */
  readonly client: UsajobsClient;
  /** The real directory that holds the copy on disk. */
  readonly directory: string;
  /** Runs the clock until the load that a snapshot has just started ends, well or badly. */
  finish(snapshot: OpeningsSnapshot): Promise<void>;
  /** Asks a snapshot that has nothing, and runs the clock until the answer. */
  load(snapshot: OpeningsSnapshot): Promise<OpeningsAnswer>;
  /** A snapshot as a new process would have it. All share the client and the directory. */
  open(directory?: string): OpeningsSnapshot;
  /** Resolves, without moving the clock, once the load just begun has looked for a copy on disk and gone on to its pages. */
  started(): Promise<void>;
  /** Which page was asked for when, in milliseconds since noon. */
  timeline(): [PageName, number][];
  readonly upstream: Upstream;
}

/** Sets up a stopped clock, the archive, a client, and a directory around every test. */
export function useOpenings(): Openings {
  const upstream = useUpstream();
  const archive = useArchive(upstream);
  const deadlines: Deadline[] = [];
  const snapshots: OpeningsSnapshot[] = [];
  let client: UsajobsClient;
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'usajobs-openings-'));
    vi.useFakeTimers({ now: NOON });
    client = initUsajobsClient('0.0.0');
    archive.thin = true;
  });

  afterEach(async () => {
    await Promise.all(snapshots.splice(0).map((snapshot) => snapshot.dispose()));
    disposeUsajobsClient();
    for (const deadline of deadlines.splice(0)) deadline[Symbol.dispose]();
    vi.useRealTimers();
    await rm(directory, { recursive: true, force: true });
  });

  /**
   * Tells when a load begun just before this call reads its pages. The look at the disk that
   * comes first sets no timer, and the pages set several, even one the client still holds back.
   */
  const readingPages = () => {
    const timers = vi.getTimerCount();
    return () => archive.inFlight.length > 0 || vi.getTimerCount() > timers;
  };

  const openings: Openings = {
    archive,
    upstream,
    async answerAtOnce(snapshot) {
      const askedAt = Date.now();
      const call = await openings.ask(snapshot);
      // Once the look at the disk is done, an answer needs a few microtasks at most.
      await vi.advanceTimersByTimeAsync(0);
      expect(call.answeredAt, 'when the call was answered').toBe(askedAt);
      return call.promise;
    },
    async finish(snapshot) {
      const isLoading = async () => (await snapshot.coverage()).loading !== undefined;
      const isReading = readingPages();
      await until(async () => isReading() || !(await isLoading()));
      while (await isLoading()) await vi.advanceTimersToNextTimerAsync();
    },
    async load(snapshot) {
      const call = await openings.ask(snapshot);
      await openings.started();
      return resultOf(call.promise);
    },
    get client() {
      return client;
    },
    get directory() {
      return directory;
    },
    async ask(snapshot, budgetMs) {
      const owner = new AbortController();
      const deadline = new Deadline(owner.signal, budgetMs);
      deadlines.push(deadline);
      const promise = snapshot.read(deadline);
      const call: Call = Object.assign(track(promise), {
        answeredAt: undefined,
        cancel: (reason?: Error) => owner.abort(reason),
        promise,
      });
      const settle = () => {
        call.answeredAt = Date.now();
        deadline[Symbol.dispose]();
      };
      promise.then(settle, settle);
      // Shares the look at the disk with the call, which was first and so goes on first.
      await snapshot.peek();
      return call;
    },
    open(at = directory) {
      const snapshot = new OpeningsSnapshot(client, at);
      snapshots.push(snapshot);
      return snapshot;
    },
    started: () => until(readingPages()),
    timeline: () => archive.requests.map((request) => [pageName(request), request.at - NOON]),
  };
  return openings;
}
