/**
 * @fileoverview What has been read of the archive, window by window: how long each is kept,
 * which go first when there are too many, and how a large one is replaced by shorter ones.
 * @module services/windows/window-cache
 */

import { Deadline } from '../usajobs/deadline.js';
import { todayEastern } from '../usajobs/eastern-date.js';
import { outOfTime } from '../usajobs/upstream-errors.js';
import type {
  AnnouncementQuery,
  RequestOptions,
  UsajobsClient,
} from '../usajobs/usajobs-client.js';
import type { ScopePair } from './scope-pairs.js';
import { WindowReader } from './window-reader.js';

/** A larger window is read as date parts, side by side, because its own pages only come in turn. */
const SPLIT_ABOVE_ROWS = 1500;
const DATE_PARTS = 4;

/** About a kilobyte each. */
const MAX_ROWS = 30_000;

const DAY_MS = 24 * 60 * 60_000;
/** For a past window, whose announcements change only in their status. */
const KEEP_PAST_MS = DAY_MS;
/** For a window that was still gaining announcements when it was read. */
const KEEP_CURRENT_MS = 60 * 60_000;
/** For open announcements, and for the pages of an unfinished window, which a repeated call goes on from. */
const KEEP_BRIEFLY_MS = 15 * 60_000;

/** One scope and the dates to read it over. */
export interface WindowQuery extends ScopePair, Pick<AnnouncementQuery, 'closesFrom'> {
  /** Without it the window has no beginning, and is never split. */
  openedFrom?: string;
  openedTo: string;
}

/** What a first page tells of its window. */
interface WindowSize {
  /** `Date.now()` when the page was requested. */
  readonly readAt: number;
  readonly total: number;
}

/** What is known of a window, whether its pages are being read or it was split. */
type WindowContents = Omit<WindowReader, 'pagesLeft' | 'readPage' | 'rows'>;

/** Takes the reader's place once date parts have replaced a window. */
interface Split extends WindowContents {
  readonly parts: readonly WindowQuery[];
}

/** How one page turn ended. Returned as a value so leaving waiters never leave an unhandled rejection. */
type TurnOutcome = { readonly ok: true } | { readonly ok: false; readonly error: unknown };

/** One page read under way on a window, shared by every call waiting for it. */
interface PageTurn {
  /** Aborted when the last waiter leaves, ending the request instead of leaking it. */
  readonly cancel: AbortController;
  /** Ends with the page being read now, whether it arrives or fails. Never rejects. */
  readonly done: Promise<TurnOutcome>;
  /** Calls currently waiting on this page. */
  waiters: number;
}

/** One window and what is held of it. */
export class Window {
  /** Pages that have arrived. Unlike the reader's count it never goes back. */
  arrivals = 0;
  readonly query: WindowQuery;
  /** Calls using the window. The cache keeps it while there are any. */
  users = 0;
  readonly #client: UsajobsClient;
  readonly #closing: AbortSignal;
  #contents: WindowReader | Split;
  #lastPageAt = 0;
  /** The size as pages told it that are no longer here. */
  #sizeBefore: WindowSize | undefined;
  #turn: PageTurn | undefined;
  /**
   * Whether its last day was over when it was read. Judged then and not later, because a window
   * read shortly before midnight can lack what was posted after.
   */
  #wasPast = false;

  constructor(client: UsajobsClient, query: WindowQuery, closing: AbortSignal) {
    this.query = query;
    this.#client = client;
    this.#closing = closing;
    this.#contents = new WindowReader(client, query);
  }

  /** Whether a page read is currently under way on this window. */
  get isReading(): boolean {
    return this.#turn !== undefined;
  }

  get contents(): WindowContents {
    return this.#contents;
  }

  /** Undefined until its first page is in. It outlasts that page. */
  get size(): WindowSize | undefined {
    const { readAt, total } = this.#contents;
    return readAt === undefined || total === undefined ? this.#sizeBefore : { readAt, total };
  }

