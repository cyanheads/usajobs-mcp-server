/**
 * @fileoverview Plain announcement text shared by control number. An unfinished archive
 * query keeps a continuation, never a second copy of its texts.
 * @module services/openings/text-store
 */

import type { Announcement } from '../announcements/announcement.js';
import { groupOf, isSeriesGroup } from '../reference/series-codes.js';
import { Deadline } from '../usajobs/deadline.js';
import { outOfTime, upstreamUnavailable } from '../usajobs/upstream-errors.js';
import type {
  AnnouncementQuery,
  RequestOptions,
  UsajobsClient,
} from '../usajobs/usajobs-client.js';
import { progressAtTimeout } from '../windows/page-progress.js';
import type { ScopePair } from '../windows/scope-pairs.js';
import { isRefusal } from '../windows/window-reader.js';
import { isOpening } from './listing.js';
import { phraseMatcher, type TextMatch, type VisibleText, visibleText } from './text-phrase.js';

/** The largest scope and the most texts retained across calls. */
export const MAX_TEXTS = 1500;
const KEEP_MS = 15 * 60_000;

interface CachedText {
  text: VisibleText;
  until: number;
}

interface Checkpoint {
  next: URL;
  pages: number;
  remaining: Set<string>;
  until: number;
}

interface Turn {
  cancel: AbortController;
  done: Promise<URL | undefined>;
  waiters: number;
}

interface Chain {
  first: AnnouncementQuery;
  ids: Set<string>;
  key: string;
  next: AnnouncementQuery | URL | undefined;
  pages: number;
  restarted: boolean;
}

function inPair(row: Announcement, { agencyCode, departmentCode, series }: ScopePair) {
  return (
    (agencyCode === undefined || row.agencyCode === agencyCode) &&
    (departmentCode === undefined || row.departmentCode === departmentCode) &&
    (series === undefined || row.series.includes(series))
  );
}

/** A scoped read searches every open record in its archive queries, including other hiring paths. */
export class TextStore {
  readonly #client: UsajobsClient;
  readonly #cache = new Map<string, CachedText>();
  /** Held texts belong to the active reads until the last caller releases them. */
  readonly #held = new Map<string, { users: number; cached: CachedText | undefined }>();
  readonly #pending = new Map<string, Checkpoint>();
  readonly #turns = new Map<string, Turn>();
  readonly #closing = new AbortController();

  constructor(client: UsajobsClient) {
    this.#client = client;
  }

