/**
 * @fileoverview What has been read of the archive, window by window: how long each is kept,
 * which go first when there are too many, and how a large one is replaced by shorter ones.
 * @module services/windows/window-cache
 */

import { todayEastern } from '../usajobs/eastern-date.js';
import type {
  AnnouncementQuery,
  RequestOptions,
  UsajobsClient,
} from '../usajobs/usajobs-client.js';
import type { ScopePair } from './scope-pairs.js';
import { WindowReader } from './window-reader.js';

/** The most records USAJOBS puts on a page. */
const PAGE_ROWS = 500;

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
/** For open announcements, and for pages waiting for a repeated call to go on from them. */
const KEEP_BRIEFLY_MS = 15 * 60_000;

/** One scope and the dates to read it over. */
export interface WindowQuery extends ScopePair, Pick<AnnouncementQuery, 'closesFrom'> {
  /** Without it the window has no beginning, and is never split. */
  openedFrom?: string;
  openedTo: string;
}

/** What is known of a window, whether its pages are being read or it was split. */
type WindowContents = Omit<WindowReader, 'readPage' | 'rows'>;

/** Takes the reader's place once date parts have replaced a window. */
interface Split extends WindowContents {
  readonly parts: readonly WindowQuery[];
}

/** One window and what is held of it. */
export class Window {
  /** Pages that have arrived. Unlike the reader's count it never goes back. */
  arrivals = 0;
  readonly query: WindowQuery;
  /** Ends with the page being read now, whether it arrives or fails. Never rejects. */
  turn: Promise<void> | undefined;
  /** Calls using the window. The cache keeps it while there are any. */
  users = 0;
  #contents: WindowReader | Split;
  #lastPageAt = 0;
  /**
   * Whether its last day was over when it was read. Judged then and not later, because a window
   * read shortly before midnight can lack what was posted after.
   */
  #wasPast = false;

  constructor(client: UsajobsClient, query: WindowQuery) {
    this.query = query;
    this.#contents = new WindowReader(client, query);
  }

  get contents(): WindowContents {
    return this.#contents;
  }

  /** The date parts to read in its place, if it was split. */
  get parts(): readonly WindowQuery[] | undefined {
    return this.#contents instanceof WindowReader ? undefined : this.#contents.parts;
  }

  /** Pages still to come. Infinite until the first page gives the total. */
  get pagesLeft(): number {
    const { complete, pages, total } = this.#contents;
    if (complete) return 0;
    if (total === undefined) return Number.POSITIVE_INFINITY;
    // A total from before the latest announcements were posted can fall short.
    return Math.max(1, Math.ceil(total / PAGE_ROWS) - pages);
  }

  /** Whether it is time to read it again. Not while a call is still reading the rest of it. */
  get expired(): boolean {
    const { complete } = this.#contents;
    if (!complete && this.users > 0) return false;
    const isBrief = !complete || this.query.closesFrom !== undefined;
    const keepMs = isBrief ? KEEP_BRIEFLY_MS : this.#wasPast ? KEEP_PAST_MS : KEEP_CURRENT_MS;
    return Date.now() >= this.#lastPageAt + keepMs;
  }

  /** Its size and age, once its first page is in. */
  measure(): { readAt: number; total: number } {
    const { readAt, total } = this.#contents;
    if (readAt === undefined || total === undefined) {
      throw new Error('This window has not been read yet.');
    }
    return { readAt, total };
  }

  /** Reads the next page. Only when no other call has the turn. */
  async readPage(options: RequestOptions): Promise<void> {
    const reader = this.#contents;
    if (!(reader instanceof WindowReader)) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.turn = promise;
    if (reader.pages === 0) this.#wasPast = this.query.openedTo < todayEastern();
    try {
      await reader.readPage(options);
      this.arrivals += 1;
      this.#lastPageAt = Date.now();
    } finally {
      this.turn = undefined;
      resolve();
    }
  }

  /**
   * Replaces a large window with date parts if only its first page has been read. Past that,
   * going on costs less than starting over. A single day stays whole, however large.
   */
  splitIfLarge(): void {
    const { complete, pages, readAt, total } = this.#contents;
    const { openedFrom, openedTo } = this.query;
    if (complete || pages !== 1 || this.turn || readAt === undefined || total === undefined) return;
    if (total <= SPLIT_ABOVE_ROWS || openedFrom === undefined || openedFrom === openedTo) return;
    this.#contents = {
      parts: datesInParts(openedFrom, openedTo).map((dates) => ({ ...this.query, ...dates })),
      readAt,
      total,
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
  /** In order of use, the one unused longest first. */
  readonly #windows = new Map<string, Window>();

  constructor(client: UsajobsClient) {
    this.#client = client;
  }

  /** The window for this query, new if none is kept, held until {@link release}. */
  hold(query: WindowQuery): Window {
    const key = windowKey(query);
    const kept = this.#windows.get(key);
    const window = kept && !kept.expired ? kept : new Window(this.#client, query);
    this.#windows.delete(key);
    this.#windows.set(key, window);
    window.users += 1;
    return window;
  }

  release(windows: Iterable<Window>): void {
    for (const window of windows) window.users -= 1;
    this.trim();
  }

  /** Drops what has expired, then the windows unused longest until the rest fit. None in use. */
  trim(): void {
    let rows = 0;
    for (const [key, window] of this.#windows) {
      if (window.users === 0 && window.expired) this.#windows.delete(key);
      else rows += weigh(window);
    }
    for (const [key, window] of this.#windows) {
      if (rows <= MAX_ROWS) return;
      if (window.users > 0) continue;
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
