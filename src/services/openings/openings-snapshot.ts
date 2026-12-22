/**
 * @fileoverview The open announcements, held in memory: read from the copy on disk or loaded
 * from the archive, replaced only by a complete newer listing, and dropped when too old. Every
 * caller that has to wait for them shares one load.
 * @module services/openings/openings-snapshot
 */

import { logger, requestContextService, withExtra } from '@cyanheads/mcp-ts-core/utils';
import { messageOf } from '../message-of.js';
import type { Deadline } from '../usajobs/deadline.js';
import { todayEastern } from '../usajobs/eastern-date.js';
import type { UsajobsClient } from '../usajobs/usajobs-client.js';
import type { PageProgress } from '../windows/page-progress.js';
import { isOpening, type Listing } from './listing.js';
import { OpeningsLoad } from './openings-load.js';
import { SnapshotFile } from './snapshot-file.js';

/** The age from which a newer listing is wanted. */
const FRESH_MS = 3 * 60 * 60_000;

/** The age at which a listing is dropped. A user who comes back the next day, at any hour, still finds one. */
const USABLE_MS = 36 * 60 * 60_000;

/** How long a load that no caller waits for holds off after one that failed. */
const RETRY_HOLD_MS = 5 * 60_000;

/** How long the pages of a failed load are kept for the next one. */
const KEEP_PAGES_MS = 15 * 60_000;

/** The wait given to a caller, in seconds: its bounds, and its value while there is no telling. */
const RETRY_AFTER = { least: 10, most: 120, unknown: 60 } as const;

/** What a caller that needs the openings gets. */
export type OpeningsAnswer = ReadyAnswer | LoadingAnswer | FailedAnswer;

interface ReadyAnswer {
  openings: Listing;
  /** Whether a newer listing is on its way. */
  refreshing: boolean;
  state: 'ready';
}

/** The load goes on, but can't end in the time the caller has. */
interface LoadingAnswer extends PageProgress {
  /** Seconds until it is worth asking again. */
  retryAfter: number;
  state: 'loading';
}

/** There is nothing to serve, and the load has failed. Asking again starts another. */
interface FailedAnswer {
  /** Made to be thrown as it is: `upstream_unavailable`, or a cancellation if the server is stopping. */
  error: unknown;
  state: 'failed';
}

/** How the snapshot stands, for a report about the server. */
export interface SnapshotCoverage {
  announcements?: number;
  /** ISO 8601, UTC. */
  asOf?: string;
  /** Present while a load is under way. */
  loading?: PageProgress;
  /** Records left out because they could not be read. */
  skipped?: number;
  /** `fresh` for three hours, `aging` for up to 36, `none` without a usable listing. */
  state: 'fresh' | 'aging' | 'none';
}

/** One attempt to get a fresh listing. */
interface Attempt {
  /** Set if it failed. A value, not a rejection, because nobody may be waiting for it. */
  failure?: { error: unknown };
  readonly load: OpeningsLoad;
}

/** The open announcements, and the one attempt that may be renewing them. */
export class OpeningsSnapshot {
  #adopting: Promise<void> | undefined;
  #attempt: Attempt | undefined;
  /** Resolves at the next page, listing, or failure. */
  #change = Promise.withResolvers<void>();
  readonly #client: UsajobsClient;
  readonly #closing = new AbortController();
  readonly #file: SnapshotFile;
  #held: Listing | undefined;
  #heldOffUntil = 0;
  #refreshTimer: ReturnType<typeof setTimeout> | undefined;
  #running: Promise<void> | undefined;
  #saving: Promise<void> | undefined;
  /** The last load, if it failed, until its pages are too old to go on from. */
  #unfinished: { load: OpeningsLoad; expiry: ReturnType<typeof setTimeout> } | undefined;
  /** Whether a timer renews the listing, or only a call that finds it old. */
  #usesTimer = false;

  /** @param cacheDir - Where the copy on disk is kept. By default, the user's cache directory. */
  constructor(client: UsajobsClient, cacheDir: string | undefined) {
    this.#client = client;
    this.#file = new SnapshotFile(cacheDir);
  }