  /** The date parts to read in its place, if it was split. */
  get parts(): readonly WindowQuery[] | undefined {
    return this.#contents instanceof WindowReader ? undefined : this.#contents.parts;
  }

  /** Pages still to come. Infinite until the first page gives the total. */
  get pagesLeft(): number {
    const reader = this.#contents;
    // A split window is done with its own pages.
    if (!(reader instanceof WindowReader)) return 0;
    return reader.pagesLeft ?? Number.POSITIVE_INFINITY;
  }

  /** Whether it is time to count and read it again. Not while a call is still reading the rest of it. */
  get expired(): boolean {
    if ((!this.#contents.complete && this.users > 0) || this.#turn) return false;
    const isBrief = this.query.closesFrom !== undefined;
    const keepMs = isBrief ? KEEP_BRIEFLY_MS : this.#wasPast ? KEEP_PAST_MS : KEEP_CURRENT_MS;
    return this.#isIdleFor(keepMs);
  }

  #isIdleFor(ms: number): boolean {
    return Date.now() >= this.#lastPageAt + ms;
  }

  /**
   * Lets go of the pages of an unfinished window that no call came back for in time. The size
   * stays, because a count is good for as long as the announcements of a finished window are.
   */
  dropStalePages(): void {
    if (
      this.#contents.complete ||
      this.users > 0 ||
      this.#turn ||
      !this.#isIdleFor(KEEP_BRIEFLY_MS)
    )
      return;
    this.#sizeBefore = this.size;
    this.#contents = new WindowReader(this.#client, this.query);
  }

  /**
   * Reads the next page, or waits while another call's read finishes.
   *
   * Each turn runs under a page-owned deadline (`CALL_BUDGET_MS`) and abort controller, so the
   * caller that started it can time out or cancel without aborting the page while others wait.
   * When the last waiter leaves, or the store is disposed, the fetch aborts at once. Only the
   * caller that started a failed turn receives its upstream error; other waiters wake up to try
   * for themselves.
   */
  async readPage(options: RequestOptions): Promise<void> {
    const { deadline } = options;
    if (this.#closing.aborted) throw this.#closing.reason;
    if (deadline.signal.aborted) {
      throw deadline.expired ? outOfTime(deadline.signal.reason) : deadline.signal.reason;
    }

    let turn = this.#turn;
    const isInitiator = turn === undefined;
    if (!turn) {
      const reader = this.#contents;
      if (!(reader instanceof WindowReader) || reader.complete) return;
      turn = this.#startTurn(reader, options);
    }

    turn.waiters += 1;
    let outcome: TurnOutcome;
    try {
      outcome = await deadline.waitFor(turn.done);
    } catch (error) {
      throw deadline.expired ? outOfTime(error) : error;
    } finally {
      turn.waiters -= 1;
      if (turn.waiters === 0 && this.#turn === turn) {
        turn.cancel.abort(new DOMException('No caller is waiting for this page.', 'AbortError'));
      }
    }

    if (this.#closing.aborted) throw this.#closing.reason;
    if (isInitiator && !outcome.ok) throw outcome.error;
  }

  #startTurn(reader: WindowReader, options: RequestOptions): PageTurn {
    const cancel = new AbortController();
    const turn: PageTurn = {
      cancel,
      done: this.#runTurn(reader, options, cancel.signal),
      waiters: 0,
    };
    this.#turn = turn;
    return turn;
  }

  async #runTurn(
    reader: WindowReader,
    options: RequestOptions,
    cancel: AbortSignal,
  ): Promise<TurnOutcome> {
    const isFirst = reader.pages === 0;
    const isPast = this.query.openedTo < todayEastern();
    using pageDeadline = new Deadline(AbortSignal.any([cancel, this.#closing]));
    try {
      await reader.readPage({ context: options.context, deadline: pageDeadline }, options.deadline);
      // Only now, because the size from before stays if the page fails, and with it its age.
      if (isFirst) this.#wasPast = isPast;
      this.arrivals += 1;
      this.#lastPageAt = Date.now();
      return { ok: true };
    } catch (error) {
      return { ok: false, error };
    } finally {
      this.#turn = undefined;
    }
  }

  /**
   * Replaces a large window with date parts, unless more than its first page has been read. Past
   * that, going on costs less than starting over. A single day stays whole, however large.
   */
  splitIfLarge(): void {
    const { size } = this;
    const { complete, pages } = this.#contents;
    const { openedFrom, openedTo } = this.query;
    if (complete || pages > 1 || this.#turn || size === undefined) return;
    if (size.total <= SPLIT_ABOVE_ROWS || openedFrom === undefined || openedFrom === openedTo)
      return;
    this.#contents = {
      ...size,
      parts: datesInParts(openedFrom, openedTo).map((dates) => ({ ...this.query, ...dates })),
      // The first page did its work by giving the total. The parts bring its rows again.
      complete: true,
      pages,
      reads: [],
      skipped: 0,
    };
  }
}

/** The windows of every call, by query. */
export class WindowCache {
  readonly #client: UsajobsClient;
  readonly #closing = new AbortController();
  /** In order of use, the one unused longest first. */
  readonly #windows = new Map<string, Window>();

  constructor(client: UsajobsClient) {
    this.#client = client;
  }

  /** The window for this query, new if none is kept, held until {@link release}. */
  hold(query: WindowQuery): Window {
    const key = windowKey(query);
    const kept = this.#windows.get(key);
    kept?.dropStalePages();
    const window =
      kept && !kept.expired ? kept : new Window(this.#client, query, this.#closing.signal);
    this.#windows.delete(key);
    this.#windows.set(key, window);
    window.users += 1;
    return window;
  }

  release(windows: Iterable<Window>): void {
    for (const window of windows) window.users -= 1;
    this.trim();
  }

  /** Stops every page read under way and forgets every window. */
  dispose(): void {
    this.#closing.abort(new DOMException('The window store was disposed.', 'AbortError'));
    this.#windows.clear();
  }

  /** Drops what has expired, then the windows unused longest until the rest fit. None in use. */
  trim(): void {
    let rows = 0;
    for (const [key, window] of this.#windows) {
      if (window.users === 0 && !window.isReading && window.expired) {
        this.#windows.delete(key);
        continue;
      }
      window.dropStalePages();
      rows += weigh(window);
    }
    for (const [key, window] of this.#windows) {
      if (rows <= MAX_ROWS) return;
      if (window.users > 0 || window.isReading) continue;
      this.#windows.delete(key);
      rows -= weigh(window);
    }
  }
}

/** Tells queries apart. Two that ask for the same have the same key, whatever object they are. */
export function windowKey(query: WindowQuery): string {
  const { agencyCode, closesFrom, departmentCode, openedFrom, openedTo, series } = query;
  return JSON.stringify([departmentCode, agencyCode, series, openedFrom, openedTo, closesFrom]);
}

/** A window without rows counts as one, so that the limit also bounds how many windows there are. */
function weigh({ contents }: Window): number {
  const rows = contents.reads.reduce((sum, page) => sum + page.rows.length, 0);
  return Math.max(1, rows);
}

/** Cuts a range into equal parts, or into days if it has fewer. They share no day and miss none. */
function datesInParts(from: string, to: string): { openedFrom: string; openedTo: string }[] {
  // A date alone is read as midnight UTC, so every day here is 24 hours long.
  const start = Date.parse(from);
  const days = (Date.parse(to) - start) / DAY_MS + 1;
  const parts = Math.min(DATE_PARTS, days);
  const firstDay = (part: number) => Math.floor((part * days) / parts);
  const dateOf = (day: number) => new Date(start + day * DAY_MS).toISOString().slice(0, 10);
  return Array.from({ length: parts }, (_, part) => ({
    openedFrom: dateOf(firstDay(part)),
    openedTo: dateOf(firstDay(part + 1) - 1),
  }));
}
