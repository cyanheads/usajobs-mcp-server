/**
 * @fileoverview Reads windows of the archive for a call: first their sizes, then all their
 * announcements. What it reads outlives the call, so one that runs out of time is continued by
 * repeating it, and one that repeats an earlier question sends no request.
 *
 * It judges nothing. How many announcements are too many, and what running out of time means to
 * the caller, are up to the tool.
 * @module services/windows/window-store
 */

import type { Announcement } from '../announcements/announcement.js';
import { outOfTime } from '../usajobs/upstream-errors.js';
import type { RequestOptions, UsajobsClient } from '../usajobs/usajobs-client.js';
import { type Window, WindowCache, type WindowQuery, windowKey } from './window-cache.js';

/**
 * Pages one call asks for at a time. The queue every request goes through sends no more than
 * four, so asking for more would only put other calls behind them.
 */
const PAGES_AT_ONCE = 4;

/** What the first pages tell. */
export interface WindowSizes {
  /** `Date.now()` when the oldest of them was requested. */
  readAt: number;
  /** Announcements in each window, in the order of the queries. One that two scopes match is in both. */
  totals: number[];
}

/** Everything in the windows. */
export interface WindowRows {
  /** `Date.now()` when the oldest page was requested. */
  readAt: number;
  /** Each announcement once, in no particular order. */
  rows: Announcement[];
  /** Records left out because they could not be read. One that two scopes match counts twice. */
  skipped: number;
}

/** Holds the windows of every call and hands them out. */
export class WindowStore {
  readonly #cache: WindowCache;

  constructor(client: UsajobsClient) {
    this.#cache = new WindowCache(client);
  }

  /**
   * Opens windows for one call and keeps them from being dropped until it is disposed
   * (`using reading = store.open(…)`). Sends nothing by itself.
   *
   * @param queries - At least one, no two alike.
   */
  open(queries: readonly WindowQuery[], options: RequestOptions): WindowReading {
    return new WindowReading(this.#cache, queries, options);
  }
}

/**
 * One call's use of its windows.
 *
 * Both reads reject the way the client does: running out of time (`isOutOfTime`), an upstream
 * failure, or the caller's own cancellation. What had arrived by then is kept, and the progress
 * members say how far it got.
 */
export class WindowReading implements Disposable {
  readonly #cache: WindowCache;
  /** The windows asked for and the date parts of those that were split. */
  readonly #held = new Map<string, { arrivalsBefore: number; window: Window }>();
  readonly #options: RequestOptions;
  readonly #windows: readonly Window[];

  constructor(cache: WindowCache, queries: readonly WindowQuery[], options: RequestOptions) {
    this.#cache = cache;
    this.#options = options;
    this.#windows = queries.map((query) => this.#hold(query));
  }

  /**
   * Reads the first page of every window, which is enough for exact totals. A large window keeps
   * nothing else of it, whether or not the others arrive, so that counting takes no room.
   */
  async measure(): Promise<WindowSizes> {
    try {
      await this.#read(() => this.#windows.filter(({ size }) => size === undefined));
    } finally {
      for (const window of this.#windows) window.splitIfLarge();
    }
    const sizes = this.#windows.map(({ size }) => {
      if (!size) throw new Error('This window has not been read yet.');
      return size;
    });
    return {
      readAt: Math.min(...sizes.map(({ readAt }) => readAt)),
      totals: sizes.map(({ total }) => total),
    };
  }

  /** Reads every page not yet in memory and merges the windows. */
  async readAll(): Promise<WindowRows> {
    await this.measure();
    await this.#read(() => {
      // Every time, because a window another call is reading can't be split until that call stops.
      for (const window of this.#windows) window.splitIfLarge();
      return this.#leaves().filter(({ contents }) => !contents.complete);
    });

