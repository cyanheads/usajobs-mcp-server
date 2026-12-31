/**
 * @fileoverview Reads every page of one archive query. Each page names the one after it, so
 * they can only be read in turn. The reader keeps its place and what it has, which lets work
 * that ran out of time go on later instead of starting again.
 * @module services/windows/window-reader
 */

import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { type Announcement, normalizeAnnouncement } from '../announcements/announcement.js';
import type { Deadline } from '../usajobs/deadline.js';
import { UPSTREAM_UNAVAILABLE } from '../usajobs/upstream-errors.js';
import type {
  AnnouncementPage,
  AnnouncementQuery,
  RequestOptions,
  UsajobsClient,
} from '../usajobs/usajobs-client.js';

/** The most records USAJOBS puts on a page. */
const PAGE_ROWS = 500;

/** One page as it was read. */
export interface PageRead {
  /** `Date.now()` when it was requested. */
  readonly readAt: number;
  /** Normalized, in the order they came. */
  readonly rows: readonly Announcement[];
}

/**
 * One query of the archive, read a page at a time. One caller uses a reader at a time, and
 * whoever holds it makes sure of that.
 */
export class WindowReader {
  readonly #client: UsajobsClient;
  /** What the next request asks for. Undefined once the last page is in. */
  #next: AnnouncementQuery | URL | undefined;
  readonly #query: AnnouncementQuery;
  #reads: PageRead[] = [];
  /** The deadline of the call that last started the query over. */
  #restartedWithin: Deadline | undefined;
  #skipped = 0;
  #total: number | undefined;

  constructor(client: UsajobsClient, query: AnnouncementQuery) {
    this.#client = client;
    this.#query = query;
    this.#next = query;
  }

  /** The pages read so far, in order. */
  get reads(): readonly PageRead[] {
    return this.#reads;
  }

  /** The announcements on them. */
  get rows(): readonly Announcement[] {
    return this.#reads.flatMap(({ rows }) => rows);
  }

  /** Records left out because they could not be read. */
  get skipped(): number {
    return this.#skipped;
  }

  /** Pages read. */
  get pages(): number {
    return this.#reads.length;
  }

  /**
   * Every match, unreadable records included. The first page gives it. Once complete it is what
   * arrived, which can be more: announcements are still being posted to a window that ends today.
   */
  get total(): number | undefined {
    return this.#total;
  }

  get complete(): boolean {
    return this.#next === undefined;
  }

  /** Pages still to come, at least one until the last is in. Undefined until the first gives the total. */
  get pagesLeft(): number | undefined {
    if (this.complete) return 0;
    // A total from before the latest announcements were posted can fall short.
    return this.#total === undefined
      ? undefined
      : Math.max(1, Math.ceil(this.#total / PAGE_ROWS) - this.pages);
  }

  /** `Date.now()` when the first page was requested. Undefined until one has been read. */
  get readAt(): number | undefined {
    return this.#reads[0]?.readAt;
  }

  /**
   * Reads the next page. If it fails, what has been read stays and the next call asks for the
   * same page.
   *
   * The exception is a continuation USAJOBS refuses, which it would refuse again. The query then
   * starts over, and the pages so far are replaced when its first page arrives. That happens once
   * within a call (`restartScope`, defaulting to `options.deadline`). A second refusal fails the
   * call, and the next one starts over.
   */
  async readPage(
    options: RequestOptions,
    restartScope: Deadline = options.deadline,
  ): Promise<void> {
    const request = this.#next;
    if (request === undefined) return;

    const readAt = Date.now();
    let page: AnnouncementPage;
    try {
      page = await this.#client.fetchPage(request, options);
    } catch (error) {
      if (!(request instanceof URL) || !isRefusal(error)) throw error;
      this.#next = this.#query;
      if (this.#restartedWithin === restartScope) throw error;
      this.#restartedWithin = restartScope;
      return this.readPage(options, restartScope);
    }

    if (!(request instanceof URL)) {
      this.#reads = [];
      this.#skipped = 0;
      this.#total = page.total;
    }
    this.#reads.push({ readAt, rows: page.rows.map(normalizeAnnouncement) });
    this.#skipped += page.skipped;
    this.#next = page.next;
    if (this.complete) this.#total = this.rows.length + this.#skipped;
  }
}

/** Whether USAJOBS turned the request itself down. An answer it can't read has no status. */
export function isRefusal(error: unknown): boolean {
  if (!(error instanceof McpError)) return false;
  const { reason, retryable, status } = error.data ?? {};
  return reason === UPSTREAM_UNAVAILABLE && retryable === false && status !== undefined;
}