  /**
   * Over HTTP, keeps the listing fresh from now on. Over stdio does nothing, because clients
   * start servers they never call: there the first search sets it going. Waits for nothing.
   */
  start(transport: 'http' | 'stdio'): void {
    if (transport !== 'http') return;
    this.#usesTimer = true;
    this.#begin();
  }

  /** The openings, if a usable listing is in memory or on disk. Never starts a load. */
  async peek(): Promise<Listing | undefined> {
    const openings = this.#usable();
    if (openings) return openings;
    await this.#adoptCopy();
    return this.#usable();
  }

  /**
   * The openings. A usable listing comes at once, and if it is no longer fresh, a load starts
   * behind it. Without one this waits for the load, and stops waiting as soon as the load can't
   * end before `deadline`.
   *
   * @throws The caller's own cancellation, and nothing else. The load goes on for the others.
   */
  async read(deadline: Deadline): Promise<OpeningsAnswer> {
    const openings = await this.peek();
    if (openings) {
      this.refresh();
      return this.#ready(openings);
    }

    const attempt = this.#begin();
    let answer = this.#answer(attempt, deadline);
    if (answer) return answer;

    using _attendance = attempt.load.attend();
    while (!answer) {
      try {
        await deadline.waitFor(this.#change.promise);
      } catch (error) {
        if (!deadline.expired) throw error;
        return this.#answer(attempt, deadline) ?? loadingAnswer(attempt.load);
      }
      answer = this.#answer(attempt, deadline);
    }
    return answer;
  }

  /**
   * Starts a load for later calls, unless the listing is fresh, a load is under way, or the last
   * one failed less than five minutes ago. Waits for nothing.
   */
  refresh(): void {
    if (!this.#isFresh() && Date.now() >= this.#heldOffUntil) this.#begin();
  }

  /** How the snapshot stands. Never starts a load. */
  async coverage(): Promise<SnapshotCoverage> {
    const openings = await this.peek();
    const loading = this.#attempt && { loading: this.#attempt.load.progress };
    if (!openings) return { state: 'none', ...loading };
    return {
      state: this.#isFresh() ? 'fresh' : 'aging',
      asOf: openings.asOf,
      announcements: openings.rows.length,
      skipped: openings.skipped,
      ...loading,
    };
  }

  /** Cancels the load under way and waits for it to end. A copy that is being saved is finished. */
  async dispose(): Promise<void> {
    this.#closing.abort();
    clearTimeout(this.#refreshTimer);
    clearTimeout(this.#unfinished?.expiry);
    await Promise.all([this.#adopting, this.#running]);
    await this.#saving;
  }

  /** The answer for a caller waiting on this attempt, once there is one. */
  #answer({ failure, load }: Attempt, deadline: Deadline): OpeningsAnswer | undefined {
    const openings = this.#usable();
    if (openings) return this.#ready(openings);
    if (failure) return { state: 'failed', error: failure.error };
    return load.canFinishIn(deadline.remainingMs()) ? undefined : loadingAnswer(load);
  }

  #ready(openings: Listing): ReadyAnswer {
    return { state: 'ready', openings, refreshing: this.#attempt !== undefined };
  }

  /** What is still open of the listing in memory, unless that is too old. */
  #usable(): Listing | undefined {
    if (this.#held && ageMs(this.#held) >= USABLE_MS) this.#held = undefined;
    if (!this.#held) return;
    // A listing outlives midnight, when some of its announcements close.
    const today = todayEastern();
    return { ...this.#held, rows: this.#held.rows.filter((row) => isOpening(row, today)) };
  }

  #isFresh(): boolean {
    return this.#held !== undefined && ageMs(this.#held) < FRESH_MS;
  }

  /** The attempt under way, or a new one. */
  #begin(): Attempt {
    if (!this.#attempt) {
      clearTimeout(this.#refreshTimer);
      this.#attempt = { load: this.#takeLoad() };
      this.#running = this.#run(this.#attempt);
    }
    return this.#attempt;
  }

  async #run(attempt: Attempt): Promise<void> {
    const context = requestContextService.createRequestContext({ operation: 'loadOpenings' });
    const startedAt = Date.now();
    try {
      // Another process may have saved a newer listing.
      await this.#adoptCopy();
      if (this.#isFresh()) return;

      const listing = await attempt.load.run(this.#closing.signal, context, () => this.#announce());
      if (this.#replaceWith(listing)) this.#saving = this.#file.write(listing, context);
      logger.info(
        'Loaded the open announcements',
        withExtra(context, {
          announcements: listing.rows.length,
          pages: attempt.load.progress.pagesRead,
          seconds: Math.round((Date.now() - startedAt) / 1000),
          skipped: listing.skipped,
        }),
      );
    } catch (error) {
      attempt.failure = { error };
      if (this.#closing.signal.aborted) return;
      this.#heldOffUntil = Date.now() + RETRY_HOLD_MS;
      this.#keepPages(attempt.load);
      logger.warning(
        'Could not load the open announcements',
        withExtra(context, {
          cause: messageOf(error),
          servingOldListing: this.#held !== undefined,
          ...attempt.load.progress,
        }),
      );
    } finally {
      this.#attempt = undefined;
      this.#scheduleRefresh();
      this.#announce();
    }
  }

  /** The failed load, to go on with it, or a new one if its pages would make a listing that starts out old. */
  #takeLoad(): OpeningsLoad {
    const unfinished = this.#unfinished;
    this.#unfinished = undefined;
    clearTimeout(unfinished?.expiry);
    return unfinished?.load.canResume(FRESH_MS) ? unfinished.load : new OpeningsLoad(this.#client);
  }

  #keepPages(load: OpeningsLoad): void {
    const expiry = setTimeout(() => {
      this.#unfinished = undefined;
    }, KEEP_PAGES_MS);
    expiry.unref();
    this.#unfinished = { load, expiry };
  }

  #scheduleRefresh(): void {
    if (!this.#usesTimer || this.#closing.signal.aborted) return;
    const waitMs =
      this.#held && this.#isFresh()
        ? FRESH_MS - ageMs(this.#held)
        : Math.max(0, this.#heldOffUntil - Date.now());
    this.#refreshTimer = setTimeout(() => this.#begin(), waitMs);
    this.#refreshTimer.unref();
  }

  /** Takes over the copy on disk if it is newer than the listing in memory and still usable. */
  #adoptCopy(): Promise<void> {
    this.#adopting ??= this.#readCopy().finally(() => {
      this.#adopting = undefined;
    });
    return this.#adopting;
  }

  async #readCopy(): Promise<void> {
    const context = requestContextService.createRequestContext({ operation: 'readSavedOpenings' });
    const copy = await this.#file.readNew(context);
    if (copy && ageMs(copy) < USABLE_MS && this.#replaceWith(copy)) this.#announce();
  }

  /** Holds this listing in place of an older one. False if the one in memory is as new. */
  #replaceWith(listing: Listing): boolean {
    if (this.#held && ageMs(this.#held) <= ageMs(listing)) return false;
    this.#held = listing;
    return true;
  }

  /** Wakes the callers that are waiting, to look at how things stand. */
  #announce(): void {
    const { resolve } = this.#change;
    this.#change = Promise.withResolvers<void>();
    resolve();
  }
}

function loadingAnswer({ progress, restMs }: OpeningsLoad): LoadingAnswer {
  const { least, most, unknown } = RETRY_AFTER;
  const retryAfter =
    restMs === undefined ? unknown : Math.min(most, Math.max(least, Math.ceil(restMs / 1000)));
  return { state: 'loading', retryAfter, ...progress };
}

function ageMs({ asOf }: Listing): number {
  return Date.now() - Date.parse(asOf);
}

let snapshot: OpeningsSnapshot | undefined;

/** Creates the snapshot. It does nothing until {@link OpeningsSnapshot.start} or the first call. */
export function initOpeningsSnapshot(
  client: UsajobsClient,
  cacheDir: string | undefined,
): OpeningsSnapshot {
  snapshot = new OpeningsSnapshot(client, cacheDir);
  return snapshot;
}

export function getOpeningsSnapshot(): OpeningsSnapshot {
  if (!snapshot) {
    throw new Error('OpeningsSnapshot is not initialized. Call initOpeningsSnapshot() first.');
  }
  return snapshot;
}

/** Call before disposing the client, whose queue the load waits in. */
export async function disposeOpeningsSnapshot(): Promise<void> {
  const closing = snapshot;
  snapshot = undefined;
  await closing?.dispose();
}