  /** No raw HTML survives a page. Missing texts are unknown and may be retried. */
  async search(
    phrase: string,
    pairs: readonly ScopePair[],
    rows: readonly Announcement[],
    today: string,
    options: RequestOptions,
    series: readonly string[] = [],
  ) {
    const scope = new Map<string, Announcement>();
    /**
     * One concrete series must cover the whole group. Include cached rows when choosing
     * it so a retry can resume the same archive query after reading its first page.
     */
    const grouped = series.some(isSeriesGroup) ? new Set(series) : undefined;
    const chains: Chain[] = [];
    this.#trim();
    for (const pair of pairs) {
      const ids = new Set<string>();
      let common: readonly string[] | undefined;
      for (const row of rows) {
        if (!inPair(row, pair) || !isOpening(row, today)) continue;
        if (grouped) {
          const codes = row.series.filter(
            (code) => grouped.has(code) || grouped.has(groupOf(code)),
          );
          if (!codes.length) continue;
          common = common
            ? common.filter((code) => codes.includes(code))
            : codes.filter((code) => /^\d{4}$/.test(code) && !isSeriesGroup(code));
        }
        scope.set(row.controlNumber, row);
        if (scope.size > MAX_TEXTS) return { state: 'too_broad' } as const;
        if (!this.#cache.has(row.controlNumber) && !this.#held.get(row.controlNumber)?.cached)
          ids.add(row.controlNumber);
      }
      if (!ids.size) continue;
      const first = {
        ...pair,
        ...(common?.[0] && { series: common[0] }),
        openedTo: today,
        closesFrom: today,
      };
      const key = JSON.stringify(first);
      const saved = this.#pending.get(key);
      const resume = saved && ids.isSubsetOf(saved.remaining) ? saved : undefined;
      chains.push({
        first,
        ids,
        key,
        pages: resume?.pages ?? 0,
        next: resume?.next ?? first,
        restarted: false,
      });
    }
    for (const id of scope.keys()) {
      const active = this.#held.get(id);
      if (active) active.users++;
      else {
        this.#held.set(id, { users: 1, cached: this.#cache.get(id) });
        this.#cache.delete(id);
      }
    }
    try {
      const loading = await this.#read(chains, options);
      if (loading) return loading;
      const match = phraseMatcher(phrase);
      const matches = new Map<string, TextMatch[]>();
      const found: Announcement[] = [];
      let missing = 0;
      for (const [id, row] of scope) {
        const cached = this.#held.get(id)?.cached;
        if (!cached) {
          missing++;
          continue;
        }
        const excerpts = match(cached.text);
        if (excerpts.length) {
          found.push(row);
          matches.set(id, excerpts);
        }
      }
      return { state: 'ready', matches, missing, rows: found } as const;
    } finally {
      for (const id of scope.keys()) {
        const active = this.#held.get(id);
        if (!active) continue;
        active.users--;
        if (active.users) continue;
        this.#held.delete(id);
        if (active.cached) this.#cache.set(id, active.cached);
      }
      this.#trim();
    }
  }

  #trim(): void {
    const now = Date.now();
    for (const [key, saved] of this.#pending) {
      if (now >= saved.until || this.#pending.size > MAX_TEXTS) this.#pending.delete(key);
    }
    for (const [id, value] of this.#cache) {
      if (now >= value.until) this.#cache.delete(id);
    }
    for (const id of this.#cache.keys()) {
      if (this.#cache.size <= MAX_TEXTS) break;
      this.#cache.delete(id);
    }
  }

  async #read(chains: Chain[], options: RequestOptions) {
    const { deadline } = options;
    let advanced = false;
    const failures: unknown[] = [];
    const queue = [...chains];
    const work = async () => {
      while (!failures.length) {
        const chain = queue.shift();
        if (!chain?.next) return;
        // Another pair may have supplied the remaining texts while this page was queued.
        for (const id of chain.ids) if (this.#held.get(id)?.cached) chain.ids.delete(id);
        if (!chain.ids.size) continue;
        const request = chain.next;
        try {
          if (!deadline.expired) deadline.signal.throwIfAborted();
          if (deadline.remainingMs() === 0) throw outOfTime();
          await this.#page(chain, request, options);
          advanced = true;
          if (chain.next) queue.push(chain);
        } catch (error) {
          if (request instanceof URL && isRefusal(error)) {
            this.#pending.delete(chain.key);
            if (!chain.restarted) {
              chain.restarted = true;
              chain.pages = 0;
              chain.next = chain.first;
              queue.push(chain);
              continue;
            }
          }
          failures.push(deadline.expired ? outOfTime(error) : error);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(chains.length, 4) }, work));
    if (!deadline.expired) deadline.signal.throwIfAborted();
    if (failures.length) {
      const pagesRead = chains.reduce((n, chain) => n + chain.pages, 0);
      return {
        state: 'loading',
        reading: 'scope',
        ...progressAtTimeout(failures[0], { advanced, pagesRead }),
      } as const;
    }
    return;
  }

  /** One request per page, under its own deadline while at least one caller waits. */
  async #page(chain: Chain, request: AnnouncementQuery | URL, options: RequestOptions) {
    this.#closing.signal.throwIfAborted();
    const key = request instanceof URL ? request.href : chain.key;
    let turn = this.#turns.get(key);
    if (!turn) {
      const cancel = new AbortController();
      const signal = AbortSignal.any([cancel.signal, this.#closing.signal]);
      const done = this.#fetch(request, options.context, signal).finally(() => {
        if (this.#turns.get(key)?.cancel === cancel) this.#turns.delete(key);
      });
      turn = { cancel, done, waiters: 0 };
      this.#turns.set(key, turn);
    }
    turn.waiters++;
    try {
      chain.next = await options.deadline.waitFor(turn.done);
      chain.pages++;
      for (const id of chain.ids) if (this.#held.get(id)?.cached) chain.ids.delete(id);
      if (!chain.ids.size) chain.next = undefined;
      if (chain.next) {
        this.#pending.set(chain.key, {
          next: chain.next,
          pages: chain.pages,
          remaining: new Set(chain.ids),
          until: Date.now() + KEEP_MS,
        });
      } else this.#pending.delete(chain.key);
    } finally {
      turn.waiters--;
      if (!turn.waiters && this.#turns.get(key) === turn) {
        this.#turns.delete(key);
        turn.cancel.abort();
      }
    }
  }

  async #fetch(
    request: AnnouncementQuery | URL,
    context: RequestOptions['context'],
    signal: AbortSignal,
  ) {
    using deadline = new Deadline(signal);
    const { rows, next } = await this.#client.fetchTextPage(request, { context, deadline });
    signal.throwIfAborted();
    if (request instanceof URL && next?.href === request.href) {
      throw upstreamUnavailable('USAJOBS returned the same announcement text page again.');
    }
    for (const row of rows) {
      const active = this.#held.get(row.usajobsControlNumber);
      if (!active || active.cached) continue;
      const text = visibleText(row);
      if (text.size) active.cached = { text, until: Date.now() + KEEP_MS };
    }
    return next;
  }

  dispose() {
    this.#closing.abort();
    this.#held.clear();
    this.#cache.clear();
    this.#pending.clear();
  }
}

let store: TextStore | undefined;

export function initTextStore(client: UsajobsClient): TextStore {
  store = new TextStore(client);
  return store;
}

export function getTextStore(): TextStore {
  if (!store) throw new Error('TextStore is not initialized. Call initTextStore() first.');
  return store;
}

export function disposeTextStore(): void {
  store?.dispose();
  store = undefined;
}