    const windows = this.#leaves();
    const pages = windows
      .flatMap(({ contents }) => contents.reads)
      .sort((a, b) => a.readAt - b.readAt);
    // Where two windows have the same announcement, the copy read last replaces the other.
    const rows = new Map(
      pages.flatMap((page) => page.rows.map((row) => [row.controlNumber, row] as const)),
    );
    return {
      readAt: Math.min(...pages.map(({ readAt }) => readAt)),
      rows: [...rows.values()],
      skipped: windows.reduce((sum, { contents }) => sum + contents.skipped, 0),
    };
  }

  /** Whether every page is in memory, so that {@link readAll} sends nothing. */
  get complete(): boolean {
    return this.#leaves().every(({ contents }) => contents.complete);
  }

  /**
   * Whether a page has arrived since this call began, its own or one another call read while it
   * waited. Either way, repeating the call goes on from further along.
   */
  get advanced(): boolean {
    return this.#held
      .values()
      .some(({ arrivalsBefore, window }) => window.arrivals > arrivalsBefore);
  }

  /** How many of the windows asked for have a total, including those earlier calls counted. */
  get measured(): number {
    return this.#windows.filter(({ size }) => size !== undefined).length;
  }

  /** Pages in memory, including those earlier calls read. */
  get pagesRead(): number {
    return this.#held.values().reduce((sum, { window }) => sum + window.contents.pages, 0);
  }

  /** All the pages there are to read. Undefined until every window's first page is in. */
  get pagesTotal(): number | undefined {
    const left = this.#held.values().reduce((sum, { window }) => sum + window.pagesLeft, 0);
    return Number.isFinite(left) ? this.pagesRead + left : undefined;
  }

  /** Lets go of the windows. They stay in memory for a while, but can be dropped. */
  [Symbol.dispose](): void {
    this.#cache.release(this.#held.values().map(({ window }) => window));
    this.#held.clear();
  }

  #hold(query: WindowQuery): Window {
    const key = windowKey(query);
    const held = this.#held.get(key);
    if (held) return held.window;
    const window = this.#cache.hold(query);
    this.#held.set(key, { arrivalsBefore: window.arrivals, window });
    return window;
  }

  /**
   * The windows whose rows count: those asked for, or their date parts. Looked up anew each time,
   * because another call can split a window this one is reading.
   */
  #leaves(windows = this.#windows): Window[] {
    return windows.flatMap((window) =>
      window.parts ? this.#leaves(window.parts.map((part) => this.#hold(part))) : [window],
    );
  }

  /**
   * Reads pages, some at a time, until `unread` names no window. After a failure it starts no
   * more, but lets those under way arrive, since the next call can use them.
   */
  async #read(unread: () => Window[]): Promise<void> {
    const failures: { error: unknown }[] = [];
    const taken = new Set<Window>();
    const work = async () => {
      while (failures.length === 0) {
        const window = pickNext(unread().filter((candidate) => !taken.has(candidate)));
        if (!window) return;
        taken.add(window);
        try {
          await this.#readPage(window);
        } catch (error) {
          failures.push({ error });
        }
        taken.delete(window);
      }
    };
    await Promise.all(Array.from({ length: PAGES_AT_ONCE }, work));
    if (failures[0]) throw failures[0].error;
  }

  /** Reads the window's next page, or waits while another call does. */
  async #readPage(window: Window): Promise<void> {
    const { deadline } = this.#options;
    if (!window.turn) {
      await window.readPage(this.#options);
      this.#cache.trim();
      return;
    }
    try {
      await deadline.waitFor(window.turn);
    } catch (error) {
      throw deadline.expired ? outOfTime(error) : error;
    }
  }
}

/**
 * The window with the most pages to go, since they come one after another and the longest chain
 * decides when the call is done. One that another call is reading comes last.
 */
function pickNext(windows: readonly Window[]): Window | undefined {
  const urgency = ({ pagesLeft, turn }: Window) => (turn ? 0 : pagesLeft);
  let next: Window | undefined;
  for (const window of windows) if (!next || urgency(window) > urgency(next)) next = window;
  return next;
}

let store: WindowStore | undefined;

export function initWindowStore(client: UsajobsClient): WindowStore {
  store = new WindowStore(client);
  return store;
}

export function getWindowStore(): WindowStore {
  if (!store) throw new Error('WindowStore is not initialized. Call initWindowStore() first.');
  return store;
}

/** Forgets every window. Nothing needs stopping: the store reads only while a call waits on it. */
export function disposeWindowStore(): void {
  store = undefined;
}
